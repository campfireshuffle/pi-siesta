# Savings

We took 131 long Claude Opus sessions from one heavy user's logs and simulated their first week with and without pi-siesta, at list prices.

| | Without | With | Saved |
|---|---|---|---|
| **Pi's default settings** | $7,183 | $5,381 | **$1,801 (25%)** |

**Why it grows:** without compaction, a conversation keeps getting bigger, and every break long enough to lose the cache means paying to resend all of it. pi-siesta resets the size during those breaks.

## When you'll save less

- **Short sessions:** pi-siesta leaves them alone. "Long" here means over about 240k tokens.
- **A lower automatic compaction limit:** in 95 sessions that compacted at 367k tokens instead of pi's default of about 984k, it saved 5%.
- **You don't come back:** the summary is wasted. That made 22 of the 131 sessions slightly more expensive, and they are counted above.

## How we worked it out

The simulation replays each session's logged requests twice under the same rules, with pi-siesta switched on in one. It assumes you would have sent the same messages either way, and that a compaction leaves 82k tokens, as in a real one we measured.

Tested against the logs as they were, it came within 3.3% of the real cost of all 648 sessions we had. An extension had stopped pi from refreshing the cache in many of these sessions, so the numbers above assume normal refreshes. Savings varied a lot between sessions: resampling them gives a likely range of $1,233 to $2,407.
