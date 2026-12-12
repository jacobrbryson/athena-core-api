const { randomUUID: uuidv4 } = require("crypto");
const pool = require("../helpers/db");

/**
 * The person's own symptom history (migration 0137): one row per headache,
 * bout of constipation or sinus flare, on their local dates. Private to them:
 * every query is keyed by the caller's profile id, the routes are adult-only,
 * and none of it reaches the family's shared health watch (familyHealth.js).
 *
 * A log, not a diagnosis: nothing here infers a cause.
 */

/** Kept as plain words in the table, so adding one needs no migration. */
const KINDS = {
	headache: "Headache", migraine: "Migraine", sinus: "Sinus pressure", congestion: "Congestion", sore_throat: "Sore throat", cough: "Cough", fever: "Fever",
	constipation: "Constipation", diarrhea: "Diarrhea", bloating: "Bloating", heartburn: "Heartburn", nausea: "Nausea", stomach_pain: "Stomach pain",
	fatigue: "Fatigue", dizziness: "Dizziness", brain_fog: "Brain fog", poor_sleep: "Poor sleep",
	muscle_pain: "Muscle pain", joint_pain: "Joint pain", back_pain: "Back pain", swelling: "Swelling", rash: "Rash", other: "Other",
};
const DAY_MS = 86_400_000;
const MAX_DAYS = 366;
const EDITABLE = ["kind", "label", "severity", "started_on", "started_time", "ended_on", "ended_time", "notes"];

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });
const isDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const ymd = (v) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const hm = (v) => (v == null ? null : String(v).slice(0, 5));
const text = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

function entryOf(row) {
	return {
		uuid: row.uuid, kind: row.kind, label: row.label || null, name: row.label || KINDS[row.kind] || row.kind,
		severity: row.severity == null ? null : Number(row.severity),
		started_on: ymd(row.started_on), started_time: hm(row.started_time), ended_on: ymd(row.ended_on), ended_time: hm(row.ended_time),
		ongoing: row.ended_on == null, notes: row.notes || null, source: row.source || "manual",
	};
}

