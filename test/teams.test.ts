import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Division, VARIABLES } from '../src/server/division.ts';
import { serveHttp } from '../src/server/http.ts';
import { replay } from '../src/server/replay.ts';
import { type Client, type Role, Session, type SessionOptions } from '../src/server/session.ts';
import { TOOLS } from '../src/server/tools/index.ts';
import { VARS } from '../src/core/telemetry.ts';

const ROLES: Role[] = ['pilot', 'navigator', 'engineer', 'scientist'];
function team(
  roles = ROLES,
  o: SessionOptions = {},
  switching = false,
): { s: Session; as: (r: Role, t: string, a?: unknown) => ReturnType<Session['call']> } {
  const s = new Session({ mission: 'sandbox', assist: 'full', divided: { roles, switching }, ...o }),
    who = new Map<Role, Client>();
  return {
    s,
    as: (r, t, a = {}) => {
      if (!who.has(r)) who.set(r, s.join(r, r));
      return s.call(t, a, who.get(r)!);
    },
  };
}
const agree = (as: ReturnType<typeof team>['as'], but: Role): void => {
  for (const r of ROLES) if (r !== but) as(r, 'ready');
};

test('each quantity reaches only the member who holds it, by every way in', () => {
  const { s, as } = team();
  assert.ok(as('engineer', 'launch', { design: 'Pathfinder', crew: ['Ada'] }).ok);
  as('pilot', 'autopilot', { mode: 'ascent', altitude: 90000 });
  agree(as, 'pilot');
  assert.ok(as('pilot', 'advance', { seconds: 60 }).ok);
  assert.deepEqual(
    Object.values(VARIABLES)
      .flat()
      .filter((n) => !(n in VARS)),
    [],
  );
  const v = s.sim.u.vessels[0];
  for (const [area, names] of Object.entries(VARIABLES))
    for (const n of names)
      for (const r of ROLES) {
        const mine = s.division!.holds(r, area as never);
        assert.equal(as(r, 'evaluate', { expression: n, vessel: v.id }).ok, mine, `${r} reads ${n}`);
        if (!mine)
          assert.match(as(r, 'evaluate', { expression: `1+${n}` }).text, new RegExp(`belongs to the ${s.division!.holder(area as never)}`));
      }
  // Distinctive values must not show up in anybody else's replies.
  v.parts.find((p) => p.res.methalox)!.res.methalox = 1234.5;
  const fuel = v.parts.reduce((n, p) => n + (p.res.methalox ?? 0), 0).toFixed(1);
  for (const r of ROLES)
    for (const [t, a] of [
      ['get_status', {}],
      ['get_parts', {}],
      ['get_briefing', {}],
      ['get_events', {}],
      ['get_trajectory', {}],
      ['view_image', { view: 'vessel' }],
      ['view_image', { view: 'map' }],
      ['simulate', { steps: [{ tool: 'get_status' }, { tool: 'get_parts' }] }],
      ['evaluate', { expression: 'methalox' }],
    ] as const) {
      const text = as(r, t, a).text;
      if (r !== 'engineer') assert.ok(!text.includes(fuel) && !text.includes('1234.5'), `${r} ${t}`);
      if (r !== 'navigator') assert.doesNotMatch(text, /"(periapsis(_km)?|eccentricity)":/, `${r} ${t}`);
      if (r !== 'pilot') assert.doesNotMatch(text, /"vertical_speed":|"altitude_km":/, `${r} ${t}`);
    }
  assert.match(as('pilot', 'get_status').text, /held_by_others.*engineer.*resources/);
});

test('replies of acting tools, default samples, events and rehearsals keep to the same limits', () => {
  const { s, as } = team(['pilot', 'navigator', 'engineer'], { mission: 'stricken', level: 3, seed: 1, realism: 'expert' }),
    v = s.sim.u.vessels[0],
    go = (r: Role, t: string, a: unknown = {}): string => {
      const x = as(r, t, a);
      assert.ok(x.ok, `${t}: ${x.text}`);
      return x.text;
    },
    all = (but: Role): void => {
      for (const r of ['pilot', 'navigator', 'engineer'] as Role[]) if (r !== but) as(r, 'ready');
    };
  assert.match(go('navigator', 'add_node', { ut: 3000, prograde: 0.0001 }), /eccentricity/);
  go('navigator', 'remove_nodes', {});
  assert.doesNotMatch(go('pilot', 'set_controls', { attitude: 'prograde', rcs: true }), /mono|methalox/);
  assert.doesNotMatch(go('pilot', 'translate', { forward: 0.01 }), /"mono":/);
  all('pilot');
  // Rehearsing neither uses up readiness nor lets anybody seem silent.
  for (let i = 0; i < 3; i++)
    go('pilot', 'simulate', { steps: [...Array(11).fill({ tool: 'get_status' }), { tool: 'advance', args: { seconds: 5 } }] });
  const t = go('pilot', 'advance', { seconds: 900, samples: 3, stop_on: 'none', vessel: v.id });
  assert.match(t, /ut,altitude/);
  assert.doesNotMatch(t, /,apoapsis|anomaly/);
  assert.equal(as('pilot', 'advance', { seconds: 5 }).ok, false);
  assert.match(as('engineer', 'get_events').text, /anomaly/);
  assert.doesNotMatch(as('pilot', 'get_events').text, /anomaly/);
});

