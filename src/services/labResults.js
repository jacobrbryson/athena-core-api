const { randomUUID: uuidv4 } = require("crypto");
const pool = require("../helpers/db");
const labMarkers = require("./labMarkers");
const { badRequest, isDate, ymd, text, pastDay, blank } = require("./bloodPressure").util;

/**
 * The person's own lab reports (migration 0141). Private to them: every query
 * is keyed by the caller's profile id and the routes are adult-only.
 *
 * A row arrives as it's printed (name, value, unit, range, flag), from the
 * check sheet, a form or chat, and is always read again here: `read()` finds
 * the marker, converts it, and says what's wrong. A `must` problem can't be
 * saved; any other needs the person's `confirmed`. Nothing here judges a
 * result: in or out of range means the range printed on that report.
 */

const MAX_ROWS = 80;
/** How far from their last value looks like a slipped decimal. */
const JUMP = 3;

/** "93", "<0.3", "> 90", "1,250" -> { comparator, value }, or null. */
function parseValue(raw) {
	const m = /^([<>]=?|[≤≥])?\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)$/.exec(String(raw ?? "").trim());
	if (!m) return null;
	const value = Number(m[2].replace(/,/g, ""));
	return value < 1e9 ? { comparator: (m[1] || "").replace("≤", "<=").replace("≥", ">=") || null, value } : null;
}

/** "74-99 (mg/dL)", "<201", ">60" -> { low, high }; nulls where nothing is printed. Null when it's there but unreadable. */
function parseRange(raw) {
	const s = String(raw ?? "").replace(/,(?=\d{3})/g, "").trim();
	if (!s) return { low: null, high: null };
	const both = /^(\d*\.?\d+)\s*(?:-|–|—|to)\s*(\d*\.?\d+)/i.exec(s);
	if (both) return Number(both[1]) <= Number(both[2]) ? { low: Number(both[1]), high: Number(both[2]) } : null;
	const one = /^(<|>|≤|≥|<=|>=)\s*=?\s*(\d*\.?\d+)/.exec(s);
	if (!one) return null;
	return /[<≤]/.test(one[1]) ? { low: null, high: Number(one[2]) } : { low: Number(one[2]), high: null };
}

const FLAGS = { h: "H", hh: "H", high: "H", "h*": "H", l: "L", ll: "L", low: "L" };
/** High or low as printed; any other mark (A, *) is kept but means neither. */
const flagOf = (raw) => (blank(raw) ? null : FLAGS[String(raw).trim().toLowerCase()] || String(raw).trim().slice(0, 4) || null);

/** Where the numbers put it in the printed range: "high", "low", "in", or null when that can't be said. */
function placeOf({ comparator, value, ref_low: low, ref_high: high }) {
	if (low == null && high == null) return null;
	const c = comparator?.[0];
	if (c === "<") return low != null && value <= low ? "low" : (low == null || low === 0) && value <= high ? "in" : null;
	if (c === ">") return high != null && value >= high ? "high" : high == null && value >= low ? "in" : null;
	if (high != null && value > high) return "high";
	return low != null && value < low ? "low" : "in";
}
/** The lab's own flag first, then the numbers. */
const statusOf = (r) => (r.flag === "H" ? "high" : r.flag === "L" ? "low" : placeOf(r));

/**
 * One printed row, read: { row, problems }. `last` is their previous value of
 * a marker ({ value }), `had` whether that day already holds this exact one.
 */
