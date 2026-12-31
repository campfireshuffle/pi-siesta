import { type AssistantMessage, calculateCost, getCurrentSystemPrompt, type Usage } from "@earendil-works/pi-ai";
import {
	convertToLlm,
	DEFAULT_COMPACTION_SETTINGS,
	estimateTokens,
	type ExtensionAPI,
	type ExtensionContext,
	type SessionBeforeCompactEvent,
	serializeConversation,
} from "@earendil-works/pi-coding-agent";

type Reasoning = NonNullable<Parameters<ExtensionContext["modelRegistry"]["streamSimple"]>[2]>["reasoning"];

type Messages = ReturnType<ExtensionContext["sessionManager"]["buildSessionProjection"]>["messages"];

const MINUTE = 60_000;
/** Compact at 95% of the cache lifetime: after pi's own cache refresh (90%), with time left to send the request. */
const CACHE_LEAD = 0.95;
/** A timer this late means the computer slept. Skip, rather than compact in front of someone who just came back. */
const MAX_LATE_MS = MINUTE;
/** Timers can fire slightly before the clock reaches their time. */
const EARLY_MS = 100;
/** setTimeout fires at once above this. */
const MAX_DELAY_MS = 2 ** 31 - 1;
/** Assumed chance that someone comes back to a conversation left idle this long. A guess, not a measurement. */
const RETURN_PROBABILITY = 0.5;
/** Assumed output of a summary request, thinking included. */
const SUMMARY_TOKENS = 4000;

const PROMPT = `Stop working on the task and do not call any tools. Write a checkpoint summary of this whole conversation, so that another LLM can continue the work from it. The most recent messages will also be kept verbatim after your summary, so spend the detail on everything before them.

If the conversation starts with an earlier summary, fold it in: keep its facts and update its progress.

Use this EXACT format and reply with nothing else:

## Goal
[What the user is trying to accomplish]

## Constraints & Preferences
- [Requirements and preferences the user stated]

## Progress
### Done
- [x] [Completed work]

### In Progress
- [ ] [Current work]

### Blocked
- [Open problems, if any]

## Key Decisions
- **[Decision]**: [Rationale]

## Next Steps
1. [What should happen next]

## Critical Context
- [Data, examples and references needed to continue]

Be concise. Preserve exact file paths, function names and error messages.`;

export function readConfig(settings: object) {
	const { idleCompaction: raw, compaction } = settings as {
		idleCompaction?: boolean | { minTokens?: unknown; idleMinutes?: unknown };
		compaction?: { enabled?: boolean };
	};
	const own = typeof raw === "object" && raw !== null ? raw : {};
	const positive = (value: unknown) => (typeof value === "number" && value > 0 ? value : undefined);
	return {
		enabled: raw !== false && compaction?.enabled !== false,
		minTokens: positive(own.minTokens),
		idleMs: Math.min(positive(own.idleMinutes) ?? 25, 24 * 60) * MINUTE,
	};
}

/** The last request on this branch that the selected model could still have cached. */
function lastRequest({ model, sessionManager }: ExtensionContext) {
	let warmedAt: number | undefined;
	let entry = sessionManager.getLeafEntry();
	for (; model && entry; entry = entry.parentId ? sessionManager.getEntry(entry.parentId) : undefined) {
		if (entry.type === "compaction") return undefined;
		if (entry.type === "usage" && entry.kind === "cache_warm") warmedAt ??= Date.parse(entry.timestamp);
		if (entry.type !== "message" || entry.message.role !== "assistant") continue;
		const { provider, model: id, stopReason, timestamp, durationMs = 0, thinkingLevel } = entry.message;
		if (stopReason === "error" || stopReason === "aborted") continue;
		if (provider !== model.provider || id !== model.id) return undefined;
		const reasoning: Reasoning = thinkingLevel === "off" ? undefined : thinkingLevel;
		return { cacheUsedAt: warmedAt ?? timestamp, endedAt: timestamp + durationMs, reasoning };
	}
	return undefined;
}

/** When to compact, and until when the cache can still be read (0 if the model declares no cache lifetime). */
function plan(ctx: ExtensionContext, idleMs: number, long: boolean, activeAt: number) {
	const last = lastRequest(ctx);
	if (!last) return undefined;
	const ttlMs = (ctx.model?.promptCache?.[long ? "long" : "short"] ?? 0) * 1000;
	return {
		dueAt: Math.max(last.cacheUsedAt + ttlMs * CACHE_LEAD, Math.max(last.endedAt, activeAt) + idleMs),
		warmUntil: ttlMs && last.cacheUsedAt + ttlMs,
		reasoning: last.reasoning,
	};
}

/** Whether pi asks for the long cache lifetime. A value stored with the provider's credentials beats the process's. */
async function usesLongRetention({ model, modelRegistry }: ExtensionContext): Promise<boolean> {
	const auth = model?.promptCache && (await modelRegistry.getProviderAuth(model.provider).catch(() => undefined));
	return ((auth && auth.env?.PI_CACHE_RETENTION) || process.env.PI_CACHE_RETENTION) === "long";
}

