#!/usr/bin/env python3
"""Summaries of bench/data/2026-12.csv used in REVIEW.md. Run: python3 review/scores.py"""
import csv, collections, statistics as st, math, os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
rows = list(csv.DictReader(open(os.path.join(HERE, '..', 'bench', 'data', '2026-12.csv'))))
for r in rows:
    for k in ['score', 'value', 'witness', 'bound', 'dollars']:
        r[k] = float(r[k]) if r[k] != '' else None
    for k in ['level', 'seed', 'replies', 'tool_calls', 'tool_errors', 'launches', 'own_crew_lost']:
        r[k] = int(r[k]) if r[k] != '' else None

def grp(keys, rs=rows):
    d = collections.defaultdict(list)
    for r in rs:
        d[tuple(r[k] for k in keys)].append(r)
    return d

if __name__ == '__main__':
    print(len(rows), 'rows')
    for k, v in sorted(grp(['run', 'participant', 'arrangement', 'family', 'level']).items()):
        s = [r['score'] for r in v]
        print(k, len(v), 'mean %.1f sd %.1f' % (st.mean(s), st.stdev(s) if len(s) > 1 else 0), [round(x) for x in s],
              'cost %.2f' % st.mean(r['dollars'] for r in v), 'replies %.0f' % st.mean(r['replies'] for r in v),
              collections.Counter(r['end'] for r in v).most_common(3))
    print()
    for k, v in sorted(grp(['run', 'participant', 'arrangement']).items()):
        s = [r['score'] for r in v]
        print(k, len(v), 'mean %.1f sd %.1f' % (st.mean(s), st.stdev(s)), 'total $%.2f mean $%.3f' % (sum(r['dollars'] for r in v), st.mean(r['dollars'] for r in v)))
    print('total $%.2f' % sum(r['dollars'] for r in rows))
