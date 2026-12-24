import * as THREE from 'three';
import { ahead, callTool, recorded, token } from './api.ts';
import { FlightView, makeStars } from './flight.ts';
import { fmtMass, fmtNum, fmtSpeed, words } from './format.ts';
import { $, el, Hud, toast } from './hud.ts';
import { Instruments } from './instruments.ts';
import { MapView } from './map.ts';
import { type Focus, Overlay } from './overlay.ts';
import { ATTITUDES, Pilot, WARPS } from './pilot.ts';
import { pumpBakes } from './planet.ts';
import { Playback, Store } from './store.ts';

/** Null without WebGL: the panels and controls work all the same, only the picture is missing. */
function makeRenderer(): THREE.WebGLRenderer | null {
  try {
    return new THREE.WebGLRenderer({
      canvas: $<HTMLCanvasElement>('scene'),
      antialias: true,
      logarithmicDepthBuffer: true,
      powerPreference: 'high-performance',
    });
  } catch {
    return null;
  }
}
const store = new Store(),
  play = new Playback(store),
  pilot = new Pilot(store),
  hud = new Hud(),
  instruments = new Instruments();
/** A referee sees everything and may not act. Until the first answer, a token in the address is taken for a referee's. */
const watching = (): boolean => !!recorded || (store.state ? !!store.state.referee : !!token);
const stage = $('stage'),
  renderer = makeRenderer();
renderer?.setClearColor(0x05070a);
const overlay = new Overlay($<HTMLCanvasElement>('overlay')),
  flight = new FlightView(makeStars()),
  map = new MapView(makeStars());

let view: 'flight' | 'map' = 'flight',
  selected: string | null = null,
  w = 1,
  h = 1;

// ---- Selection and views --------------------------------------------------------------

const poseOf = (id: string | null) => store.posesAt(play.t).find((p) => p.id === id);
function select(id: string | null): void {
  selected = id;
  pilot.vessel = !watching() && store.get(id)?.kind === 'craft' ? id : null;
  if (id) map.look({ kind: 'vessel', id }, poseOf(id));
}
function setView(v: 'flight' | 'map'): void {
  view = v;
  $('view-flight').setAttribute('aria-pressed', String(v === 'flight'));
  $('view-map').setAttribute('aria-pressed', String(v === 'map'));
  $('hint').textContent =
    v === 'map' ? 'Click a body or vessel to focus it. Drag to turn, scroll to zoom.' : 'Drag to look around, scroll to zoom.';
}
function focusOn(f: Focus): void {
  if (f.kind === 'vessel') select(f.id);
  else {
    map.look(f);
    setView('map');
  }
}
$('view-flight').onclick = () => setView('flight');
$('view-map').onclick = () => setView('map');
hud.onPick = (id) => select(id);
hud.onSeek = (ut) => play.seek(ut);

store.onSession = () => {
  map.reset(store.sys!);
  flight.reset(store.sys!);
  play.goLive();
  play.jumpToEnd();
  pilot.running = false;
  select(store.state!.vessels.find((v) => v.kind === 'craft')?.id ?? null);
};
pilot.onAct = () => {
  if (!play.live) play.goLive();
};

/** Keeps a valid vessel selected as vessels dock, break up or are recovered. */
function checkSelection(): void {
  const st = store.state;
  if (!st || (selected && st.vessels.some((v) => v.id === selected))) return;
  if (selected && !play.caughtUp && poseOf(selected)) return;
  const next = st.vessels.find((v) => v.kind === 'craft')?.id ?? null;
  if (next !== selected) select(next);
}

// ---- Pointer ---------------------------------------------------------------------------

const cam = () => (view === 'map' ? map.cam : flight.cam);
const local = (e: PointerEvent | WheelEvent): [number, number] => {
  const r = stage.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
};
const canvas = $<HTMLCanvasElement>('scene');
let down: { x: number; y: number; moved: number } | null = null;
canvas.onpointerdown = (e) => {
  down = { x: e.clientX, y: e.clientY, moved: 0 };
  canvas.setPointerCapture(e.pointerId);
};
canvas.onpointermove = (e) => {
  if (down) {
    const dx = e.clientX - down.x,
      dy = e.clientY - down.y;
    down.moved += Math.abs(dx) + Math.abs(dy);
    down.x = e.clientX;
    down.y = e.clientY;
    if (down.moved > 4) cam().drag(dx, dy);
    return;
  }
  overlay.hover = overlay.pickAt(...local(e));
  stage.classList.toggle('pick', !!overlay.hover);
};
canvas.onpointerup = (e) => {
  if (down && down.moved <= 4) {
    const f = overlay.pickAt(...local(e));
    if (f) focusOn(f);
  }
  down = null;
};
canvas.onpointercancel = () => {
  down = null;
};
canvas.onpointerleave = () => {
  overlay.hover = null;
};
stage.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    cam().zoom(e.deltaY * (e.deltaMode === 1 ? 30 : 1));
  },
  { passive: false },
);

