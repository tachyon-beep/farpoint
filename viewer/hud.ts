import { type V3, add, clamp, cross, DEG, dot, len, norm, qrot, sub } from '../src/core/vec.ts';
import { air, bodyAbs, spin, surfaceHeight, toFixed } from '../src/core/bodies.ts';
import { orbitInfo } from '../src/core/orbit.ts';
import type { StateView, VesselView } from '../src/server/contract.ts';
import { fmtClock, fmtDist, fmtEta, fmtMass, fmtNum, fmtSpan, fmtSpeed, words } from './format.ts';
import type { Pose, Store } from './store.ts';

export const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
type Child = Node | string | null | undefined | false;
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> | null, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (props) Object.assign(e, props);
  e.append(...kids.filter((k): k is Node | string => !!k || k === ''));
  return e;
}
const text = (e: HTMLElement, s: string): void => { if (e.textContent !== s) e.textContent = s; };

const RES: Record<string, [name: string, color: string, unit: string]> = {
  methalox: ['Methalox', '#e8a55c', 'kg'], solid: ['Solid fuel', '#c98f6b', 'kg'], lh2: ['Hydrogen', '#7fc4e8', 'kg'], mono: ['Monoprop', '#d9d36a', 'kg'],
  xenon: ['Xenon', '#8f9df0', 'kg'], ec: ['Charge', '#7fd88f', ''], ablator: ['Ablator', '#b0896f', 'kg'], ore: ['Ore', '#a99d8f', 'kg'],
};
const BAD = /lost|destroyed|failed|power_out|missed/;

export function toast(message: string, error = false): void {
  const box = $('toasts'), t = el('div', { className: error ? 'toast err' : 'toast', textContent: message, title: 'Dismiss', onclick: () => t.remove() });
  while (box.childElementCount > 2) box.firstElementChild!.remove();
  box.append(t);
  setTimeout(() => t.remove(), error ? 9000 : 6000);
}

