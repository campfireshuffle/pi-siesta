import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/compat";
import {
	createAgentSession,
	DefaultResourceLoader,
	type ExtensionFactory,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import siesta, { readConfig } from "./index.ts";

const SUMMARY = "## Goal\nCached summary";
const NATIVE = "## Goal\nNative summary";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Waits for something the timer does, and leaves the assertion that follows to report it if it never happens. */
async function until(done: () => boolean) {
	for (const end = Date.now() + 5000; !done() && Date.now() < end; ) await sleep(10);
}

/** A real pi session on pi's faux provider, which simulates a prompt cache per session ID. */
async function start(t: TestContext, options: { ttl?: number; longTtl?: number; env?: Record<string, string>; idleCompaction?: unknown; extra?: ExtensionFactory; settings?: object; keepRecentTokens?: number; cost?: number; contextWindow?: number } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "siesta-"));
	const faux = fauxProvider({ provider: "faux" });
	const rate = options.cost ?? 0;
	const cost = { input: 5, output: rate, cacheRead: 0.5, cacheWrite: 6.25 };
	const model = {
		...faux.getModel(),
		cost: options.cost === undefined ? faux.getModel().cost : cost,
		contextWindow: options.contextWindow ?? 200_000,
		promptCache: options.ttl ? { short: options.ttl, long: options.longTtl } : undefined,
	};
	const requests: { cached: boolean; images: boolean }[] = [];
	const state = { summary: SUMMARY, delay: 0, authDelay: 0, hangAuth: () => {} };
	faux.setResponses(
		Array.from({ length: 20 }, () => async (context, request) => {
			const text = JSON.stringify(context.messages.at(-1));
			const cached = request?.cacheRetention !== "none";
			if (state.delay) await sleep(state.delay);
			requests.push({ cached, images: JSON.stringify(context.messages).includes('"image"') });
			if (text.includes("checkpoint summary of this whole conversation")) return fauxAssistantMessage(state.summary);
			return fauxAssistantMessage(cached ? "ok" : NATIVE);
		}),
	);
	// Like pi's built-in providers, pass on the environment stored with the credential.
	let hang = false;
	faux.provider.auth.apiKey!.resolve = async ({ credential }) => {
		if (hang) await new Promise(() => {});
		if (state.authDelay) await sleep(state.authDelay);
		return { auth: { apiKey: credential?.key }, env: credential?.env };
	};
	state.hangAuth = () => {
		hang = true;
	};
	const credential = { type: "api_key", key: "test", env: options.env };
	writeFileSync(join(dir, "auth.json"), JSON.stringify({ faux: credential }));
	const modelRuntime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null });
	modelRuntime.registerNativeProvider(faux.provider);
	const settingsManager = SettingsManager.inMemory({
		compaction: { keepRecentTokens: options.keepRecentTokens ?? 1 },
		...options.settings,
		idleCompaction: options.idleCompaction ?? { minTokens: 1000, idleMinutes: 0.005 },
	} as object);
	const resourceLoader = new DefaultResourceLoader({
		cwd: dir,
		agentDir: dir,
		settingsManager,
		noSkills: true,
		noContextFiles: true,
		extensionFactories: [siesta, ...(options.extra ? [options.extra] : [])],
	});
	await resourceLoader.reload();
	const { session } = await createAgentSession({
		cwd: dir,
		agentDir: dir,
		model,
		modelRuntime,
		settingsManager,
		resourceLoader,
		sessionManager: SessionManager.inMemory(dir),
	});
	t.after(async () => {
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
	});
	const errors: string[] = [];
	const ui = { notify() {}, setStatus() {} } as never;
	await session.bindExtensions({ uiContext: ui, mode: "rpc", onError: (error) => errors.push(error.error) });
	const compactions = () => session.sessionManager.getEntries().filter((entry) => entry.type === "compaction");
	return { session, requests, state, errors, compactions };
}

/** Summary requests paid for outside a saved compaction. */
const recorded = (session: { sessionManager: SessionManager }) =>
	session.sessionManager.getEntries().filter((entry) => entry.type === "usage" && entry.kind === "idle_compaction").length;

/** An 8×8 PNG. Pi drops images it cannot decode. */
const RED_SQUARE =
	"iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC";

const LONG = "word ".repeat(4000);

test("a warm cache is read for the summary, just before it expires", async (t) => {
	const { session, requests, compactions, errors } = await start(t, { ttl: 2 });
	await session.prompt(LONG);
	await session.prompt("short");
	await sleep(1500);
	assert.equal(compactions().length, 0);
	await until(() => compactions().length > 0);
	const [compaction] = compactions();
	assert.match(compaction.summary, /Cached summary/);
	assert.ok(compaction.usage!.cacheRead > 4000, "summary request reads the conversation from the cache");
	assert.equal(compaction.usage!.input, 0);
	assert.ok(requests.every((request) => request.cached));
	assert.deepEqual(errors, []);

	await sleep(1200);
	assert.equal(compactions().length, 1, "one compaction per idle stretch");
	await session.prompt("next");
	assert.ok(session.getContextUsage()!.tokens! < 4000);
});

