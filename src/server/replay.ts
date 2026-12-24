import { readFileSync } from 'node:fs';
import { type LogLine, Session } from './session.ts';

export interface ReplayResult { calls: number; match: boolean; divergedAt: number | null; finalHash: string; expectedHash: string; session: Session }
/** Re-executes a session log and compares the state hash after every call. */
export function replay(file: string): ReplayResult {
  const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)), head = lines[0];
  if (!head?.header) throw new Error('Not a Farpoint log: missing header line.');
  const s = new Session({ mission: head.mission, assist: head.assist, seed: head.seed });
  s.designs = head.designs ?? [];
  let diverged: number | null = null, calls = 0, expected = '';
  for (const l of lines.slice(1) as LogLine[]) {
    if (!l.tool || l.tool === 'start_mission') continue;
    s.call(l.tool, l.args, { name: l.from, role: l.role, calls: 0, errors: 0 }); calls++; expected = l.hash;
    if (diverged === null && s.sim.hash() !== l.hash) diverged = l.n;
  }
  return { calls, match: diverged === null, divergedAt: diverged, finalHash: s.sim.hash(), expectedHash: expected, session: s };
}
