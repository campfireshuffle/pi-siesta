# Architecture

The extension is one file, `index.ts`: one timer, and one hook that writes the summary. It uses only pi's public extension API.

```text
agent_settled / session_start / model_select
        │
        ▼
      arm() ── one timer, set to plan().dueAt
        │
        ▼
      fire() ── cache refreshed meanwhile? ──► arm() again
        │   ─── busy, too late, too small, not worth it? ──► stop
        ▼
  ctx.compact()
        │
        ▼
session_before_compact
        ├─ cache warm ──► repeat the last request + summary prompt ──► pi saves our summary
        └─ otherwise ───► return nothing ──► pi's summarizer
```

## Timing

`plan()` works out the due time from the session each time, so no state goes stale when pi refreshes the cache or you move in the tree. The due time is the later of:

- 95% of the cache lifetime after its last use. The last use is the latest assistant request, or pi's latest `cache_warm` usage entry after it.
- `idleMinutes` after the last reply ended.

Pi refreshes at 90% of the lifetime. At 95%, either a refresh has moved the due time, or pi has stopped warming and the cache is about to expire. Pi stops after about 30 idle minutes, or sooner when it expects to save less than $0.05.

The lifetime is the model's `promptCache.short`, or `promptCache.long` with `PI_CACHE_RETENTION=long`. A value stored in the `env` of the provider's credentials wins over the process environment, as in pi. Without a lifetime, only `idleMinutes` counts and the cache is treated as cold.

The default `idleMinutes` of 25 is short enough to catch a 30-minute cache that pi doesn't refresh.

A timer more than a minute late means the computer slept, so it does nothing: compacting then would get in the way of someone who just came back.

## Reading the cache

Pi's summarizer sends the conversation as new text with caching off, so it always pays the full input price. The hook instead sends what the next turn would send, plus one user message:

- **Messages:** `buildSessionProjection()` through `convertToLlm()`, which is how pi builds its own requests. System messages in the projection carry the prompt and tool declarations.
- **Session ID and thinking level:** the same as the last request, since either can be part of the cache key.
- **`disableContinuation`:** keeps the provider's conversation state untouched, as pi's cache refreshes do.

No tool choice or output limit is set, because changing them can miss the cache.

The hook returns nothing, which hands over to pi's summarizer, when the reply is an error, is cut off, calls a tool, or has no `## Goal` heading. The rejected request is recorded with `appendUsage()`, so its cost still counts.

Requests changed by another extension's `context` or `before_provider_request` hook can miss the cache. If less than half the prompt was read from it, `cacheReadable` turns the cached path off until the model changes or the session restarts.

Only compactions started by the timer take this path. `/compact` and pi's automatic compaction are untouched.

## Cost check

`worthCompacting()` runs when the timer fires, with the model's prices from pi, including price tiers and one-hour cache writes:

```text
(resend whole context − resend compacted context) × 0.5 > summary request
```

- **0.5** is the assumed chance that you come back. It is a guess, not a measurement.
- **Compacted context** is the system prompt and tools, 20,000 recent tokens, and 4,000 for the summary.
- **Summary request** is a cache read of the whole context when warm, or the serialized conversation at input price when cold, plus 4,000 output tokens.

Free models skip the check. So does an explicit `minTokens`.

Claude Opus 5.6 at list prices, with a warm cache and no system prompt counted:

| Context | Summary | Saved on return | Break-even chance of returning |
|---|---|---|---|
| 50K | $0.09 | $0.08 | never |
| 100K | $0.10 | $0.33 | 30% |
| 200K | $0.12 | $0.83 | 14% |

The size minimum leaves out the system prompt and tools, because compaction can't shrink them. Otherwise a session with many tools would compact after every pause.

## Overhead

After each run: one settings read, a short walk back to the last reply, and one timer, which never keeps pi from exiting. The conversation is only read when the timer fires.

## Differences from Claude Code

| | Claude Code | pi-siesta |
|---|---|---|
| Cache | Only on the one-hour cache | Any declared lifetime, or none |
| Idle time | About 54 minutes | At least 25 minutes, then the end of pi's warming |
| Minimum size | 200,000 tokens | 200,000 tokens, or half the window if smaller |
| Cost check | None documented | Yes |

Sources: Claude Code's [`idleCompaction` setting](https://code.claude.com/docs/en/settings-reference#idlecompaction) and [announcement](https://claude.com/changelog/claude-code-idle-compaction).
