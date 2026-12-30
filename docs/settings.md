# Settings

The defaults suit most people. To change them, edit `~/.pi/agent/settings.json`, or `.pi/settings.json` in a project:

```json
{ "idleCompaction": { "minTokens": 100000, "idleMinutes": 60 } }
```

| Setting | Default | What it does |
|---|---|---|
| `minTokens` | 200,000, or half the context window if smaller | Smallest conversation to compact, not counting the system prompt and tools. Setting it turns off the cost check. |
| `idleMinutes` | 25 | Shortest idle time before compacting. |

To turn it off, set `"idleCompaction": false`. It is also off when pi's automatic compaction is off.

## Pi's cache settings

pi-siesta follows these, so you don't need to repeat them:

| Pi setting | Effect on pi-siesta |
|---|---|
| `"cacheWarming": "idle"` (pi's default) | Pi can refresh the cache for up to 30 idle minutes, when it expects that to pay off. Compaction waits until it stops. On cheap models such as Haiku, pi doesn't, so the cache expires first. |
| `"cacheWarming": "off"` or `"streaming"` | A 5-minute cache expires before the 25 minutes are up, so pi writes the summary at the normal input price. |
| `PI_CACHE_RETENTION=long` | Claude's cache lasts an hour, and compaction runs after about 57 minutes. Anthropic charges more to write this cache. |

## Declare a cache lifetime

The summary can only be read from the cache on models with a declared cache lifetime. In pi 1.11 those are the Claude models from Anthropic, GitHub Copilot and Radius. On other models, pi writes the summary at the normal input price after `idleMinutes`.

If your provider documents a lifetime, declare it in seconds in `~/.pi/agent/models.json`:

```json
{
  "providers": {
    "my-provider": {
      "modelOverrides": { "my-model": { "promptCache": { "short": 1800 } } }
    }
  }
}
```

Pi will then also keep that cache warm when it expects that to pay off. Don't guess a lifetime: if it is too long, a summary can miss the cache and cost the full input price.

**Codex** is worth declaring. Pi lists no lifetime for it, but in our one test, on `gpt-6-luna`, the cache was still there after 26 minutes.

## Limits

- **Virtual models**, which pick another model for each request, are not compacted while idle.
- **Extensions that write their own summaries**, such as `pi-vcc`: pi keeps the summary of the extension that loads last, so one of the two is wasted. Turn off one of them.