test('a program may watch anything, but its variables cannot be read back', () => {
  const { as } = team();
  as('engineer', 'launch', { design: 'Courier' });
  const p = as('pilot', 'upload_program', { program: { phases: [{ do: ['set:x=methalox'], until: 'apoapsis > 80000' }] } });
  assert.ok(p.ok, p.text);
  agree(as, 'pilot');
  as('pilot', 'advance', { seconds: 1 });
  assert.equal(as('pilot', 'evaluate', { expression: 'x' }).ok, false);
  agree(as, 'pilot');
  assert.equal(as('pilot', 'advance', { until: 'x > 1', seconds: 5 }).ok, false);
});

test('every tool can be used by somebody, and none by a member whose job it is not', () => {
  for (const roles of [ROLES, ['pilot', 'engineer'], ['director', 'navigator', 'engineer']] as Role[][]) {
    const d = new Division(roles);
    for (const [name, t] of Object.entries(TOOLS))
      assert.ok(
        d.roles.some((r) => !d.refuses(r, name, t.roles)),
        `${name} in ${roles}`,
      );
  }
  const { as } = team();
  assert.match(as('pilot', 'launch', { design: 'Courier' }).text, /done by the engineer/);
  assert.match(as('engineer', 'get_trajectory').text, /belongs to the navigator/);
});

test('time passes only when everyone is ready, or by an order all can see', () => {
  const { s, as } = team();
  as('engineer', 'launch', { design: 'Courier' });
  for (const r of ROLES) as(r, 'get_briefing');
  assert.match(as('pilot', 'advance', { seconds: 5 }).text, /waiting for navigator, engineer, scientist/);
  as('navigator', 'ready');
  as('engineer', 'ready');
  assert.match(as('pilot', 'advance', { seconds: 5 }).text, /waiting for scientist\b/);
  as('scientist', 'ready');
  assert.ok(as('pilot', 'advance', { seconds: 5 }).ok);
  assert.equal(as('pilot', 'advance', { seconds: 5 }).ok, false, 'readiness is used up');
  assert.ok(as('pilot', 'advance', { seconds: 5, override: true }).ok);
  assert.match(s.messages.at(-1)!.text, /without waiting for/);
  // A member who has fallen silent stops blocking.
  for (let i = 0; i < 45; i++) as('pilot', 'get_guide');
  assert.ok(as('pilot', 'advance', { seconds: 5 }).ok);
});

test('one agent can take the roles in turn and sees only the current one', () => {
  const { as } = team(ROLES, {}, true);
  assert.equal(as('pilot', 'get_parts').ok, false);
  assert.ok(as('pilot', 'act_as', { role: 'engineer' }).ok);
  assert.ok(as('pilot', 'launch', { design: 'Courier' }).ok);
  assert.ok(as('pilot', 'get_parts').ok);
  assert.equal(as('pilot', 'evaluate', { expression: 'altitude' }).ok, false);
  as('pilot', 'act_as', { role: 'pilot' });
  assert.ok(as('pilot', 'advance', { seconds: 5 }).ok);
});

test('the three arrangements start from the same state, and a divided flight replays', () => {
  const o = { mission: 'convoy', level: 1, seed: 1, realism: 'realistic' } as const,
    dir = mkdtempSync(join(tmpdir(), 'fp-')),
    a = new Session({ ...o, assist: 'full' }),
    b = team(['pilot', 'navigator', 'engineer'], { ...o, logDir: dir }),
    c = team(ROLES, o, true);
  assert.equal(new Set([a, b.s, c.s].map((x) => x.sim.hash())).size, 1);
  b.as('pilot', 'advance', { seconds: 9 });
  b.as('pilot', 'set_controls', { vessel: 'hauler-1', attitude: 'retrograde' });
  assert.ok(b.as('pilot', 'advance', { seconds: 60, override: true }).ok);
  // The pilot stands in for the director, the engineer for the scientist.
  assert.ok(b.as('pilot', 'finish_mission').ok);
  const r = replay(b.s.logFile!);
  assert.ok(r.session.sim.u.mission.finished);
  assert.ok(r.match, `diverged at ${r.divergedAt}`);
});

test('a divided session answers nobody without a token, and nobody can claim another role', async () => {
  const { s } = team(['pilot', 'engineer']),
    http = await serveHttp(s, 0),
    base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`,
    call = (q: string, name: string, args = {}): Promise<Response> =>
      fetch(`${base}/api/tool?${q}`, { method: 'POST', body: JSON.stringify({ name, args }) });
  try {
    for (const p of ['/api/state', '/api/report', '/api/frames', '/api/system', '/api/state?role=engineer'])
      assert.equal((await fetch(base + p)).status, 401, p);
    assert.equal((await call('role=engineer', 'get_parts')).status, 401);
    assert.equal((await fetch(base + '/mcp?role=director', { method: 'POST', body: '{}' })).status, 401);
    const pilot = `token=${s.division!.token('pilot')}`,
      referee = `token=${s.division!.token('referee')}`;
    assert.equal((await fetch(`${base}/api/state?${pilot}`)).status, 403);
    assert.equal((await fetch(`${base}/api/state?${referee}`)).status, 200);
    assert.equal((await call(referee, 'get_status')).status, 403);
    const r = (await (await call(`${pilot}&role=engineer&name=x`, 'list_parts')).json()) as { ok: boolean; text: string };
    assert.equal(r.ok, false);
    assert.match(r.text, /belongs to the engineer/);
  } finally {
    http.closeAllConnections();
    http.close();
  }
});
