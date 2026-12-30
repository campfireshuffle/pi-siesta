# Comparison

How pi-siesta compares with other idle compaction extensions for pi. From each package's source and README, December 2026:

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