test("waits until pi stops refreshing the cache, then still reads it", async (t) => {
	// A fake clock, because pi refreshes no cache that lasts 10 seconds or less.
	t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
	const { session, compactions } = await start(t, {
		ttl: 300,
		cost: 25,
		contextWindow: 1_000_000,
		idleCompaction: { minTokens: 1000, idleMinutes: 25 },
	});
	await session.prompt(LONG.repeat(40)); // big enough for pi to find refreshing worth its cost
	await session.prompt("short");
	const refreshes = () => session.sessionManager.getEntries().filter((entry) => entry.type === "usage" && entry.kind === "cache_warm");
	let pi = session.cacheWarmingStatus?.state;
	for (let seconds = 0; seconds < 3 * 3600 && !compactions().length; seconds += 5) {
		pi = session.cacheWarmingStatus?.state;
		t.mock.timers.tick(5000);
		for (let i = 0; i < 5; i++) await new Promise(setImmediate);
	}
	assert.ok(refreshes().length > 0, "pi refreshed the cache and recorded it");
	assert.equal(compactions().length, 1);
	assert.equal(pi, "inactive", "pi had stopped refreshing");
	assert.match(compactions()[0].summary, /Cached summary/);
});

test("the cache lifetime follows PI_CACHE_RETENTION stored with the provider", async (t) => {
	const { session, compactions } = await start(t, { ttl: 2, longTtl: 4, env: { PI_CACHE_RETENTION: "long" } });
	await session.prompt(LONG);
	await session.prompt("short");
	await sleep(2500);
	assert.equal(compactions().length, 0);
	await until(() => compactions().length > 0);
	assert.match(compactions()[0].summary, /Cached summary/);
});

test("without a declared cache lifetime, pi's summarizer runs after the idle time", async (t) => {
	const { session, compactions } = await start(t);
	await session.prompt(LONG);
	await session.prompt("short");
	await until(() => compactions().length > 0);
	assert.match(compactions()[0].summary, /Native summary/);
});

test("a reply that is not a summary falls back to pi's summarizer and is still billed", async (t) => {
	const { session, state, compactions } = await start(t, { ttl: 2 });
	state.summary = "Sure, continuing the task!";
	await session.prompt(LONG);
	await session.prompt("short");
	await until(() => compactions().length > 0);
	assert.match(compactions()[0].summary, /Native summary/);
	assert.equal(recorded(session), 1);
	await session.prompt(LONG);
	await session.prompt("short");
	await until(() => compactions().length > 1);
	assert.equal(compactions().length, 2);
	assert.equal(recorded(session), 1, "not tried and paid for again");
});

test("small conversations, and a large system prompt alone, are left alone", async (t) => {
	const bigPrompt: ExtensionFactory = (pi) => {
		pi.on("before_agent_start", (event) => {
			event.systemPromptOptions.sections = { ...event.systemPromptOptions.sections, big: LONG };
		});
	};
	const { session, compactions } = await start(t, { extra: bigPrompt });
	await session.prompt("hi");
	await session.prompt("short");
	await sleep(600);
	assert.ok(session.getContextUsage()!.tokens! > 5000);
	assert.equal(compactions().length, 0);
});

test("by default, compacts only when resending later likely costs more", async (t) => {
	const long = "word ".repeat(100_000); // 125k tokens
	for (const [output, expected] of [[25, 1], [500, 0]]) {
		const { session, compactions } = await start(t, {
			ttl: 2,
			cost: output,
			idleCompaction: { idleMinutes: 0.005 },
		});
		await session.prompt(long);
		await session.prompt("short");
		await sleep(2400);
		assert.equal(compactions().length, expected, `output at $${output}/M`);
	}
});

test("a timer that fires slightly early still compacts", async (t) => {
	const { setTimeout: real } = globalThis;
	const early = (run: () => void, ms = 0) => real(run, ms > 200 ? ms - 3 : ms);
	t.mock.method(globalThis, "setTimeout", early as typeof setTimeout);
	const { session, state, compactions } = await start(t, { ttl: 1 });
	state.authDelay = 20;
	await session.prompt(LONG);
	await session.prompt("short");
	await until(() => compactions().length > 0);
	assert.equal(compactions().length, 1);
});

test("a new message restarts the idle time, and /compact keeps pi's summarizer", async (t) => {
	const { session, compactions } = await start(t, { ttl: 2 });
	await session.prompt(LONG);
	await sleep(1200);
	await session.prompt("short");
	await sleep(1200);
	assert.equal(compactions().length, 0);
	await session.compact();
	assert.match(compactions()[0].summary, /Native summary/);
});

