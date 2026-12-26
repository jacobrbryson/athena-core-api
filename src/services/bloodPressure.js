const { randomUUID: uuidv4 } = require("crypto");
const pool = require("../helpers/db");

/**
 * The person's own blood pressure log (migration 0141). Private to them: every
 * query is keyed by the caller's profile id and the routes are adult-only.
 *
 * Kept, shown and changed a SITTING at a time: the readings taken together,
 * averaged before anything else is. One sitting never gets a category; only
 * the 7-day average does, and only with sittings on MIN_DAYS different days.
 * A log, not a diagnosis.
 */

const DAY_MS = 86_400_000;
const MAX_DAYS = 366;
const MAX_READINGS = 5;
const MIN_DAYS = 3;
const LIMITS = { systolic: [60, 260, "The top number"], diastolic: [30, 160, "The bottom number"], pulse: [25, 240, "Pulse"] };

/** Fixed words, never a model's. Shown the moment a reading this high is given. */
const VERY_HIGH =
	"That's very high. Rest for a minute and measure again. If it's still this high, contact your doctor today. " +
	"Call 911 now if you have chest pain, shortness of breath, back pain, numbness or weakness, a change in vision, or trouble speaking.";
const isVeryHigh = (r) => r.systolic >= 180 || r.diastolic >= 120;
const warningFor = (readings) => (readings.some(isVeryHigh) ? VERY_HIGH : null);

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });
const isDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const ymd = (v) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const text = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const addDays = (date, n) => new Date(Date.parse(`${date}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const blank = (v) => v === null || v === undefined || v === "";
const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

/** A past or present local day; a day of slack, since the server's date can trail the person's. */
function pastDay(value, what) {
	if (!isDate(value)) throw badRequest(`${what} must be a date, YYYY-MM-DD.`);
	if (Date.parse(value) > Date.now() + DAY_MS) throw badRequest("That day hasn't happened yet.");
	return value;
}

function whole(raw, field) {
	const [min, max, name] = LIMITS[field];
	const n = blank(raw) ? NaN : Number(raw);
	if (!Number.isInteger(n) || n < min || n > max) throw badRequest(`${name} must be a whole number from ${min} to ${max}.`);
	return n;
}

/** A whole, valid sitting from a whole body. Refused with the reason, never clamped. */
function valid(body = {}) {
	const given = Array.isArray(body.readings) ? body.readings : [];
	if (!given.length) throw badRequest("Give the top and bottom numbers.");
	if (given.length > MAX_READINGS) throw badRequest(`At most ${MAX_READINGS} readings at a time.`);
	const readings = given.map((r) => {
		const out = { systolic: whole(r?.systolic, "systolic"), diastolic: whole(r?.diastolic, "diastolic"), pulse: blank(r?.pulse) ? null : whole(r.pulse, "pulse") };
		if (out.systolic <= out.diastolic) throw badRequest("The top number has to be higher than the bottom one.");
		return out;
	});
	const time = blank(body.taken_time) ? null : body.taken_time;
	if (time !== null && (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) throw badRequest("A time looks like 14:30.");
	const arm = blank(body.arm) ? null : body.arm;
	if (arm !== null && arm !== "left" && arm !== "right") throw badRequest("The arm is left or right.");
	return { taken_on: pastDay(body.taken_on, "The day"), taken_time: time, arm, notes: text(body.notes, 500), readings };
}

/** What a sitting averages to. */
function sittingOf(uuid, s, source) {
	const pulses = s.readings.map((r) => r.pulse).filter((p) => p != null);
	return {
		uuid, ...s, source: source || "manual",
		systolic: Math.round(mean(s.readings.map((r) => r.systolic))), diastolic: Math.round(mean(s.readings.map((r) => r.diastolic))),
		pulse: pulses.length ? Math.round(mean(pulses)) : null,
	};
}

/** AHA bands, for an AVERAGE in whole numbers. Never called on one sitting. */
function categoryOf(systolic, diastolic) {
	if (systolic >= 140 || diastolic >= 90) return "stage2";
	if (systolic >= 130 || diastolic >= 80) return "stage1";
	return systolic >= 120 ? "elevated" : "normal";
}
const CATEGORY_WORDS = { normal: "in the normal range", elevated: "in the elevated range", stage1: "in the stage 1 range", stage2: "in the stage 2 range" };

/** The 7 days ending on `day`: { days, sittings, needed, systolic, diastolic, category }; numbers null under MIN_DAYS days. */
function weekEnding(sittings, day) {
	const from = addDays(day, -6);
	const inside = sittings.filter((s) => s.taken_on >= from && s.taken_on <= day);
	const days = new Set(inside.map((s) => s.taken_on)).size;
	const out = { days, sittings: inside.length, needed: MIN_DAYS, systolic: null, diastolic: null, category: null };
	if (days < MIN_DAYS) return out;
	const each = (key) => Math.round(mean(inside.map((s) => mean(s.readings.map((r) => r[key])))));
	out.systolic = each("systolic");
	out.diastolic = each("diastolic");
	out.category = categoryOf(out.systolic, out.diastolic);
	return out;
}

const COLUMNS = "uuid, profile_id, sitting_uuid, taken_on, taken_time, systolic, diastolic, pulse, arm, notes, source";
const rowsOf = (profileId, sitting, s, source) => s.readings.map((r) => [uuidv4(), profileId, sitting, s.taken_on, s.taken_time, r.systolic, r.diastolic, r.pulse, s.arm, s.notes, source]);

async function add(profileId, body = {}) {
	const s = valid({ ...body, taken_on: body.taken_on || body.today || new Date().toISOString().slice(0, 10) });
	const uuid = uuidv4();
	const source = body.source === "chat" ? "chat" : "manual";
	await pool.query(`INSERT INTO blood_pressure_reading (${COLUMNS}) VALUES ?`, [rowsOf(profileId, uuid, s, source)]);
	return { sitting: sittingOf(uuid, s, source), warning: warningFor(s.readings) };
}

const REMOVE = `UPDATE blood_pressure_reading SET deleted_at = CURRENT_TIMESTAMP(3) WHERE sitting_uuid = ? AND profile_id = ? AND deleted_at IS NULL`;

function group(rows) {
	const byUuid = new Map();
	for (const r of rows) {
		const s = byUuid.get(r.sitting_uuid) || { taken_on: ymd(r.taken_on), taken_time: r.taken_time == null ? null : String(r.taken_time).slice(0, 5), arm: r.arm || null, notes: r.notes || null, readings: [], source: r.source };
		s.readings.push({ systolic: Number(r.systolic), diastolic: Number(r.diastolic), pulse: r.pulse == null ? null : Number(r.pulse) });
		byUuid.set(r.sitting_uuid, s);
	}
	return [...byUuid].map(([uuid, { source, ...s }]) => sittingOf(uuid, s, source));
}

/** Change only what's sent. Null when it isn't theirs. */
async function update(profileId, uuid, body = {}) {
	const [rows] = await pool.query(`SELECT * FROM blood_pressure_reading WHERE sitting_uuid = ? AND profile_id = ? AND deleted_at IS NULL ORDER BY id`, [String(uuid || ""), profileId]);
	if (!rows.length) return null;
	const before = group(rows)[0];
	const s = valid({ ...before, ...body });
	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		await conn.query(REMOVE, [before.uuid, profileId]);
		await conn.query(`INSERT INTO blood_pressure_reading (${COLUMNS}) VALUES ?`, [rowsOf(profileId, before.uuid, s, before.source)]);
		await conn.commit();
	} catch (err) {
		await conn.rollback();
		throw err;
	} finally {
		conn.release();
	}
	return { sitting: sittingOf(before.uuid, s, before.source), warning: warningFor(s.readings) };
}

async function remove(profileId, uuid) {
	const [result] = await pool.query(REMOVE, [String(uuid || ""), profileId]);
	return result.affectedRows > 0;
}

/** The last `days` days of sittings, newest first, each with the 7-day average as it stood that day, and this week's. */
async function list(profileId, { today, days = MAX_DAYS } = {}) {
	const day = isDate(today) ? today : new Date().toISOString().slice(0, 10);
	const span = Math.min(MAX_DAYS, Math.max(1, Math.trunc(Number(days)) || MAX_DAYS));
	const from = addDays(day, -(span - 1));
	const [rows] = await pool.query(
		`SELECT * FROM blood_pressure_reading WHERE profile_id = ? AND deleted_at IS NULL AND taken_on BETWEEN ? AND ?
		 ORDER BY taken_on DESC, taken_time DESC, id ASC LIMIT 4000`,
		[profileId, from, day],
	);
	const sittings = group(rows);
	return {
		today: day, from, week: weekEnding(sittings, day),
		sittings: sittings.map((s) => {
			const w = weekEnding(sittings, s.taken_on);
			return { ...s, average: w.systolic == null ? null : { systolic: w.systolic, diastolic: w.diastolic } };
		}),
	};
}

// ---------------------------------------------------------------------------
// Chat grounding
// ---------------------------------------------------------------------------

const KEYWORDS = /\b(blood pressure|bp|systolic|diastolic|hypertens\w*|\d{2,3}\s*(?:over|\/)\s*\d{2,3}|(?:heart|artery|arteries|cardiovascular) (?:health|risk)|longevity)\b/i;
const matches = (message) => typeof message === "string" && KEYWORDS.test(message);
const says = (s) => `${s.systolic}/${s.diastolic}${s.pulse ? `, pulse ${s.pulse}` : ""}`;

/** Their recent blood pressure, for the prompt. Adults only; null when none is logged. */
async function buildContext(profileId, { message, audience, force = false, today } = {}) {
	if (!profileId || audience !== "adult" || !(force || matches(message))) return null;
	const day = today || (await require("./foodLog").dayOf(profileId, null).then((d) => d.today).catch(() => undefined));
	const [{ sittings, week, today: on }, plan] = await Promise.all([
		list(profileId, { today: day }),
		require("./pressureWeek").says(profileId).catch(() => null),
	]);
	if (!sittings.length) return plan;
	const urgent = sittings[0].taken_on === on ? warningFor(sittings[0].readings) : null;
	return [
		"Their own blood pressure log, only what they logged. It is private to them: nobody else in the family can see it, so don't bring it up in front of others. Report it; never diagnose, never suggest starting, stopping or changing a medicine, and never put a category on a single reading.",
		week.category ? `7-day average: ${week.systolic}/${week.diastolic}, ${CATEGORY_WORDS[week.category]} (${week.sittings} sittings on ${week.days} days).` : `No 7-day average yet: it needs ${week.needed} different days and has ${week.days}.`,
		...sittings.slice(0, 8).map((s) => `- ${s.taken_on}${s.taken_time ? ` ${s.taken_time}` : ""}: ${says(s)}${s.readings.length > 1 ? ` (average of ${s.readings.length} readings)` : ""}${s.notes ? ` ("${s.notes}")` : ""}`),
		...(plan ? [plan] : []),
		...(urgent ? [`Their latest reading today is very high. Tell them exactly this: ${urgent}`] : []),
	].join("\n");
}

module.exports = { valid, add, update, remove, list, weekEnding, categoryOf, warningFor, says, matches, buildContext, VERY_HIGH, MIN_DAYS, util: { badRequest, isDate, ymd, text, addDays, pastDay, blank } };
