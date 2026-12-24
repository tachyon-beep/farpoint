#!/usr/bin/env python3
"""Ending cause recorded by the harness for each raw episode (reads the owner's raw runs, read-only)."""
import json, glob, sys
RUNS = 'bench/runs'
runs = sys.argv[1:] or ['screen', 'rescreen', 'final', 'teams']
for run in runs:
    for f in sorted(glob.glob(f'{RUNS}/{run}/episodes/*/*/attempt-1/result.json')):
        r = json.load(open(f)); p = f.split('/')
        c = r.get('cause') or {}
        rep = r.get('report', {})
        print(run, p[-4], p[-3], 'score', r.get('score'), '|', r.get('end'), '|', c.get('id'), '|', str(c.get('evidence'))[:150], '| crewLost', len(rep.get('crewLost', [])), '| failed', rep.get('failed'))