test("a summary that another extension replaces or cancels is still recorded", async (t) => {
	for (const result of [{ cancel: true }, "replace"] as const) {
		const other: ExtensionFactory = (pi) => {
			pi.on("session_before_compact", ({ preparation: { firstKeptEntryId, tokensBefore } }) =>
				result === "replace" ? { compaction: { summary: "Other", firstKeptEntryId, tokensBefore } } : result,
			);
		};
		const { session } = await start(t, { ttl: 2, extra: other });
		await session.prompt(LONG);
		await session.prompt("short");
		await until(() => recorded(session) > 0);
		assert.equal(recorded(session), 1);
	}
});

test("left alone when pi would keep most of it", async (t) => {
	const cases = [
		{ keepRecentTokens: 20_000, prompts: [LONG, "short"] }, // nothing before the kept part
		{ keepRecentTokens: 100, prompts: ["hello", LONG] }, // one huge message, kept whole
	];
	for (const { prompts, ...options } of cases) {
		const failed: ExtensionFactory = (pi) => {
			pi.on("session_compact_failed", () => assert.fail("pi showed an error"));
		};
		const { session, compactions, errors } = await start(t, { ...options, extra: failed });
		for (const prompt of prompts) await session.prompt(prompt);
		await sleep(500);
		assert.equal(compactions().length, 0);
		assert.deepEqual(errors, []);
	}
});

test("blocked images are not sent", async (t) => {
	const { session, requests, compactions } = await start(t, { ttl: 2, settings: { images: { blockImages: true } } });
	await session.prompt(LONG, { images: [{ type: "image", data: RED_SQUARE, mimeType: "image/png" }] });
	await session.prompt("short");
	await until(() => compactions().length > 0);
	assert.match(compactions()[0].summary, /Native summary/);
	assert.ok(requests.every((request) => !request.images));
});

test("a system prompt replaced by an extension uses pi's summarizer", async (t) => {
	const replace: ExtensionFactory = (pi) => {
		pi.on("before_agent_start", (event) => ({ systemPrompt: `${event.systemPrompt}\nTalk like a pirate.` }));
	};
	const { session, compactions } = await start(t, { ttl: 2, extra: replace });
	await session.prompt(LONG);
	await session.prompt("short");
	await until(() => compactions().length > 0);
	assert.match(compactions()[0].summary, /Native summary/);
	assert.equal(recorded(session), 0);
});

test("a prompt section added mid-session, such as a new AGENTS.md, still reads the cache", async (t) => {
	let turn = 0;
	const addSection: ExtensionFactory = (pi) => {
		pi.on("before_agent_start", (event) => {
			// Pi builds the prompt with "early" first, but the session records it last.
			event.systemPromptOptions.sections = turn++ ? { early: "new", late: "old" } : { late: "old" };
		});
	};
	const { session, compactions } = await start(t, { ttl: 2, extra: addSection });
	await session.prompt(LONG);
	await session.prompt("short");
	await until(() => compactions().length > 0);
	assert.match(compactions()[0].summary, /Cached summary/);
});

test("a credential lookup that hangs does not hold up the session", async (t) => {
	const hangWhenDone: ExtensionFactory = (pi) => {
		pi.on("agent_end", () => state.hangAuth());
	};
	const { session, state } = await start(t, { ttl: 2, extra: hangWhenDone });
	const settled = await Promise.race([session.prompt("hi").then(() => true), sleep(1000)]);
	assert.equal(settled, true);
});

test("a session disposed without a shutdown event does not crash the process", async (t) => {
	const { session } = await start(t);
	await session.prompt(LONG);
	session.dispose();
	await sleep(500); // an uncaught error in the timer would fail this test
});

test("an aborted turn restarts the idle time", async (t) => {
	const { session, state, compactions } = await start(t, { idleCompaction: { minTokens: 1000, idleMinutes: 0.01 } });
	await session.prompt(LONG);
	await session.prompt("short");
	await sleep(450);
	state.delay = 100;
	const aborted = session.prompt("rephrase");
	await sleep(50);
	await session.abort();
	await aborted;
	state.delay = 0;
	await sleep(400);
	assert.equal(compactions().length, 0);
	await until(() => compactions().length > 0);
	assert.equal(compactions().length, 1);
});

test("settings", async (t) => {
	assert.deepEqual(readConfig({}), { enabled: true, minTokens: undefined, idleMs: 25 * 60_000 });
	assert.equal(readConfig({ idleCompaction: false }).enabled, false);
	assert.equal(readConfig({ compaction: { enabled: false } }).enabled, false);
	assert.deepEqual(readConfig({ idleCompaction: { minTokens: -1, idleMinutes: "x" } }), readConfig({}));

	const { session, compactions } = await start(t, { idleCompaction: false });
	await session.prompt(LONG);
	await session.prompt("short");
	await sleep(500);
	assert.equal(compactions().length, 0);
});
