# pi-siesta

**Idle compaction for [pi](https://pi.dev), done right.** Like Claude Code's, but on any provider, and only when it's likely to save you money.

Step away from a long conversation and its prompt cache expires. Your next message then pays full price to resend everything. pi-siesta summarizes the conversation just before that happens, reading it from the cache while that is still cheap, so you come back to a short context.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/savings-dark.svg">
  <img alt="Total cost of a real session in the 81 minutes after a break: $3.50 with pi-siesta, and an estimated $6.65 without it." src="docs/images/savings-light.svg">
</picture>

In a simulation of 507 real sessions at pi's default compaction limit for 1M models, it cut the total cost by **about 21%**. If you already compact at a lower limit, expect much less. See [the numbers and method](docs/savings.md).

## Install

Requires pi 1.12 or newer. Every new pi release is [tested automatically](https://github.com/campfireshuffle/pi-siesta/issues/6).

```bash
pi install git:github.com/campfireshuffle/pi-siesta
```

Restart pi or run `/reload`. There is nothing to set up.

## Use

Step away. After at least 25 idle minutes, a conversation of 200,000 tokens or more is compacted, and you see:

```text
Compacted while idle · 212k → 31k tokens · turn off with "idleCompaction": false in settings.json
```

On models with a context window under 400,000 tokens, half the window is enough. Conversations that are unlikely to be worth compacting are left alone.

## Settings

The defaults suit most people. To change them, edit `~/.pi/agent/settings.json`:

```json
{ "idleCompaction": { "minTokens": 100000, "idleMinutes": 60 } }
```

Set `"idleCompaction": false` to turn it off. See [all settings](docs/settings.md).

## More

- [Savings](docs/savings.md)
- [Comparison with other extensions](docs/comparison.md)
- [How it works](docs/architecture.md)
- [Contributing](CONTRIBUTING.md)

> [!TIP]
> Want a calmer transcript too? [pi-galette](https://github.com/campfireshuffle/pi-galette) folds pi's thinking and tool calls into quiet one-line rows you can open with a click.