// ---- Timeline --------------------------------------------------------------------------

const scrub = $<HTMLInputElement>('scrub'),
  speed = $<HTMLSelectElement>('speed');
let scrubbing = false;
scrub.oninput = () => {
  scrubbing = true;
  const a = store.weightStart;
  play.seek(store.fromWeight(a + (+scrub.value / 10000) * (store.weightEnd - a)));
};
scrub.onchange = () => {
  scrubbing = false;
};
speed.onchange = () => {
  play.speed = +speed.value;
  if (play.live && play.speed) toast('Replay speed applies when you rewind. The live view follows the server.');
};
const togglePlay = (): void => {
  if (play.playing) {
    play.playing = false;
    play.live = false;
  } else if (play.t >= store.end) {
    if (recorded) playFromStart();
    else play.goLive();
  } else play.playing = true;
};
function playFromStart(): void {
  play.seek(store.start);
  play.playing = true;
}
$('play').onclick = togglePlay;
$('live').onclick = () => {
  play.goLive();
  play.jumpToEnd();
};

let tickKey = '';
function drawTicks(): void {
  const c = $<HTMLCanvasElement>('ticks'),
    W = c.clientWidth,
    H = c.clientHeight,
    ev = store.events,
    key = `${W}|${ev.length}|${store.weightEnd}|${store.base}|${store.state!.session}`;
  if (key === tickKey) return;
  tickKey = key;
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!,
    a = store.weightStart,
    span = store.weightEnd - a;
  if (span <= 0) return;
  for (const e of ev)
    if (e.ut >= store.start && (e.critical || e.type === 'staging' || e.type === 'liftoff')) {
      g.fillStyle = /lost|destroyed|failed/.test(e.type) ? '#ff7b6e' : e.critical ? '#ffb454' : '#5f7890';
      // The slider's thumb is about 16 px wide, so its centre travels a shorter distance.
      g.fillRect(8 + ((store.toWeight(e.ut) - a) / span) * (W - 16) - 1, 1, 2, 5);
    }
}

// ---- Flight controls --------------------------------------------------------------------

const thr = $<HTMLInputElement>('throttle'),
  att = $<HTMLSelectElement>('attitude'),
  pitch = $<HTMLInputElement>('pitch'),
  heading = $<HTMLInputElement>('heading'),
  rcs = $<HTMLInputElement>('rcs');
att.append(...ATTITUDES.map((a) => el('option', { value: a }, a === 'pitch_heading' ? 'Pitch / heading' : words(a))));
thr.oninput = () => pilot.set({ throttle: +thr.value / 100 });
att.onchange = () => {
  if (att.value === 'pitch_heading') pilot.nudge(0, 0);
  else pilot.set({ attitude: att.value });
};
const steer = (): void => {
  if (pitch.value !== '' && heading.value !== '') pilot.set({ pitch: Math.max(-90, Math.min(90, +pitch.value)), heading: +heading.value });
};
pitch.onchange = heading.onchange = steer;
rcs.onchange = () => pilot.set({ rcs: rcs.checked });
$('fire').onclick = () => pilot.stage();
$('run').onclick = () => pilot.toggleRun();
$('advance').onclick = () => void pilot.advance($<HTMLInputElement>('adv').valueAsNumber);
$('adv').onkeydown = (e) => {
  if (e.key === 'Enter') $('advance').click();
};
$('warps').append(
  ...WARPS.map((x, i) =>
    el(
      'button',
      {
        onclick: () => {
          pilot.warp = i;
        },
        title: `${fmtNum(x)} times real time`,
      },
      `${x >= 1000 ? `${x / 1000}k` : x}x`,
    ),
  ),
);

