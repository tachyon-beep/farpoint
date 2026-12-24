import { readFileSync } from 'node:fs';
import { LOG_VERSION, type LogLine, Session } from './session.ts';

export interface ReplayResult {
  calls: number;
  match: boolean;
  divergedAt: number | null;
  finalHash: string;
  expectedHash: string;
  session: Session;
}
/** Re-executes a session log and compares the state hash after every call. `seen` is called after each. */
export function replay(file: string, seen?: (s: Session, l: LogLine | { note: string } | null) => void): ReplayResult {
  const lines = readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l)),
    head = lines[0];
  if (!head?.header) throw new Error('Not a Farpoint log: missing header line.');
  if (head.version !== LOG_VERSION)
    throw new Error(
      `This log has format version ${head.version}; this program replays version ${LOG_VERSION} only. Use the release that wrote it.`,
    );
  const s = new Session({
    mission: head.mission,
    assist: head.assist,
    seed: head.seed,
    realism: head.realism,
    level: head.level,
    world: head.world,
  });
  s.designs = head.designs ?? [];
  s.replaying = !!head.division;
  let diverged: number | null = null,
    calls = 0,
    expected = '';
  seen?.(s, null);
  for (const l of lines.slice(1) as LogLine[]) {
    // Comments beside the log; see showcase.
    if ('note' in l) seen?.(s, l as unknown as { note: string });
    // Refusals in a divided team depend on who had spoken; they never changed anything.
    if (!l.tool || (head.division && !l.ok)) continue;
    // The header already covers a successful start; a refused one is repeated against a locked session.
    if (l.tool === 'start_mission' && l.ok) continue;
    s.locked = l.tool === 'start_mission';
    s.call(l.tool, l.args, { name: l.from, role: l.role, calls: 0, errors: 0, seen: 0, online: true });
    calls++;
    expected = l.hash;
    if (diverged === null && s.sim.hash() !== l.hash) diverged = l.n;
    seen?.(s, l);
  }
  return { calls, match: diverged === null, divergedAt: diverged, finalHash: s.sim.hash(), expectedHash: expected, session: s };
}