function read(raw = {}, { last = () => null, had = () => false } = {}) {
	const problems = [];
	const say = (field, reason, must = false) => problems.push({ field, reason, must });
	const name = text(raw.name, 120);
	const unit = text(raw.unit, 30);
	const printedValue = String(raw.value ?? "").trim().slice(0, 30);
	const printedRange = text(raw.range, 60);
	const row = { marker: null, printed_name: name, comparator: null, value: null, unit, printed_value: printedValue, printed_unit: unit, printed_range: printedRange, ref_low: null, ref_high: null, flag: flagOf(raw.flag) };
	if (!name) say("name", "What's the test called?", true);

	const marker = labMarkers.get(raw.marker) || labMarkers.match(name, unit);
	const parsed = parseValue(printedValue);
	if (!parsed) say("value", printedValue ? "That isn't a number I can keep." : "The value is missing.", true);
	const range = parseRange(printedRange);
	if (!range) say("range", "I can't read that range. Write it like 74-99, <201 or >60, or clear it.", true);

	let convert = (n) => n;
	if (marker) {
		row.marker = marker.id;
		const known = labMarkers.unitFor(marker, unit);
		if (known === null) {
			say("unit", unit ? `"${unit}" isn't a unit I know for ${marker.name}.` : "The unit is missing.", true);
			return { row, problems };
		}
		row.unit = marker.unit || null;
		if (marker.unit === "") row.printed_unit = null;
		convert = (n) => labMarkers.convert(marker, n, known);
	}
	if (range) {
		row.ref_low = range.low == null ? null : convert(range.low);
		row.ref_high = range.high == null ? null : convert(range.high);
	}
	if (!parsed) return { row, problems };
	row.comparator = parsed.comparator;
	row.value = convert(parsed.value);

	if (marker) {
		const [min, max] = marker.limits;
		if (row.value < min || row.value > max) say("value", `${printedValue} would be very unusual for ${marker.name}. Check the decimal point and the unit.`);
		else {
			const before = last(marker.id);
			if (before && !row.comparator && before.value > 0 && row.value > 0 && (row.value > before.value * JUMP || row.value < before.value / JUMP)) {
				say("value", `That's a big change from your last one, ${before.value}${marker.unit ? ` ${marker.unit}` : ""}. Check the decimal point.`);
			}
		}
	}
	const place = placeOf(row);
	// A value sitting exactly on a limit may be flagged either way ("<201").
	const onEdge = row.value === row.ref_low || row.value === row.ref_high;
	if (place && !onEdge && ((row.flag === "H" && place !== "high") || (row.flag === "L" && place !== "low"))) say("range", `The report marks this ${row.flag === "H" ? "high" : "low"}, but the numbers don't say so.`);
	if (had(row)) say("duplicate", "You already have this result for that day.");
	return { row, problems };
}

/** What their earlier reports say, for the checks above. `except` is the report being edited. */
async function historyFor(profileId, collectedOn, except = null) {
	const [rows] = await pool.query(
		`SELECT r.marker, r.printed_name, r.comparator, r.value, p.collected_on FROM lab_result r JOIN lab_report p ON p.id = r.report_id
		 WHERE p.profile_id = ? AND p.uuid <> ? AND p.deleted_at IS NULL AND r.deleted_at IS NULL ORDER BY p.collected_on DESC, r.id DESC LIMIT 5000`,
		[profileId, except || ""],
	);
	const key = (r) => r.marker || labMarkers.normName(r.printed_name);
	const latest = new Map();
	const sameDay = new Set();
	for (const r of rows) {
		const day = ymd(r.collected_on);
		const value = Number(r.value);
		if (r.marker && !r.comparator && !latest.has(r.marker) && (!collectedOn || day < collectedOn)) latest.set(r.marker, { value, collected_on: day });
		if (day === collectedOn) sameDay.add(`${key(r)}|${r.comparator || ""}|${value}`);
	}
	return { last: (marker) => latest.get(marker) || null, had: (r) => sameDay.has(`${key(r)}|${r.comparator || ""}|${r.value}`) };
}

function head(body) {
	const hours = blank(body.fasting_hours) ? null : Number(body.fasting_hours);
	if (hours !== null && (!Number.isFinite(hours) || hours < 0 || hours > 72)) throw badRequest("Hours fasted is a number from 0 to 72.");
	return {
		collected_on: pastDay(body.collected_on, "The day it was collected"),
		lab_name: text(body.lab_name, 120),
		// Eight hours is what labs call fasting. Unknown stays unknown.
		fasting: hours !== null ? (hours >= 8 ? 1 : 0) : typeof body.fasting === "boolean" ? Number(body.fasting) : null,
		fasting_hours: hours, notes: text(body.notes, 1000),
	};
}

