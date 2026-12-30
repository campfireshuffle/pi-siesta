# Architecture

The extension is one file, `index.ts`: one timer, and one hook that writes the summary. It uses only pi's public extension API.

```text
input / agent_settled / session_start / model_select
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
- `idleMinutes` after the last message or run, including aborted and failed runs.

Pi refreshes at 90% of the lifetime. At 95%, either a refresh has moved the due time, or pi has stopped warming and the cache is about to expire. Pi stops after about 30 idle minutes, or sooner when it expects to save less than $0.05.

The lifetime is the model's `promptCache.short`, or `promptCache.long` with `PI_CACHE_RETENTION=long`. A value stored in the `env` of the provider's credentials wins over the process environment, as in pi. Without a lifetime, only `idleMinutes` counts and the cache is treated as cold.

The default `idleMinutes` of 25 is short enough to catch a 30-minute cache that pi doesn't refresh.

A timer more than a minute late means the computer slept, so it does nothing: compacting then would get in the way of someone who just came back.

## Reading the cache

Pi's summarizer sends the conversation as new text with caching off, so it always pays the full input price. The hook instead sends what the next turn would send, plus one user message:

- **Messages:** `buildSessionProjection()` through `convertToLlm()`, which is how pi builds its own requests. System messages in the projection carry the prompt and tool declarations.
- **Session ID, thinking level and thinking budgets:** the same as the last request, since any of them can be part of the cache key.
- **`disableContinuation`:** keeps the provider's conversation state untouched, as pi's cache refreshes do.

No tool choice or output limit is set, because changing them can miss the cache.

The cached path is skipped, and pi's summarizer runs instead, when:

- An extension replaced the system prompt, because pi applies that only while sending.
- `images.blockImages` is on and the conversation has images, because repeating it would send them.
- The reply is an error, is cut off, calls a tool, or has no `## Goal` heading.

A request that was paid for but not used is recorded with `appendUsage()`, also when another extension replaces our summary or cancels the compaction.

Requests changed by another extension's `context` or `before_provider_request` hook can miss the cache. If less than half the prompt was read from it, or the reply was not usable, `cacheReadable` turns the cached path off until the model changes or the session restarts.

Only compactions started by the timer take this path. `/compact` and pi's automatic compaction are untouched.

## Cost check

`worthCompacting()` runs when the timer fires, with the model's prices from pi, including price tiers and one-hour cache writes:

```text
(resend whole context − resend compacted context) × 0.5 > summary request
```

- **0.5** is the assumed chance that you come back. It is a guess, not a measurement.
- **Compacted context** is the system prompt and tools, the recent messages pi keeps (20,000 tokens by default), and 4,000 for the summary.
- **Summary request** is a cache read of the whole context when warm, or the serialized conversation at input price when cold, plus 4,000 output tokens.

Free models skip the check. So does an explicit `minTokens`.

Claude Opus 5.6 at list prices, with a warm cache and no system prompt counted:

| Context | Summary | Saved on return | Break-even chance of returning |
|---|---|---|---|
| 50K | $0.09 | $0.08 | never |
| 100K | $0.10 | $0.33 | 30% |
| 200K | $0.12 | $0.83 | 14% |

Whatever the settings, nothing happens if pi would keep more than half of the conversation. Pi never cuts inside a message, so one huge recent message stays whole and compacting would save nothing.

The size minimum leaves out the system prompt and tools, because compaction can't shrink them. Otherwise a session with many tools would compact after every pause.

## Overhead

After each run: one settings read, a short walk back to the last reply, and one timer, which never keeps pi from exiting. The conversation is only read when the timer fires. In a session of 50,000 messages, the first took 0.14 ms and the second about 0.1 s, on a Mac.
