#!/usr/bin/env python3
"""Print a raw episode transcript (not in git): python3 review/transcript.py <run> <participant> <episode> [cap] [argcap]
Reads bench/runs (read-only)."""
import json, sys, glob, os
RUNS = 'bench/runs'
def load(run, part, ep):
    d = glob.glob(f'{RUNS}/{run}/episodes/{part}/{ep}*/attempt-1')[0]
    return d, [json.loads(l) for l in open(d + '/transcript.jsonl')]
if __name__ == '__main__':
    run, part, ep = sys.argv[1:4]
    cap = int(sys.argv[4]) if len(sys.argv) > 4 else 500
    acap = int(sys.argv[5]) if len(sys.argv) > 5 else cap
    d, t = load(run, part, ep)
    res = json.load(open(d + '/result.json'))
    print('RESULT', res['status'], res['end'], 'score', res['score'], 'cause', json.dumps(res.get('cause'))[:400], 'usage', res.get('usage'), 'dollars', res.get('dollars'))
    for e in t:
        if 'turn' in e:
            print(f"\n== {e.get('agent','')} turn {e['turn']} out={e['used']['output'] if e.get('used') else '?'} in={(e['used']['input']+e['used']['cached']) if e.get('used') else '?'}")
            if e.get('text'): print('   SAYS:', e['text'][:cap])
            for c in e.get('calls', []): print('   CALL', c['name'], json.dumps(c['args'])[:acap])
        else:
            print(f"   {'ok ' if e.get('ok') else 'ERR'} {e.get('tool')}: {str(e.get('result'))[:cap]}")