/** Every row read and vouched for, or a 422 whose `rows` say what to look at. */
async function checkRows(profileId, body, collectedOn, except) {
	const given = Array.isArray(body.results) ? body.results : [];
	if (!given.length) throw badRequest("Add at least one result.");
	if (given.length > MAX_ROWS) throw badRequest(`At most ${MAX_ROWS} results in one report.`);
	const history = await historyFor(profileId, collectedOn, except);
	const seen = new Set();
	const rows = given.map((raw) => {
		const { row, problems } = read(raw, history);
		const key = row.marker || labMarkers.normName(row.printed_name);
		if (key && seen.has(key)) problems.push({ field: "name", reason: "This test is in the list twice.", must: true });
		seen.add(key);
		return { row, problems, open: problems.some((p) => p.must || raw?.confirmed !== true) };
	});
	if (rows.some((r) => r.open)) {
		throw Object.assign(new Error("Some results need a look before I save them."), {
			status: 422, rows: rows.flatMap((r, index) => (r.open ? [{ index, problems: r.problems }] : [])),
		});
	}
	return rows.map((r) => r.row);
}

const HEAD = ["collected_on", "lab_name", "fasting", "fasting_hours", "notes"];
const RESULT = ["marker", "printed_name", "comparator", "value", "unit", "printed_value", "printed_unit", "printed_range", "ref_low", "ref_high", "flag"];
const insertResults = (conn, reportId, rows, from = 0) =>
	conn.query(`INSERT INTO lab_result (uuid, report_id, ${RESULT.join(", ")}, sort) VALUES ?`, [rows.map((r, i) => [uuidv4(), reportId, ...RESULT.map((f) => r[f]), from + i])]);

async function inTransaction(fn) {
	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const out = await fn(conn);
		await conn.commit();
		return out;
	} catch (err) {
		await conn.rollback();
		throw err;
	} finally {
		conn.release();
	}
}

const SOURCES = new Set(["photo", "chat"]);
async function add(profileId, body = {}) {
	const h = head(body);
	const rows = await checkRows(profileId, body, h.collected_on, null);
	const uuid = uuidv4();
	await inTransaction(async (conn) => {
		const [r] = await conn.query(`INSERT INTO lab_report (uuid, profile_id, ${HEAD.join(", ")}, source) VALUES (?, ?, ${HEAD.map(() => "?").join(", ")}, ?)`,
			[uuid, profileId, ...HEAD.map((f) => h[f]), SOURCES.has(body.source) ? body.source : "manual"]);
		await insertResults(conn, r.insertId, rows);
	});
	return { uuid };
}

/** A report as the sheet sends it back, whole. Null when it isn't theirs. */
async function update(profileId, uuid, body = {}) {
	const [found] = await pool.query(`SELECT id FROM lab_report WHERE uuid = ? AND profile_id = ? AND deleted_at IS NULL`, [String(uuid || ""), profileId]);
	if (!found.length) return null;
	const h = head(body);
	const rows = await checkRows(profileId, body, h.collected_on, String(uuid));
	await inTransaction(async (conn) => {
		await conn.query(`UPDATE lab_report SET ${HEAD.map((f) => `${f} = ?`).join(", ")} WHERE id = ? AND profile_id = ?`, [...HEAD.map((f) => h[f]), found[0].id, profileId]);
		await conn.query(`UPDATE lab_result SET deleted_at = CURRENT_TIMESTAMP(3) WHERE report_id = ? AND deleted_at IS NULL`, [found[0].id]);
		await insertResults(conn, found[0].id, rows);
	});
	return { uuid: String(uuid) };
}

/** Removed whole; `restore` is the Undo. */
async function remove(profileId, uuid) {
	const [r] = await pool.query(`UPDATE lab_report SET deleted_at = CURRENT_TIMESTAMP(3) WHERE uuid = ? AND profile_id = ? AND deleted_at IS NULL`, [String(uuid || ""), profileId]);
	return r.affectedRows > 0;
}
async function restore(profileId, uuid) {
	const [r] = await pool.query(`UPDATE lab_report SET deleted_at = NULL WHERE uuid = ? AND profile_id = ? AND deleted_at IS NOT NULL`, [String(uuid || ""), profileId]);
	return r.affectedRows > 0;
}

const num = (v) => (v == null ? null : Number(v));
function resultOf(r) {
	const out = {
		uuid: r.uuid, marker: r.marker || null, name: labMarkers.get(r.marker)?.name || r.printed_name, printed_name: r.printed_name,
		comparator: r.comparator || null, value: num(r.value), unit: r.unit || null, ref_low: num(r.ref_low), ref_high: num(r.ref_high), flag: r.flag || null,
		printed_value: r.printed_value, printed_unit: r.printed_unit || null, printed_range: r.printed_range || null,
	};
	return { ...out, status: statusOf(out) };
}

