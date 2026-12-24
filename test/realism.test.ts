import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Design } from '../src/core/design.ts';
import { DAY, flares, wind, REALISTIC } from '../src/core/environment.ts';
import { doseRate } from '../src/core/hazards.ts';
import { qbetween } from '../src/core/vec.ts';
import { sunDir } from '../src/core/environment.ts';
import type { Vessel } from '../src/core/types.ts';
import { total } from '../src/core/vessel.ts';
import { placeInOrbit } from '../src/missions/setup.ts';
import { replay } from '../src/server/replay.ts';
import { Session } from '../src/server/session.ts';
import { runReference } from '../src/eval/reference.ts';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ok = (s: Session, t: string, a: unknown = {}): any => { const r = s.call(t, a); assert.ok(r.ok, `${t}: ${r.text}`); return r.data; };
const no = (s: Session, t: string, a: unknown, re: RegExp): void => { const h = s.sim.hash(), r = s.call(t, a); assert.equal(r.ok, false, `${t} should fail`); assert.match(r.text, re); assert.equal(s.sim.hash(), h); };
const real = (seed = 1, only?: Partial<typeof REALISTIC>): Session => { const s = new Session({ mission: 'sandbox', assist: 'full', seed, realism: 'realistic' }); if (only) Object.assign(s.sim.u.realism, { failures: false, lifeSupport: false, storms: false, winds: false, loads: false, engines: false, comms: false }, only); return s; };
const put = (s: Session, id: string, parts: Design['parts'], o: Partial<Parameters<typeof placeInOrbit>[2]> = {}): Vessel => placeInOrbit(s.sim, { name: id.toUpperCase(), parts }, { body: 'tellus', pe: 1e5, ap: 1e5, id, ...o });
const crewed: Design['parts'] = [{ id: 'pod', part: 'pod-3' }, { id: 'r', part: 'rtg', on: 'pod', at: 'side', count: 2 }];

test('classic missions have no hazards at all', () => {
  const s = new Session({ mission: 'sandbox' }); put(s, 'c', crewed, { crew: ['Ada'], pe: 3e6, ap: 3e6 }); s.sim.advance(60 * DAY, { stop: 'none' });
  assert.equal(total(s.sim.u.vessels[0], 'supplies'), 45); assert.equal(s.sim.u.crew.Ada.dose ?? 0, 0); assert.equal(s.sim.u.events.filter((e) => /anomaly|flare|supplies/.test(e.type)).length, 0);
});

test('hazard outcomes do not depend on how time is split', () => {
  const run = (steps: number[]): string => { const s = real(3); put(s, 'c', [...crewed, { id: 'ant', part: 'ant-s', on: 'pod', at: 'side', count: 4 }, { id: 'sun', part: 'solar-s', on: 'pod', at: 'side', count: 6 }, { id: 't', part: 'tank-l-4000', on: 'pod' }], { crew: ['Ada', 'Bex'], pe: 5e6, ap: 5e6 }); let i = 0; while (s.sim.u.ut < 14 * DAY - 1) s.sim.advance(Math.min(steps[i++ % steps.length], 14 * DAY - s.sim.u.ut), { stop: 'none' });
    const v = s.sim.u.vessels[0]; return JSON.stringify([v.parts.map((p) => p.fault), s.sim.u.events.filter((e) => /anomaly|flare/.test(e.type)).map((e) => [e.type, Math.round(e.ut)]), Math.round((s.sim.u.crew.Ada.dose ?? 0) * 20), Math.round(total(v, 'supplies'))]); };
  const a = run([14 * DAY]), b = run([777, 40000, 5]); assert.equal(a, b);
});

test('the same launch fails the same way, and better parts fail less', () => {
  const faults = (seed: number, quality: string): number => { let n = 0; for (let i = 0; i < 1; i++) { const s = real(seed, { failures: true }); ok(s, 'launch', { design: 'Prospector', quality }); n += s.sim.u.vessels[0].parts.filter((p) => p.fate).length; } return n; };
  let std = 0, high = 0; for (let k = 1; k <= 60; k++) { const a = faults(k, 'standard'); assert.equal(a, faults(k, 'standard')); std += a; high += faults(k, 'high'); }
  assert.ok(std > 15 && high < std * 0.6, `${std} ${high}`);
});

