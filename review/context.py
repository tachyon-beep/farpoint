#!/usr/bin/env python3
"""Did the harness shorten old tool results (src/eval/runner.ts trim, 600,000 characters)? Estimated from raw transcripts:
characters of all tool results and call arguments so far, per agent. Also the largest prompt (tokens) per episode."""
import json, glob, collections, statistics as st
RUNS = 'bench/runs'
out = collections.defaultdict(list)
for f in sorted(glob.glob(f'{RUNS}/*/episodes/*/*/attempt-1/transcript.jsonl')):
    p = f.split('/'); run, part, ep = p[-6], p[-4], p[-3]
    if run == 'smoke': continue
    size = collections.Counter(); peak = 0; agent = None
    for l in open(f):
        e = json.loads(l)
        if 'turn' in e:
            agent = e['agent']
            size[agent] += len(e.get('text') or '') + len(json.dumps(e.get('calls', [])))
            u = e.get('used')
            if u: peak = max(peak, u['input'] + u['cached'] + u['cacheWrite'])
        else:
            size[e.get('agent', agent)] += len(str(e.get('result')))
    score = json.load(open(f.replace('transcript.jsonl', 'result.json'))).get('score')
    fam = ep.split('-')[0]
    out[(run, part, fam, 'divided' if 'divided' in ep else 'switching' if 'switching' in ep else 'solo')].append((max(size.values()), peak, score))
print('run participant family arrangement | n | episodes over 600k chars (trim active) | median chars | max prompt tokens')
for k, v in sorted(out.items()):
    over = sum(1 for s, _, _ in v if s > 600000)
    print(*k, '|', len(v), '|', over, '|', int(st.median(s for s, _, _ in v)), '|', max(p for _, p, _ in v))