/** Every report, newest first, with its results in the order they were printed. */
async function reports(profileId) {
	const [heads] = await pool.query(`SELECT * FROM lab_report WHERE profile_id = ? AND deleted_at IS NULL ORDER BY collected_on DESC, id DESC LIMIT 500`, [profileId]);
	if (!heads.length) return [];
	const [rows] = await pool.query(`SELECT * FROM lab_result WHERE report_id IN (?) AND deleted_at IS NULL ORDER BY sort, id`, [heads.map((h) => h.id)]);
	const byReport = new Map(heads.map((h) => [Number(h.id), []]));
	for (const r of rows) byReport.get(Number(r.report_id))?.push(resultOf(r));
	return heads.map((h) => ({
		uuid: h.uuid, collected_on: ymd(h.collected_on), lab_name: h.lab_name || null, fasting: h.fasting == null ? null : !!Number(h.fasting), fasting_hours: num(h.fasting_hours),
		notes: h.notes || null, source: h.source, results: byReport.get(Number(h.id)),
	}));
}

// ---------------------------------------------------------------------------
// When to test again
// ---------------------------------------------------------------------------

const EARLY_DAYS = 30;
const MAX_AHEAD_DAYS = 366 * 3;
const daysFrom = (date, days) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86400_000).toISOString().slice(0, 10);

/** The recheck date still standing, or null: a newer report from up to a month before it, or later, settles it. */
async function recheck(profileId, all) {
	const [rows] = await pool.query(`SELECT recheck_on, latest_on FROM lab_recheck WHERE profile_id = ?`, [profileId]).catch((err) => {
		if (err.code === "ER_NO_SUCH_TABLE") return [[]];
		throw err;
	});
	if (!rows.length) return null;
	const on = ymd(rows[0].recheck_on), since = rows[0].latest_on ? ymd(rows[0].latest_on) : "";
	return all.some((r) => r.collected_on > since && r.collected_on >= daysFrom(on, -EARLY_DAYS)) ? null : on;
}
/** A day to test again by. Yesterday passes, since the server's day can be ahead of theirs. */
function recheckDay(on, now = new Date()) {
	const today = now.toISOString().slice(0, 10);
	if (!isDate(on)) throw badRequest("Pick a day to test again by.");
	if (on < daysFrom(today, -1)) throw badRequest("Pick a day that's still to come.");
	if (on > daysFrom(today, MAX_AHEAD_DAYS)) throw badRequest("Pick a day within the next three years.");
	return on;
}
/** Set it, or clear it with null. */
async function setRecheck(profileId, on) {
	if (on === null) {
		await pool.query(`DELETE FROM lab_recheck WHERE profile_id = ?`, [profileId]);
		return { recheck_on: null };
	}
	const day = recheckDay(on);
	await pool.query(
		`INSERT INTO lab_recheck (profile_id, recheck_on, latest_on)
		 VALUES (?, ?, (SELECT MAX(collected_on) FROM lab_report WHERE profile_id = ? AND deleted_at IS NULL))
		 ON DUPLICATE KEY UPDATE recheck_on = VALUES(recheck_on), latest_on = VALUES(latest_on)`,
		[profileId, day, profileId],
	);
	return { recheck_on: day };
}

async function list(profileId) {
	const all = await reports(profileId);
	return { ...labMarkers.catalog(), reports: all, recheck_on: await recheck(profileId, all) };
}

// ---------------------------------------------------------------------------
// One result at a time (chat)
// ---------------------------------------------------------------------------

/** Add one checked row to that day's report, or start one. */
async function addResult(profileId, collectedOn, raw) {
	const [found] = await pool.query(`SELECT id FROM lab_report WHERE profile_id = ? AND collected_on = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1`, [profileId, collectedOn]);
	const [row] = await checkRows(profileId, { results: [{ ...raw, confirmed: true }] }, collectedOn, null);
	if (!found.length) return add(profileId, { collected_on: collectedOn, source: "chat", results: [{ ...raw, confirmed: true }] });
	await insertResults(pool, found[0].id, [row], MAX_ROWS);
	return { uuid: null };
}

