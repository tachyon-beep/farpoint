import { type V3, add, clamp, cross, DEG, dot, len, norm, qrot, sub } from '../src/core/vec.ts';
import { air, bodyAbs, spin, surfaceHeight, toFixed } from '../src/core/bodies.ts';
import { orbitInfo } from '../src/core/orbit.ts';
import type { Recording, StateView, TruthView, VesselView } from '../src/server/contract.ts';
import { fmtClock, fmtDist, fmtEta, fmtMass, fmtNum, fmtSpan, fmtSpeed, words } from './format.ts';
import type { Pose, Store } from './store.ts';

export const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
type Child = Node | string | null | undefined | false;
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> | null,
  ...kids: Child[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (props) Object.assign(e, props);
  e.append(...kids.filter((k): k is Node | string => !!k || k === ''));
  return e;
}
const text = (e: HTMLElement, s: string): void => {
  if (e.textContent !== s) e.textContent = s;
};

const RES: Record<string, [name: string, color: string, unit: string]> = {
  methalox: ['Methalox', '#e8a55c', 'kg'],
  solid: ['Solid fuel', '#c98f6b', 'kg'],
  lh2: ['Hydrogen', '#7fc4e8', 'kg'],
  mono: ['Monoprop', '#d9d36a', 'kg'],
  xenon: ['Xenon', '#8f9df0', 'kg'],
  ec: ['Charge', '#7fd88f', ''],
  ablator: ['Ablator', '#b0896f', 'kg'],
  ore: ['Ore', '#a99d8f', 'kg'],
  supplies: ['Supplies', '#d6a5c9', 'kg'],
};
const BAD = /lost|destroyed|failed|power_out|missed|anomaly|asteroid_impact/;
/** Contract deadlines count days of the home world. */
const DAY = 21549;
const KINDS = ['craft', 'rock', 'debris'];
const TABS = ['moments', 'events', 'messages', 'campaign'] as const;
const READY = { ready: 'Ready', waiting: 'Not ready', silent: 'Silent, not waited for' };
/** Digits that suit both a few people and tonnes of cargo. */
const amount = (x: number, unit: string): string => `${fmtNum(x, !x || Math.abs(x) >= 1000 ? 0 : Math.abs(x) < 10 ? 2 : 1)} ${unit}`;
const STATES: Record<string, number> = { active: 0, offered: 1, done: 2, failed: 3, expired: 4 };

export function toast(message: string, error = false): void {
  const box = $('toasts'),
    t = el('div', { className: error ? 'toast err' : 'toast', textContent: message, title: 'Dismiss', onclick: () => t.remove() });
  while (box.childElementCount > 2) box.firstElementChild!.remove();
  box.append(t);
  setTimeout(() => t.remove(), error ? 9000 : 6000);
}

