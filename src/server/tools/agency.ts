import { z } from 'zod';
import { DAY } from '../../core/environment.ts';
import { abandon, accept, funds, progress, research, TECH, UPKEEP } from '../../missions/campaign.ts';
import { num, fail, type Tool } from './shared.ts';

export const agencyTools: Record<string, Tool> = {
  contracts: {
    inert: (a) => a.action === 'list',
    desc: 'Campaign only. action list: offers and active contracts with progress; accept or abandon with id (abandoning costs the penalty).',
    roles: ['director', 'engineer', 'navigator', 'pilot', 'scientist'],
    input: z.object({ action: z.enum(['list', 'accept', 'abandon']), id: num.int().optional() }),
    run: (s, a, cl) => {
      const u = s.sim.u,
        c = u.campaign ?? fail('Contracts exist only in the campaign mission.');
      if (a.action !== 'list') {
        if (cl.role !== 'director') fail('Only the director signs contracts.');
        if (a.id === undefined) fail('Give id.');
        const r = a.action === 'accept' ? accept(s.sim, a.id) : abandon(s.sim, a.id);
        return typeof r === 'string'
          ? a.action === 'accept'
            ? fail(r)
            : { result: r }
          : { accepted: r.id, title: r.title, due_ut: r.deadline, reward: r.reward };
      }
      const day = (t: number): number => (t - u.ut) / DAY;
      return {
        ut: u.ut,
        funds: funds(u),
        reputation: c.rep,
        upkeep_per_day: UPKEEP,
        offers: c.contracts
          .filter((x) => x.state === 'offered')
          .map((x) => ({
            id: x.id,
            title: x.title,
            brief: x.brief,
            reward: x.reward,
            penalty: x.penalty,
            reputation: x.rep,
            days_to_complete: x.days,
            offer_ends_in_days: day(x.expires),
          })),
        active: c.contracts
          .filter((x) => x.state === 'active')
          .map((x) => ({
            id: x.id,
            title: x.title,
            brief: x.brief,
            reward: x.reward,
            days_left: day(x.deadline!),
            progress: progress(s.sim, x).note,
          })),
        finished: c.contracts.filter((x) => x.state === 'done' || x.state === 'failed').map((x) => `${x.id} ${x.title}: ${x.state}`),
        new_offers_in_days: day(c.nextOffer),
      };
    },
  },
  research: {
    inert: (a) => a.action === 'list',
    desc: 'Campaign only. action list: technologies, their cost in science, prerequisites and parts; unlock with id spends science.',
    roles: ['director', 'engineer', 'scientist'],
    input: z.object({ action: z.enum(['list', 'unlock']), id: z.string().optional() }),
    run: (s, a) => {
      const u = s.sim.u,
        c = u.campaign ?? fail('Research exists only in the campaign mission.');
      if (a.action === 'unlock') {
        const e = research(s.sim, a.id ?? fail('Give id.'));
        if (e) fail(e);
      }
      return {
        science_available: u.science.total - c.sciSpent,
        technologies: Object.entries(TECH).map(([id, t]) => ({
          id,
          about: t.about,
          cost: t.cost,
          needs: t.needs,
          known: c.tech.includes(id),
          parts: t.parts.join(', '),
        })),
      };
    },
  },
};
