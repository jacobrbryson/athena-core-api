/**
 * The action layer: how Athena does something instead of only saying it.
 *
 * Every tool Athena had before this was a `get_`. She could tell you your 2pm
 * collided with your flight and could not move the 2pm. This module is the
 * actuator, and its whole design is about keeping the human as the one who
 * decides.
 *
 * ## Why proposals and not tool calls
 *
 * The chat path drives the model through a structured-output schema
 * (controllers/prompt.js RESPONSE_SCHEMA), not function calling. So Athena
 * cannot invoke anything: she can only fill in a `proposed_action` field, and
 * the backend decides what — if anything — that becomes. The gate is
 * structural rather than a rule the model is asked to follow, which matters
 * because model output is untrusted input. Prompt injection through a
 * calendar event title can at most cause a proposal the person is shown and
 * declines; it cannot cause an execution.
 *
 *     model reply ──► propose() ──► athena_action(pending) ──► the person
 *                        │                                        │
 *              registry.normalize()                          confirm()
 *              (untrusted -> vouched)                             │
 *                                                            execute()
 *
 * ## The four gates every execution passes
 *
 *   1. The action id is in the registry. Unknown ids are dropped, never run.
 *   2. `normalize()` vouched for the exact params stored on the row. What the
 *      person approves is that json, not the sentence Athena said about it.
 *   3. Live access still holds, re-checked at execute time and not inherited
 *      from whenever the proposal was made (security/access.js).
 *   4. The pending -> executing transition is a guarded UPDATE. A proposal
 *      executes exactly once, however many times Approve is pressed.
 *
 * Standing approvals skip gate 4's human, never gates 1-3, and never the
 * audit row. They change who pressed the button, not whether the press is
 * recorded.
 */

const { randomUUID } = require("node:crypto");
const pool = require("../../helpers/db");
const access = require("../../security/access");
const consent = require("../consent");
const credentials = require("../credentials");
const family = require("../family");
const registry = require("./registry");

/**
 * How long a proposal stays approvable.
 *
 * Short on purpose. "Put the dentist in for 2pm" means nothing tomorrow, and
 * a proposal the person never noticed must not sit there waiting to be
 * approved out of context. Expired proposals are re-proposed as new rows, so
 * the cost of being strict is one extra sentence from Athena.
 */
const PROPOSAL_TTL_MS = 15 * 60 * 1000;

/**
 * How far back an identical request counts as the same one.
 *
 * 2026-10-11: with a standing approval, "want me to put Taylor's house on
 * your calendar?" had already added it, and "yes please" added it again; the
 * same day an investigation issue was opened twice. Nobody asks for the same
 * event, reminder or issue twice in a few hours on purpose, so a repeat inside
 * this window is answered with the one already there instead of a second.
 */
const REPEAT_WINDOW_HOURS = 6;

/** Rows a person may still act on, newest first. */
const PENDING_COLUMNS = `uuid, action_id, params, rationale, summary, status,
	approval, result_ref, error, created_at, expires_at, decided_at, executed_at`;

function failure(message, status, code) {
	return Object.assign(new Error(message), { status, code });
}

/**
 * Append to the existing access audit.
 *
 * `subject` is the profile, `action` the verb, and `detail` the registry
 * action id — stored in the audit's `actor` column, which is the only free
 * text the table has. This is a deliberate off-label use: the full record of
 * what happened lives in `athena_action`, and this row exists so that a
 * single scan of the access audit shows Athena acting at all, next to every
 * other access event. Keep passing the action id so that scan stays readable.
 *
 * Deliberately best-effort at the edges but never skipped: an audit write
 * that throws must not roll back an execution that already happened at the
 * provider, because the provider's record would then be the only one. A
 * failure here is logged loudly instead.
 */
async function audit(subject, action, detail = null) {
	try {
		await pool.query(
			"INSERT INTO athena_access_audit (subject, action, actor) VALUES (?, ?, ?)",
			[String(subject).slice(0, 255), action.slice(0, 40), detail ? String(detail).slice(0, 255) : null]
		);
	} catch (err) {
		console.error("[actions] AUDIT WRITE FAILED", action, subject, err.message);
	}
}

function publicAction(row) {
	return {
		uuid: row.uuid,
		action_id: row.action_id,
		label: registry.get(row.action_id)?.label || row.action_id,
		// Stored at propose time, so the audit shows the sentence the person
		// actually read even if summarize() is reworded later.
		summary: row.summary,
		rationale: row.rationale,
		params: typeof row.params === "string" ? safeJson(row.params) : row.params,
		status: row.status,
		approval: row.approval,
		reversible: registry.get(row.action_id)?.reversible ?? false,
		result_ref: row.result_ref,
		error: row.error,
		created_at: row.created_at,
		expires_at: row.expires_at,
		executed_at: row.executed_at,
	};
}

