#!/usr/bin/env python3
"""For every episode of the strong models that scored under 5: the events that explain it (raw runs, read-only)."""
import json, glob, re
RUNS = 'bench/runs'
for f in sorted(glob.glob(f'{RUNS}/*/episodes/gpt-6.[23]-*/*/attempt-1/result.json')):
    r = json.load(open(f))
    if r.get('score', 0) >= 5: continue
    d = f.rsplit('/', 1)[0]; p = f.split('/')
    ev = [json.loads(l) for l in open(d + '/events.jsonl')]
    txt = [json.dumps(e) for e in ev]
    keep = [t for t in txt if re.search(r'anomaly|directive|mission_failed|destroyed|lost|autopilot_failed|out of propellant', t, re.I)]
    last = json.loads(open(d + '/transcript.jsonl').read().strip().splitlines()[-2])
    fin = [c for c in last.get('calls', []) if c['name'] == 'finish_mission']
    print(f"\n### {p[-6]} {p[-4]} {p[-3]} score {r['score']} end={r['end']} cause={(r.get('cause') or {}).get('id')} launches={r['report']['usage']['launches']} value={r['report'].get('scenario',{}).get('value')}")
    for t in keep[:7]: print('   ', t[:330])
    if fin: print('    SUMMARY:', str(fin[0]['args'].get('summary'))[:600])