/** Pi records a prompt section added mid-session last, but builds the prompt with it in its usual place. */
const sortLines = (text: string) => text.split("\n").sort().join("\n");

/** Tokens of recent messages that pi keeps as they are. It never cuts inside a message, so one huge message stays whole. */
function keptTokens(conversation: Messages, limit: number): number {
	let kept = 0;
	for (const message of conversation.toReversed()) {
		const tokens = estimateTokens(message);
		if (kept + tokens < limit) kept += tokens;
		else return message.role === "toolResult" ? kept : kept + tokens; // pi never starts the kept part at a tool result
	}
	return kept;
}

/** Whether the conversation is big enough, and compacting it now is likely cheaper than resending it later. */
function worthCompacting(ctx: ExtensionContext, warm: boolean, long: boolean, keepRecent: number, minTokens?: number) {
	const { model } = ctx;
	const total = ctx.getContextUsage()?.tokens;
	if (!model || !total) return false;
	const { messages } = ctx.sessionManager.buildSessionProjection();
	const estimate = (some: Messages) => some.reduce((sum, message) => sum + estimateTokens(message), 0);
	// A compaction cannot shrink the system prompt and tool declarations.
	const fixed = estimate(messages.filter((message) => message.role === "system"));
	const conversation = messages.filter((message) => message.role !== "system");
	const kept = keptTokens(conversation, keepRecent);
	if (kept > estimate(conversation) / 2) return false;
	if (total - fixed < (minTokens ?? Math.min(200_000, model.contextWindow / 2))) return false;
	if (minTokens !== undefined) return true; // an explicit size is the user's own cost decision

	const price = (tokens: Partial<Usage>) => {
		const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
		return calculateCost(model, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost, ...tokens }).total;
	};
	// Only models with a declared cache lifetime reliably bill a resend as a cache write.
	const resend = (tokens: number) =>
		price(model.promptCache && model.cost.cacheWrite ? { cacheWrite: tokens, cacheWrite1h: long ? tokens : 0 } : { input: tokens });
	const summary = warm
		? price({ cacheRead: total, output: SUMMARY_TOKENS })
		: price({ input: serializeConversation(convertToLlm(messages)).length / 4, output: SUMMARY_TOKENS });
	const saved = resend(total) - resend(fixed + kept + SUMMARY_TOKENS);
	return summary === 0 || saved * RETURN_PROBABILITY > summary; // free models still answer faster with less context
}

/** File lists in pi's own format. Pi drops the lists of extension-written compactions, so carry those over here. */
function fileLists({ preparation, branchEntries }: SessionBeforeCompactEvent) {
	const { read, written, edited } = preparation.fileOps;
	const previous = branchEntries.findLast((entry) => entry.type === "compaction")?.details as
		| { readFiles?: string[]; modifiedFiles?: string[] }
		| undefined;
	const modified = new Set([...(previous?.modifiedFiles ?? []), ...written, ...edited]);
	const readOnly = new Set([...(previous?.readFiles ?? []), ...read].filter((file) => !modified.has(file)));
	return { readFiles: [...readOnly].sort(), modifiedFiles: [...modified].sort() };
}

