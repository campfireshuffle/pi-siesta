# pi-siesta

**Idle compaction for [pi](https://pi.dev), done right.** Like Claude Code's, but on any provider, and only when it's likely to save you money.

Step away from a long conversation and its prompt cache expires. Your next message then pays full price to resend everything. pi-siesta summarizes the conversation just before that happens, reading it from the cache while that is still cheap, so you come back to a short context.

- **Cheap:** in a live test on Claude Haiku, 99% of the summary request was read from the cache.
- **Careful:** it does the math at your model's prices first, and leaves the conversation alone if compacting is unlikely to pay off.
- **Small:** one file, no dependencies, no setup. It uses only pi's official extension API.

## Install

Requires pi 1.11 or newer.

```bash
pi install git:github.com/campfireshuffle/pi-siesta
```

Restart pi or run `/reload`. There is nothing to set up.

## What to expect

After at least 25 idle minutes, a large conversation is compacted and you see:

```text
Compacted while idle · 212k → 31k tokens · turn off with "idleCompaction": false in settings.json
```

It leaves a conversation alone when:

- It has under 200,000 tokens, or under half the context window if that is smaller. The system prompt and tools don't count.
- Compacting is unlikely to save money at your model's prices.
- Your computer was asleep when it was due.

It works with any model. The summary is cheapest on models with a declared cache lifetime, because it is read from the cache. In pi 1.11 those are the Claude models from Anthropic, GitHub Copilot and Radius. On other models, pi writes the summary at the normal input price.

## Settings

The defaults suit most people. To change them, edit `~/.pi/agent/settings.json`, or `.pi/settings.json` in a project:

```json
{ "idleCompaction": { "minTokens": 100000, "idleMinutes": 60 } }
```

| Setting | Default | What it does |
|---|---|---|
| `minTokens` | 200,000, or half the window if smaller | Smallest conversation to compact. Setting it turns off the cost check. |
| `idleMinutes` | 25 | Shortest idle time before compacting. |

To turn it off, set `"idleCompaction": false`. It is also off when pi's automatic compaction is off.

If your provider documents a cache lifetime that pi doesn't know, declare it in seconds in `~/.pi/agent/models.json`. Pi will then also keep that cache warm when it expects that to pay off.

```json
{
  "providers": {
    "my-provider": {
      "modelOverrides": { "my-model": { "promptCache": { "short": 1800 } } }
    }
  }
}
```

## Comparison

From each package's source and README, December 2026:

| | pi-siesta 0.1.0 | [pi-cache-keeper](https://www.npmjs.com/package/pi-cache-keeper) 0.18.0 | [pi-idle-compact](https://www.npmjs.com/package/pi-idle-compact) 0.3.2 | [@indexyz/pi-idle-compression](https://www.npmjs.com/package/@indexyz/pi-idle-compression) 0.2.0 | [@nothumanwork/pi-idle-compaction](https://www.npmjs.com/package/@nothumanwork/pi-idle-compaction) 0.1.0 |
|---|---|---|---|---|---|
| **Compacts** | Before the cache expires, after 25+ idle minutes | Before the cache expires | Before the cache expires | After 50 idle minutes, or at cache expiry if set | After 5 idle minutes |
| **Reads the summary from the cache** | Yes | Yes | No | No | No |
| **Models with no known cache lifetime** | After 25 idle minutes | Left alone | Codex after 60 minutes, others left alone | After 50 idle minutes | After 5 idle minutes |
| **Smallest conversation** | 200k tokens or half the window | 140k tokens | Any | 20k tokens | 150k tokens |
| **Skips it when unlikely to save money** | Yes | No | No | No | No |
| **If the cache already expired** | Sends your message as is | Sends your message as is | Compacts first, then sends | Sends your message as is | Sends your message as is |
| **Also does** | Nothing else | Cached `/compact`, cache warming, price data, footer countdown | Nothing else | Per-model settings, status command | Nothing else |

Choose **pi-cache-keeper** if you want cached summaries on OpenAI and Codex without setup, or a cached `/compact`. Choose **pi-siesta** if you only want idle compaction, on any provider, with nothing to configure.

> [!TIP]
> Want a calmer transcript too? [pi-galette](https://github.com/campfireshuffle/pi-galette) folds pi's thinking and tool calls into quiet one-line rows you can open with a click.

## More

- [How it works](docs/architecture.md)
- [Contributing](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)

MIT licensed.