/** A whole, valid row from a whole body. */
function valid(body) {
	if (!Object.prototype.hasOwnProperty.call(KINDS, body.kind)) throw badRequest("Pick what it was.");
	const label = text(body.label, 80);
	if (body.kind === "other" && !label) throw badRequest("Say what it was.");
	const blank = body.severity === null || body.severity === undefined || body.severity === "";
	const severity = blank ? null : Number(body.severity);
	if (severity !== null && (!Number.isInteger(severity) || severity < 1 || severity > 5)) throw badRequest("Severity is 1 (barely there) to 5 (the worst).");
	const time = (v) => {
		if (v === null || v === undefined || v === "") return null;
		if (typeof v !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw badRequest("A time looks like 14:30.");
		return v;
	};
	if (!isDate(body.started_on)) throw badRequest("The start date must be YYYY-MM-DD.");
	// A day of slack: the server's date can trail the person's.
	if (Date.parse(body.started_on) > Date.now() + DAY_MS) throw badRequest("That day hasn't happened yet.");
	const ended = body.ended_on || null;
	if (ended !== null && !isDate(ended)) throw badRequest("The end date must be YYYY-MM-DD.");
	const startedTime = time(body.started_time);
	const endedTime = ended ? time(body.ended_time) : null;
	if (ended && (ended < body.started_on || (ended === body.started_on && startedTime && endedTime && endedTime < startedTime))) throw badRequest("It can't end before it started.");
	return { kind: body.kind, label, severity, started_on: body.started_on, started_time: startedTime, ended_on: ended, ended_time: endedTime, notes: text(body.notes, 500) };
}

/**
 * Log one. Over the same day unless the body says otherwise: an `ended_on`,
 * or `ongoing: true` for something still going.
 */
async function add(profileId, body = {}) {
	const startedOn = body.started_on || body.today || new Date().toISOString().slice(0, 10);
	const s = valid({ ...body, started_on: startedOn, ended_on: body.ongoing === true ? null : body.ended_on || startedOn });
	const uuid = uuidv4();
	const source = body.source === "chat" ? "chat" : "manual";
	await pool.query(
		`INSERT INTO symptom_log (uuid, profile_id, ${EDITABLE.join(", ")}, source) VALUES (?, ?, ${EDITABLE.map(() => "?").join(", ")}, ?)`,
		[uuid, profileId, ...EDITABLE.map((f) => s[f]), source],
	);
	return entryOf({ uuid, source, ...s });
}

/** Change only what's sent; `ended_on` ends one, `ongoing: true` reopens it. Null when it isn't theirs. */
async function update(profileId, uuid, body = {}) {
	const [rows] = await pool.query(`SELECT * FROM symptom_log WHERE uuid = ? AND profile_id = ? AND deleted_at IS NULL`, [String(uuid || ""), profileId]);
	if (!rows.length) return null;
	const sent = Object.fromEntries(EDITABLE.filter((f) => Object.prototype.hasOwnProperty.call(body, f)).map((f) => [f, body[f]]));
	const s = valid({ ...entryOf(rows[0]), ...sent, ...(body.ongoing === true ? { ended_on: null } : {}) });
	await pool.query(`UPDATE symptom_log SET ${EDITABLE.map((f) => `${f} = ?`).join(", ")} WHERE id = ? AND profile_id = ?`, [...EDITABLE.map((f) => s[f]), rows[0].id, profileId]);
	return entryOf({ uuid: rows[0].uuid, source: rows[0].source, ...s });
}

async function remove(profileId, uuid) {
	const [result] = await pool.query(`UPDATE symptom_log SET deleted_at = CURRENT_TIMESTAMP(3) WHERE uuid = ? AND profile_id = ? AND deleted_at IS NULL`, [String(uuid || ""), profileId]);
	return result.affectedRows > 0;
}

/** Everything that touched the last `days` days, newest first, including what began earlier and is still going. */
async function list(profileId, { today, days = 92 } = {}) {
	const day = isDate(today) ? today : new Date().toISOString().slice(0, 10);
	const span = Math.min(MAX_DAYS, Math.max(1, Math.trunc(Number(days)) || 92));
	const from = addDays(day, -(span - 1));
	const [rows] = await pool.query(
		`SELECT * FROM symptom_log WHERE profile_id = ? AND deleted_at IS NULL AND started_on <= ? AND (ended_on IS NULL OR ended_on >= ?)
		 ORDER BY started_on DESC, started_time DESC, id DESC LIMIT 1000`,
		[profileId, day, from],
	);
	return { today: day, from, kinds: Object.entries(KINDS).map(([kind, name]) => ({ kind, name })), entries: rows.map(entryOf) };
}

// ---------------------------------------------------------------------------
// Chat grounding
// ---------------------------------------------------------------------------

const KEYWORDS = /\b(symptoms?|head ?aches?|migraines?|sinus(?:es)?|congest(?:ed|ion)|sore throat|cough(?:ing)?|fever|constipat(?:ed|ion)|diarrhea|bloat(?:ed|ing)|heartburn|nause(?:a|ous)|stomach|fatigued?|dizz(?:y|iness)|brain fog|(?:back|joint|muscle) pain|swelling|rash|hurts?|aches?|aching|feel(?:ing)? (?:sick|bad|awful|better|worse|off))\b/i;
const matches = (message) => typeof message === "string" && KEYWORDS.test(message);
const CONTEXT_DAYS = 30;

/** Their own recent symptoms, for the prompt. Adults only; null when none are logged. */
async function buildContext(profileId, { message, audience, force = false, today } = {}) {
	if (!profileId || audience !== "adult" || !(force || matches(message))) return null;
	const day = today || (await require("./foodLog").dayOf(profileId, null).then((d) => d.today).catch(() => undefined));
	const { entries } = await list(profileId, { today: day, days: CONTEXT_DAYS });
	if (!entries.length) return null;
	const line = (e) => `- ${e.name}${e.severity ? `, ${e.severity} of 5` : ""}: ${e.started_on}${e.started_time ? ` ${e.started_time}` : ""}${e.ongoing ? ", still going" : e.ended_on !== e.started_on ? ` to ${e.ended_on}` : ""}${e.notes ? ` ("${e.notes}")` : ""}`;
	return [
		`Their own symptom history, last ${CONTEXT_DAYS} days, only what they logged. It is private to them: nobody else in the family can see it, so don't bring it up in front of others. Report it; never diagnose or say what caused it.`,
		...entries.slice(0, 40).map(line),
	].join("\n");
}

module.exports = { KINDS, valid, add, update, remove, list, matches, buildContext };