const OWN = `r.uuid = ? AND r.deleted_at IS NULL AND p.profile_id = ? AND p.deleted_at IS NULL`;
/** Change one result's value or unit; its range and flag go when the unit does, and a flag no longer fits a new value. */
async function updateResult(profileId, uuid, { value, unit }) {
	const [rows] = await pool.query(`SELECT r.* FROM lab_result r JOIN lab_report p ON p.id = r.report_id WHERE ${OWN}`, [uuid, profileId]);
	if (!rows.length) return false;
	const before = rows[0];
	const { row, problems } = read({
		marker: before.marker, name: before.printed_name, value: value ?? before.printed_value, unit: unit ?? before.printed_unit, range: unit ? null : before.printed_range, flag: null,
	});
	if (problems.some((p) => p.must)) throw badRequest(problems.find((p) => p.must).reason);
	await pool.query(`UPDATE lab_result SET ${RESULT.map((f) => `${f} = ?`).join(", ")} WHERE id = ?`, [...RESULT.map((f) => row[f]), before.id]);
	return true;
}
async function removeResult(profileId, uuid) {
	const [r] = await pool.query(`UPDATE lab_result r JOIN lab_report p ON p.id = r.report_id SET r.deleted_at = CURRENT_TIMESTAMP(3) WHERE ${OWN}`, [uuid, profileId]);
	return r.affectedRows > 0;
}

// ---------------------------------------------------------------------------
// Chat grounding
// ---------------------------------------------------------------------------

const KEYWORDS = /\b(labs?|re-?check|re-?test|lab (?:results?|work|report)|blood ?work|blood tests?|cholesterol|ldl|hdl|apo ?b|lipids?|lipoprotein|lp ?\(?a\)?|triglycerides?|a1c|glucose|blood sugar|insulin|creatinine|e?gfr|kidneys?|liver|alt|ast|bilirubin|albumin|tsh|thyroid|vitamin d|b12|ferritin|testosterone|hemoglobin|platelets|crp|(?:heart|artery|arteries|cardiovascular) (?:health|risk)|longevity)\b/i;
const matches = (message) => typeof message === "string" && KEYWORDS.test(message);
const shown = (r) => `${r.comparator || ""}${r.value}${r.unit ? ` ${r.unit}` : ""}`;
const rangeWords = (r) => (r.ref_low != null && r.ref_high != null ? `${r.ref_low}-${r.ref_high}` : r.ref_high != null ? `up to ${r.ref_high}` : r.ref_low != null ? `${r.ref_low} or more` : null);
const PLACE = { high: "ABOVE this lab's range", low: "BELOW this lab's range", in: "in range" };

/** The latest of each test with the one before it. Adults only; null when none are kept. */
async function buildContext(profileId, { message, audience, force = false } = {}) {
	if (!profileId || audience !== "adult" || !(force || matches(message))) return null;
	const all = await reports(profileId);
	const again = await recheck(profileId, all);
	const againLine = again ? [`They mean to have their labs done again by ${again}, a day they set. The app sends no reminder.`] : [];
	if (!all.length) return againLine[0] || null;
	const series = new Map();
	for (const p of all) for (const r of p.results) {
		const key = r.marker || labMarkers.normName(r.printed_name);
		series.set(key, [...(series.get(key) || []), { ...r, on: p.collected_on, fasting: p.fasting }]);
	}
	return [
		"Their own lab results, as they saved them, latest first with the one before. Private to them: nobody else in the family can see these, so don't bring them up in front of others. The range is the one printed on that report. Report them and what a test generally measures; never diagnose, never suggest starting, stopping or changing a medicine, and send questions about what to do to their doctor.",
		...[...series.values()].slice(0, 70).map(([now, before]) => {
			const range = rangeWords(now);
			const fast = now.marker === "glucose" ? (now.fasting === null ? "fasting unknown" : now.fasting ? "fasting" : "not fasting") : null;
			return `- ${now.name}: ${[shown(now), now.on, fast, range && `range ${range}`, now.status && PLACE[now.status]].filter(Boolean).join(", ")}${before ? `; before that ${shown(before)} on ${before.on}` : ""}`;
		}),
		...againLine,
	].join("\n");
}

module.exports = {
	parseValue, parseRange, placeOf, statusOf, read, historyFor, add, update, remove, restore, reports, list, recheckDay, setRecheck,
	addResult, updateResult, removeResult, shown, matches, buildContext, isDate, MAX_ROWS,
};