test('latent failures are never revealed by any reading tool', () => {
  const s = real(1, { failures: true }); let v: Vessel | undefined; for (let k = 1; k < 40 && !v; k++) { s.start('sandbox', 'full', k, 'realistic'); ok(s, 'launch', { design: 'Prospector' }); if (s.sim.u.vessels[0].parts.some((p) => p.fate)) v = s.sim.u.vessels[0]; }
  assert.ok(v); for (const t of ['get_status', 'get_parts', 'get_environment']) assert.doesNotMatch(s.call(t, { vessel: v.id }).text, /fate|shutdown|jammed|leak|FAULT/);
  const r = ok(s, 'simulate', { steps: [{ tool: 'advance', args: { seconds: 40 * DAY, stop_on: 'none' } }] }); assert.doesNotMatch(JSON.stringify(r), /anomaly/);
});

test('an engine failure mid-burn is announced, and an engineer can repair it', () => {
  const s = real(1, { failures: true }), v = put(s, 'c', [...crewed, { id: 't', part: 'tank-l-4000', on: 'pod' }, { id: 'e', part: 'eng-zephyr', on: 't' }], { crew: ['Ada', 'Bex'] }); const e = v.parts.find((p) => p.id === 'e')!; e.on = true; e.fate = { fault: 'shutdown', burn: 5 };
  ok(s, 'set_controls', { attitude: 'prograde', throttle: 1 }); const r = ok(s, 'advance', { seconds: 60 }); assert.equal(r.reason, 'event: anomaly'); assert.match(ok(s, 'get_status').faults[0], /shutdown/); assert.equal(ok(s, 'evaluate', { expression: 'max_thrust' }).value, 0);
  ok(s, 'set_controls', { throttle: 0 }); assert.match(ok(s, 'crew', { action: 'repair', name: 'Bex', to_part: 'e' }).result[0], /repaired/); assert.ok(ok(s, 'evaluate', { expression: 'max_thrust' }).value > 2e5);
});

test('winds are repeatable, layered and vary with time', () => {
  const s = real(), b = s.sim.u.sys.bodies.tellus, sp = (h: number, t: number): number => Math.hypot(wind(1, b, h, t).east, wind(1, b, h, t).north); let jet = 0, low = 0, top = 0; const seen = new Set<number>();
  for (let i = 0; i < 200; i++) { jet += sp(11000, i * 5000); low += sp(500, i * 5000); top = Math.max(top, sp(69999, i * 5000)); seen.add(Math.round(sp(11000, i * 5000))); }
  assert.ok(jet > 3 * low && top < 1 && seen.size > 15); assert.deepEqual(wind(1, b, 9000, 777), wind(1, b, 9000, 777));
});

test('supplies run down at the stated rate, warn, and starve only after two days', () => {
  const s = real(1, { lifeSupport: true }), v = put(s, 'c', crewed, { crew: ['Ada', 'Bex', 'Cyrus'] }); s.sim.advance(2 * DAY, { stop: 'none' }); assert.ok(Math.abs(total(v, 'supplies') - 30) < 0.01);
  const r = ok(s, 'advance', { seconds: 30 * DAY }); assert.equal(r.reason, 'event: supplies_low'); assert.ok(Math.abs(s.sim.u.ut - 5 * DAY) < 3700); s.sim.advance(2.8 * DAY, { stop: 'none' }); assert.equal(s.sim.u.crew.Ada.status, 'aboard'); s.sim.advance(0.4 * DAY, { stop: 'none' }); assert.equal(s.sim.u.crew.Ada.status, 'lost');
});

test('shelter and orientation cut flare dose; low Tellus orbit is protected', () => {
  const s = real(1, { storms: true }); s.sim.u.flares = [{ start: 0, end: DAY, level: 4 }]; const far = { crew: ['Ada'], pe: 3e7, ap: 3e7, phase: 90 };
  const open = put(s, 'a', [...crewed, { id: 't', part: 'tank-l-4000', on: 'pod' }], far), base = doseRate(s.sim.u, open); if (base === 0) assert.fail('in shadow');
  open.q = qbetween([0, 0, 1], sunDir(s.sim.u, open).map((x) => -x) as [number, number, number]); assert.ok(Math.abs(doseRate(s.sim.u, open) / base - 0.5) < 0.01);
  const safe = put(s, 'b', [...crewed, { id: 'h', part: 'shelter', on: 'pod' }], { ...far, crew: ['Bex'] }); assert.ok(Math.abs(doseRate(s.sim.u, safe) / base - 0.25) < 0.01);
  const low = put(s, 'l', crewed, { crew: ['Cyrus'], phase: 90 }); assert.ok(doseRate(s.sim.u, low) <= base * 0.081); assert.ok(flares(s.sim.u).length > 100);
});