/** Mirrors the vessel's state into the control strip without disturbing a field in use. */
function syncControls(): void {
  const v = store.get(selected),
    on = !!v && v.kind === 'craft',
    active = document.activeElement;
  for (const e of $('controls').querySelectorAll<HTMLInputElement>('input, select, button')) e.disabled = !on;
  const k = Math.round(pilot.throttle * 100);
  if (active !== thr || !thr.matches(':active')) thr.value = String(k);
  $('throttle-val').textContent = `${k}%`;
  if (v) {
    // Modes set by agents that this menu does not offer still show their name.
    if (![...att.options].some((o) => o.value === v.attitude)) att.append(el('option', { value: v.attitude }, words(v.attitude)));
    if (active !== att) att.value = v.attitude;
    if (active !== pitch) pitch.value = String(Math.round(pilot.pitch));
    if (active !== heading) heading.value = String(Math.round(pilot.heading) % 360);
    rcs.checked = v.rcs;
    ($('fire') as HTMLButtonElement).disabled = !on || !v.stages.length;
  }
  const run = $('run');
  run.textContent = pilot.running ? 'Stop time' : 'Run time';
  run.setAttribute('aria-pressed', String(pilot.running));
  [...$('warps').children].forEach((b, i) => b.setAttribute('aria-pressed', String(i === pilot.warp)));
  $('play').textContent = play.playing ? 'Pause' : 'Play';
  $('live').setAttribute('aria-pressed', String(play.live));
  if (!scrubbing) {
    const a = store.weightStart,
      s = store.weightEnd - a;
    scrub.value = String(s > 0 ? ((store.toWeight(play.t) - a) / s) * 10000 : 10000);
  }
  const empty = !!store.state && !selected && view === 'flight' && play.live;
  $('notice').hidden = !!renderer && !empty;
  $('notice-launch').hidden = !empty;
  $('notice-text').textContent = renderer
    ? 'The launch pad is empty.'
    : 'No picture: this browser cannot create a WebGL 2 context. Turn on hardware acceleration and reload. The panels and controls still work.';
}

/** Set once a recorded flight is loaded; the panels then follow playback. */
let film = false;
/** Shows whether the server answers, and as what it takes this viewer. */
function syncAccess(waited: boolean): void {
  document.body.classList.toggle('watching', watching() || !!store.refused);
  $('referee').hidden = recorded ? !film : !store.state?.referee;
  if (film) store.showAt(play.t);
  $('refused').hidden = !store.refused;
  $('refused-text').textContent = store.refused ?? '';
  $('net').hidden = !!recorded || store.online || !!store.refused || !waited;
}

let focusKey = '';
function syncFocus(): void {
  const s = $<HTMLSelectElement>('focus'),
    sys = store.sys!,
    list = store.state!.vessels.filter((v) => v.kind !== 'debris'),
    key = store.state!.session + list.map((v) => v.id + v.name).join();
  if (key !== focusKey) {
    focusKey = key;
    const group = (label: string, o: HTMLOptionElement[]): HTMLOptGroupElement => {
      const g = el('optgroup', { label });
      g.append(...o);
      return g;
    };
    s.replaceChildren(
      el('option', { value: '', hidden: true }, 'Launch pad'),
      ...(list.length
        ? [
            group(
              'Vessels',
              list.map((v) => el('option', { value: 'vessel:' + v.id }, v.name)),
            ),
          ]
        : []),
      group(
        'Bodies',
        sys.order.map((id) => el('option', { value: 'body:' + id }, (sys.bodies[id].kind === 'moon' ? '  ' : '') + sys.bodies[id].name)),
      ),
    );
  }
  const f = view === 'map' ? map.focus : selected ? { kind: 'vessel', id: selected } : null;
  if (document.activeElement !== s) s.value = f ? `${f.kind}:${f.id}` : '';
}
$('focus').onchange = (e) => {
  const s = e.target as HTMLSelectElement,
    [kind, id] = s.value.split(':');
  focusOn({ kind: kind as Focus['kind'], id });
  s.blur();
};

// ---- Dialogs ---------------------------------------------------------------------------

for (const d of document.querySelectorAll('dialog')) {
  // Closing returns focus to the opening button, where Space would reopen the dialog instead of staging.
  d.addEventListener('close', () => (document.activeElement as HTMLElement | null)?.blur());
  d.addEventListener('click', (e) => {
    if (e.target === d || (e.target as HTMLElement).hasAttribute('data-close')) d.close();
  });
}
const dialog = (id: string): HTMLDialogElement => $<HTMLDialogElement>(id);
$('open-keys').onclick = () => dialog('keys').showModal();

