import { calculateCost, type Usage } from "@earendil-works/pi-ai";
import {
	convertToLlm,
	estimateTokens,
	type ExtensionAPI,
	type ExtensionContext,
	type SessionBeforeCompactEvent,
	serializeConversation,
} from "@earendil-works/pi-coding-agent";

type Reasoning = NonNullable<Parameters<ExtensionContext["modelRegistry"]["streamSimple"]>[2]>["reasoning"];

const MINUTE = 60_000;
/** Compact at 95% of the cache lifetime: after pi's own cache refresh (90%), with time left to send the request. */
const CACHE_LEAD = 0.95;
/** A timer this late means the computer slept. Skip, rather than compact in front of someone who just came back. */
const MAX_LATE_MS = MINUTE;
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

/** Whether the conversation is big enough, and compacting it now is likely cheaper than resending it later. */
function worthCompacting(ctx: ExtensionContext, warm: boolean, long: boolean, minTokens?: number): boolean {
	const { model } = ctx;
	const total = ctx.getContextUsage()?.tokens;
	if (!model || !total) return false;
	const { messages } = ctx.sessionManager.buildSessionProjection();
	// A compaction cannot shrink the system prompt and tool declarations.
	const fixed = messages.reduce((sum, message) => sum + (message.role === "system" ? estimateTokens(message) : 0), 0);
	if (total - fixed < (minTokens ?? Math.min(200_000, model.contextWindow / 2))) return false;
	if (minTokens !== undefined) return true; // an explicit size is the user's own cost decision

	const price = (tokens: Partial<Usage>) => {
		const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
		return calculateCost(model, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost, ...tokens }).total;
	};
	const resend = (tokens: number) =>
		price(model.cost.cacheWrite ? { cacheWrite: tokens, cacheWrite1h: long ? tokens : 0 } : { input: tokens });
	const summary = warm
		? price({ cacheRead: total, output: SUMMARY_TOKENS })
		: price({ input: serializeConversation(convertToLlm(messages)).length / 4, output: SUMMARY_TOKENS });
	const saved = resend(total) - resend(fixed + 20_000 + SUMMARY_TOKENS); // pi keeps 20k recent tokens by default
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
	let idleRun: { warmUntil: number; reasoning: Reasoning } | undefined;
	/** False once a summary missed the cache, for example because another extension rewrites requests. */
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
		}, due - Date.now());
		timer.unref();
	}

	function fire(ctx: ExtensionContext) {
		const { enabled, minTokens, idleMs } = readConfig(pi.getSettings());
		const next = plan(ctx, idleMs, long, activeAt);
		if (!enabled || !next || !ctx.isIdle() || ctx.hasPendingMessages()) return;
		const now = Date.now();
		if (now < next.dueAt) return start(ctx); // pi refreshed the cache meanwhile
		if (now > next.dueAt + MAX_LATE_MS) return;
		if (!worthCompacting(ctx, cacheReadable && now < next.warmUntil, long, minTokens)) return;

		idleRun = next;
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

	// Pi's summarizer sends the conversation as new text, which no cache holds. While the cache is warm, repeat the last
	// request with the summary prompt added instead. Returning nothing hands over to pi's summarizer.
	pi.on("session_before_compact", async (event, ctx) => {
		const run = idleRun;
		idleRun = undefined;
		if (!run || !ctx.model || !cacheReadable || Date.now() >= run.warmUntil) return;

		const messages = convertToLlm(ctx.sessionManager.buildSessionProjection().messages);
		messages.push({ role: "user", content: [{ type: "text", text: PROMPT }], timestamp: Date.now() });
		const reply = await ctx.modelRegistry
			.streamSimple(ctx.model, { messages }, {
				reasoning: run.reasoning,
				sessionId: ctx.sessionManager.getSessionId(),
				disableContinuation: true,
				signal: event.signal,
			})
			.result();
		if (event.signal.aborted) return { cancel: true };

		const { input, cacheRead, cacheWrite } = reply.usage;
		if (reply.stopReason !== "error") cacheReadable = cacheRead >= (input + cacheRead + cacheWrite) / 2;
		const text = reply.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n").trim();
		if (reply.stopReason !== "stop" || !text.includes("## Goal")) {
			// The reply is not used, but it was paid for.
			pi.appendUsage({ kind: "idle_compaction", provider: reply.provider, model: reply.model, usage: reply.usage });
			return;
		}

		const files = fileLists(event);
		const list = (tag: string, paths: string[]) => (paths.length ? `\n\n<${tag}>\n${paths.join("\n")}\n</${tag}>` : "");
		return {
			compaction: {
				summary: text + list("read-files", files.readFiles) + list("modified-files", files.modifiedFiles),
				firstKeptEntryId: event.preparation.firstKeptEntryId,
				tokensBefore: event.preparation.tokensBefore,
				usage: reply.usage,
				details: files,
			},
		};
	});
}