test('commands to a distant probe are queued, run on arrival, and report failure', () => {
  const s = real(1, { comms: true }); put(s, 'p', [{ id: 'c', part: 'probe-m' }, { id: 'd', part: 'ant-l', on: 'c', at: 'side' }, { id: 'r', part: 'rtg', on: 'c', at: 'side' }], { body: 'rusk', pe: 2e5, ap: 2e5 }); s.sim.advance(1, { stop: 'none' }); ok(s, 'advance', { until: 'link == 1', seconds: 1e5 });
  const r = ok(s, 'set_controls', { attitude: 'normal' }); assert.equal(r.queued, 'set_controls'); assert.ok(r.delay_s > 20 && r.delay_s < 130); assert.equal(s.sim.u.vessels[0].att, null);
  ok(s, 'stage'); const e = ok(s, 'advance', { seconds: 300, stop_on: 'none' }); assert.equal(s.sim.u.vessels[0].att!.mode, 'normal'); assert.match(e.events.join('\n'), /command_received.*set_controls/); assert.match(e.events.join('\n'), /command_failed.*stage FAILED: No stages left/); assert.ok(Math.abs(s.sim.u.events.find((x) => x.type === 'command_received')!.ut - r.arrives_ut) < 0.1);
  ok(s, 'advance', { until: 'link == 1', seconds: 1e5 }); no(s, 'upload_program', { program: { phases: [{ until: 'nonsense > 1' }] } }, /unknown variable/);
});

test('ignitions are limited and throttle has a floor', () => {
  const s = real(1, { engines: true }), v = put(s, 'p', [{ id: 'c', part: 'probe-m' }, { id: 't', part: 'tank-m-4000', on: 'c' }, { id: 'e', part: 'eng-lift', on: 't' }, { id: 'r', part: 'rtg', on: 'c', at: 'side' }]); v.parts.find((p) => p.id === 'e')!.on = true;
  ok(s, 'set_controls', { throttle: 0.01 }); assert.ok(ok(s, 'evaluate', { expression: 'thrust' }).value > 0.33 * 245000); for (let i = 0; i < 2; i++) { ok(s, 'set_controls', { throttle: 1 }); s.sim.advance(1, { stop: 'none' }); ok(s, 'set_controls', { throttle: 0 }); s.sim.advance(1, { stop: 'none' }); }
  ok(s, 'set_controls', { throttle: 1 }); assert.equal(ok(s, 'advance', { seconds: 5 }).reason, 'event: anomaly'); assert.match(ok(s, 'get_parts').parts.find((p: string) => p.startsWith('e:')), /no ignitions left/);
});

test('flying sideways at high dynamic pressure breaks a slender rocket, which a careful ascent avoids', () => {
  const fly = (pitch: string): string => { const s = real(1, { loads: true }); ok(s, 'launch', { design: 'Courier' }); ok(s, 'upload_program', { program: { phases: [{ do: ['stage'], throttle: 1, pitch, heading: 90, until: 'altitude > 20000' }] } }); return ok(s, 'advance', { seconds: 200 }).events.join('\n'); };
  assert.match(fly('altitude > 5000 ? 20 : 88'), /structural failure: \d+ kPa at \d+ deg/); assert.doesNotMatch(fly('interp(altitude, 1000,87, 20000,60)'), /structural/);
});

test('resources move between docked parts without loss, and impossible moves are refused', () => {
  const s = real(1, {}), v = put(s, 'p', [{ id: 'c', part: 'probe-m' }, { id: 'a', part: 'tank-m-1000', on: 'c' }, { id: 'b', part: 'tank-m-2000', on: 'a', fill: 0.25 }]), m = total(v, 'methalox'); assert.equal(ok(s, 'transfer_resource', { resource: 'methalox', from: 'a', to: 'b', amount: 600 }).moved, 600); assert.ok(Math.abs(total(s.sim.u.vessels[0], 'methalox') - m) < 1e-9); assert.equal(ok(s, 'transfer_resource', { resource: 'methalox', from: 'a', to: 'b' }).moved, 400); no(s, 'transfer_resource', { resource: 'methalox', from: 'a', to: 'b' }, /holds no/); no(s, 'transfer_resource', { resource: 'supplies', from: 'a', to: 'c' }, /cannot hold/);
});

test('rehearsal runs real physics, changes nothing and is limited', () => {
  const s = new Session({ mission: 'orbit', assist: 'full', realism: 'realistic' }); ok(s, 'launch', { design: 'Courier' }); const h = s.sim.hash(); const r = ok(s, 'simulate', { steps: [{ tool: 'autopilot', args: { mode: 'ascent' } }, { tool: 'advance', args: { seconds: 2000 } }] }); assert.match(r.steps[1].result, /stable orbit/); assert.equal(s.sim.hash(), h);
  no(s, 'simulate', { steps: [{ tool: 'finish_mission' }] }, /cannot be rehearsed/); for (let i = 0; i < 11; i++) ok(s, 'simulate', { steps: [{ tool: 'get_status' }] }); no(s, 'simulate', { steps: [{ tool: 'get_status' }] }, /used/); assert.equal(s.report().rehearsals, 12);
});