interface DesignRow {
  name: string;
  description?: string;
  mass?: number;
  cost?: number;
  dv?: number;
}
async function openDesigns(): Promise<void> {
  const body = $('designs-body');
  body.replaceChildren(el('p', { className: 'empty' }, 'Loading designs.'));
  dialog('designs').showModal();
  const r = await callTool('list_designs'),
    list = (r.data as { designs?: DesignRow[] } | undefined)?.designs;
  if (!r.ok || !list) {
    body.replaceChildren(el('p', { className: 'empty' }, r.text));
    return;
  }
  const th = (t: string, num = false): HTMLElement => el('th', { className: num ? 'num' : '' }, t),
    td = (t: string): HTMLElement => el('td', { className: 'num' }, t);
  body.replaceChildren(
    el(
      'table',
      null,
      el('thead', null, el('tr', null, th('Design'), th('Mass', true), th('Cost', true), th('Delta-v', true), th(''))),
      el(
        'tbody',
        null,
        ...list.map((d) => {
          const go = el('button', { className: 'primary' }, 'Launch');
          go.onclick = async () => {
            go.disabled = true;
            const x = await pilot.act('launch', { design: d.name });
            go.disabled = false;
            if (!x.ok) return;
            dialog('designs').close();
            const id = (x.data as { vessel?: string } | undefined)?.vessel ?? store.state?.vessels.at(-1)?.id;
            if (id) select(id);
            setView('flight');
          };
          return el(
            'tr',
            null,
            el('td', null, el('b', null, d.name), el('div', { className: 'desc' }, d.description ?? '')),
            td(fmtMass(d.mass)),
            td(fmtNum(d.cost)),
            td(fmtSpeed(d.dv)),
            el('td', null, go),
          );
        }),
      ),
    ),
  );
}
$('open-designs').onclick = $('notice-launch').onclick = () => void openDesigns();

interface MissionRow {
  id: string;
  title: string;
  tier: number;
}
interface FamilyRow {
  id: string;
  title: string;
  tests: string;
}
async function openMissions(): Promise<void> {
  const now = store.state?.realism ?? '';
  if (['realistic', 'expert'].includes(now)) $<HTMLSelectElement>('realism').value = now;
  const body = $('missions-body');
  body.replaceChildren(el('p', { className: 'empty' }, 'Loading missions.'));
  dialog('missions').showModal();
  const r = await callTool('list_missions'),
    data = r.data as { missions: MissionRow[]; generated: FamilyRow[] } | undefined;
  if (!r.ok || !data) {
    body.replaceChildren(el('p', { className: 'empty' }, r.text));
    return;
  }
  const problem = el('p', { className: 'problem', role: 'alert', hidden: true }),
    level = el('select', null, ...[1, 2, 3, 4, 5].map((n) => el('option', { value: String(n) }, String(n))));
  const starter = (mission: string, more: () => Record<string, unknown>): HTMLElement => {
    const go = el('button', { className: 'primary' }, 'Start'),
      cell = el('td', { className: 'num' }, go);
    go.onclick = async () => {
      const all = body.querySelectorAll('button');
      for (const b of all) b.disabled = true;
      go.textContent = 'Preparing';
      problem.hidden = true;
      pilot.running = false;
      const x = await pilot.act(
        'start_mission',
        {
          mission,
          assist: $<HTMLSelectElement>('assist').value,
          realism: $<HTMLSelectElement>('realism').value,
          world: $<HTMLSelectElement>('world').value,
          seed: Math.round($<HTMLInputElement>('seed').valueAsNumber) || 1,
          ...more(),
        },
        (why) => {
          problem.textContent = why;
          problem.hidden = false;
          body.scrollTop = 0;
        },
      );
      go.textContent = 'Start';
      for (const b of all) b.disabled = false;
      if (x.ok) dialog('missions').close();
    };
    return cell;
  };
  const table = (head: HTMLElement[], rows: HTMLElement[]): HTMLElement =>
    el('table', null, el('thead', null, el('tr', null, ...head, el('th', null))), el('tbody', null, ...rows));
  body.replaceChildren(
    problem,
    el('p', { className: 'empty' }, 'Starting a mission discards the current one for everyone connected.'),
    el('h2', { className: 'part' }, 'Generated scenarios', el('label', null, 'Level ', level)),
    el(
      'p',
      { className: 'empty' },
      'Each seed gives another instance. The server first flies a reference solution, which can take a while.',
    ),
    table(
      [el('th', null, 'Family'), el('th', null, 'Tests')],
      data.generated.map((f) =>
        el(
          'tr',
          null,
          el('td', null, el('b', null, f.title), el('div', { className: 'desc' }, f.id)),
          el('td', { className: 'desc' }, f.tests),
          starter(f.id, () => ({ level: Number(level.value) })),
        ),
      ),
    ),
    el('h2', { className: 'part' }, 'Fixed missions'),
    table(
      [el('th', null, 'Mission'), el('th', { className: 'num' }, 'Tier')],
      data.missions.map((m) =>
        el(
          'tr',
          null,
          el('td', null, el('b', null, m.title), el('div', { className: 'desc' }, m.id)),
          el('td', { className: 'num' }, String(m.tier)),
          starter(m.id, () => ({})),
        ),
      ),
    ),
  );
}
$('open-missions').onclick = () => void openMissions();

