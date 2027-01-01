# Contributing

You need Node.js 22.19 or newer.

```bash
npm install
npm run check   # types
npm test        # about 10 seconds
pi -e .         # try your copy in pi
```

The tests run real pi sessions on pi's faux provider, which simulates a prompt cache. They need no API key and cost nothing.

## Before you open a pull request

- Read [docs/architecture.md](docs/architecture.md), and update it if you change how something works.
- Add a test for changed behavior.
- Use only pi's documented extension API, and nothing specific to one provider.
- Keep it small. A new setting needs a case the defaults can't cover.

## Check the cache for real

The faux provider can't show whether a real provider accepts the cached prefix. If you change the summary request, test it on a model with a declared cache lifetime. This costs a little.

1. In an empty folder, create `.pi/settings.json`:

   ```json
   {
     "idleCompaction": { "minTokens": 2000, "idleMinutes": 0.1 },
     "compaction": { "keepRecentTokens": 1 }
   }
   ```

2. Start pi there with `pi -e /path/to/pi-siesta --model anthropic/claude-haiku-5-5`, and trust the folder.
3. Paste a few thousand words, wait for the reply, then send one more short message.
4. Wait about five minutes. In the session file, the `compaction` entry's `usage.cacheRead` should be close to `tokensBefore`.

## Releasing

1. In a pull request, set the version in `package.json` with `npm version <version> --no-git-tag-version` and add it to `CHANGELOG.md`.
2. After merging, run `gh release create v<version>`. GitHub then tests it and publishes it to npm.
