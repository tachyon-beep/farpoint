# Results, December 2026

Three OpenAI models at medium reasoning effort, standard assistance, on generated scenarios. 60 is the score of a plain scripted flight with full assistance, 100 the stated bound. Total spending 138.60 dollars.

The score is the field `score` of a mission's report: from 0 to 60 in proportion up to the scripted result, from 60 to 100 up to the bound, never above, minus 20 for each own crew member lost. Example: a tanker flight delivers 6,969 kg where the scripted one delivers 2,865 and the bound is 32,000. That scale goes by ratio, so 60 + 40 x ln(6969 / 2865) / ln(32000 / 2865) = 74.7. The factors for assistance and realism of the fixed missions do not apply.

Every episode finished on the first attempt: none was invalid, excluded, interrupted or repeated. Two of the 216 ended at the limit of 250 replies.

**Check it:** scores in `data/2026-12.csv`, logs of all 216 flights in `data/2026-12-logs.jsonl.gz`. `npm run audit -- final` (or `screen`, `rescreen`, `teams`) checks out the simulator of that run, flies every log again and compares all states and scores.

## Held-out comparison

Rules fixed beforehand in `protocol.md`, which also lists one deviation and one flaw. Six families, eight instances each, played once.

|                     | gpt-6.2-sol | gpt-6-luna | Difference (95% interval) |
| ------------------- | ----------- | ---------- | ------------------------- |
| **All**             | **69.8**    | **25.1**   | **+44.8 (33.5 to 56.1)**  |
| tanker, level 4     | 58.0        | 6.1        | +51.9 (22.3 to 81.4)      |
| castaways, level 4  | 58.2        | 18.8       | +39.4 (-2.7 to 81.5)      |
| prospector, level 5 | 84.8        | 38.9       | +45.9 (18.4 to 73.5)      |
| shield, level 4     | 41.3        | 0.0        | +41.3 (4.4 to 78.2)       |
| stricken, level 5   | 82.2        | 68.5       | +13.7 (-8.4 to 35.9)      |
| convoy, level 5     | 94.6        | 18.1       | +76.5 (45.0 to 108.1)     |

Only the first row is a claim; the families are secondary.

## Cost effectiveness of gpt-6.3-astra

Exploratory: the 24 screening instances at level 4, not held out.

|                           | gpt-6.3-astra | gpt-6.2-sol | gpt-6-luna |
| ------------------------- | ------------- | ----------- | ---------- |
| Mean score                | 87.0          | 78.3        | 17.7       |
| Dollars per mission       | 2.39          | 0.72        | 0.06       |
| Missions below 30 points  | 1 of 24       | 2 of 24     | 18 of 24   |
| Own crew lost             | 0             | 3           | 0          |
| Output tokens per mission | 8,100         | 16,000      | 36,300     |

- Astra minus Sol: +8.6 points (-2.4 to 19.7), not established by 24 pairs.
- Its price per token is 4 times Sol's, its cost per mission 3.3 times, since it writes half as much.
- The gap is largest in `castaways` (+17) and `tanker` (+19), and nil in `stricken` and `convoy`.

## Teams

Exploratory: gpt-6.2-sol on four `convoy` and four `stricken` instances at level 4.

|                     | One agent | One agent switching roles | Three agents, divided information |
| ------------------- | --------- | ------------------------- | --------------------------------- |
| Mean score          | 90.9      | 90.9                      | 87.9                              |
| Dollars per mission | 0.28      | 0.28                      | 1.18                              |
| Tool calls          | 72        | 88                        | 300                               |

No difference is established, and no equality either (one agent minus divided team: +3.1, -2.3 to 8.5). The team cost four times as much. Both families are close to the ceiling for this model, so they leave a team little to gain.

## What this shows and what it does not

- The scenarios separate a strong from a weak model by a wide margin and with few missions.
- They do not separate two strong models with 24 missions.
- `convoy` is too easy for strong models even at level 5. `stricken` separates models least.
- A few zeros move the means of `tanker` and `shield`. In the held-out run five of the six zeros of gpt-6.2-sol there came from the moved deadline and one from a failed engine; in the screening, engine failures were the main cause.
- Three models of one maker, one effort setting, one attempt per instance.