// ---- Keyboard ----------------------------------------------------------------------------

const held = new Set<string>();
const cycle = <T>(l: T[], i: number, d: number): T => l[(i + d + l.length) % l.length];
addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  if (document.querySelector('dialog[open]') || t.matches('select, input:not([type=range], [type=checkbox])') || e.altKey || e.metaKey)
    return;
  if (watching() && [' ', ...'zxwsadrt,<.>'].includes(e.key.toLowerCase())) return;
  if (e.key === 'Shift' || e.key === 'Control' || e.key === '=' || e.key === '+' || e.key === '-') {
    held.add(e.key);
    return;
  }
  // Leave Space and the arrows to a control reached by keyboard, and browser shortcuts alone.
  if (e.code === 'Space' && t.matches('button:focus-visible, input:focus-visible')) return;
  if (e.ctrlKey && !'wasdzx'.includes(e.key.toLowerCase())) return;
  const k = e.code === 'Space' ? ' ' : e.key.toLowerCase(),
    once = !e.repeat;
  switch (k) {
    case 'z':
      pilot.set({ throttle: 1 });
      break;
    case 'x':
      pilot.set({ throttle: 0 });
      break;
    case 'w':
      pilot.nudge(-5, 0);
      break;
    case 's':
      pilot.nudge(5, 0);
      break;
    case 'a':
      pilot.nudge(0, -5);
      break;
    case 'd':
      pilot.nudge(0, 5);
      break;
    case ' ':
      if (once) pilot.stage();
      break;
    case 'r':
      if (once) pilot.set({ rcs: !store.get(selected)?.rcs });
      break;
    case 't':
      if (once) pilot.toggleRun();
      break;
    case ',':
    case '<':
      pilot.shiftWarp(-1);
      break;
    case '.':
    case '>':
      pilot.shiftWarp(1);
      break;
    case 'm':
      if (once) setView(view === 'map' ? 'flight' : 'map');
      break;
    case 'p':
      if (once) togglePlay();
      break;
    case 'l':
      $('live').click();
      break;
    case 'f':
      if (selected) map.look({ kind: 'vessel', id: selected }, poseOf(selected));
      break;
    case 'v': {
      const l = store.state?.vessels.filter((v) => v.kind !== 'debris') ?? [];
      if (l.length)
        select(
          cycle(
            l,
            l.findIndex((v) => v.id === selected),
            e.shiftKey ? -1 : 1,
          ).id,
        );
      break;
    }
    case 'b': {
      const o = store.sys?.order ?? [];
      if (o.length) focusOn({ kind: 'body', id: cycle(o, map.focus?.kind === 'body' ? o.indexOf(map.focus.id) : -1, e.shiftKey ? -1 : 1) });
      break;
    }
    default:
      return;
  }
  e.preventDefault();
});
addEventListener('keyup', (e) => {
  held.delete(e.key);
  if (e.key === '_') held.delete('-');
});
addEventListener('blur', () => held.clear());
document.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button, input[type=range], input[type=checkbox]') as HTMLElement | null;
  if (b && !b.matches(':focus-visible')) b.blur();
});

// Hand the keyboard back to flying once a footer field has its value.
document.querySelector('footer')!.addEventListener('change', (e) => {
  const t = e.target as HTMLElement;
  if (t.matches('select')) t.blur();
});
document.querySelector('footer')!.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  if (e.key === 'Enter' && t.matches('input[type=number]')) t.blur();
});