/** `x#1, x#2` becomes `x ×2`. */
function partList(ids: string[]): string {
  const n = new Map<string, number>();
  for (const id of ids) {
    const k = id.replace(/#\d+$/, '');
    n.set(k, (n.get(k) ?? 0) + 1);
  }
  return [...n].map(([k, c]) => (c > 1 ? `${k} ×${c}` : k)).join(', ');
}

/** Fixed rows of label and value whose text changes in place. */
class Rows {
  private readonly cells = new Map<string, { rows: HTMLElement[]; dd: HTMLElement }>();
  private readonly host: HTMLElement;
  private readonly wrap: boolean;
  constructor(host: HTMLElement, wrap: boolean) {
    this.host = host;
    this.wrap = wrap;
  }
  /** Rows are created on first use, hidden or not, so their order never depends on the data. */
  private fill(label: string, key: string, cls: string, nodes: () => Child[]): void {
    let c = this.cells.get(label);
    if (!c) {
      const dt = el('dt', null, label),
        dd = el('dd', null),
        rows = this.wrap ? [el('div', null, dt, dd)] : [dt, dd];
      this.host.append(...rows);
      this.cells.set(label, (c = { rows, dd }));
    }
    if (c.dd.dataset.k === key) return;
    c.dd.dataset.k = key;
    c.dd.className = cls;
    const list = nodes().filter((n): n is Node | string => !!n);
    for (const r of c.rows) r.hidden = !list.length;
    c.dd.replaceChildren(...list);
  }
  /** An empty value hides the row. */
  set(label: string, value: string, note = '', cls = ''): void {
    this.fill(label, `${value}|${note}|${cls}`, cls, () => (value ? [value, note && el('small', null, note)] : []));
  }
  /** One label with a line per entry. */
  lines(label: string, list: { text: string; note: string; cls: string }[]): void {
    this.fill(label, JSON.stringify(list), '', () =>
      list.map((x) => el('div', { className: x.cls }, x.text, x.note && el('small', null, x.note))),
    );
  }
}

type Crew = VesselView['crewState'][number];
function health(c: Crew): { note: string; cls: string } {
  const l: string[] = [];
  if (c.dose >= 0.05) l.push(`dose ${fmtNum(c.dose, 1)}${c.dose >= 8 ? ', fatal' : c.dose >= 4 ? ', ill' : ''}`);
  if (c.hungryDays > 0) l.push(`hungry ${fmtNum(c.hungryDays, 1)} d`);
  return { note: l.join(', '), cls: c.dose >= 4 ? 'off' : c.dose >= 2 || c.hungryDays > 0 ? 'warn' : '' };
}

export class Hud {
  onPick: (id: string) => void = () => {};
  onSeek: (ut: number) => void = () => {};
  private readonly tel = new Rows($('telemetry'), true);
  private readonly status = new Rows($('status'), false);
  private tab: (typeof TABS)[number] = 'events';
  /** Playback time. */ private time = 0;
  private keys = new Map<string, string>();
  private seenMessages = 0;
  private directives = { session: -1, count: 0 };

  constructor() {
    for (const t of TABS) $('tab-' + t).onclick = () => this.show(t);
  }
  show(tab: (typeof TABS)[number]): void {
    this.tab = tab;
    this.keys.delete('log');
    for (const t of TABS) $('tab-' + t).setAttribute('aria-pressed', String(t === tab));
  }
  /** Runs `f` only when `key` differs from the last call for this slot. */
  private when(slot: string, key: string, f: () => void): void {
    if (this.keys.get(slot) !== key) {
      this.keys.set(slot, key);
      f();
    }
  }

  lists(store: Store, st: StateView, selected: string | null): void {
    const m = st.mission,
      events = store.past(store.events),
      messages = store.past(store.messages);
    this.when('mission', JSON.stringify(m) + st.realism, () => {
      $('mission').replaceChildren(
        ...(m ? [el('b', null, m.title), `  ${words(m.assist)} assist, ${st.realism}${m.finished ? ', finished' : ''}`] : ['No mission']),
      );
      $('score').textContent = m && !m.scenario ? `${fmtNum(m.score)} / ${fmtNum(m.maxScore)}` : '';
      $('objectives').replaceChildren(
        ...(m?.objectives.length
          ? m.objectives.map((o) =>
              el(
                'li',
                { className: o.done ? 'done' : '' },
                el('span', { className: 'tick', role: 'img', ariaLabel: o.done ? 'Done' : 'Open' }),
                el('span', null, o.text),
                o.points ? el('span', { className: 'pts' }, fmtNum(o.points)) : null,
              ),
            )
          : [el('p', { className: 'empty' }, 'This mission has no objectives. Fly freely.')]),
      );
      this.scenario(m);
    });
    const issued = m?.scenario?.directives ?? [];
    if (this.directives.session === st.session)
      for (const d of issued.slice(this.directives.count)) toast(`New directive at ${fmtClock(d.ut)}: ${d.text}`);
    this.directives = { session: st.session, count: issued.length };
    this.team(st.team);
    const list = [...st.vessels].sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind)),
      count = (k: string): number => list.filter((v) => v.kind === k).length;
    this.when('vessels', selected + list.map((v) => `${v.id}${v.name}${v.kind}${v.body}${v.situation}`).join('|'), () => {
      const rocks = count('rock');
      text(
        $('vessel-count'),
        [
          [count('craft'), 'craft'],
          [rocks, rocks > 1 ? 'asteroids' : 'asteroid'],
          [count('debris'), 'debris'],
        ]
          .filter(([n]) => n)
          .map((x) => x.join(' '))
          .join(', '),
      );
      $('vessels').replaceChildren(
        ...(list.length
          ? list.map((v) => {
              const b = el(
                'button',
                { className: v.kind, onclick: () => this.onPick(v.id) },
                el('span', { className: 'name' }, v.name),
                el('span', { className: 'where' }, v.id),
                el(
                  'span',
                  { className: 'where' },
                  `${v.kind === 'rock' ? 'Asteroid, ' : ''}${words(v.body)}, ${words(v.situation).toLowerCase()}`,
                ),
              );
              b.setAttribute('aria-pressed', String(v.id === selected));
              return b;
            })
          : [el('p', { className: 'empty' }, 'Nothing in flight.')]),
      );
    });
    if (this.tab === 'messages') this.seenMessages = messages.length;
    const unread = Math.max(0, messages.length - this.seenMessages);
    const label = st.campaign || this.moments.length ? 'Messages' : 'Agent messages';
    text($('tab-messages'), unread ? `${label} (${unread})` : label);
    $('tab-campaign').hidden = !st.campaign;
    if (!st.campaign && this.tab === 'campaign') this.show('events');
    this.environment(st);
    if (st.campaign && this.tab === 'campaign') {
      this.campaign(st.campaign, st.ut);
      return;
    }
    if (this.tab === 'moments') {
      this.highlights();
      return;
    }
    const items = this.tab === 'events' ? events : messages,
      last = items[items.length - 1];
    this.when('log', `${st.session}|${items.length}|${last ? last.ut + ('msg' in last ? last.msg : last.text) : ''}`, () => {
      const box = $('log');
      const rows =
        this.tab === 'events'
          ? events
              .slice(-250)
              .reverse()
              .map((e) =>
                el(
                  'li',
                  { className: BAD.test(e.type) ? 'bad' : e.critical ? 'crit' : '' },
                  el(
                    'button',
                    { className: 'seek', title: 'Show this moment', onclick: () => this.onSeek(e.ut) },
                    el('time', null, fmtClock(e.ut)),
                    e.msg,
                  ),
                ),
              )
          : messages
              .slice(-150)
              .reverse()
              .map((x) =>
                el(
                  'li',
                  null,
                  el('time', null, fmtClock(x.ut)),
                  el('span', { className: 'from' }, x.from),
                  x.role && x.role !== x.from ? ` (${x.role})` : '',
                  el('div', { className: 'msg' }, x.text),
                ),
              );
      box.replaceChildren(
        ...(rows.length
          ? rows
          : [el('p', { className: 'empty' }, this.tab === 'events' ? 'No events yet.' : 'Agents have not posted anything yet.')]),
      );
      box.scrollTop = 0;
    });
  }

  private scenario(m: StateView['mission']): void {
    const x = m?.scenario;
    $('scenario-box').hidden = !x;
    text($('objectives-title'), x ? 'Milestones' : 'Objectives');
    if (!m || !x) return;
    text($('scenario-title'), m.title);
    text($('scenario-score'), `${fmtNum(m.score, 1)} / ${fmtNum(m.maxScore)}`);
    const fill = el('b', null);
    fill.style.width = `${x.points}%`;
    $('scenario').replaceChildren(
      el('div', { className: 'soft' }, `Level ${x.level}, ${x.world} world, seed ${x.seed}`),
      el('b', { className: 'now' }, amount(x.value, x.unit)),
      el('div', { className: 'goal' }, fill),
      el(
        'div',
        { className: 'marks' },
        el('span', null, `60: ${amount(x.witness, x.unit)}`),
        el('span', null, `100: ${amount(x.bound, x.unit)}`),
      ),
      el('div', { className: 'soft' }, `${words(x.label)}. Between the marks points grow ${x.scale === 'linear' ? 'linearly' : x.scale}.`),
      x.directives.length
        ? el(
            'ol',
            null,
            ...x.directives.map((d) =>
              el(
                'li',
                null,
                el(
                  'button',
                  { className: 'seek', title: 'Show this moment', onclick: () => this.onSeek(d.ut) },
                  el('time', null, `Directive at ${fmtClock(d.ut)}`),
                  d.text,
                ),
              ),
            ),
          )
        : el('div', { className: 'soft' }, 'No directives issued.'),
    );
  }
  private team(t: StateView['team']): void {
    this.when('team', JSON.stringify(t) ?? '', () => {
      $('team-box').hidden = !t;
      if (!t) return;
      text(
        $('team-ready'),
        t.switching ? 'One agent in turn' : `${t.members.filter((m) => m.state === 'ready').length} of ${t.members.length} ready`,
      );
      $('team').replaceChildren(
        ...t.members.map((m) =>
          el(
            'li',
            { className: t.switching ? '' : m.state },
            el('b', null, words(m.role)),
            el('span', { className: 'state' }, t.switching ? '' : READY[m.state]),
            el('span', { className: 'soft' }, `Holds ${m.holds.join(', ') || 'nothing'}`),
            el('span', { className: 'soft' }, `${fmtNum(m.calls)} ${m.calls === 1 ? 'call' : 'calls'}`),
          ),
        ),
      );
    });
  }

  private environment(st: StateView): void {
    const { flare, expected, wind } = st.environment,
      next = expected.filter((f) => f.start > st.ut).sort((a, b) => a.start - b.start)[0],
      top = Math.max(0, ...wind.map((w) => w.speed)),
      low = wind[0]?.speed ?? 0;
    const items: [text: string, cls: string][] = [];
    if (flare) items.push([`Solar flare, ends in ${fmtSpan(flare.until - st.ut)}`, 'off']);
    if (next) items.push([`Flare expected in ${fmtSpan(next.start - st.ut)}`, 'warn']);
    if (top >= 1) items.push([`Launch wind ${fmtNum(top)} m/s aloft, ${fmtNum(low)} surface`, low > 10 || top > 50 ? 'warn' : '']);
    this.when('env', JSON.stringify(items), () => {
      $('env').hidden = !items.length;
      $('env').replaceChildren(...items.map(([t, c]) => el('span', { className: c }, t)));
    });
  }

  private campaign(c: NonNullable<StateView['campaign']>, ut: number): void {
    const list = [...c.contracts].sort((a, b) => (STATES[a.state] ?? 9) - (STATES[b.state] ?? 9) || a.id - b.id);
    const left = (d: number | null): string => (d === null ? '' : `, ${fmtNum(Math.max(0, d - ut) / DAY, 1)} days left`);
    this.when('log', 'campaign' + JSON.stringify([c, list.map((x) => left(x.deadline))]), () => {
      const box = $('log'),
        keep = box.scrollTop,
        stat = (k: string, v: string): HTMLElement => el('div', null, el('dt', null, k), el('dd', null, v));
      box.replaceChildren(
        el(
          'li',
          null,
          el(
            'dl',
            { className: 'purse' },
            stat('Funds', fmtNum(c.funds)),
            stat('Reputation', fmtNum(c.reputation)),
            stat('Science', fmtNum(c.science, 1)),
          ),
          el(
            'div',
            { className: 'soft' },
            c.tech.length ? `Technologies: ${c.tech.map((t) => words(t).toLowerCase()).join(', ')}` : 'No technologies researched yet.',
          ),
        ),
        ...list.map((x) => {
          const open = x.state === 'active' || x.state === 'offered';
          return el(
            'li',
            { className: `contract ${x.state}`, title: x.brief },
            el('div', { className: 'head' }, el('b', null, x.title), el('span', null, fmtNum(x.reward))),
            el('div', { className: 'state' }, `${words(x.state)}${x.state === 'active' ? left(x.deadline) : ''}`),
            x.note ? el('div', null, x.note) : null,
            open ? el('div', { className: 'soft' }, x.brief) : null,
          );
        }),
      );
      box.scrollTop = keep;
    });
  }

  /** Telemetry of one vessel at playback time t. */
  vessel(store: Store, poses: Pose[], id: string | null, t: number): void {
    const pose = poses.find((p) => p.id === id);
    const snap = pose ? store.viewAt(pose.id, t) : null,
      v = snap?.view;
    this.time = t;
    text($('ut'), fmtClock(t));
    text($('shown'), fmtClock(t));
    this.truth(v?.kind === 'craft' ? v : null, snap?.truth, !!snap && t - snap.seen < 1);
    // Truth is reported only now and then, and never for times before this page was opened.
    if (snap) text($('truth-note'), Math.abs(t - snap.seen) > 3 ? `as of ${fmtClock(snap.seen)}` : 'hidden from the crew');
    if (!pose || !v) {
      text($('met'), '–');
      text($('v-name'), 'No vessel selected');
      text($('v-where'), '');
      for (const id of ['telemetry', 'status', 'stages', 'resources'])
        $(id).closest('section')!.style.display = id === 'telemetry' ? '' : 'none';
      $('telemetry').style.display = 'none';
      return;
    }
    for (const id of ['telemetry', 'status', 'stages', 'resources']) $(id).closest('section')!.style.display = '';
    $('telemetry').style.display = '';
    const flown = v.kind === 'craft';
    if (!flown) for (const id of ['status', 'stages', 'resources']) $(id).closest('section')!.style.display = 'none';
    const sys = store.sys!,
      b = sys.bodies[pose.body],
      fresh = Math.abs(t - snap.seen) < 0.02,
      T = v.telemetry,
      use = (k: string, f: () => number | null): number | null => (fresh && k in T ? T[k] : f());
    const up = norm(pose.r),
      alt = len(pose.r) - b.radius,
      wind: V3 = sub(pose.v, cross(spin(b), pose.r)),
      o = !pose.ground && len(pose.v) > 1 ? orbitInfo(b.mu, pose.r, pose.v, t) : null;
    // The newest report knows when launch happened, even for moments replayed from before it was fetched.
    const now = store.viewAt(pose.id, Infinity)!,
      met = now.view.telemetry.met;
    text($('met'), fmtClock(met ? Math.max(0, met + t - now.ut) : 0));
    text($('v-name'), v.name);
    text($('v-where'), pose.ground === v.ground ? `${b.name}, ${words(v.situation).toLowerCase()}` : b.name);
    // Between reports the motion is recorded but tanks and stages are not, so old figures are marked as such.
    const used =
      snap.next &&
      (snap.next.stages.length !== v.stages.length ||
        Object.entries(v.resources).some(([k, r]) => Math.abs((snap.next!.resources[k]?.amount ?? 0) - r.amount) > 0.02 * r.capacity));
    const stale = !!used && t - snap.seen > 3;
    $('stale').textContent = stale ? `as of ${fmtClock(snap.seen)}` : '';
    $('resources').classList.toggle('stale', stale);
    const agl = use('agl', () => alt - (b.surface ? surfaceHeight(b, norm(toFixed(b, pose.r, t))) : 0)),
      vs = use('vertical_speed', () => dot(pose.v, up));
    const ap = pose.ground ? null : use('apoapsis', () => (o && Number.isFinite(o.ap) ? o.ap - b.radius : null)),
      pe = pose.ground ? null : use('periapsis', () => (o ? o.pe - b.radius : null));
    const nose = (): { pitch: number; heading: number } => {
      const d = qrot(pose.q, [0, 0, 1]),
        e = norm([-up[1], up[0], 1e-12]),
        k = Math.atan2(dot(d, e), dot(d, cross(up, e))) / DEG;
      return { pitch: Math.asin(clamp(dot(d, up), -1, 1)) / DEG, heading: (k + 360) % 360 };
    };
    const S = this.tel;
    S.set('Altitude', fmtDist(use('altitude', () => alt)));
    S.set('Above ground', fmtDist(agl));
    S.set('Orbital speed', fmtSpeed(use('orbital_speed', () => len(pose.v))));
    S.set('Surface speed', fmtSpeed(use('surface_speed', () => len(wind))));
    S.set('Vertical speed', fmtSpeed(vs), '', vs !== null && agl !== null && vs < -10 && !pose.ground && agl < -vs * 8 ? 'alert' : '');
    S.set('Dynamic pressure', `${fmtNum(use('q', () => 0.5 * air(b, alt).rho * dot(wind, wind))! / 1000, 1)} kPa`);
    S.set('Apoapsis', o && !Number.isFinite(o.ap) ? 'Escape' : fmtDist(ap), o && Number.isFinite(o.ap) ? fmtEta(o.tAp) : '');
    S.set('Periapsis', fmtDist(pe), o && pe !== null && pe > 0 ? fmtEta(o.tPe) : '');
    S.set(
      'Pitch / heading',
      `${fmtNum(
        use('pitch', () => nose().pitch),
        1,
        '°',
      )} / ${fmtNum(
        use('heading', () => nose().heading),
        0,
        '°',
      )}`,
    );
    S.set('Inclination', fmtNum(pose.ground ? null : use('inclination', () => (o ? o.inc / DEG : null)), 2, '°'));
    S.set('Delta-v left', !flown ? '' : stale ? '–' : fmtSpeed(T.dv));
    S.set('Thrust to weight', !flown ? '' : stale ? '–' : fmtNum(T.twr, 2), stale ? '' : fmtMass(T.mass));
    const Z = this.status,
      n = v.nodes.find((x) => x.ut > t) ?? v.nodes[0];
    Z.set('Throttle', `${fmtNum(pose.th * 100)}%`);
    Z.set(
      'Attitude',
      words(v.attitude) + (v.rcs ? ', RCS on' : ''),
      !stale && T.pointing_error && T.pointing_error > 1 && v.attitude !== 'free' ? `${fmtNum(T.pointing_error)}° off` : '',
    );
    Z.set('Autopilot', v.autopilot ? words(v.autopilot) : 'Off');
    Z.set('Link', v.link.ok ? words(v.link.via) : 'No signal', '', v.link.ok ? 'on' : 'off');
    Z.lines(
      'Crew',
      v.crewState.map((c) => {
        const { note, cls } = health(c);
        return { text: `${c.name}, ${c.role}`, note, cls };
      }),
    );
    Z.lines(
      'Faults',
      v.parts.filter((p) => p.fault).map((p) => ({ text: p.id, note: p.fault!, cls: 'off' })),
    );
    Z.set('Next node', n ? `${fmtSpeed(n.dv)} in ${fmtSpan(n.ut - t)}` : '');
    const tp = v.target ? poses.find((p) => p.id === v.target) : null,
      at = tp ? add(bodyAbs(sys, tp.body, t).r, tp.r) : v.target && sys.bodies[v.target] ? bodyAbs(sys, v.target, t).r : null;
    Z.set(
      'Target',
      v.target ? (sys.bodies[v.target]?.name ?? store.get(v.target)?.name ?? v.target) : '',
      at ? fmtDist(len(sub(at, add(bodyAbs(sys, pose.body, t).r, pose.r)))) : '',
    );
    const side = (k: string, plus: string, minus: string): string | null => {
      const x = T[k];
      return x === null || x === undefined || stale ? null : `${fmtDist(Math.abs(x))} ${x < 0 ? minus : plus}`;
    };
    Z.set(
      'Port',
      [side('port_forward', 'ahead', 'behind'), side('port_right', 'right', 'left'), side('port_up', 'up', 'down')]
        .filter(Boolean)
        .join(', '),
    );
    this.when('stages', v.id + JSON.stringify(v.stages), () => {
      text($('stage-count'), v.stages.length ? `${v.stages.length} left` : '');
      $('stages').replaceChildren(
        ...(v.stages.length
          ? v.stages.map((s, i) => el('li', null, el('span', null, i ? String(i + 1) : 'Next'), el('span', null, partList(s))))
          : [el('p', { className: 'empty' }, 'All stages fired.')]),
      );
    });
    this.resources(v);
  }

  moments: Recording['moments'] = [];
  onMoment: (m: Recording['moments'][number]) => void = () => {};
  /** Highlights of a recorded flight; the one being shown is marked. */
  private highlights(): void {
    const now = this.moments.findLastIndex((m) => m.ut <= this.time + 0.5);
    this.when('log', `moments|${now}`, () =>
      $('log').replaceChildren(
        ...this.moments.map((m, i) =>
          el(
            'li',
            { className: i === now ? 'now' : '' },
            el(
              'button',
              { className: 'seek', title: 'Play from here', onclick: () => this.onMoment(m) },
              el('time', null, fmtClock(m.ut)),
              m.text,
            ),
          ),
        ),
      ),
    );
  }

  /** What a referee may know, next to what the instruments say. */
  private truth(v: VesselView | null, x: TruthView | undefined, fresh: boolean): void {
    $('truth-box').hidden = !v || !x;
    if (!v || !x) return;
    this.when('truth', JSON.stringify([v.resources, v.q, x, fresh]), () => {
      // The angle between two attitudes, from the scalar product of their quaternions.
      const tilt = (2 * Math.acos(Math.min(1, Math.abs(v.q.reduce((n, k, i) => n + k * x.q[i], 0))))) / DEG,
        row = (name: string, says: number, is: number, unit: string, sub = false): HTMLElement =>
          el(
            'tr',
            { className: [Math.abs(says - is) > 0.005 * Math.max(says, is) + 0.05 ? 'off' : '', sub ? 'sub' : ''].join(' ') },
            el('td', null, name),
            el('td', { className: 'num' }, fmtNum(says, 0, unit)),
            el('td', { className: 'num' }, fmtNum(is, 0, unit)),
          );
      $('truth').replaceChildren(
        x.faults.length
          ? el(
              'ul',
              null,
              ...x.faults.map((f) =>
                el(
                  'li',
                  null,
                  el('b', null, `${f.part}: ${words(f.cause).toLowerCase()}`),
                  el(
                    'span',
                    { className: 'soft' },
                    `${f.since === null ? '' : `Since ${fmtClock(f.since)}, `}${f.found ? 'cause known' : f.told ? 'noticed, cause unknown' : 'not noticed'}`,
                  ),
                ),
              ),
            )
          : el('p', { className: 'empty' }, 'No faults.'),
        fresh && tilt > 0.5 ? el('div', { className: 'tilt' }, `Indicated attitude is ${fmtNum(tilt, 1, '°')} off the true one`) : '',
        el(
          'table',
          null,
          el(
            'thead',
            null,
            el(
              'tr',
              null,
              el('th', null, 'Contents'),
              el('th', { className: 'num' }, 'Instrument'),
              el('th', { className: 'num' }, 'True'),
            ),
          ),
          el(
            'tbody',
            null,
            ...Object.entries(x.resources).flatMap(([k, is]) => {
              const unit = RES[k]?.[2] ? ` ${RES[k][2]}` : '';
              return [
                row(RES[k]?.[0] ?? words(k), v.resources[k]?.amount ?? 0, is, unit),
                ...(k === 'methalox' && x.tanks.length > 1 ? x.tanks.map((t) => row(t.part, t.gauge, t.actual, unit, true)) : []),
              ];
            }),
          ),
        ),
      );
    });
  }
  private resources(v: VesselView): void {
    const list = Object.entries(v.resources).filter(([, r]) => r.capacity > 0),
      host = $('resources');
    this.when('resources', v.id + list.map(([k]) => k).join(), () =>
      host.replaceChildren(
        ...(list.length
          ? list.map(([k]) => {
              const b = el('b', null);
              b.style.setProperty('--c', RES[k]?.[1] ?? '#4fc3f7');
              return el('div', { className: 'bar' }, el('span', null, RES[k]?.[0] ?? words(k)), el('i', null, b), el('span', null));
            })
          : [el('p', { className: 'empty' }, 'No tanks or batteries aboard.')]),
      ),
    );
    list.forEach(([k, r], i) => {
      const row = host.children[i];
      (row.querySelector('b') as HTMLElement).style.width = `${Math.min(100, (r.amount / r.capacity) * 100)}%`;
      text(
        row.lastElementChild as HTMLElement,
        `${fmtNum(r.amount)} / ${fmtNum(r.capacity)}${RES[k]?.[2] && r.capacity < 1e4 ? ` ${RES[k][2]}` : ''}`,
      );
    });
  }
}
