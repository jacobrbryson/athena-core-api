/**
 * Per-call LLM telemetry.
 *
 * Every routed call — success, error, invalid output, or fallback — is kept in
 * a small in-memory ring (for /llm/status) and written best-effort to the
 * `llm_call_log` table, which the nightly self-review reads. Logging must never
 * slow down or break a reply: inserts are fire-and-forget, and if the table
 * doesn't exist yet (migration not applied) DB logging switches itself off.
 */

const { AsyncLocalStorage } = require("node:async_hooks");
const perfTrace = require("../perfTrace");

const RING_SIZE = 200;
const ring = [];
let dbEnabled = process.env.LLM_TELEMETRY_DB !== "false";

// Deliberate testing against production — a smoke test after a deploy — is real
// traffic that answers a real request, but it is not a signal about how Athena
// is serving people, and treating it as one produces plan items about the
// tester's own fixtures (a 1x1 JPEG once read as a 25% vision error rate).
// Calls made inside runAsSmoke() are logged in full, with the task prefixed
// `smoke:`, and the self-review counts them separately instead of mixing them
// into the health metrics. Nothing is hidden: the row, the endpoint, the
// outcome and the error are all still there, and the report says how many were
// set aside.
const smokeContext = new AsyncLocalStorage();

/** Run fn (and everything it awaits) with model calls marked as smoke tests. */
function runAsSmoke(fn) {
	return smokeContext.run(true, fn);
}

function isSmoke() {
	return smokeContext.getStore() === true;
}

const SMOKE_PREFIX = "smoke:";
const TASK_COLUMN_CHARS = 24; // llm_call_log.task is VARCHAR(24)

function labelFor(task) {
	if (!isSmoke()) return task;
	return `${SMOKE_PREFIX}${task}`.slice(0, TASK_COLUMN_CHARS);
}

function pool() {
	return require("../../helpers/db");
}

/** A whole count or null: usage fields can be missing, strings or junk. */
function count(value) {
	const n = Number(value);
	return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

/**
 * The provider's usage report as { input, output, cached }, or null. Gemini
 * sends usageMetadata (thinking billed as output); OpenAI-compatible servers
 * send usage in either the chat-completions or the responses shape.
 */
function tokensFrom(usage) {
	if (!usage || typeof usage !== "object") return null;
	let input = null;
	let output = null;
	let cached = null;
	if ("promptTokenCount" in usage || "candidatesTokenCount" in usage) {
		input = count(usage.promptTokenCount);
		const out = (count(usage.candidatesTokenCount) || 0) + (count(usage.thoughtsTokenCount) || 0);
		output = out || count(usage.candidatesTokenCount);
		cached = count(usage.cachedContentTokenCount);
	} else {
		input = count(usage.prompt_tokens ?? usage.input_tokens);
		output = count(usage.completion_tokens ?? usage.output_tokens);
		cached = count(usage.prompt_tokens_details?.cached_tokens ?? usage.input_tokens_details?.cached_tokens);
	}
	return input === null && output === null ? null : { input, output, cached };
}

// Off once the insert says the token columns aren't there (0134 not applied):
// rows go in without them rather than not at all.
let tokenColumns = true;

function recordCall(entry) {
	const tokens = tokensFrom(entry.usage);
	const row = {
		at: Date.now(),
		task: labelFor(entry.task),
		endpointId: entry.endpointId,
		tier: entry.tier,
		model: entry.model || null,
		outcome: entry.outcome, // ok | error | invalid
		latencyMs: Math.round(entry.latencyMs || 0),
		attempt: entry.attempt || 0,
		inputChars: entry.inputChars || 0,
		outputChars: entry.outputChars || 0,
		error: entry.error ? String(entry.error).slice(0, 300) : null,
		audience: entry.audience || null,
		inputTokens: tokens?.input ?? null,
		outputTokens: tokens?.output ?? null,
		cachedTokens: tokens?.cached ?? null,
	};
	ring.push(row);
	if (ring.length > RING_SIZE) ring.shift();
	// The same call on the current turn's trace, if there is one (no I/O).
	try {
		perfTrace.llmCall(row);
	} catch {
		// never let tracing touch a model call
	}

	if (!dbEnabled) return;
	insert(row);
}

const BASE_COLUMNS = "task, endpoint_id, tier, model, outcome, latency_ms, attempt, input_chars, output_chars, error, audience";

function insert(row) {
	const values = [row.task, row.endpointId, row.tier, row.model, row.outcome, row.latencyMs, row.attempt, row.inputChars, row.outputChars, row.error, row.audience];
	const withTokens = tokenColumns;
	const sql = withTokens
		? `INSERT INTO llm_call_log (${BASE_COLUMNS}, input_tokens, output_tokens, cached_tokens) VALUES (${"?, ".repeat(13)}?)`
		: `INSERT INTO llm_call_log (${BASE_COLUMNS}) VALUES (${"?, ".repeat(10)}?)`;
	pool()
		.query(sql, withTokens ? [...values, row.inputTokens, row.outputTokens, row.cachedTokens] : values)
		.catch((err) => {
			if (err?.code === "ER_NO_SUCH_TABLE") {
				dbEnabled = false;
				console.warn("[llm] llm_call_log missing — run migrations; DB telemetry disabled.");
			} else if (withTokens && err?.code === "ER_BAD_FIELD_ERROR") {
				tokenColumns = false;
				console.warn("[llm] llm_call_log has no token columns — apply 0134; logging without them.");
				insert(row);
			}
		});
}

function recent(limit = 50) {
	return ring.slice(-limit);
}

module.exports = {
	recordCall,
	recent,
	tokensFrom,
	runAsSmoke,
	isSmoke,
	SMOKE_PREFIX,
	_disableDb: () => (dbEnabled = false),
};
