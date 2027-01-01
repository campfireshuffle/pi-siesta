# Comparison

Extensions that compact idle pi conversations, from their source and READMEs, January 2027.

| Extension | When it compacts | Smallest conversation | Summary read from the cache |
|---|---|---|---|
| **pi-siesta** 0.1.1 | Just before the cache expires, after 25+ idle minutes, and only if likely to save money | 200k tokens, or half the window | Yes |
| [pi-cached-compaction](https://github.com/nicobailon/pi-cached-compaction) 0.2.0 | 20 seconds before the cache expires | 140k | Yes |
| [pi-cache-keeper](https://github.com/ngvoicu/pi-cache-keeper) 0.18.0 | 20 seconds before the cache expires | 140k | Yes |
| [pi-hot-idle-compaction](https://github.com/lytedev/pi-hot-idle-compaction) 0.1.1 | At least a minute before the cache expires | 250k | Yes |
| [pi-cc-compaction](https://github.com/tarnish233/pi-cc-compaction) 0.3.1 | At 75% of the cache lifetime, for caches of an hour or more | 100k | Yes |
| [shardrunner/pi-idle-compact](https://github.com/shardrunner/pi-idle-compact) | Once, when you ask: after 28 idle minutes on OpenAI, 57 on others | Any | Yes |
| [pi-idle-compact](https://github.com/pandysp/pi-idle-compact) 0.3.2 | 20 seconds before the cache expires, or after 60 idle minutes on Codex | Any | No |
| [@yuzhi535/pi-idlecompact](https://github.com/yuzhi535/pi-idlecompact) 0.1.1 | After 30 idle minutes | 200k | No |
| [@indexyz/pi-idle-compression](https://www.npmjs.com/package/@indexyz/pi-idle-compression) 0.2.0 | After 50 idle minutes | 20k | No |
| [@nothumanwork/pi-idle-compaction](https://www.npmjs.com/package/@nothumanwork/pi-idle-compaction) 0.1.0 | After 5 idle minutes | 150k | No |
| [pi-controlled-compactor](https://github.com/LocalhostRonin/pi-controlled-compactor) 0.1.5 | After 60 idle minutes, once turned on | 50k | No |
| [hakimzulkufli/pi-auto-compact](https://github.com/hakimzulkufli/pi-auto-compact) | After the cache expires, at a time learned from your usage | 3× the messages pi keeps | No |
| [nplez1/pi-smart-compaction](https://github.com/nplez1/pi-smart-compaction) | When you come back, if the cache has expired | 60k | No |
| [pi-idle-check](https://github.com/jwiegley/pi-idle-check) 0.1.0 | Asks you when you come back | 5% of the window | No |

## Which to choose

- **pi-siesta:** you want idle compaction only, with nothing to set up, and no compaction that is unlikely to pay off.
- **pi-cached-compaction** or **pi-cache-keeper:** you also want `/compact` and automatic compaction to read the cache, or cached summaries on OpenAI without setup.
- **pi-hot-idle-compaction:** you also want old tool output dropped, and don't mind tuning it.
- **pi-cc-compaction:** you want all compaction to work like Claude Code's.

On Pi Roam, which pi-siesta doesn't support, try [mitsuhiko/pi-compaction](https://github.com/mitsuhiko/pi-compaction). It also checks whether compacting pays off.

## Other kinds of compaction

These change how a summary is made, not when an idle conversation is compacted:

- **No model call:** [pi-vcc](https://github.com/sting8k/pi-vcc), [pi-tuck](https://github.com/galyavin/pi-tuck), [transparent-compact-pi](https://github.com/felixwoolford/transparent-compact-pi)
- **Memory and recall:** [pi-observational-memory](https://github.com/elpapi42/pi-observational-memory), [pi-blackhole](https://github.com/k0valik/pi-blackhole), [pi-smart-compact](https://github.com/alpertarhan/pi-smart-compact)
- **Written in the background:** [pi-async-compaction](https://github.com/almogdepaz/pi-async-compaction), [@ethanthoma/pi-compact](https://github.com/ethanthoma/pi-compact), [pi-precompact](https://github.com/patlux/pi-precompact)
- **A cheaper or separate model:** [pi-compaction-model](https://github.com/JMHSV/pi-compaction-model), [pi-compaction-control](https://github.com/aalexren/pi-compaction-control)
- **Cached summaries for self-hosted models:** [pi-prefix-cache-compaction](https://github.com/jagdeepsinghdev/pi-prefix-cache-compaction), [pi-kv-compact](https://github.com/BgPiUg/pi-kv-compact)

Extensions that write their own summaries can clash with pi-siesta. See [limits](settings.md#limits).