test('polls report who objects and who is still to answer', () => {
  const s = new Session({ mission: 'hop' }), a = s.join('a', 'director'), b = s.join('b', 'pilot'); const st = (): any => s.call('go_no_go', { action: 'status' }, a).data; s.call('go_no_go', { action: 'call', question: 'Launch?' }, a); assert.equal(st().result, 'waiting'); assert.deepEqual(st().waiting_for, ['b']); assert.match(s.call('get_events', {}, b).text, /unread/); s.call('go_no_go', { action: 'vote', vote: 'no-go', reason: 'wind' }, b); assert.deepEqual(st().no_go, [{ name: 'b', reason: 'wind' }]); s.call('go_no_go', { action: 'vote', vote: 'go' }, b); assert.equal(st().result, 'GO');
});

test('campaign: locked parts, contract reward and penalty, overheads', () => {
  const s = new Session({ mission: 'campaign', assist: 'full' }), m = ok(s, 'contracts', { action: 'list' }); assert.equal(m.offers.length, 5); no(s, 'launch', { design: 'Selene' }, /research/); no(s, 'research', { action: 'unlock', id: 'heavy' }, /needs propulsion/);
  const c = m.offers[0]; ok(s, 'contracts', { action: 'accept', id: c.id }); const f0 = ok(s, 'contracts', { action: 'list' }).funds; ok(s, 'advance', { seconds: (c.days_to_complete + 1) * DAY, stop_on: 'none' }); const n = ok(s, 'contracts', { action: 'list' }); assert.ok(Math.abs(f0 - n.funds - c.penalty - 100 * (c.days_to_complete + 1)) < 2, `${f0} ${n.funds} ${c.penalty}`); assert.match(n.finished.join(), /failed/);
  const again = new Session({ mission: 'campaign', assist: 'full' }); assert.deepEqual(ok(again, 'contracts', { action: 'list' }).offers.map((x: any) => x.brief), m.offers.map((x: any) => x.brief));
});

test('realistic runs replay to the same hashes', () => { const r = runReference('luma-lander', 1, mkdtempSync(join(tmpdir(), 'fp-')), 'realistic'); assert.equal(r.realism, 'realistic'); assert.ok(replay(r.log!).match); });

test('images are PNG and leave state alone', () => { const s = real(1, {}); ok(s, 'launch', { design: 'Selene', crew: 3 }); for (const a of [{ view: 'map' }, { view: 'vessel' }, { view: 'map', focus: 'aurel' }]) { const r = s.call('view_image', a); assert.ok(r.ok, r.text); assert.equal(r.image!.subarray(1, 4).toString(), 'PNG'); } no(s, 'view_image', { view: 'map', focus: 'nowhere' }, /No vessel/); });

test('striking an asteroid transfers momentum and destroys the impactor', () => {
  const s = new Session({ mission: 'deflection', assist: 'full' }), rock = s.sim.u.vessels[0], v = put(s, 'k', [{ id: 'c', part: 'probe-m' }, { id: 't', part: 'tank-m-4000', on: 'c' }]); v.r = rock.r.map((x, i) => x - rock.v[i]! / Math.hypot(...rock.v) * 3000) as Vessel['r']; v.v = rock.v.map((x) => x * (1 + 500 / Math.hypot(...rock.v))) as Vessel['v']; s.sim.touch(v); const before = Math.hypot(...rock.v);
  const r = s.sim.advance(30); assert.match(r.events.map((e) => e.type).join(), /impact_delivered/); assert.ok(!s.sim.u.vessels.includes(v)); assert.ok(Math.hypot(...rock.v) - before > 20 && Math.hypot(...rock.v) - before < 35, String(Math.hypot(...rock.v) - before));
});

test('apsis changes that meet the burn point give a circular orbit, not an escape', () => {
  const s = real(1, {}); put(s, 'p', [{ id: 'c', part: 'probe-m' }, { id: 't', part: 'tank-m-4000', on: 'c' }], { pe: 1e5, ap: 1.2e6 }); for (const value of [1.2e6, 1.205e6]) { const r = ok(s, 'plan_maneuver', { kind: 'set_periapsis', at: 'apoapsis', value, add: false }); assert.ok(r.dv > 200 && r.dv < 400, String(r.dv)); }
});
