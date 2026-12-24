#!/usr/bin/env python3
"""Paired differences, noise structure and power, from bench/data/2026-12.csv. Run: python3 review/power.py"""
import math, statistics as st, collections
from scores import rows, grp

def pairs(run, a, b, arr_a='solo', arr_b='solo'):
    A = {(r['family'], r['level'], r['seed']): r for r in rows if r['run'] == run and r['participant'] == a and r['arrangement'] == arr_a}
    B = {(r['family'], r['level'], r['seed']): r for r in rows if r['run'] == run and r['participant'] == b and r['arrangement'] == arr_b}
    return [(k, A[k], B[k]) for k in sorted(A) if k in B]

def summary(name, ps, skip=()):
    ps = [p for p in ps if p[0] not in skip]
    d = [a['score'] - b['score'] for _, a, b in ps]
    n = len(d); m = st.mean(d); sd = st.stdev(d); se = sd / math.sqrt(n)
    # within-family SD of the differences (what the builder's stratified estimate uses)
    fam = collections.defaultdict(list)
    for (k, a, b) in ps: fam[k[0]].append(a['score'] - b['score'])
    within = math.sqrt(st.mean([st.variance(v) for v in fam.values() if len(v) > 1]))
    xa = [a['score'] for _, a, b in ps]; xb = [b['score'] for _, a, b in ps]
    r = st.correlation(xa, xb) if st.pstdev(xa) and st.pstdev(xb) else float('nan')
    print(f"{name}: n={n} mean diff {m:+.1f}  SD of diffs {sd:.1f} (within family {within:.1f})  SE {se:.1f}  approx 95% CI {m-2*se:+.1f}..{m+2*se:+.1f}  corr of scores across instances {r:.2f}")
    return sd, within

def need(sd, delta, power=0.8):
    z = 1.96 + {0.8: 0.8416, 0.9: 1.2816}[power]
    return math.ceil((z * sd / delta) ** 2)

if __name__ == '__main__':
    print('--- paired differences')
    sd_fl, w_fl = summary('final  Sol - Luna ', pairs('final', 'gpt-6.2-sol', 'gpt-6-luna'))
    # the six scenarios whose deadline was moved into the past by a directive (deadline passed after docking)
    BUG = {('tanker', 4, 5001), ('tanker', 4, 5003), ('shield', 4, 5301), ('shield', 4, 5302), ('shield', 4, 5303), ('shield', 4, 5305)}
    summary('final  Sol - Luna, without the 6 scenarios hit by the deadline bug', pairs('final', 'gpt-6.2-sol', 'gpt-6-luna'), BUG)
    sd_as, w_as = summary('screen Astra - Sol', pairs('screen', 'gpt-6.3-astra', 'gpt-6.2-sol'))
    summary('screen Sol - Luna  ', pairs('screen', 'gpt-6.2-sol', 'gpt-6-luna'))
    summary('teams  solo - divided  ', pairs('teams', 'gpt-6.2-sol', 'gpt-6.2-sol', 'solo', 'divided'))
    sd_rr, _ = summary('teams  solo - switching (near replicate: same model, same instance)', pairs('teams', 'gpt-6.2-sol', 'gpt-6.2-sol', 'solo', 'switching'))

    print('\n--- how many paired instances to find a true difference (two-sided 5%, 80% power)')
    for label, sd in [('Astra-Sol screen SD', sd_as), ('Astra-Sol within-family SD', w_as), ('Sol-Luna final SD', sd_fl)]:
        print(f"  {label} = {sd:.1f}: " + ', '.join(f"delta {d}: n={need(sd, d)}" for d in (5, 8.6, 10, 15, 20)))

    print('\n--- zeros and the band of non-zero scores (solo runs)')
    for k, v in sorted(grp(['participant']).items()):
        v = [r for r in v if r['arrangement'] == 'solo']
        s = [r['score'] for r in v]; z = [x for x in s if x < 5]; nz = [x for x in s if x >= 5]
        p = len(z) / len(s)
        m_nz, sd_nz = st.mean(nz), st.stdev(nz)
        var_total = st.pvariance(s)
        var_zero_part = p * (1 - p) * m_nz ** 2          # variance from the zero / non-zero split alone
        print(f"  {k[0]:14s} n={len(s)} zeros(<5)={len(z)} ({100*p:.0f}%)  non-zero mean {m_nz:.1f} sd {sd_nz:.1f}  share of score variance from the zero/non-zero split {100*var_zero_part/var_total:.0f}%")
    print('  non-zero scores of Sol and Astra by family (min..max):')
    for k, v in sorted(grp(['family']).items()):
        for p in ('gpt-6.2-sol', 'gpt-6.3-astra'):
            nz = [r['score'] for r in v if r['participant'] == p and r['arrangement'] == 'solo' and r['score'] >= 5]
            if nz: print(f"    {k[0]:10s} {p:14s} n={len(nz):2d}  {min(nz):.0f}..{max(nz):.0f}  median {st.median(nz):.0f}")

    print('\n--- score against effort (solo, all runs): Pearson r of score with replies / tool calls / tool errors / dollars, within participant')
    for p in ('gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.3-astra'):
        v = [r for r in rows if r['participant'] == p and r['arrangement'] == 'solo']
        s = [r['score'] for r in v]
        print(f"  {p:14s} " + '  '.join(f"{c} {st.correlation(s, [r[c] for r in v]):+.2f}" for c in ('replies', 'tool_calls', 'tool_errors', 'dollars')))
    print('  tool error rate (errors / calls):', {p: round(sum(r['tool_errors'] for r in rows if r['participant'] == p) / sum(r['tool_calls'] for r in rows if r['participant'] == p), 3) for p in ('gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.3-astra')})

    print('\n--- cost per mission (dollars), by participant and family, solo')
    for k, v in sorted(grp(['participant', 'family']).items()):
        v = [r for r in v if r['arrangement'] == 'solo']
        print(f"  {k[0]:14s} {k[1]:10s} n={len(v):2d} mean ${st.mean(r['dollars'] for r in v):.2f} max ${max(r['dollars'] for r in v):.2f}")
    for k, v in sorted(grp(['participant', 'arrangement']).items()):
        print(f"  {k[0]:14s} {k[1]:9s} n={len(v):2d} mean ${st.mean(r['dollars'] for r in v):.3f}")

    print('\n--- Astra - Sol on the 24 screening instances, split into catastrophe and the rest')
    ps = pairs('screen', 'gpt-6.3-astra', 'gpt-6.2-sol')
    both = [(a['score'] - b['score']) for _, a, b in ps if a['score'] >= 5 and b['score'] >= 5]
    print(f"  both non-zero: n={len(both)} mean diff {st.mean(both):+.1f} SD {st.stdev(both):.1f} SE {st.stdev(both)/math.sqrt(len(both)):.1f}  t={st.mean(both)/(st.stdev(both)/math.sqrt(len(both))):.2f}")
    d = [a['score'] - b['score'] for _, a, b in ps]
    print(f"  all 24: t={st.mean(d)/(st.stdev(d)/math.sqrt(24)):.2f} on 23 df (plain paired t; two-sided 5% needs 2.07)")
    fam = collections.defaultdict(list)
    for (k, a, b) in ps: fam[k[0]].append(a['score'] - b['score'])
    for f, v in fam.items(): print(f"    {f:10s} diffs {[round(x) for x in v]}")
