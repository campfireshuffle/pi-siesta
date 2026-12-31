# Savings

How much pi-siesta saves depends mostly on how big your conversations get. These numbers come from one heavy user's sessions, at list prices.

## One real session

The chart in the README follows a Claude Opus 5.6 conversation that pi-siesta compacted from 275k to 82k tokens. Its owner came back almost 4 hours later.

| | With pi-siesta | Without (estimated) |
|---|---|---|
| Summary | $0.24 | none |
| After the first reply | $0.67 | $1.39 |
| After 81 minutes | $3.50 | $6.65 |

"With" is what pi recorded. "Without" adds the 192k tokens that compaction removed back to every request, at the cache read or cache write price that request paid. The jump near the end is a second break that outlasted the cache. The chart stops where the longer conversation would have reached this user's automatic compaction limit.

## Many sessions

We also simulated 648 past sessions from December 2026, almost all on Claude Opus, with and without pi-siesta:

| Pi compacts by itself at | Sessions | Without | Saved | Likely range |
|---|---|---|---|---|
| **About 984k tokens** (pi's default for 1M models) | 507 | $9,975 | $2,092 (21%) | $1,357 to $2,912 |
| **367k tokens** (a lower limit this user set) | 141 | $2,869 | $32 (1%) | $17 to $48 |

- **A low automatic compaction limit does most of the same work.** If you set one, expect small savings.
- **It doesn't always pay off.** pi-siesta compacted 77 of these sessions, and 27 of them would have cost more with it. Usually nobody came back, so the summary was wasted.
- **Only cost is measured.** A summary also loses detail, and the simulation can't show that.

## Method

The simulation goes through each session's recorded requests twice under the same rules, once with pi-siesta's timing, size minimum and cost check. Request sizes, times and replies come from the log. It assumes:

- 38k tokens of system prompt and tools, and 82k tokens left after an idle compaction, as in the session above.
- 9,500 output tokens per summary, and $0.80 for each of pi's automatic compactions.
- You would have sent the same messages either way.

Without pi-siesta, the simulated total is within 3.3% of the cost pi recorded. The likely range covers 90% of 4,000 random resamples of the compacted sessions.
