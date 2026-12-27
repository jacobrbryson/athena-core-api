/**
 * Telling one person one thing, on the Guardian Engine's footing (an
 * `athena_nudge` row plus push.deliverNudge), with the quiet-hours hold.
 * Used by services/securityStance and services/headsUp.
 *
 * Quiet hours HOLD a push and never drop it (owner, 2026-09-19 and again for
 * these two features, 2026-12-26). The row is written at once, so the app
 * shows it straight away; the push goes out when the window ends, and its
 * time to live starts then.
 *
 * One exception, chosen by the owner on 2026-12-27: LOCK DOWN's "I need help"
 * passes `throughQuiet` and is pushed at once. Only that answer may set it. If
 * the push reaches no phone, the row stays held so the morning release retries.
 *
 * Initiative releases every held push in the morning for people who have it
 * on. Someone without Initiative has no such pass, so releaseHeld() here does
 * it for them, for the rows this module held and nothing else.
 */
const { randomUUID } = require("node:crypto");

const TTL_S = 12 * 3600;
const MAX_TEXT = 500;

function createHeldNudge(overrides = {}) {
	const deps = {
		pool: () => require("../helpers/db"),
		initiative: () => require("./initiative"),
		push: () => require("./push"),
		now: () => new Date(),
		...overrides,
	};

	/** When this person's quiet window ends, or null when they aren't in one (or it can't be read). */
	async function quietUntil(profileId) {
		try {
			const initiative = deps.initiative();
			const pref = await initiative.getPref(profileId);
			const now = deps.now();
			return initiative.inQuietHours(pref, now) ? initiative.quietEndsAt(pref, now) : null;
		} catch {
			return null;
		}
	}

	/**
	 * { written, pushed, held }. `written: false` means this person already has
	 * one under that dedupe key. `throughQuiet`: "I need help" only (see above).
	 */
	async function tell(profileId, { triggerId, dedupeKey, text, facts = {}, urgent = false, url = null, ttlSeconds = TTL_S, throughQuiet = false }) {
		const pool = deps.pool();
		const uuid = randomUUID();
		const words = String(text).slice(0, MAX_TEXT);
		const releaseAt = await quietUntil(profileId);
		const kept = JSON.stringify({ ...facts, ...(url ? { url } : {}), ...(releaseAt ? { held: true } : {}) });
		const [result] = await pool.query(
			`INSERT IGNORE INTO athena_nudge (uuid, profile_id, trigger_id, dedupe_key, urgency, text, facts, expires_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, DATE_ADD(GREATEST(NOW(), COALESCE(?, NOW())), INTERVAL ? SECOND))`,
			[uuid, profileId, triggerId, String(dedupeKey).slice(0, 190), urgent ? "high" : "normal", words, kept, releaseAt, ttlSeconds]
		);
		if (!result.affectedRows) return { written: false, pushed: false, held: false };
		if (releaseAt && !throughQuiet) return { written: true, pushed: false, held: true, uuid };
		const sent = await deps
			.push()
			.deliverNudge(profileId, { uuid, text: words, trigger_id: triggerId, ...(url ? { url } : {}) })
			.catch((error) => ({ sent: 0, error: error.message }));
		const pushed = Number(sent?.sent || 0) > 0;
		return { written: true, pushed, held: !!releaseAt && !pushed, uuid };
	}

	/** Push what was held, for people Initiative doesn't release for. One bad row never stops the rest. */
	async function releaseHeld(triggerIds) {
		const [rows] = await deps.pool().query(
			`SELECT uuid, profile_id, trigger_id, text, facts FROM athena_nudge
			 WHERE trigger_id IN (?) AND pushed_at IS NULL AND expires_at > NOW()
			   AND status IN ('pending', 'delivered')
			   AND JSON_EXTRACT(facts, '$.held') = CAST('true' AS JSON)
			 ORDER BY created_at ASC`,
			[triggerIds]
		);
		const ready = new Map();
		let released = 0;
		for (const row of rows) {
			const id = Number(row.profile_id);
			if (!ready.has(id)) {
				const pref = await deps.initiative().getPref(id).catch(() => null);
				ready.set(id, !!pref && !pref.enabled && !deps.initiative().inQuietHours(pref, deps.now()));
			}
			if (!ready.get(id)) continue;
			let facts = row.facts;
			if (typeof facts === "string") {
				try { facts = JSON.parse(facts); } catch { facts = {}; }
			}
			const sent = await deps
				.push()
				.deliverNudge(id, { uuid: row.uuid, text: row.text, trigger_id: row.trigger_id, ...(facts?.url ? { url: facts.url } : {}) })
				.catch(() => ({ sent: 0 }));
			if (sent?.sent > 0) released += 1;
		}
		return { released };
	}

	return { tell, releaseHeld, quietUntil };
}

module.exports = { ...createHeldNudge(), createHeldNudge };
