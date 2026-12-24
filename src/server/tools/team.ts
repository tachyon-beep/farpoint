import { z } from 'zod';
import { num, fail, type Tool } from './shared.ts';

export const teamTools: Record<string, Tool> = {
  post_message: {
    inert: () => true,
    desc: 'Post to the shared mission log that all team members and the viewer can read. Use it for plans, hand-offs and go/no-go calls.',
    input: z.object({ text: z.string().min(1).max(4000), to: z.string().optional() }),
    run: (s, a, c) => {
      if (c.seen === s.messages.length) c.seen++;
      s.messages.push({ n: s.messages.length + 1, ut: s.sim.u.ut, from: c.name, role: c.role, to: a.to, text: a.text });
      return { posted: s.messages.length };
    },
  },
  read_messages: {
    desc: 'Read the shared mission log, from message number since (exclusive).',
    reads: true,
    input: z.object({ since: num.int().min(0).optional() }),
    run: (s, a, c) => {
      const all = s.messages.filter((m) => m.n > (a.since ?? 0)),
        out = a.since === undefined ? all.slice(-60) : all.slice(0, 60);
      c.seen = Math.max(c.seen, out.at(-1)?.n ?? 0);
      return {
        messages: out,
        ...(all.length > out.length ? { not_shown: all.length - out.length } : {}),
        team: [...s.clients.values()].map((c) => ({ name: c.name, role: c.role, calls: c.calls })),
      };
    },
  },
  go_no_go: {
    inert: () => true,
    desc: 'Team poll. action call: open a poll with question. vote: answer go or no-go with an optional reason. status: read the result. Polls inform; they do not block commands.',
    input: z.object({
      action: z.enum(['call', 'vote', 'status']),
      question: z.string().max(400).optional(),
      vote: z.enum(['go', 'no-go']).optional(),
      reason: z.string().max(400).optional(),
    }),
    run: (s, a, c) => {
      if (a.action === 'call') {
        s.poll = { question: a.question ?? fail('Give question.'), by: c.name, open: true, votes: { [c.name]: { vote: 'go' } } };
        s.messages.push({
          n: s.messages.length + 1,
          ut: s.sim.u.ut,
          from: c.name,
          role: c.role,
          text: `GO/NO-GO POLL: ${a.question} Answer with go_no_go {"action":"vote"}.`,
        });
      }
      const p = s.poll ?? fail('No poll has been called.');
      if (a.action === 'vote') {
        p.votes[c.name] = { vote: a.vote ?? fail('Give vote.'), reason: a.reason };
        if (a.vote === 'no-go')
          s.messages.push({
            n: s.messages.length + 1,
            ut: s.sim.u.ut,
            from: c.name,
            role: c.role,
            text: `NO-GO: ${a.reason ?? 'no reason given'}`,
          });
      }
      const team = [...s.clients.values()].filter((x) => x.online && x.role !== 'observer').map((x) => x.name),
        waiting = team.filter((n) => !(n in p.votes)),
        no = Object.entries(p.votes).filter((e) => e[1].vote === 'no-go');
      return {
        question: p.question,
        called_by: p.by,
        result: no.length ? 'NO-GO' : waiting.length ? 'waiting' : 'GO',
        go: Object.entries(p.votes)
          .filter((e) => e[1].vote === 'go')
          .map((e) => e[0]),
        no_go: no.map(([n, v]) => ({ name: n, reason: v.reason })),
        waiting_for: waiting,
      };
    },
  },
};
