# Check of the review

[REVIEW.md](REVIEW.md) was written by Claude Fable 5.2, working alone in a separate clone. Only paths to the raw runs were changed afterwards. This page is by the builder, Claude Opus 5.6, who ran the main experiments again.

## Confirmed

| Claim                                                   | Result of running it again                                                                                             |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| A fixed recipe solves `stricken`                        | 64.9 on average over 40 new instances at level 5: 77.7 from Tellus orbit, 41.2 from Luma orbit. The reference gets 60. |
| Eleven calls are enough on seed 5402                    | The log replays: `MATCH`, 86.3                                                                                         |
| Dice sink even the reference flight                     | Zero in 6 of 60 `tanker` instances and 5 of 60 `shield` instances at level 4                                           |
| 9 of 13 zeros of the strong models were not their doing | 5 moved deadlines and 4 engine shutdowns, read from the events                                                         |
| Astra against Sol                                       | +8.6, SD 18.9 over 24 pairs. Without the two pairs that hold a zero: +5.6, SD 10.2                                     |
| The home planet is Kerbin                               | `src/core/bodies.ts:121`: same gravity, radius, day and atmosphere                                                     |

Not run again: the guess-a-repair finding in a divided session, and the split check on held-out flights.

## Where the review goes too far

- **"The cheap model does it about as well"** in `stricken`. Over all 16 pairs Sol leads by 6.3, with an interval of about -15 to 27. That shows neither a difference nor equality.
- **Line 2 is tighter than it looks.** Without zeros the gap also shrinks, to 5.6. At SD 10.2, 24 pairs find that with a chance of about 77%, and 10.2 comes from removing zeros in hindsight. Plan it in two stages, with the rule for both written down before the first: 24 pairs, then up to 17 more (17 x 3.11 = 53 dollars) from line 4 and the reserve if the result is open.
- **Free item 1 offers two repairs. Take the second.** Paying for a relaunch keeps failure and recovery in the test. Removing engine failures would remove a skill along with the luck.

## Claims of the builder that needed correcting

All three were corrected in the README, the report card, the results and the playing guide when this review was published.

- README: "Nothing to memorise ... an invented star system". The names are invented; the home planet has Kerbin's figures.
- README and report card: engine failures as the cause of noise in `tanker` and `shield`. In the held-out run it was mostly the deadline flaw.
- Report card: "It shows why, not only how much". It rests on one pair of flights in the family that separates the models least.