function safeJson(text) {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

// ---------------------------------------------------------------------------
// What Athena is allowed to propose right now
// ---------------------------------------------------------------------------

/**
 * The actions this person can actually be offered, with the reason any are
 * missing. Offering an action whose provider isn't linked only teaches the
 * model to propose something that will fail in front of the person.
 *
 * Never throws: a failure here costs Athena her actions for one turn, not the
 * reply. It fails closed — an unreadable consent or credential list means
 * no actions, not all of them.
 */
async function availableFor(profileId) {
	if (!profileId) return [];
	let linked = new Set();
	let consented = false;
	try {
		const rows = await credentials.list(profileId);
		linked = new Set(
			(rows || []).filter((r) => r.status === "active").map((r) => r.provider)
		);
	} catch (err) {
		console.warn("[actions] credential list failed:", err.message);
		return [];
	}
	try {
		consented = await consent.hasConsentForProfile(profileId, "action_authority");
	} catch {
		return [];
	}
	const eligible = registry.ACTIONS.filter((a) => {
		if (a.consentType === "action_authority" && !consented) return false;
		if (a.provider && !linked.has(a.provider)) return false;
		return true;
	});
	// An action may narrow who it is offered to beyond consent and linking
	// (availableTo). It can only remove an action, never add one, and a check
	// that throws removes it — fails closed like everything above.
	const open = await Promise.all(
		eligible.map((a) =>
			a.availableTo ? Promise.resolve(a.availableTo(profileId)).then(Boolean, () => false) : true
		)
	);
	return eligible.filter((_, i) => open[i]);
}

/**
 * The prompt block naming what she can propose and how to fill it in.
 *
 * Returns null when there is nothing available, which is the common case for
 * a child session or an unconsented family — and a null block is how she
 * stays silent about actions she cannot take, rather than offering them and
 * failing.
 */
function promptBlock(actions, { standing = [] } = {}) {
	if (!actions || !actions.length) return null;
	const standingIds = new Set(standing);
	const lines = [
		"# Things you can DO (not just say)",
		"",
		"You cannot perform any of these yourself. You propose one and the person",
		"approves or declines it — so never claim it is done, and never say you",
		'have "already" done it. Say what you are about to propose, in one',
		'sentence, in your `response` (e.g. "Want me to put that on your',
		'calendar?"), and put the structured proposal in `proposed_action`.',
		"",
		"Propose at most ONE action per reply, and only when the person actually",
		"asked for something to change. A question about what is already there is",
		"answered by reading, which needs no approval. If you are unsure what they",
		"want, ask in `response` and propose nothing.",
		"",
		"Offer first, then propose. When there is more than one reasonable way to do",
		"it, or what you can do is not exactly what they asked for, say the options",
		"in `response` (\"I can put an alert on your calendar for 7, or remind you",
		"when you pull into the driveway — which?\") and propose nothing. Propose",
		"once they have chosen, with any change they asked for (\"the calendar, but",
		"make it 2:00\" is a 2:00 event).",
		"",
		"Never leave them at \"I can't\". When none of these does exactly what they",
		"asked, say so in one clause and offer the nearest thing that does work —",
		"each action below lists its nearest alternatives — or ask the one question",
		"that would let you do it.",
		"",
	];
	for (const action of actions) {
		lines.push(`## ${action.id}`);
		lines.push(action.describe);
		lines.push(action.jsonParams ? "Parameters, all written as one JSON object in the string `params.params_json`:" : "Parameters:");
		for (const [name, description] of Object.entries(action.params)) {
			lines.push(`- ${name}: ${description}`);
		}
		if (action.alternatives) lines.push(`If this doesn't fit: ${action.alternatives}`);
		if (standingIds.has(action.id)) {
			lines.push(
				"They gave you a standing approval for this: proposing it DOES it, the moment you",
				"reply, with no card to approve. So never ask \"want me to…?\" and propose in the",
				"same reply — either ask and propose nothing, or propose and say you're doing it."
			);
		}
		lines.push("");
	}
	lines.push(
		"Shape: `proposed_action: { id, params: { ... }, rationale, supersedes }`.",
		"`rationale` is one short line on why, shown to the person on the approval",
		"card. `supersedes` is only for replacing a card that is still waiting on",
		"them (listed below when there is one): put its uuid there and the old card",
		"is withdrawn when the new one appears.",
		"Omit `proposed_action` entirely when you are not proposing anything."
	);
	return lines.join("\n");
}

/**
 * The cards still waiting on this person, so a reply can refer to one — and
 * replace it ("make it 2:00") instead of stacking a second card beside it.
 * Null when there are none. The summaries are the stored sentences the person
 * is reading on the cards, not anything the model wrote this turn.
 */
function pendingBlock(pending) {
	if (!pending || !pending.length) return null;
	const lines = [
		"# Cards waiting on the person right now",
		"They can see these and haven't answered yet. If they ask for a change to",
		"one, propose the corrected version with `supersedes` set to its uuid.",
		"Don't propose the same thing again without `supersedes`.",
		"",
	];
	for (const p of pending.slice(0, 5)) {
		lines.push(`- ${p.uuid} (${p.action_id}): ${p.summary}`);
	}
	return lines.join("\n");
}

/**
 * What she has already done for this person in the last few hours, so "yes
 * please" after a standing execution is acknowledged rather than proposed a
 * second time. Null when there is nothing. Stored summaries only.
 */
function recentBlock(recent) {
	const done = (recent || []).filter(
		(r) => r.status === "done" && Date.now() - new Date(r.created_at).getTime() < REPEAT_WINDOW_HOURS * 3600000
	);
	if (!done.length) return null;
	const lines = [
		"# Already done in the last few hours",
		"These have happened. Never propose one of them again: if the person says yes,",
		"thanks or asks for it again, tell them it's already done.",
		"",
	];
	for (const r of done.slice(0, 8)) lines.push(`- ${r.summary}`);
	return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Propose
// ---------------------------------------------------------------------------

/**
 * Turn an untrusted `proposed_action` from a model reply into a real pending
 * proposal, or nothing.
 *
 * Returns null for every "she shouldn't have proposed that" case rather than
 * throwing, because none of them should cost the person their reply: the
 * reply is already written and the proposal is an extra. The reasons are
 * logged, and the nightly review reads them as a prompt problem.
 *
 * Executes immediately, without a card, only when the person has granted a
 * standing authority for that exact action.
 */
async function propose(profileId, sessionId, raw, ctx = {}) {
	const { proposal, rejected, repeat } = await attempt(profileId, sessionId, raw, ctx);
	if (rejected?.thrown) throw rejected.thrown;
	return proposal || repeat || null;
}

/**
 * propose(), but saying why when there is no proposal.
 *
 *   { proposal, rejected: null }                 a card (or a standing execution)
 *   { proposal: null, rejected: { stage, reason } }
 *
 * The chat path uses the reason to repair or offer something else instead of
 * ending on "scratch that" (2026-10-09: a place reminder for "home" was
 * rejected with exactly what was missing, and the person heard only that it
 * failed). The reason is our own text from normalize() or the provider's
 * error — it is shown to the model as information, and anything it proposes
 * next comes back through here like any other proposal. Nothing about a
 * rejection loosens a gate.
 *
 * `ctx.askFirst` asks with a card even under a standing approval: in a group
 * conversation anyone in the room could be the one asking (owner, 2026-12-12:
 * "only you"). It can only add a tap, never take one away.
 *
 * A standing execution that fails at the provider is returned as the failed
 * proposal (status "failed", error set) with `rejected` filled in, and the
 * original error is kept on `rejected.thrown` so propose() still throws.
 *
 *   { proposal: null, rejected: null, repeat }  the same thing is already done
 *                                               or waiting (see earlierCopy)
 */
async function attempt(profileId, sessionId, raw, ctx = {}) {
	const reject = (stage, reason, extra = {}) => ({
		proposal: null,
		rejected: { stage, reason: String(reason || "").slice(0, 300), ...extra },
	});
	if (!profileId || !raw || typeof raw !== "object") return reject("shape", "No proposal");

	const action = registry.get(raw.id);
	// A direct action (registry DIRECT_ACTIONS) runs only from a person's own
	// click via perform(). One named in a proposal is refused as if it did not
	// exist: the model was never told about it and must not be able to reach it.
	if (!action || action.direct) {
		console.warn("[actions] model proposed an unknown action:", raw.id);
		return reject("unknown", `There is no action called "${String(raw.id).slice(0, 60)}"`);
	}

	// Re-derive availability rather than trusting that the prompt only offered
	// what was allowed. A model can name an action it was never told about.
	const available = await availableFor(profileId);
	if (!available.some((a) => a.id === action.id)) {
		console.warn(`[actions] ${action.id} proposed but not available to profile ${profileId}`);
		return reject("unavailable", `${action.label} isn't available to this person`, { actionId: action.id });
	}

	let params;
	let sentParams = raw.params;
	try {
		sentParams = registry.withJsonParams(action, raw.params);
		// Awaited because a descriptor may need to look something up to vouch
		// for a param (remind_at_place resolves a place against the person's
		// own points of interest). profileId is the caller's, never the model's.
		params = await action.normalize(sentParams, { ...ctx, profileId });
	} catch (err) {
		// The interesting failure. A model that keeps proposing invalid params
		// is a prompt bug, and this line is where it shows up.
		// The param NAMES the model sent, never their values: enough to see a
		// field filled under the wrong name, without logging what the person said.
		const sent = Object.keys(sentParams && typeof sentParams === "object" ? sentParams : {}).join(",") || "none";
		console.warn(`[actions] ${action.id} params rejected (sent: ${sent}): ${err.message}`);
		return reject("params", err.message, {
			actionId: action.id,
			// A descriptor's note to the model on how to fix it, kept apart from
			// the reason a person may be shown. Display text only, like the reason.
			...(typeof err.hint === "string" ? { hint: err.hint.slice(0, 300) } : {}),
		});
	}

	// After normalize, so "the same" is judged on what would actually run, not
	// on how the model happened to word it this time. Only ever prevents a
	// write; a repeat that is still pending is the card already on screen.
	const repeat = await earlierCopy(profileId, action, params);
	if (repeat) {
		console.info(`[actions] ${action.id} repeats ${repeat.uuid} (${repeat.status}); not doing it twice`);
		return { proposal: null, rejected: null, repeat };
	}

	const summary = action.summarize(params);
	const uuid = randomUUID();
	const authority = action.standing && !ctx.askFirst ? await liveAuthority(profileId, action.id) : null;

	await pool.query(
		`INSERT INTO athena_action
			(uuid, profile_id, session_id, action_id, params, rationale, summary, status, expires_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', DATE_ADD(NOW(), INTERVAL ? SECOND))`,
		[
			uuid,
			profileId,
			sessionId || null,
			action.id,
			JSON.stringify(params),
			typeof raw.rationale === "string" ? raw.rationale.slice(0, 500) : null,
			summary.slice(0, 500),
			Math.round(PROPOSAL_TTL_MS / 1000),
		]
	);
	await audit(profileId, "action_proposed", action.id);

	// Only once the replacement exists, so a rejected correction never costs
	// the person the card they already had.
	const superseded = await supersede(profileId, raw.supersedes, uuid);

	if (authority) {
		// A standing approval stands in for the person's finger on the button.
		// It goes through the identical execute path, so gates 1-4 all still
		// run and the audit row is identical but for `approval`.
		try {
			const done = await runPending(profileId, uuid, { approval: "standing", authorityId: authority.id, ctx });
			return { proposal: withSuperseded(done, superseded), rejected: null };
		} catch (err) {
			const failed = await get(profileId, uuid).catch(() => null);
			return {
				proposal: failed && withSuperseded(failed, superseded),
				rejected: { stage: "execute", reason: String(err.message || "").slice(0, 300), actionId: action.id, thrown: err },
			};
		}
	}
	return { proposal: withSuperseded(await get(profileId, uuid), superseded), rejected: null };
}

/**
 * This person's pending, executing or done proposal of the same action from
 * the last REPEAT_WINDOW_HOURS that is the same request as `params`, or null.
 *
 * "The same" is the descriptor's `sameAs(earlier, params)` when it has one
 * (a reworded event title or issue symptom is still the same request) and
 * identical params otherwise; `sameAs: false` opts an action out. Failed,
 * declined and expired rows never count, so trying again after one of those
 * always works. A lookup that throws counts as no repeat: this check only
 * exists to stop a second write, never to block the first.
 */
async function earlierCopy(profileId, action, params) {
	if (action.sameAs === false) return null;
	const same = typeof action.sameAs === "function" ? action.sameAs : sameParams;
	try {
		const [rows] = await pool.query(
			`SELECT ${PENDING_COLUMNS} FROM athena_action
			 WHERE profile_id = ? AND action_id = ?
			   AND created_at > DATE_SUB(NOW(), INTERVAL ? HOUR)
			   AND (status IN ('executing', 'done') OR (status = 'pending' AND expires_at > NOW()))
			 ORDER BY created_at DESC LIMIT 20`,
			[profileId, action.id, REPEAT_WINDOW_HOURS]
		);
		for (const row of rows || []) {
			const earlier = typeof row.params === "string" ? safeJson(row.params) : row.params;
			if (earlier && same(earlier, params)) return publicAction(row);
		}
	} catch (err) {
		console.warn("[actions] repeat check failed:", err.message);
	}
	return null;
}

/** Params equal regardless of key order. */
function sameParams(a, b) {
	const canonical = (v) =>
		v && typeof v === "object" && !Array.isArray(v)
			? `{${Object.keys(v)
					.sort()
					.map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
					.join(",")}}`
			: Array.isArray(v)
				? `[${v.map(canonical).join(",")}]`
				: JSON.stringify(v);
	return canonical(a) === canonical(b);
}

function withSuperseded(proposal, superseded) {
	return proposal && superseded ? { ...proposal, supersedes: superseded } : proposal;
}

/**
 * Withdraw the card a new proposal replaces ("make it 2:00"). Recorded as a
 * decline — it only ever removes something the person could have approved,
 * and only one of their own that is still pending. Returns the withdrawn
 * uuid, or null when there was nothing to withdraw.
 */
async function supersede(profileId, oldUuid, newUuid) {
	if (typeof oldUuid !== "string" || !/^[0-9a-f-]{36}$/i.test(oldUuid) || oldUuid === newUuid) return null;
	try {
		const [result] = await pool.query(
			`UPDATE athena_action SET status = 'declined', decided_at = NOW(), error = 'Replaced by a corrected proposal'
			 WHERE uuid = ? AND profile_id = ? AND status = 'pending'`,
			[oldUuid, profileId]
		);
		if (!result.affectedRows) return null;
		const old = await get(profileId, oldUuid);
		await audit(profileId, "action_superseded", old?.action_id || null);
		return oldUuid;
	} catch (err) {
		// The new card stands either way; the old one expires on its own.
		console.warn("[actions] supersede failed:", err.message);
		return null;
	}
}

// ---------------------------------------------------------------------------
// Confirm / decline
// ---------------------------------------------------------------------------

/** One proposal of this person's. Scoped by profile, so uuids aren't guessable authority. */
async function get(profileId, uuid) {
	const [rows] = await pool.query(
		`SELECT ${PENDING_COLUMNS} FROM athena_action WHERE uuid = ? AND profile_id = ? LIMIT 1`,
		[uuid, profileId]
	);
	return rows[0] ? publicAction(rows[0]) : null;
}

/** This person's proposals still awaiting them, expired ones excluded. */
async function listPending(profileId) {
	const [rows] = await pool.query(
		`SELECT ${PENDING_COLUMNS} FROM athena_action
		 WHERE profile_id = ? AND status = 'pending' AND expires_at > NOW()
		 ORDER BY created_at DESC LIMIT 20`,
		[profileId]
	);
	return rows.map(publicAction);
}

/** Recent history, whatever became of it. What "what did Athena do?" reads. */
async function listRecent(profileId, limit = 25) {
	const [rows] = await pool.query(
		`SELECT ${PENDING_COLUMNS} FROM athena_action
		 WHERE profile_id = ? ORDER BY created_at DESC LIMIT ?`,
		[profileId, Math.min(Math.max(Number(limit) || 25, 1), 100)]
	);
	return rows.map(publicAction);
}

// ---------------------------------------------------------------------------
// Direct actions: the person's own click is the approval
// ---------------------------------------------------------------------------

/**
 * Run a direct action (registry DIRECT_ACTIONS) because the person clicked
 * something in the app that means exactly it — the chore checkbox on the
 * Family page, or its Undo. Owner-approved 2026-10-14.
 *
 * There is no proposal card because the click IS the decision, so this is
 * propose() and confirm() in one request with nothing a model wrote anywhere
 * in it: the action id is fixed by the route the app called, the params are
 * the app's, and the profile is the verified caller's. Every gate still runs:
 *
 *   1. the id is a registry action AND marked `direct` — perform() cannot run
 *      a proposable action without its card;
 *   2. consent and availableTo, exactly as availableFor() applies them;
 *   3. normalize() vouches for the params against the person's own data;
 *   4. the row is written, then claimed and executed through runPending() as
 *      approval "human" — the same live access check, single execution and
 *      audit rows as a pressed Approve.
 *
 * No repeat check (earlierCopy): ticking, undoing and ticking again is a
 * normal thing to do, and the provider refuses a transition that is not
 * valid any more (completing a chore that is already done).
 */
async function perform(profileId, actionId, rawParams, ctx = {}) {
	const action = registry.get(actionId);
	if (!profileId || !action || !action.direct) throw failure("No such action", 404, "unknown_action");

	let open = true;
	if (action.consentType) {
		open = await consent.hasConsentForProfile(profileId, action.consentType).catch(() => false);
	}
	if (open && action.availableTo) {
		open = await Promise.resolve(action.availableTo(profileId)).then(Boolean, () => false);
	}
	if (!open) throw failure(`${action.label} isn't available`, 403, "unavailable");

	let params;
	try {
		params = await action.normalize(rawParams && typeof rawParams === "object" ? rawParams : {}, { ...ctx, profileId });
	} catch (err) {
		throw failure(err.message, Number.isInteger(err.status) ? err.status : 400, err.code || "invalid_action_params");
	}

	const uuid = randomUUID();
	await pool.query(
		`INSERT INTO athena_action
			(uuid, profile_id, session_id, action_id, params, rationale, summary, status, expires_at)
		 VALUES (?, ?, NULL, ?, ?, ?, ?, 'pending', DATE_ADD(NOW(), INTERVAL ? SECOND))`,
		[
			uuid,
			profileId,
			action.id,
			JSON.stringify(params),
			// Fixed text, never from the request: where the click came from.
			"Done by the person from the app",
			action.summarize(params).slice(0, 500),
			Math.round(PROPOSAL_TTL_MS / 1000),
		]
	);
	await audit(profileId, "action_direct", action.id);
	return runPending(profileId, uuid, { approval: "human", ctx });
}

/** A person pressed Approve. */
async function confirm(profileId, uuid, ctx = {}) {
	return runPending(profileId, uuid, { approval: "human", ctx });
}

/**
 * A person asked for it out loud, in a live conversation (services/live).
 *
 * Authorized by the owner on 2026-11-28: "Me telling her to do something is
 * approval." Saying it is the press of Approve, so this is the same execute
 * path as confirm() — gates 1-4 all run, the proposal row and audit rows are
 * written — and the row records `approval = 'verbal'`, so a spoken approval is
 * never mistaken for a tap or a standing one. It grants nothing for next time:
 * every action still needs its own request.
 */
async function confirmVerbal(profileId, uuid, ctx = {}) {
	await audit(profileId, "action_verbal_approval", uuid);
	return runPending(profileId, uuid, { approval: "verbal", ctx });
}

/**
 * Execute a pending proposal. The only path to a provider call.
 *
 * The claim is a guarded UPDATE with `status = 'pending'` in the WHERE clause
 * and expiry checked in SQL, so concurrency is settled by the database rather
 * than by reading the row and hoping. A double-tapped Approve loses the race
 * on the second press and is told the proposal is no longer pending, which is
 * true.
 */
async function runPending(profileId, uuid, { approval, authorityId = null, ctx = {} }) {
	// Gate 3. Not inherited from propose time: a grant revoked in between must
	// stop the execution, and a background caller must be charged to an
	// owner-configured identity that passes the same live check.
	await access.assertModelAccess();

	const [claim] = await pool.query(
		`UPDATE athena_action
		 SET status = 'executing', approval = ?, authority_id = ?, decided_at = NOW()
		 WHERE uuid = ? AND profile_id = ? AND status = 'pending' AND expires_at > NOW()`,
		[approval, authorityId, uuid, profileId]
	);
	if (!claim.affectedRows) {
		// Either already decided, expired, or not theirs. Reported the same way
		// for all three so a uuid probe learns nothing from the difference.
		const existing = await get(profileId, uuid);
		throw failure(
			existing ? `That request is already ${existing.status}` : "No such request",
			409,
			"not_pending"
		);
	}

	const [rows] = await pool.query(
		"SELECT action_id, params FROM athena_action WHERE uuid = ? LIMIT 1",
		[uuid]
	);
	const row = rows[0];
	const action = registry.get(row?.action_id);
	if (!action) {
		// Gate 1, at execute time. An action id that has left the registry
		// since it was proposed fails closed — a removed action must not be
		// executable from a row that predates its removal.
		await settle(uuid, "failed", { error: "That action is no longer available" });
		await audit(profileId, "action_failed", row?.action_id || "unknown");
		throw failure("That action is no longer available", 409, "unknown_action");
	}

	const params = typeof row.params === "string" ? safeJson(row.params) : row.params;
	try {
		const { ref, detail } = await action.execute(profileId, params, {
			...ctx,
			familyId: ctx.familyId ?? (await familyIdFor(profileId)),
			// So an action whose effect lives in another table can point back at
			// the proposal and the approval that authorized it. Additive context
			// only — it widens nothing and no gate reads it.
			actionUuid: uuid,
		});
		await settle(uuid, "done", { resultRef: ref, detail });
		await audit(profileId, "action_executed", action.id);
	} catch (err) {
		await settle(uuid, "failed", { error: err.message });
		await audit(profileId, "action_failed", action.id);
		// Re-thrown so the route can answer honestly. The row is already
		// terminal, so the person is never left with a proposal that looks
		// pending after it failed.
		throw Object.assign(err, { actionUuid: uuid });
	}
	return get(profileId, uuid);
}

/** Terminal write. Never conditional on status: the claim already won the race. */
async function settle(uuid, status, { resultRef = null, error = null } = {}) {
	await pool.query(
		`UPDATE athena_action
		 SET status = ?, result_ref = ?, error = ?, executed_at = NOW()
		 WHERE uuid = ?`,
		[status, resultRef ? String(resultRef).slice(0, 255) : null, error ? String(error).slice(0, 500) : null, uuid]
	);
}

/** A person pressed Decline. Recorded, not deleted: a "no" is worth keeping. */
async function decline(profileId, uuid) {
	const [result] = await pool.query(
		`UPDATE athena_action SET status = 'declined', decided_at = NOW()
		 WHERE uuid = ? AND profile_id = ? AND status = 'pending'`,
		[uuid, profileId]
	);
	if (!result.affectedRows) throw failure("No such request", 409, "not_pending");
	const declined = await get(profileId, uuid);
	// The action id, not the uuid, so a scan of the access audit reads the same
	// way for a refusal as it does for an execution.
	await audit(profileId, "action_declined", declined?.action_id || null);
	return declined;
}

/**
 * Mark everything nobody answered in time. Idempotent; safe to run often.
 * Called from the nightly job so the table doesn't accumulate rows that read
 * as pending forever.
 */
async function expireStale() {
	const [result] = await pool.query(
		"UPDATE athena_action SET status = 'expired' WHERE status = 'pending' AND expires_at <= NOW()"
	);
	return result.affectedRows || 0;
}

// ---------------------------------------------------------------------------
// Standing approvals
// ---------------------------------------------------------------------------

async function familyIdFor(profileId) {
	try {
		const f = await family.getFamilyForProfile(profileId);
		return f ? f.id : null;
	} catch {
		return null;
	}
}

/** A live, unrevoked, unexpired authority for this action, or null. */
async function liveAuthority(profileId, actionId) {
	const [rows] = await pool.query(
		`SELECT id, action_id, expires_at FROM athena_action_authority
		 WHERE profile_id = ? AND action_id = ? AND revoked_at IS NULL
		   AND (expires_at IS NULL OR expires_at > NOW()) LIMIT 1`,
		[profileId, actionId]
	);
	return rows[0] || null;
}

async function listAuthorities(profileId) {
	const [rows] = await pool.query(
		`SELECT action_id, expires_at, created_at FROM athena_action_authority
		 WHERE profile_id = ? AND revoked_at IS NULL
		   AND (expires_at IS NULL OR expires_at > NOW())
		 ORDER BY created_at DESC`,
		[profileId]
	);
	return rows.map((r) => ({
		action_id: r.action_id,
		label: registry.get(r.action_id)?.label || r.action_id,
		expires_at: r.expires_at,
		created_at: r.created_at,
	}));
}

/**
 * "You may do this without asking me each time."
 *
 * Granted only for actions the registry marks `standing`, and only by the
 * person themselves — the caller's own authenticated profile, never a
 * profile id from a request body, because a standing approval is exactly the
 * thing worth forging. Requires the same consent as proposing does: a family
 * that has not accepted the action consent cannot arrive here and skip it.
 */
async function grantAuthority(profileId, actionId, { expiresAt = null } = {}) {
	const action = registry.get(actionId);
	if (!action) throw failure("No such action", 404, "unknown_action");
	if (!action.standing) {
		throw failure(`${action.label} always asks first`, 400, "standing_not_allowed");
	}
	if (
		action.consentType &&
		!(await consent.hasConsentForProfile(profileId, action.consentType))
	) {
		throw failure("That needs to be turned on in your consent settings first", 403, "consent_required");
	}
	await pool.query(
		`INSERT INTO athena_action_authority (profile_id, action_id, granted_by, expires_at)
		 VALUES (?, ?, ?, ?)
		 ON DUPLICATE KEY UPDATE expires_at = VALUES(expires_at), revoked_at = NULL,
		   granted_by = VALUES(granted_by), created_at = CURRENT_TIMESTAMP`,
		[profileId, actionId, profileId, expiresAt]
	);
	await audit(profileId, "action_authority_granted", actionId);
	return listAuthorities(profileId);
}

// ---------------------------------------------------------------------------
// Done on the phone, reported straight after (owner, 2026-11-21: option A)
// ---------------------------------------------------------------------------

/**
 * The only actions a paired phone may carry out by itself and report
 * afterwards. Both this list AND the descriptor's `deviceInstant` must name an
 * action; neither alone is enough, so a registry edit cannot widen it.
 *
 * Why this exists: "skip" in the car has to happen in a fraction of a second,
 * which a server round trip can't do. The owner chose (2026-11-21,
 * docs/architecture/youtube-music.md, option A) to let the phone press the
 * music buttons the moment it hears them, under a standing approval it was
 * told about, and record the row here straight after. Everything else still
 * goes propose → approve → execute. Self-improvement must never add to this
 * list or loosen what it accepts.
 */
const DEVICE_INSTANT = new Set(["media_control"]);

/** How old a phone's report may be. Older (a phone offline all day) is recorded at receipt time. */
const DEVICE_REPORT_MAX_AGE_MS = 10 * 60 * 1000;

/**
 * Record what a paired phone already did by itself (DEVICE_INSTANT only).
 *
 * The phone acted on its cached copy of a standing approval. This checks it
 * against the live one and records honestly either way: it already happened,
 * so the row says `done`, and when no standing approval was live at that
 * moment the row says so (approval `unapproved`, an error, an audit line of
 * its own) instead of pretending it was approved. A report for anything
 * outside DEVICE_INSTANT, or with params normalize() won't vouch for, is
 * refused and nothing is written.
 */
async function reportDeviceExecution(profileId, actionId, rawParams, { at = null, deviceId = null } = {}) {
	const action = registry.get(actionId);
	if (!profileId || !action || !DEVICE_INSTANT.has(action.id) || action.deviceInstant !== true || !action.standing) {
		throw failure("That can't be done from the phone by itself", 403, "not_device_instant");
	}
	let params;
	try {
		params = await action.normalize(rawParams && typeof rawParams === "object" ? rawParams : {}, { profileId });
	} catch (err) {
		throw failure(err.message, 400, "invalid_action_params");
	}

	const reported = typeof at === "string" ? Date.parse(at) : NaN;
	const when = Number.isFinite(reported) && reported <= Date.now() + 60_000 && Date.now() - reported <= DEVICE_REPORT_MAX_AGE_MS
		? new Date(Math.min(reported, Date.now()))
		: new Date();

	const authority = await liveAuthority(profileId, action.id);
	const approved = Boolean(authority);
	const uuid = randomUUID();
	await pool.query(
		`INSERT INTO athena_action
			(uuid, profile_id, session_id, action_id, params, rationale, summary, status,
			 approval, authority_id, expires_at, error, created_at, decided_at, executed_at)
		 VALUES (?, ?, NULL, ?, ?, ?, ?, 'done', ?, ?, ?, ?, ?, ?, ?)`,
		[
			uuid,
			profileId,
			action.id,
			JSON.stringify(params),
			// Fixed text: where it came from. Nothing from the request.
			"Done on the phone the moment it was asked, under a standing approval",
			action.summarize(params).slice(0, 500),
			approved ? "standing" : "unapproved",
			approved ? authority.id : null,
			when,
			approved ? null : "Done on the phone without a live standing approval",
			when,
			when,
			when,
		]
	);
	await audit(profileId, approved ? "action_device_executed" : "action_device_unapproved", action.id);
	if (!approved) {
		console.warn(`[actions] phone did ${action.id} for profile ${profileId} without a live standing approval (device ${deviceId})`);
	}
	return { approved, action: await get(profileId, uuid) };
}

/** Revoke. Leaves every athena_action row it ever authorized findable. */
async function revokeAuthority(profileId, actionId) {
	const [result] = await pool.query(
		`UPDATE athena_action_authority SET revoked_at = NOW()
		 WHERE profile_id = ? AND action_id = ? AND revoked_at IS NULL`,
		[profileId, actionId]
	);
	if (result.affectedRows) await audit(profileId, "action_authority_revoked", actionId);
	return listAuthorities(profileId);
}

module.exports = {
	perform,
	PROPOSAL_TTL_MS,
	REPEAT_WINDOW_HOURS,
	availableFor,
	promptBlock,
	pendingBlock,
	recentBlock,
	propose,
	attempt,
	get,
	listPending,
	listRecent,
	confirm,
	confirmVerbal,
	decline,
	expireStale,
	listAuthorities,
	grantAuthority,
	revokeAuthority,
	liveAuthority,
	reportDeviceExecution,
	DEVICE_INSTANT,
};
