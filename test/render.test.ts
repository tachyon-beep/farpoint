import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32, inflateSync } from 'node:zlib';
import { kepler } from '../src/core/orbit.ts';
import { STOCK } from '../src/core/stock.ts';
import { placeInOrbit } from '../src/missions/setup.ts';
import { HEIGHT, renderMap, renderVessel, WIDTH } from '../src/server/render.ts';
import { Session } from '../src/server/session.ts';
import { stateView, systemView } from '../src/server/views.ts';

type Picture = (x: number, y: number) => number;
/** Strict reader for the files the renderer writes: checks every checksum and returns 0xrrggbb by pixel. */
function decode(png: Buffer): Picture {
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const kinds: string[] = [],
    data: Buffer[] = [];
  let at = 8;
  while (at < png.length) {
    const n = png.readUInt32BE(at),
      type = png.toString('latin1', at + 4, at + 8),
      body = png.subarray(at + 8, at + 8 + n);
    assert.equal(png.readUInt32BE(at + 8 + n), crc32(png.subarray(at + 4, at + 8 + n)), `${type} checksum`);
    kinds.push(type);
    at += n + 12;
    if (type === 'IHDR') assert.deepEqual([body.readUInt32BE(0), body.readUInt32BE(4), ...body.subarray(8)], [900, 700, 8, 2, 0, 0, 0]);
    if (type === 'IDAT') data.push(body);
  }
  assert.deepEqual([kinds[0], kinds.at(-1)], ['IHDR', 'IEND']);
  assert.equal(at, png.length);
  const rows = inflateSync(Buffer.concat(data)),
    stride = WIDTH * 3 + 1;
  assert.equal(rows.length, stride * HEIGHT);
  for (let y = 0; y < HEIGHT; y++) assert.equal(rows[y * stride], 0);
  return (x, y) => rows.readUIntBE(Math.round(y) * stride + 1 + Math.round(x) * 3, 3);
}
/** Session with a stock vessel `id` in an elliptical orbit about a body. */
function orbiting(design: string, orbit: Record<string, unknown>): Session {
  const s = new Session({ mission: 'sandbox' });
  placeInOrbit(
    s.sim,
    STOCK.find((d) => d.name === design)!,
    { body: 'tellus', pe: 5e5, ap: 2e6, inc: 0, id: 'ship', ...orbit } as Parameters<typeof placeInOrbit>[2],
  );
  return s;
}
const count = (p: Picture, c: number): number => {
  let n = 0;
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) if (p(x, y) === c) n++;
  return n;
};

test('a map is a valid PNG with the focus body in the middle in its own colour', () => {
  const s = orbiting('Courier', {}),
    view = stateView(s),
    system = systemView(s);
  for (const focus of ['ship', 'tellus', 'aurel', 'luma']) {
    const p = decode(renderMap(view, system, { focus })),
      body = system.bodies[focus === 'ship' ? 'tellus' : focus];
    assert.equal(p(WIDTH / 2, HEIGHT / 2), parseInt(body.hue.slice(1), 16), focus);
  }
  // The disc is drawn to scale: 600 km out of a half-width of 3000 km is 90 pixels.
  const p = decode(renderMap(view, system, { focus: 'tellus', span: 3e6 })),
    hue = 0x3f7fbf;
  assert.equal(p(WIDTH / 2 - 87, HEIGHT / 2), hue);
  assert.notEqual(p(WIDTH / 2 - 93, HEIGHT / 2), hue);
  assert.throws(() => renderMap(view, system, { focus: 'nowhere' }), /No body or vessel 'nowhere'/);
});

test('vessel markers and predicted paths land where the maths puts them, +Y up', () => {
  for (const phase of [30, 160, 250]) {
    const s = orbiting('Courier', { phase }),
      view = stateView(s),
      v = view.vessels[0],
      span = 3e6,
      k = WIDTH / 2 / span,
      p = decode(renderMap(view, systemView(s), { focus: 'ship', span }));
    assert.equal(p(WIDTH / 2 + v.r[0] * k, HEIGHT / 2 - v.r[1] * k), 0xffffff, `phase ${phase}`);
    const later = kepler(systemView(s).bodies.tellus.mu, v.r, v.v, 2500).r;
    assert.equal(p(WIDTH / 2 + later[0] * k, HEIGHT / 2 - later[1] * k), 0x4fc3f7, `path at phase ${phase}`);
  }
});

test('a transfer is drawn to where the moon will be', () => {
  const s = orbiting('Courier', { pe: 1e5, ap: 1e5 }),
    r = s.call('plan_transfer', { vessel: 'ship', target: 'luma', periapsis: 3e4 });
  assert.ok(r.ok, r.text);
  const view = stateView(s),
    system = systemView(s),
    enter = view.vessels[0].patches.find((q) => q.body === 'luma')!,
    before = view.vessels[0].patches[view.vessels[0].patches.indexOf(enter) - 1],
    span = 2e7,
    k = WIDTH / 2 / span;
  const p = decode(renderMap(view, system, { focus: 'tellus', span })),
    end = kepler(system.bodies.tellus.mu, before.r, before.v, enter.t - before.t - 600).r;
  assert.equal(p(WIDTH / 2 + end[0] * k, HEIGHT / 2 - end[1] * k), 0xffb454);
  // Zoomed out until the burn is a few pixels from the planet, its mark must not hide the disc.
  assert.equal(decode(renderMap(view, system, { focus: 'tellus' }))(WIDTH / 2, HEIGHT / 2), 0x3f7fbf);
});

test('a vessel picture marks the next stage and running engines, and copes with every stock design', () => {
  const s = orbiting('Courier', {}),
    v = stateView(s).vessels[0],
    next = 0xffe44d,
    fire = 0xff8c2e;
  const idle = decode(renderVessel(v));
  assert.ok(count(idle, next) > 300);
  assert.equal(count(idle, fire), 0);
  const engine = v.parts.find((q) => q.cat === 'engine')!;
  const lit = decode(renderVessel({ ...v, throttle: 1, stages: [], parts: v.parts.map((q) => (q === engine ? { ...q, on: true } : q)) }));
  assert.ok(count(lit, fire) > 200);
  assert.equal(count(lit, next), 0);
  for (const d of STOCK) decode(renderVessel(stateView(orbiting(d.name, {})).vessels[0]));
});

test('pictures are deterministic', () => {
  const a = orbiting('Tug', {}),
    b = orbiting('Tug', {});
  assert.ok(renderMap(stateView(a), systemView(a), { focus: 'ship' }).equals(renderMap(stateView(b), systemView(b), { focus: 'ship' })));
  assert.ok(renderVessel(stateView(a).vessels[0]).equals(renderVessel(stateView(b).vessels[0])));
});