let ramp: number | null = null;
/** Held keys move the throttle smoothly; changes are sent as they grow. */
function holdThrottle(dt: number): void {
  const d = +(held.has('Shift') || held.has('=') || held.has('+')) - +(held.has('Control') || held.has('-'));
  if (!d || !pilot.vessel) {
    ramp = null;
    return;
  }
  ramp = Math.max(0, Math.min(1, (ramp ?? pilot.throttle) + d * dt * 0.7));
  if (Math.abs(ramp - pilot.throttle) >= 0.02 || ((ramp === 0 || ramp === 1) && ramp !== pilot.throttle))
    pilot.set({ throttle: Math.round(ramp * 100) / 100 });
}

// ---- Loop ----------------------------------------------------------------------------------

/** Fraction of full resolution the scene is drawn at; lowered on slow graphics so the controls stay responsive. */
let quality = 1,
  slowFor = 0,
  fastFor = 0;
function resize(): void {
  w = Math.max(1, stage.clientWidth);
  h = Math.max(1, stage.clientHeight);
  const dpr = Math.min(devicePixelRatio, 2);
  renderer?.setPixelRatio(dpr * quality);
  renderer?.setSize(w, h, false);
  overlay.resize(w, h, dpr);
}
new ResizeObserver(resize).observe(stage);
function adapt(dt: number): void {
  // Gaps this long come from a background tab, not from drawing.
  if (dt >= 0.25) {
    slowFor = fastFor = 0;
    return;
  }
  slowFor = dt > 0.05 ? slowFor + dt : 0;
  fastFor = dt < 0.022 ? fastFor + dt : 0;
  const q = slowFor > 1.2 ? Math.max(0.5, quality * 0.7) : fastFor > 12 ? Math.min(1, quality * 1.25) : quality;
  if (q !== quality) {
    quality = q;
    slowFor = fastFor = 0;
    resize();
  }
}

let last = performance.now(),
  hudAt = 0;
function frame(now: number): void {
  requestAnimationFrame(frame);
  const dt = Math.min(0.25, Math.max(0, (now - last) / 1000));
  last = now;
  syncAccess(now > 3000);
  // Until a recorded flight is loaded its page says so.
  if (!store.ready || !store.state || (recorded && !film)) return;
  if (renderer) adapt(dt);
  holdThrottle(dt);
  play.steady = pilot.running;
  play.tick(dt);
  checkSelection();
  const poses = store.posesAt(play.t);
  if (renderer) {
    pumpBakes(Math.max(5, Math.min(20, dt * 350)));
    if (view === 'map') {
      map.update(play.t, dt, w / h, h, poses, store, selected, overlay);
      renderer.render(map.scene, map.cam.cam);
    } else {
      flight.update(play.t, dt, w / h, h, poses, store, selected, overlay, now / 1000);
      renderer.render(flight.scene, flight.cam.cam);
    }
  }
  if (now - hudAt > 100) {
    hudAt = now;
    hud.lists(store, store.state, selected);
    hud.vessel(store, poses, selected, play.t);
    instruments.draw(selected, play.t, play.caughtUp);
    syncControls();
    syncFocus();
    drawTicks();
  }
}
requestAnimationFrame(frame);

setView('flight');
void (async () => {
  if (recorded) {
    const { by, moments } = await recorded;
    store.keepSteps();
    while ((await ahead()) > 0) await store.poll();
    $('referee').textContent = `Flown by ${by}`;
    $('referee').title = 'A recorded flight with the true state of the ship. Nothing here needs a server.';
    $('live').textContent = 'End';
    hud.moments = moments;
    $('tab-moments').hidden = !moments.length;
    hud.onMoment = (m) => {
      select(m.vessel);
      setView('flight');
      play.seek(m.ut);
      play.playing = true;
    };
    hud.show(moments.length ? 'moments' : 'messages');
    select(moments[0]?.vessel ?? store.state!.vessels.find((v) => v.kind === 'craft')?.id ?? null);
    film = true;
    playFromStart();
    return;
  }
  for (;;) {
    await store.poll();
    if (store.online) await instruments.poll(store, selected);
    await new Promise((f) => setTimeout(f, store.online ? 330 : store.refused ? 5000 : 1500));
  }
})();
