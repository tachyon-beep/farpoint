#!/usr/bin/env python3
"""Print one benchmark flight from bench/data/2026-12-logs.jsonl.gz.
Usage: python3 review/logs.py list | python3 review/logs.py show <run> <participant> <flight> [maxchars]"""
import gzip, json, sys, os
HERE = os.path.dirname(os.path.abspath(__file__))
def flights():
    with gzip.open(os.path.join(HERE, '..', 'bench', 'data', '2026-12-logs.jsonl.gz'), 'rt') as f:
        for line in f:
            yield json.loads(line)
if __name__ == '__main__':
    if sys.argv[1] == 'list':
        for f in flights():
            print(f['run'], f['participant'], f['flight'], f['score'], len(f['log'].splitlines()))
    else:
        run, part, flight = sys.argv[2:5]
        cap = int(sys.argv[5]) if len(sys.argv) > 5 else 400
        for f in flights():
            if (f['run'], f['participant'], f['flight']) == (run, part, flight):
                for i, l in enumerate(f['log'].splitlines()):
                    e = json.loads(l)
                    if i == 0:
                        print('HEADER', json.dumps(e)[:600]); continue
                    who = e.get('by') or e.get('role') or ''
                    a = json.dumps(e.get('args', e.get('a', '')))
                    r = e.get('text') or e.get('result') or e.get('r') or ''
                    if not isinstance(r, str): r = json.dumps(r)
                    print(f"{i:3d} {who} {e.get('tool', e.get('t', '?'))} {a[:cap]}\n      -> {'OK ' if e.get('ok', True) else 'ERR'} {r[:cap]}")
