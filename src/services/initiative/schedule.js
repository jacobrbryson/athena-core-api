/**
 * What runs the initiative pass (owner, 2026-11-28).
 *
 * src/jobs/initiative.js was never deployed, so in production the triggers
 * were evaluated only when a thermostat dropped or a camera rule matched. The
 * pass now runs inside the core service, which alone holds every provider's
 * credentials:
 *
 *   hourly       the athena-incidents job asks for one at the end of its run
 *   on the dot   each pass books a Cloud Task for the moments before its next
 *                hour that a trigger has to be looked at then: a meeting about
 *                to start, a time to leave
 *
 * No new scheduler and nothing polling (owner, 2026-10-11). Both arrive at
 * POST /internal/initiative/pass behind the Guardian dispatch's caller check.
 * The body says nothing the pass reads.
 *
 * This decides only WHEN to look. Opt-in, mutes, dedupe, TTLs and quiet hours
 * are evaluateProfile's, unchanged, and a booking that fails makes a look
 * late (the next hour's), never skips a limit.
 */
const pool = require("../../helpers/db");
const access = require("../../security/access");
const dispatch = require("../guardianEngine/dispatch");
const leaveBy = require("../leaveBy");
const initiative = require("./index");

const MINUTE = 60_000;
/** A little past the hour, so nothing falls between two hourly passes. */
const AHEAD_MS = 75 * MINUTE;
/** calendar_next_up speaks 10 to 25 minutes ahead; a cold start has to fit inside that. */
const NEXT_UP_MS = 14 * MINUTE;
const MAX_WAKES = 40;

function passUrl() {
	const base = process.env.GUARDIAN_DISPATCH_AUDIENCE;
	return base ? `${base.replace(/\/$/, "")}/internal/initiative/pass` : null;
}

/** Run as the person, the same identity a webhook-driven pass uses. */
async function asPerson(profileId, fn) {
	const [rows] = await pool.query("SELECT google_id FROM profile WHERE id = ?", [profileId]);
	const identity = rows[0]?.google_id ? { google_id: rows[0].google_id } : null;
	return access.context.run({ identity }, fn);
}

/** The moments before the next hourly pass worth looking at for one person. */
async function wakesFor(profileId, now) {
	const until = new Date(now.getTime() + AHEAD_MS);
	const muted = new Set(await initiative.listMutes(profileId));
	const out = [];
	if (!muted.has("calendar_next_up")) {
		const starts = await leaveBy.starts(profileId, { now, until: new Date(until.getTime() + NEXT_UP_MS) });
		out.push(...starts.map((d) => new Date(d.getTime() - NEXT_UP_MS)));
	}
	if (!muted.has("leave_by")) out.push(...(await leaveBy.wakes(profileId, { now, until })));
	return out.filter((d) => d > now);
}

/** One pass for everyone who opted in, then book the next looks. Never throws for one person. */
async function pass({ now = new Date() } = {}) {
	const results = { profiles: 0, sent: 0, held: 0, released: 0, errors: 0, booked: 0 };
	const wakes = [];
	for (const profileId of await initiative.enabledProfiles()) {
		results.profiles += 1;
		try {
			await asPerson(profileId, async () => {
				const pref = await initiative.getPref(profileId);
				results.released += (await initiative.releaseHeld(profileId, pref, now)).released;
				const out = await initiative.evaluateProfile(profileId, { now });
				results.sent += out.nudges?.length || 0;
				results.held += out.held || 0;
			});
		} catch (err) {
			results.errors += 1;
			console.warn("[initiative] scheduled pass failed:", { profileId, message: err.message });
		}
		try {
			wakes.push(...(await asPerson(profileId, () => wakesFor(profileId, now))));
		} catch (err) {
			// No calendar linked, or it's down: the hourly pass still runs.
			console.info("[initiative] nothing booked:", { profileId, message: err.message });
		}
	}
	const minutes = [...new Set(wakes.map((d) => Math.floor(d.getTime() / MINUTE)))].sort((a, b) => a - b);
	if (minutes.length > MAX_WAKES) console.warn(`[initiative] ${minutes.length} looks to book, booking the first ${MAX_WAKES}`);
	for (const m of minutes.slice(0, MAX_WAKES)) {
		if (await dispatch.wakeAt(new Date(m * MINUTE), { url: passUrl(), name: "initiative", reason: "wake" })) results.booked += 1;
	}
	return results;
}

/** The hourly job's half: ask the core service for a pass. */
async function request() {
	const url = passUrl();
	if (!url) return { ok: false, skipped: "not configured" };
	return dispatch.dispatchNow({ url, reason: "hourly" });
}

module.exports = { pass, request, passUrl, _test: { wakesFor, NEXT_UP_MS, AHEAD_MS } };