export default function siesta(pi: ExtensionAPI) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	/** Set while our own compaction starts, so /compact and pi's automatic compaction stay untouched. */
	let idleRun: { warm: boolean; reasoning: Reasoning } | undefined;
	/** A summary request that was paid for, until pi saves its summary and cost. */
	let unsaved: { reply: AssistantMessage; summary?: string } | undefined;
	/** The system prompt of the last run. An extension can replace it without changing the session. */
	let sentPrompt: string | undefined;
	/** False once a summary missed the cache or was not usable, so that it is not paid for again. */
	let cacheReadable = true;
	let long = false;
	/** Tells an arm() that waited for credentials whether a newer event replaced it. */
	let latest = 0;
	/** The last message or finished run, including aborted and failed runs. */
	let activeAt = 0;

	function cancel() {
		latest++;
		clearTimeout(timer);
	}

	function keepRecentTokens({ model }: ExtensionContext): number {
		const { compaction } = pi.getSettings();
		const own = compaction?.modelOverrides?.[`${model?.provider}/${model?.id}`];
		return own?.keepRecentTokens ?? compaction?.keepRecentTokens ?? DEFAULT_COMPACTION_SETTINGS.keepRecentTokens;
	}

	/** Whether repeating the last request can read the cache, and sends nothing that pi would hold back. */
	function repeatable(ctx: ExtensionContext): boolean {
		const { messages } = ctx.sessionManager.buildSessionProjection();
		const recorded = getCurrentSystemPrompt(convertToLlm(messages));
		if (sentPrompt !== undefined && sortLines(sentPrompt) !== sortLines(recorded)) return false;
		if (!pi.getSettings().images?.blockImages) return cacheReadable;
		const hasImage = convertToLlm(messages).some(
			({ content }) => Array.isArray(content) && content.some((block) => block.type === "image"),
		);
		return cacheReadable && !hasImage;
	}

	/** Records a summary request whose cost pi did not save, because its summary was not used. */
	function settleCost(savedSummary?: string) {
		const { reply, summary } = unsaved ?? {};
		unsaved = undefined;
		if (!reply?.usage.totalTokens || (summary && summary === savedSummary)) return;
		pi.appendUsage({ kind: "idle_compaction", provider: reply.provider, model: reply.model, usage: reply.usage });
	}

	/** Not awaited, because pi waits for event handlers and a credential lookup can hang. */
	function start(ctx: ExtensionContext) {
		arm(ctx).catch(() => {}); // the session was replaced while waiting
	}

	function restart(_event: unknown, ctx: ExtensionContext) {
		activeAt = Date.now();
		start(ctx);
	}

	async function arm(ctx: ExtensionContext) {
		cancel();
		const { enabled, idleMs } = readConfig(pi.getSettings());
		if (!enabled || !ctx.hasUI || !plan(ctx, idleMs, long, activeAt)) return;
		const own = latest;
		const retention = await usesLongRetention(ctx);
		if (own !== latest) return;
		long = retention;
		const due = plan(ctx, idleMs, long, activeAt)?.dueAt;
		if (due === undefined || due <= Date.now()) return;
		timer = setTimeout(() => {
			try {
				fire(ctx);
			} catch {
				// The session was replaced or disposed. An uncaught error here would end the process.
			}
		}, Math.min(due - Date.now(), MAX_DELAY_MS));
		timer.unref();
	}

	function fire(ctx: ExtensionContext) {
		const { enabled, minTokens, idleMs } = readConfig(pi.getSettings());
		const next = plan(ctx, idleMs, long, activeAt);
		if (!enabled || !next || !ctx.isIdle() || ctx.hasPendingMessages()) return;
		const now = Date.now();
		if (now < next.dueAt - EARLY_MS) return start(ctx); // pi refreshed the cache meanwhile
		if (now > next.dueAt + MAX_LATE_MS) return;
		const warm = now < next.warmUntil && repeatable(ctx);
		if (!worthCompacting(ctx, warm, long, keepRecentTokens(ctx), minTokens)) return;

		idleRun = { warm, reasoning: next.reasoning };
		ctx.compact({
			onComplete: ({ tokensBefore, estimatedTokensAfter = 0 }) => {
				idleRun = undefined;
				const size = (tokens: number) => `${Math.round(tokens / 1000)}k`;
				ctx.ui.notify(
					`Compacted while idle · ${size(tokensBefore)} → ${size(estimatedTokensAfter)} tokens · turn off with "idleCompaction": false in settings.json`,
				);
			},
			onError: () => {
				idleRun = undefined; // pi already shows the error
			},
		});
	}

	pi.on("session_start", (_event, ctx) => start(ctx));
	pi.on("agent_settled", restart);
	pi.on("input", restart);
	pi.on("model_select", (_event, ctx) => {
		cacheReadable = true;
		start(ctx);
	});
	pi.on("session_shutdown", cancel);
	pi.on("agent_start", (_event, ctx) => {
		sentPrompt = ctx.getSystemPrompt();
	});
	pi.on("session_compact", (event) => settleCost(event.compactionEntry.summary));
	pi.on("session_compact_failed", () => settleCost());

	// Pi's summarizer sends the conversation as new text, which no cache holds. While the cache is warm, repeat the last
	// request with the summary prompt added instead. Returning nothing hands over to pi's summarizer.
	pi.on("session_before_compact", async (event, ctx) => {
		const run = idleRun;
		idleRun = undefined;
		if (!run?.warm || !ctx.model) return;

		const messages = convertToLlm(ctx.sessionManager.buildSessionProjection().messages);
		messages.push({ role: "user", content: [{ type: "text", text: PROMPT }], timestamp: Date.now() });
		const reply = await ctx.modelRegistry
			.streamSimple(ctx.model, { messages }, {
				reasoning: run.reasoning,
				thinkingBudgets: pi.getSettings().thinkingBudgets,
				sessionId: ctx.sessionManager.getSessionId(),
				disableContinuation: true,
				signal: event.signal,
			})
			.result();
		unsaved = { reply };
		if (event.signal.aborted) return { cancel: true };
		if (reply.stopReason === "error") return;

		const { input, cacheRead, cacheWrite } = reply.usage;
		const text = reply.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n").trim();
		const usable = reply.stopReason === "stop" && text.includes("## Goal");
		cacheReadable = usable && cacheRead >= (input + cacheRead + cacheWrite) / 2;
		if (!usable) return;

		const files = fileLists(event);
		const list = (tag: string, paths: string[]) => (paths.length ? `\n\n<${tag}>\n${paths.join("\n")}\n</${tag}>` : "");
		const summary = text + list("read-files", files.readFiles) + list("modified-files", files.modifiedFiles);
		unsaved = { reply, summary };
		return {
			compaction: {
				summary,
				firstKeptEntryId: event.preparation.firstKeptEntryId,
				tokensBefore: event.preparation.tokensBefore,
				usage: reply.usage,
				details: files,
			},
		};
	});
}