/** `x#1, x#2` becomes `x ×2`. */
function partList(ids: string[]): string {
  const n = new Map<string, number>();
  for (const id of ids) { const k = id.replace(/#\d+$/, ''); n.set(k, (n.get(k) ?? 0) + 1); }
  return [...n].map(([k, c]) => (c > 1 ? `${k} ×${c}` : k)).join(', ');
}

/** Fixed rows of label and value whose text changes in place. */
class Rows {
  private readonly cells = new Map<string, { rows: HTMLElement[]; dd: HTMLElement }>();
  private readonly host: HTMLElement; private readonly wrap: boolean;
  constructor(host: HTMLElement, wrap: boolean) { this.host = host; this.wrap = wrap; }
  /** An empty value hides the row. */
  set(label: string, value: string, note = '', cls = ''): void {
    let c = this.cells.get(label);
    if (!c && !value) return;
    if (!c) {
      const dt = el('dt', null, label), dd = el('dd', null), rows = this.wrap ? [el('div', null, dt, dd)] : [dt, dd];
      this.host.append(...rows);
      this.cells.set(label, c = { rows, dd });
    }
    const key = `${value}|${note}|${cls}`;
    if (c.dd.dataset.k === key) return;
    c.dd.dataset.k = key; c.dd.className = cls;
    for (const r of c.rows) r.hidden = !value;
    c.dd.replaceChildren(value, ...(note ? [el('small', null, note)] : []));
  }
}

export class Hud {
  onPick: (id: string) => void = () => {};
  onSeek: (ut: number) => void = () => {};
  private readonly tel = new Rows($('telemetry'), true);
  private readonly status = new Rows($('status'), false);
  private tab: 'events' | 'messages' = 'events';
  private keys = new Map<string, string>();
  private seenMessages = 0;

  constructor() {
    for (const t of ['events', 'messages'] as const) $('tab-' + t).onclick = () => {
      this.tab = t; this.keys.delete('log');
      $('tab-events').setAttribute('aria-pressed', String(t === 'events')); $('tab-messages').setAttribute('aria-pressed', String(t === 'messages'));
    };
  }
  /** Runs `f` only when `key` differs from the last call for this slot. */
  private when(slot: string, key: string, f: () => void): void { if (this.keys.get(slot) !== key) { this.keys.set(slot, key); f(); } }

  lists(store: Store, st: StateView, selected: string | null): void {
    const m = st.mission, { events, messages } = store;
    this.when('mission', JSON.stringify(m), () => {
      $('mission').replaceChildren(...(m ? [el('b', null, m.title), `  ${words(m.assist)} assist${m.finished ? ', finished' : ''}`] : ['No mission']));
      $('score').textContent = m ? `${fmtNum(m.score)} / ${fmtNum(m.maxScore)}` : '';
      $('objectives').replaceChildren(...(m?.objectives.length ? m.objectives.map((o) => el('li', { className: o.done ? 'done' : '' }, el('span', { className: 'tick', role: 'img', ariaLabel: o.done ? 'Done' : 'Open' }), el('span', null, o.text), el('span', { className: 'pts' }, fmtNum(o.points)))) : [el('p', { className: 'empty' }, 'This mission has no objectives. Fly freely.')]));
    });
    const list = [...st.vessels].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'craft' ? -1 : 1)), craft = list.filter((v) => v.kind === 'craft').length;
    this.when('vessels', selected + list.map((v) => `${v.id}${v.name}${v.kind}${v.body}${v.situation}`).join('|'), () => {
      text($('vessel-count'), list.length ? `${craft} craft${list.length > craft ? `, ${list.length - craft} debris` : ''}` : '');
      $('vessels').replaceChildren(...(list.length ? list.map((v) => {
        const b = el('button', { className: v.kind, onclick: () => this.onPick(v.id) }, el('span', { className: 'name' }, v.name), el('span', { className: 'where' }, v.id), el('span', { className: 'where' }, `${words(v.body)}, ${words(v.situation).toLowerCase()}`));
        b.setAttribute('aria-pressed', String(v.id === selected)); return b;
      }) : [el('p', { className: 'empty' }, 'Nothing in flight.')]));
    });
    if (this.tab === 'messages') this.seenMessages = messages.length;
    const unread = Math.max(0, messages.length - this.seenMessages);
    text($('tab-messages'), unread ? `Agent messages (${unread})` : 'Agent messages');
    const items = this.tab === 'events' ? events : messages, last = items[items.length - 1];
    this.when('log', `${st.session}|${items.length}|${last ? last.ut + ('msg' in last ? last.msg : last.text) : ''}`, () => {
      const box = $('log');
      const rows = this.tab === 'events'
        ? events.slice(-250).reverse().map((e) => el('li', { className: BAD.test(e.type) ? 'bad' : e.critical ? 'crit' : '' }, el('button', { className: 'seek', title: 'Show this moment', onclick: () => this.onSeek(e.ut) }, el('time', null, fmtClock(e.ut)), e.msg)))
        : messages.slice(-150).reverse().map((x) => el('li', null, el('time', null, fmtClock(x.ut)), el('span', { className: 'from' }, x.from), x.role && x.role !== x.from ? ` (${x.role})` : '', el('div', { className: 'msg' }, x.text)));
      box.replaceChildren(...(rows.length ? rows : [el('p', { className: 'empty' }, this.tab === 'events' ? 'No events yet.' : 'Agents have not posted anything yet.')]));
      box.scrollTop = 0;
    });
  }

  /** Telemetry of one vessel at playback time t. */
  vessel(store: Store, poses: Pose[], id: string | null, t: number): void {
    const pose = poses.find((p) => p.id === id);
    const snap = pose ? store.viewAt(pose.id, t) : null, v = snap?.view;
    text($('ut'), fmtClock(t)); text($('shown'), fmtClock(t));
    if (!pose || !v) {
      text($('met'), '–'); text($('v-name'), 'No vessel selected'); text($('v-where'), '');
      for (const id of ['telemetry', 'status', 'stages', 'resources']) $(id).closest('section')!.style.display = id === 'telemetry' ? '' : 'none';
      $('telemetry').style.display = 'none'; return;
    }
    for (const id of ['telemetry', 'status', 'stages', 'resources']) $(id).closest('section')!.style.display = '';
    $('telemetry').style.display = '';
    const sys = store.sys!, b = sys.bodies[pose.body], fresh = Math.abs(t - snap.seen) < 0.02, T = v.telemetry, use = (k: string, f: () => number | null): number | null => (fresh && k in T ? T[k] : f());
    const up = norm(pose.r), alt = len(pose.r) - b.radius, wind: V3 = sub(pose.v, cross(spin(b), pose.r)), o = !pose.ground && len(pose.v) > 1 ? orbitInfo(b.mu, pose.r, pose.v, t) : null;
    // The newest report knows when launch happened, even for moments replayed from before it was fetched.
    const now = store.viewAt(pose.id, Infinity)!, met = now.view.telemetry.met;
    text($('met'), fmtClock(met ? Math.max(0, met + t - now.ut) : 0));
    text($('v-name'), v.name); text($('v-where'), pose.ground === v.ground ? `${b.name}, ${words(v.situation).toLowerCase()}` : b.name);
    // Between reports the motion is recorded but tanks and stages are not, so old figures are marked as such.
    const used = snap.next && (snap.next.stages.length !== v.stages.length || Object.entries(v.resources).some(([k, r]) => Math.abs((snap.next!.resources[k]?.amount ?? 0) - r.amount) > 0.02 * r.capacity));
    const stale = !!used && t - snap.seen > 3;
    $('stale').textContent = stale ? `as of ${fmtClock(snap.seen)}` : ''; $('resources').classList.toggle('stale', stale);
    const agl = use('agl', () => alt - (b.surface ? surfaceHeight(b, norm(toFixed(b, pose.r, t))) : 0)), vs = use('vertical_speed', () => dot(pose.v, up));
    const ap = pose.ground ? null : use('apoapsis', () => (o && Number.isFinite(o.ap) ? o.ap - b.radius : null)), pe = pose.ground ? null : use('periapsis', () => (o ? o.pe - b.radius : null));
    const nose = (): { pitch: number; heading: number } => {
      const d = qrot(pose.q, [0, 0, 1]), e = norm([-up[1], up[0], 1e-12]), k = Math.atan2(dot(d, e), dot(d, cross(up, e))) / DEG;
      return { pitch: Math.asin(clamp(dot(d, up), -1, 1)) / DEG, heading: (k + 360) % 360 };
    };
    const S = this.tel;
    S.set('Altitude', fmtDist(use('altitude', () => alt))); S.set('Above ground', fmtDist(agl));
    S.set('Orbital speed', fmtSpeed(use('orbital_speed', () => len(pose.v)))); S.set('Surface speed', fmtSpeed(use('surface_speed', () => len(wind))));
    S.set('Vertical speed', fmtSpeed(vs), '', vs !== null && agl !== null && vs < -10 && !pose.ground && agl < -vs * 8 ? 'alert' : ''); S.set('Dynamic pressure', `${fmtNum(use('q', () => 0.5 * air(b, alt).rho * dot(wind, wind))! / 1000, 1)} kPa`);
    S.set('Apoapsis', o && !Number.isFinite(o.ap) ? 'Escape' : fmtDist(ap), o && Number.isFinite(o.ap) ? fmtEta(o.tAp) : ''); S.set('Periapsis', fmtDist(pe), o && pe !== null && pe > 0 ? fmtEta(o.tPe) : '');
    S.set('Pitch / heading', `${fmtNum(use('pitch', () => nose().pitch), 1, '°')} / ${fmtNum(use('heading', () => nose().heading), 0, '°')}`); S.set('Inclination', fmtNum(pose.ground ? null : use('inclination', () => (o ? o.inc / DEG : null)), 2, '°'));
    S.set('Delta-v left', stale ? '–' : fmtSpeed(T.dv)); S.set('Thrust to weight', stale ? '–' : fmtNum(T.twr, 2), stale ? '' : fmtMass(T.mass));
    const Z = this.status, n = v.nodes.find((x) => x.ut > t) ?? v.nodes[0];
    Z.set('Throttle', `${fmtNum(pose.th * 100)}%`);
    Z.set('Attitude', words(v.attitude) + (v.rcs ? ', RCS on' : ''), !stale && T.pointing_error && T.pointing_error > 1 && v.attitude !== 'free' ? `${fmtNum(T.pointing_error)}° off` : '');
    Z.set('Autopilot', v.autopilot ? words(v.autopilot) : 'Off');
    Z.set('Link', v.link.ok ? words(v.link.via) : 'No signal', '', v.link.ok ? 'on' : 'off');
    Z.set('Crew', v.crew.length ? v.crew.join(', ') : '');
    Z.set('Next node', n ? `${fmtSpeed(n.dv)} in ${fmtSpan(n.ut - t)}` : '');
    const tp = v.target ? poses.find((p) => p.id === v.target) : null, at = tp ? add(bodyAbs(sys, tp.body, t).r, tp.r) : v.target && sys.bodies[v.target] ? bodyAbs(sys, v.target, t).r : null;
    Z.set('Target', v.target ? sys.bodies[v.target]?.name ?? store.get(v.target)?.name ?? v.target : '', at ? fmtDist(len(sub(at, add(bodyAbs(sys, pose.body, t).r, pose.r)))) : '');
    const side = (k: string, plus: string, minus: string): string | null => { const x = T[k]; return x === null || x === undefined || stale ? null : `${fmtDist(Math.abs(x))} ${x < 0 ? minus : plus}`; };
    Z.set('Port', [side('port_forward', 'ahead', 'behind'), side('port_right', 'right', 'left'), side('port_up', 'up', 'down')].filter(Boolean).join(', '));
    this.when('stages', v.id + JSON.stringify(v.stages), () => {
      text($('stage-count'), v.stages.length ? `${v.stages.length} left` : '');
      $('stages').replaceChildren(...(v.stages.length ? v.stages.map((s, i) => el('li', null, el('span', null, i ? String(i + 1) : 'Next'), el('span', null, partList(s)))) : [el('p', { className: 'empty' }, 'All stages fired.')]));
    });
    this.resources(v);
  }

  private resources(v: VesselView): void {
    const list = Object.entries(v.resources).filter(([, r]) => r.capacity > 0), host = $('resources');
    this.when('resources', v.id + list.map(([k]) => k).join(), () => host.replaceChildren(...(list.length ? list.map(([k]) => {
      const b = el('b', null); b.style.setProperty('--c', RES[k]?.[1] ?? '#4fc3f7');
      return el('div', { className: 'bar' }, el('span', null, RES[k]?.[0] ?? words(k)), el('i', null, b), el('span', null));
    }) : [el('p', { className: 'empty' }, 'No tanks or batteries aboard.')])));
    list.forEach(([k, r], i) => {
      const row = host.children[i];
      (row.querySelector('b') as HTMLElement).style.width = `${Math.min(100, (r.amount / r.capacity) * 100)}%`;
      text(row.lastElementChild as HTMLElement, `${fmtNum(r.amount)} / ${fmtNum(r.capacity)}${RES[k]?.[2] && r.capacity < 1e4 ? ` ${RES[k][2]}` : ''}`);
    });
  }
}
