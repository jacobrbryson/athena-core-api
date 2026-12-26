const { randomUUID: uuidv4 } = require("crypto");
const pool = require("../helpers/db");
const workoutHistory = require("./workoutHistory");
const nutrients = require("./nutrients");

/**
 * Training programs and nutrition — the Health page's plan (migration 0073).
 *
 * WHOOP knows a workout happened; it doesn't know what the person meant to do,
 * and nothing they connect can see a plate. This is the intent (a weekly
 * pattern of sessions over N weeks) and the log (what they ate, and against
 * what targets). Every query is keyed by the caller's own profile id, and the
 * routes are adult-only.
 *
 * A session is "done" when the person ticks it, or when a recorded workout of
 * the matching kind started that local day. The second is computed on read so
 * a deleted or re-synced workout never leaves a stale tick behind.
 */

const KINDS = ["gym", "run", "ride", "sport", "recovery", "rest", "other"];
/** Which recorded WHOOP sport names count as which planned kind. */
const KIND_SPORTS = {
	gym: /lifting|powerlifting|functional|crossfit|hiit|strength|box/i,
	run: /running|track|jog/i,
	ride: /cycling|biking|spin|bike/i,
	sport: /soccer|football|basketball|tennis|pickleball|hockey|lacrosse|volleyball|baseball|rugby|golf/i,
	recovery: /yoga|stretch|mobility|walking|pilates|meditation|recovery|sauna|massage/i,
};
const LOG_STATUSES = new Set(["done", "skipped"]);
const DAY_MS = 86400_000;

/** Field -> [min, max] for a daily target. */
const TARGETS = {
	calories: [800, 8000],
	protein_g: [10, 600],
	carbs_g: [0, 1200],
	fat_g: [0, 400],
	water_oz: [8, 400],
	// Sodium, sugar, saturated fat and caffeine are limits; fiber and potassium are goals.
	fiber_g: [5, 150],
	sugar_g: [0, 500],
	sat_fat_g: [0, 200],
	sodium_mg: [500, 10000],
	potassium_mg: [500, 10000],
	caffeine_mg: [0, 1000],
	sleep_hours: [4, 12],
	// A week, not a day; workoutHistory.cardioMinutes says what counts.
	cardio_minutes: [10, 1500],
	// Body goals (owner, 2026-12-04), shown as progress on the Health page:
	// each a goal and where it started from, so progress has a direction. The
	// old weight range (target_weight_low/high_kg) read "185–200" as reached at
	// 196.5 when the goal was 200; migration 0133 replaced it.
	target_weight_kg: [25, 300],
	start_weight_kg: [25, 300],
	target_body_fat_percent: [3, 60],
	start_body_fat_percent: [3, 60],
	target_lean_mass_kg: [20, 200],
	start_lean_mass_kg: [20, 200],
};
/** Field -> [min, max] for one logged entry. */
const ENTRY = {
	calories: [0, 6000],
	protein_g: [0, 500],
	carbs_g: [0, 1000],
	fat_g: [0, 400],
	water_oz: [0, 200],
};
/** Where an entry came from: typed, estimated from a photo, a barcode lookup, a starred favorite, told to Athena, picked from USDA's database. */
const SOURCES = new Set(["manual", "photo", "barcode", "favorite", "described", "usda"]);

function badRequest(message) {
	return Object.assign(new Error(message), { status: 400 });
}
const num = (v) => (v === null || v === undefined ? null : Number(v));
const isDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const ymd = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const text = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const addDays = (date, days) => new Date(Date.parse(`${date}T12:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
/** 0 = Monday … 6 = Sunday, for a YYYY-MM-DD date. */
const weekdayOf = (date) => (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7;
const mondayOf = (date) => addDays(date, -weekdayOf(date));

/** The person's "today" as the client saw it; the server's UTC date when absent or nonsense. */
function dayOr(date) {
	return isDate(date) ? date : new Date().toISOString().slice(0, 10);
}

function bounded(source, spec, { label = "" } = {}) {
	const out = {};
	for (const [field, [min, max]] of Object.entries(spec)) {
		const raw = source[field];
		if (raw === null || raw === undefined || raw === "") {
			out[field] = null;
			continue;
		}
		const value = Number(raw);
		if (!Number.isFinite(value) || value < min || value > max) throw badRequest(`${label}${field.replace(/_/g, " ")} must be between ${min} and ${max}.`);
		out[field] = value;
	}
	return out;
}

// ---------------------------------------------------------------------------
// Training program
// ---------------------------------------------------------------------------

function exercisesOf(raw) {
	const list = typeof raw === "string" ? (() => { try { return JSON.parse(raw); } catch { return []; } })() : raw;
	return Array.isArray(list) ? list.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim().slice(0, 60)).slice(0, 20) : [];
}

function sessionOf(row) {
	return { uuid: row.uuid, weekday: Number(row.weekday), kind: row.kind, title: row.title, focus: row.focus || null, detail: row.detail || null, exercises: exercisesOf(row.exercises) };
}

async function activeProgramRow(profileId) {
	const [rows] = await pool.query(
		`SELECT id, uuid, name, goal, starts_on, weeks FROM training_program
		 WHERE profile_id = ? AND ended_at IS NULL ORDER BY id DESC LIMIT 1`,
		[profileId],
	);
	return rows[0] || null;
}

/**
 * The active program with this week's sessions, each marked done / skipped /
 * planned for its date. `today` is the client's local date.
 */
async function program(profileId, { today } = {}) {
	const day = dayOr(today);
	const row = await activeProgramRow(profileId);
	if (!row) return null;
	const startsOn = ymd(row.starts_on);
	const weeks = Number(row.weeks);
	const weekNumber = Math.floor((Date.parse(`${mondayOf(day)}T12:00:00Z`) - Date.parse(`${mondayOf(startsOn)}T12:00:00Z`)) / (7 * DAY_MS)) + 1;
	const monday = mondayOf(day);
	const sunday = addDays(monday, 6);
	const [[sessions], [logs], workouts] = await Promise.all([
		pool.query(`SELECT id, uuid, weekday, kind, title, focus, detail, exercises FROM training_session WHERE program_id = ? ORDER BY weekday, sort, id`, [row.id]),
		pool.query(
			`SELECT l.session_id, l.done_on, l.status FROM training_log l JOIN training_session s ON s.id = l.session_id
			 WHERE s.program_id = ? AND l.profile_id = ? AND l.done_on BETWEEN ? AND ?`,
			[row.id, profileId, monday, sunday],
		),
		// The workouts that might tick a session this week; a failed read only
		// means nothing is auto-ticked, never that the plan won't load.
		workoutHistory.list(profileId, { days: 14, limit: 200 }).catch(() => []),
	]);
	const marks = new Map(logs.map((l) => [`${l.session_id}:${ymd(l.done_on)}`, l.status]));
	const week = sessions.map((s) => {
		const date = addDays(monday, Number(s.weekday));
		const mark = marks.get(`${s.id}:${date}`) || null;
		const matching = KIND_SPORTS[s.kind];
		const recorded = matching ? workouts.find((w) => w.date === date && w.sport && matching.test(w.sport)) : null;
		const status = mark || (recorded ? "done" : date < day ? "missed" : date === day ? "today" : "planned");
		return { ...sessionOf(s), date, status, marked: !!mark, recorded: recorded ? { sport: recorded.sport, minutes: recorded.minutes, strain: recorded.strain } : null };
	});
	return {
		uuid: row.uuid, name: row.name, goal: row.goal || null, starts_on: startsOn, weeks,
		week_number: weekNumber, ended: weekNumber > weeks, before_start: day < startsOn,
		week_of: monday, sessions: week,
	};
}

function validSessions(list) {
	if (!Array.isArray(list) || !list.length) throw badRequest("A program needs at least one session.");
	if (list.length > 21) throw badRequest("At most 21 sessions a week.");
	return list.map((s, i) => {
		const weekday = Number(s?.weekday);
		if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) throw badRequest(`Session ${i + 1} needs a weekday (0 = Monday … 6 = Sunday).`);
		const kind = KINDS.includes(s.kind) ? s.kind : null;
		if (!kind) throw badRequest(`Session ${i + 1} kind must be one of ${KINDS.join(", ")}.`);
		const title = text(s.title, 60);
		if (!title) throw badRequest(`Session ${i + 1} needs a title.`);
		return { weekday, kind, title, focus: text(s.focus, 60), detail: text(s.detail, 255), exercises: exercisesOf(s.exercises), sort: i };
	});
}

/**
 * Start a program, replacing whichever one is active (it is ended, not
 * deleted, so its logs keep meaning something).
 */
async function saveProgram(profileId, body = {}) {
	const name = text(body.name, 80);
	if (!name) throw badRequest("The program needs a name.");
	const startsOn = body.starts_on ? String(body.starts_on).slice(0, 10) : new Date().toISOString().slice(0, 10);
	if (!isDate(startsOn)) throw badRequest("Start date must be YYYY-MM-DD.");
	const weeks = Number(body.weeks);
	if (!Number.isInteger(weeks) || weeks < 1 || weeks > 104) throw badRequest("Weeks must be a whole number from 1 to 104.");
	const sessions = validSessions(body.sessions);
	const uuid = uuidv4();
	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const [previous] = await conn.query(`SELECT id FROM training_program WHERE profile_id = ? AND ended_at IS NULL`, [profileId]);
		await conn.query(`UPDATE training_program SET ended_at = CURRENT_TIMESTAMP(3) WHERE profile_id = ? AND ended_at IS NULL`, [profileId]);
		const [result] = await conn.query(
			`INSERT INTO training_program (uuid, profile_id, name, goal, starts_on, weeks) VALUES (?, ?, ?, ?, ?, ?)`,
			[uuid, profileId, name, text(body.goal, 255), startsOn, weeks],
		);
		await conn.query(
			`INSERT INTO training_session (uuid, program_id, weekday, kind, title, focus, detail, exercises, sort) VALUES ?`,
			[sessions.map((s) => [uuidv4(), result.insertId, s.weekday, s.kind, s.title, s.focus, s.detail, JSON.stringify(s.exercises), s.sort])],
		);
		// Editing the program shouldn't wipe what was already ticked: marks carry
		// over to the session on the same weekday with the same title.
		if (previous.length) {
			await conn.query(
				`INSERT IGNORE INTO training_log (profile_id, session_id, done_on, status)
				 SELECT l.profile_id, ns.id, l.done_on, l.status FROM training_log l
				 JOIN training_session os ON os.id = l.session_id
				 JOIN training_session ns ON ns.program_id = ? AND ns.weekday = os.weekday AND ns.title = os.title
				 WHERE os.program_id IN (?) AND l.profile_id = ?`,
				[result.insertId, previous.map((r) => r.id), profileId],
			);
		}
		await conn.commit();
	} catch (err) {
		await conn.rollback();
		throw err;
	} finally {
		conn.release();
	}
	return uuid;
}

/** End the active program. Returns whether there was one. */
async function endProgram(profileId) {
	const [result] = await pool.query(`UPDATE training_program SET ended_at = CURRENT_TIMESTAMP(3) WHERE profile_id = ? AND ended_at IS NULL`, [profileId]);
	return result.affectedRows > 0;
}

/**
 * Mark a session of the person's active program done or skipped on a date, or
 * clear the mark (status null). The session must belong to them.
 */
async function markSession(profileId, sessionUuid, { date, status } = {}) {
	if (!isDate(date)) throw badRequest("A date (YYYY-MM-DD) is required.");
	if (status !== null && !LOG_STATUSES.has(status)) throw badRequest("Status must be done, skipped or null.");
	const [rows] = await pool.query(
		`SELECT s.id FROM training_session s JOIN training_program p ON p.id = s.program_id
		 WHERE s.uuid = ? AND p.profile_id = ? AND p.ended_at IS NULL`,
		[String(sessionUuid || ""), profileId],
	);
	if (!rows.length) return false;
	if (status === null) {
		await pool.query(`DELETE FROM training_log WHERE session_id = ? AND done_on = ? AND profile_id = ?`, [rows[0].id, date, profileId]);
	} else {
		await pool.query(
			`INSERT INTO training_log (profile_id, session_id, done_on, status) VALUES (?, ?, ?, ?)
			 ON DUPLICATE KEY UPDATE status = VALUES(status)`,
			[profileId, rows[0].id, date, status],
		);
	}
	return true;
}

// ---------------------------------------------------------------------------
// Nutrition
// ---------------------------------------------------------------------------

async function targets(profileId) {
	// SELECT * so a column a migration hasn't added yet reads as no target instead of failing the page.
	const [rows] = await pool.query(`SELECT * FROM nutrition_target WHERE profile_id = ?`, [profileId]);
	if (!rows.length) return null;
	return Object.fromEntries(Object.keys(TARGETS).map((k) => [k, num(rows[0][k])]));
}

/**
 * Change the person's targets. Only the fields sent change — the daily
 * targets form and the body-composition form each save their own — and a
 * field sent blank clears that target.
 */
async function saveTargets(profileId, body = {}) {
	const given = Object.keys(TARGETS).filter((k) => Object.prototype.hasOwnProperty.call(body || {}, k));
	const values = bounded(body || {}, Object.fromEntries(given.map((k) => [k, TARGETS[k]])));
	if (!given.length) return targets(profileId);
	await pool.query(
		`INSERT INTO nutrition_target (profile_id, ${given.join(", ")}) VALUES (?, ${given.map(() => "?").join(", ")})
		 ON DUPLICATE KEY UPDATE ${given.map((f) => `${f} = VALUES(${f})`).join(", ")}`,
		[profileId, ...given.map((f) => values[f])],
	);
	return targets(profileId);
}

function entryOf(row) {
	return {
		uuid: row.uuid, eaten_on: ymd(row.eaten_on), label: row.label, portions: num(row.portions) || 1,
		calories: num(row.calories), protein_g: num(row.protein_g), carbs_g: num(row.carbs_g), fat_g: num(row.fat_g), water_oz: num(row.water_oz),
		...nutrients.fromRow(row),
		source: row.source || "manual", serving: row.serving || null, barcode: row.barcode || null,
		created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
	};
}

function favoriteOf(row) {
	return {
		uuid: row.uuid, label: row.label,
		calories: num(row.calories), protein_g: num(row.protein_g), carbs_g: num(row.carbs_g), fat_g: num(row.fat_g), water_oz: num(row.water_oz),
		...nutrients.fromRow(row),
		serving: row.serving || null, barcode: row.barcode || null,
	};
}
/** The same food with its numbers times `k`. */
function timesFood(food, k) {
	if (k === 1) return food;
	const times = (v) => (v === null || v === undefined ? null : Math.round(Number(v) * k * 10) / 10);
	return { ...food, ...Object.fromEntries(TOTAL_FIELDS.map((f) => [f, f === "calories" && food[f] != null ? Math.round(food[f] * k) : times(food[f])])), ...nutrients.scaled(food, k) };
}
/** A logged row as the single serving it came from: what a repeat or a star starts with. */
const servingOf = (row) => timesFood(favoriteOf(row), 1 / (num(row.portions) || 1));
/** How many servings a request says it is; one when it doesn't. */
function portionsOf(body) {
	if (body.portions === null || body.portions === undefined || body.portions === "") return 1;
	const n = Number(body.portions);
	if (!Number.isFinite(n) || n < 0.1 || n > 100) throw badRequest("Servings must be between 0.1 and 100.");
	return Math.round(n * 100) / 100;
}
const SET_NUTRIENTS = nutrients.COLUMNS.map((c) => `${c} = ?`).join(", ");
const sameFood = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/** The person's starred foods, alphabetical. */
async function favorites(profileId) {
	const [rows] = await pool.query(
		`SELECT uuid, label, calories, protein_g, carbs_g, fat_g, water_oz, ${nutrients.SQL}, serving, barcode FROM nutrition_favorite WHERE profile_id = ? ORDER BY label LIMIT 200`,
		[profileId],
	);
	return rows.map(favoriteOf);
}

const RECENT_LIMIT = 25;
/**
 * The person's last 25 distinct foods (by name, any case), newest first, that
 * aren't starred — the Log food menu's Recent tab. Shaped like a favorite, one
 * serving each however many were eaten;
 * the uuid is the latest entry's. Logging one is an ordinary addEntry.
 */
async function recentFoods(profileId, starred = []) {
	const [rows] = await pool.query(
		`SELECT uuid, label, calories, protein_g, carbs_g, fat_g, water_oz, ${nutrients.SQL}, portions, serving, barcode FROM nutrition_entry
		 WHERE profile_id = ? AND deleted_at IS NULL ORDER BY eaten_on DESC, id DESC LIMIT 400`,
		[profileId],
	);
	const seen = new Set(starred.map((f) => String(f.label).trim().toLowerCase()));
	const out = [];
	for (const row of rows) {
		const key = String(row.label).trim().toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(servingOf(row));
		if (out.length >= RECENT_LIMIT) break;
	}
	return out;
}

/** Foods they've logged whose name has every word of `q`, newest first and distinct by name. */
async function searchLogged(profileId, q, limit = 8) {
	const words = String(q || "").trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
	if (!words.length) return [];
	const [rows] = await pool.query(
		`SELECT uuid, label, calories, protein_g, carbs_g, fat_g, water_oz, ${nutrients.SQL}, portions, serving, barcode FROM nutrition_entry
		 WHERE profile_id = ? AND deleted_at IS NULL${" AND label LIKE ?".repeat(words.length)} ORDER BY eaten_on DESC, id DESC LIMIT 200`,
		[profileId, ...words.map((w) => `%${w.replace(/[\\%_]/g, "\\$&")}%`)],
	);
	const seen = new Set();
	return rows.filter((r) => {
		const key = String(r.label).trim().toLowerCase();
		return seen.has(key) ? false : seen.add(key);
	}).slice(0, limit).map(servingOf);
}

/** The label, numbers and serving of a food, validated: what an entry and a favorite share. */
function foodOf(body) {
	const values = bounded(body, ENTRY);
	const more = nutrients.fromBody(body);
	if (TOTAL_FIELDS.every((f) => values[f] === null) && !nutrients.known(more)) throw badRequest("Enter calories, a macro, or water.");
	const label = text(body.label, 120) || (values.water_oz !== null && !nutrients.known(more) && TOTAL_FIELDS.every((f) => f === "water_oz" || values[f] === null) ? "Water" : null);
	if (!label) throw badRequest("Say what it was.");
	const barcode = typeof body.barcode === "string" && /^\d{8,14}$/.test(body.barcode) ? body.barcode : null;
	return { label, ...values, ...more, serving: text(body.serving, 60), barcode };
}

/**
 * A food sent without nutrients (a repeat, a star, or an app that doesn't know
 * them) takes the ones already kept for the same food: same name, same
 * calories a serving. Anything else stays unknown. A failed look never stops the write.
 */
async function withKnownNutrients(profileId, food, portions = 1) {
	if (food.calories === null || nutrients.known(food)) return food;
	const some = nutrients.COLUMNS.map((c) => `${c} IS NOT NULL`).join(" OR ");
	try {
		for (const [servings, from] of [["1", "nutrition_favorite WHERE"], ["COALESCE(portions, 1)", "nutrition_entry WHERE deleted_at IS NULL AND"]]) {
			const [rows] = await pool.query(
				`SELECT ${nutrients.SQL}, ${servings} AS portions FROM ${from} profile_id = ? AND label = ? AND calories / ${servings} > ? AND calories / ${servings} < ? AND (${some}) ORDER BY id DESC LIMIT 1`,
				[profileId, food.label, food.calories / portions - 1, food.calories / portions + 1],
			);
			if (rows.length) return { ...food, ...nutrients.scaled(nutrients.fromRow(rows[0]), portions / (num(rows[0].portions) || 1)) };
		}
	} catch (err) {
		console.warn("[healthPlan] known nutrients:", err.message);
	}
	return food;
}

/**
 * The person's foods still missing fiber or saturated fat get an estimate,
 * marked as one (nutrientFill.js), if `food` is one of them. Waits a few
 * seconds for it; a slow or failed estimate never stops the write, and the
 * next such food picks up what was missed.
 */
async function fillMissing(profileId, food) {
	const fill = require("./nutrientFill");
	if (fill.missing(food)) await fill.quickly(profileId);
}

/** An edit's food: a new name or new calories make the old estimates wrong, so they're estimated afresh. */
function reestimated(was, kept, food, portions) {
	const estimated = nutrients.stillEstimated(kept, food, portions);
	const calories = num(was.calories);
	const changed = !sameFood(was.label, food.label) || (calories !== null && food.calories !== null && Math.abs(calories / (num(was.portions) || 1) - food.calories / portions) > 1);
	if (!estimated || !changed) return { ...food, estimated };
	return { ...food, ...Object.fromEntries(estimated.map((f) => [f, null])), estimated: null };
}

/**
 * Star a food, as one serving: numbers sent for several (`portions`) are
 * divided first. Saved by label, so starring it again updates the numbers.
 */
async function saveFavorite(profileId, body = {}) {
	const food = await withKnownNutrients(profileId, timesFood(foodOf(body), 1 / portionsOf(body)));
	await pool.query(
		`INSERT INTO nutrition_favorite (uuid, profile_id, label, calories, protein_g, carbs_g, fat_g, water_oz, ${nutrients.SQL}, serving, barcode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ${nutrients.COLUMNS.map(() => "?").join(", ")}, ?, ?)
		 ON DUPLICATE KEY UPDATE calories = VALUES(calories), protein_g = VALUES(protein_g), carbs_g = VALUES(carbs_g), fat_g = VALUES(fat_g),
		 water_oz = VALUES(water_oz), ${nutrients.COLUMNS.map((c) => `${c} = VALUES(${c})`).join(", ")}, serving = VALUES(serving), barcode = VALUES(barcode)`,
		[uuidv4(), profileId, food.label, food.calories, food.protein_g, food.carbs_g, food.fat_g, food.water_oz, ...nutrients.params(food), food.serving, food.barcode],
	);
	await fillMissing(profileId, food);
	return (await favorites(profileId)).find((f) => sameFood(f.label, food.label)) || null;
}

/** Edit a starred food. False when it isn't theirs; its barcode stays with it. */
async function updateFavorite(profileId, uuid, body = {}) {
	const [rows] = await pool.query(`SELECT id, label, calories, barcode, ${nutrients.SQL} FROM nutrition_favorite WHERE uuid = ? AND profile_id = ?`, [String(uuid || ""), profileId]);
	if (!rows.length) return false;
	// Nutrients the edit doesn't mention stay as they were.
	const kept = nutrients.fromRow(rows[0]);
	const food = reestimated(rows[0], kept, foodOf({ ...kept, ...body, barcode: rows[0].barcode }), 1);
	try {
		await pool.query(
			`UPDATE nutrition_favorite SET label = ?, calories = ?, protein_g = ?, carbs_g = ?, fat_g = ?, water_oz = ?, ${SET_NUTRIENTS}, serving = ? WHERE id = ? AND profile_id = ?`,
			[food.label, food.calories, food.protein_g, food.carbs_g, food.fat_g, food.water_oz, ...nutrients.params(food), food.serving, rows[0].id, profileId],
		);
	} catch (err) {
		if (err.code === "ER_DUP_ENTRY") throw badRequest("You already have a favorite with that name.");
		throw err;
	}
	await fillMissing(profileId, food);
	return true;
}

/** A starred food's picture, painted once per food name (provisions.dishImage). Null when it isn't theirs. */
async function favoriteImage(profileId, uuid) {
	const [rows] = await pool.query(`SELECT label FROM nutrition_favorite WHERE uuid = ? AND profile_id = ?`, [String(uuid || ""), profileId]);
	if (!rows.length) return null;
	return require("./provisions").dishImage(rows[0].label);
}

async function removeFavorite(profileId, uuid) {
	const [result] = await pool.query(`DELETE FROM nutrition_favorite WHERE uuid = ? AND profile_id = ?`, [String(uuid || ""), profileId]);
	return result.affectedRows > 0;
}

/** Log a starred food, one serving unless told how many. Null when it isn't theirs. */
async function logFavorite(profileId, uuid, { eaten_on, portions } = {}) {
	const fav = (await favorites(profileId)).find((f) => f.uuid === String(uuid || ""));
	if (!fav) return null;
	const n = portionsOf({ portions });
	return addEntry(profileId, { ...timesFood(fav, n), portions: n, eaten_on, source: "favorite" });
}

/** Log a food from their log again: one of their entries, as the single serving it was, times `portions`. Null when it isn't theirs. */
async function repeatEntry(profileId, uuid, { eaten_on, portions } = {}) {
	const [rows] = await pool.query(
		`SELECT label, calories, protein_g, carbs_g, fat_g, water_oz, ${nutrients.SQL}, portions, serving, barcode, source FROM nutrition_entry WHERE uuid = ? AND profile_id = ? AND deleted_at IS NULL`,
		[String(uuid || ""), profileId],
	);
	if (!rows.length) return null;
	const n = portionsOf({ portions });
	return addEntry(profileId, { ...timesFood(servingOf(rows[0]), n), portions: n, eaten_on, source: rows[0].source === "favorite" ? "favorite" : "manual" });
}

/** Star a food straight from one of their entries, with the numbers it was logged with. Null when it isn't theirs. */
async function starEntry(profileId, uuid) {
	const [rows] = await pool.query(
		`SELECT label, calories, protein_g, carbs_g, fat_g, water_oz, ${nutrients.SQL}, portions, serving, barcode FROM nutrition_entry WHERE uuid = ? AND profile_id = ? AND deleted_at IS NULL`,
		[String(uuid || ""), profileId],
	);
	if (!rows.length) return null;
	return saveFavorite(profileId, servingOf(rows[0]));
}

// Disliked foods (migration 0139): names only, one per food per person.

/** Their disliked foods, alphabetical. Empty before 0139. */
async function dislikes(profileId) {
	try {
		const [rows] = await pool.query(`SELECT uuid, label FROM nutrition_dislike WHERE profile_id = ? ORDER BY label LIMIT 200`, [profileId]);
		return rows.map((r) => ({ uuid: r.uuid, label: r.label }));
	} catch (err) {
		if (err.code === "ER_NO_SUCH_TABLE") return [];
		throw err;
	}
}

async function saveDislike(profileId, body = {}) {
	const label = text(body.label, 120);
	if (!label) throw badRequest("Say which food.");
	await pool.query(`INSERT IGNORE INTO nutrition_dislike (uuid, profile_id, label) VALUES (?, ?, ?)`, [uuidv4(), profileId, label]);
	return dislikes(profileId);
}

async function removeDislike(profileId, uuid) {
	const [result] = await pool.query(`DELETE FROM nutrition_dislike WHERE uuid = ? AND profile_id = ?`, [String(uuid || ""), profileId]);
	return result.affectedRows > 0;
}

/** Singular, lower case: "Mushrooms" and "mushroom" are one food. */
const dislikeKey = (s) => String(s || "").trim().toLowerCase().replace(/(?:es|s)$/, "");
/** Whether a food's name contains one of their dislikes, as a whole word ("mushroom pizza" for "mushrooms"). */
function isDisliked(label, list) {
	const words = String(label || "").toLowerCase().split(/[^a-z0-9']+/).filter(Boolean).map(dislikeKey);
	const name = ` ${words.join(" ")} `;
	return list.some((d) => {
		const key = String(d.label || d).toLowerCase().split(/[^a-z0-9']+/).filter(Boolean).map(dislikeKey).join(" ");
		return key && name.includes(` ${key} `);
	});
}

const TOTAL_FIELDS = ["calories", "protein_g", "carbs_g", "fat_g", "water_oz"];
function totalsOf(entries) {
	const sum = Object.fromEntries(TOTAL_FIELDS.map((f) => [f, 0]));
	for (const e of entries) for (const f of TOTAL_FIELDS) sum[f] += e[f] || 0;
	for (const f of TOTAL_FIELDS) sum[f] = Math.round(sum[f] * 10) / 10;
	return sum;
}

/** Today's entries and totals, and the six days before as totals only (oldest first). */
async function nutrition(profileId, { today } = {}) {
	const day = dayOr(today);
	const from = addDays(day, -6);
	const [rows] = await pool.query(
		`SELECT uuid, eaten_on, label, calories, protein_g, carbs_g, fat_g, water_oz, ${nutrients.SQL}, portions, source, serving, barcode, created_at FROM nutrition_entry
		 WHERE profile_id = ? AND deleted_at IS NULL AND eaten_on BETWEEN ? AND ? ORDER BY eaten_on, id`,
		[profileId, from, day],
	);
	const starred = await favorites(profileId);
	const entries = rows.map(entryOf);
	// An entry is starred when a favorite has its name; the star on the Today list toggles that favorite.
	const todays = entries.filter((e) => e.eaten_on === day).map((e) => ({ ...e, favorite: starred.find((f) => sameFood(f.label, e.label))?.uuid || null }));
	const days = Array.from({ length: 7 }, (_, i) => {
		const date = addDays(from, i);
		const those = entries.filter((e) => e.eaten_on === date);
		return { date, logged: those.length > 0, totals: totalsOf(those), nutrients: nutrients.sums(those, isFood) };
	});
	const [recent, disliked, tasteTest] = await Promise.all([
		recentFoods(profileId, starred),
		dislikes(profileId),
		// The Taste Test (12-17): a child's ratings and try list, for their parent's page.
		require("./guardianMissions/taste").summary(profileId).catch(() => null),
	]);
	return { date: day, entries: todays, totals: totalsOf(todays), nutrients: nutrients.sums(todays, isFood), days, favorites: starred, recent, dislikes: disliked, ...(tasteTest ? { tasteTest } : {}) };
}

const HISTORY_MAX_DAYS = 92;
const FOOD_FIELDS = ["calories", "protein_g", "carbs_g", "fat_g"];
/** Food, not just water: a day of only water isn't a day of logged food. */
const isFood = (e) => FOOD_FIELDS.some((f) => e[f] !== null);

/** Days in a row with food logged, ending today, or yesterday while today is still empty. `dates` is newest first. */
function streakOf(dates, day) {
	const have = new Set(dates);
	let at = have.has(day) ? day : addDays(day, -1);
	let n = 0;
	while (have.has(at)) {
		n += 1;
		at = addDays(at, -1);
	}
	return n;
}

/**
 * The Nutrition page's read: today's log, the targets, and each of the `days`
 * full days before today plus today (oldest first), with every entry in them
 * (newest first). The page slices its ranges out of this one answer.
 */
async function history(profileId, { today, days = HISTORY_MAX_DAYS } = {}) {
	const day = dayOr(today);
	const span = Math.min(HISTORY_MAX_DAYS, Math.max(7, Math.trunc(Number(days)) || HISTORY_MAX_DAYS));
	const from = addDays(day, -span);
	const [food, tgt, [rows], [dates]] = await Promise.all([
		nutrition(profileId, { today: day }),
		targets(profileId),
		pool.query(
			`SELECT uuid, eaten_on, label, calories, protein_g, carbs_g, fat_g, water_oz, ${nutrients.SQL}, portions, source, serving, barcode, created_at FROM nutrition_entry
			 WHERE profile_id = ? AND deleted_at IS NULL AND eaten_on BETWEEN ? AND ? ORDER BY eaten_on, id`,
			[profileId, from, day],
		),
		pool.query(
			`SELECT DISTINCT eaten_on FROM nutrition_entry
			 WHERE profile_id = ? AND deleted_at IS NULL AND eaten_on <= ? AND COALESCE(calories, protein_g, carbs_g, fat_g) IS NOT NULL
			 ORDER BY eaten_on DESC LIMIT 1000`,
			[profileId, day],
		),
	]);
	const starred = new Map(food.favorites.map((f) => [f.label.trim().toLowerCase(), f.uuid]));
	const entries = rows.map(entryOf).map((e) => ({ ...e, favorite: starred.get(e.label.trim().toLowerCase()) || null }));
	const byDay = new Map();
	for (const e of entries) byDay.set(e.eaten_on, [...(byDay.get(e.eaten_on) || []), e]);
	return {
		today: day, targets: tgt, nutrition: food,
		days: Array.from({ length: span + 1 }, (_, i) => {
			const date = addDays(from, i);
			const those = byDay.get(date) || [];
			return { date, logged: those.some(isFood), totals: totalsOf(those), nutrients: nutrients.sums(those, isFood) };
		}),
		entries: entries.reverse(),
		streak: streakOf(dates.map((r) => ymd(r.eaten_on)), day),
	};
}

/**
 * Log a food. `source` says how it arrived (manual, photo, barcode, favorite, described);
 * `favorite: true` also stars it, which is the manual form's checkbox.
 * The numbers are for everything eaten; `portions` says how many servings that was.
 */
async function addEntry(profileId, body = {}) {
	const eatenOn = dayOr(body.eaten_on);
	if (Date.parse(eatenOn) > Date.now() + 2 * DAY_MS) throw badRequest("That date is in the future.");
	const source = SOURCES.has(body.source) ? body.source : "manual";
	const portions = portionsOf(body);
	const typed = foodOf(body);
	const food = source === "manual" || source === "favorite" ? await withKnownNutrients(profileId, typed, portions) : typed;
	const uuid = uuidv4();
	await pool.query(
		`INSERT INTO nutrition_entry (uuid, profile_id, eaten_on, label, calories, protein_g, carbs_g, fat_g, water_oz, ${nutrients.SQL}, portions, source, serving, barcode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ${nutrients.COLUMNS.map(() => "?").join(", ")}, ?, ?, ?, ?)`,
		[uuid, profileId, eatenOn, food.label, food.calories, food.protein_g, food.carbs_g, food.fat_g, food.water_oz, ...nutrients.params(food), portions, source, food.serving, food.barcode],
	);
	if (body.favorite === true) await saveFavorite(profileId, { ...food, portions });
	else await fillMissing(profileId, food);
	return { uuid, eaten_on: eatenOn, source, portions, ...food };
}

/**
 * Correct a logged food, since a photo estimate or a barcode lookup can be
 * wrong. If it was starred, the favorite takes the corrected numbers too.
 * False when it isn't theirs.
 */
async function updateEntry(profileId, uuid, body = {}) {
	const [rows] = await pool.query(`SELECT id, label, calories, barcode, portions, ${nutrients.SQL} FROM nutrition_entry WHERE uuid = ? AND profile_id = ? AND deleted_at IS NULL`, [String(uuid || ""), profileId]);
	if (!rows.length) return false;
	// Nutrients the edit doesn't mention stay as they were.
	// Changing only the servings takes them along.
	const portions = portionsOf({ portions: body.portions ?? rows[0].portions });
	const kept = nutrients.scaled(nutrients.fromRow(rows[0]), portions / (num(rows[0].portions) || 1));
	const food = reestimated(rows[0], kept, foodOf({ ...kept, ...body, barcode: rows[0].barcode }), portions);
	await pool.query(
		`UPDATE nutrition_entry SET label = ?, calories = ?, protein_g = ?, carbs_g = ?, fat_g = ?, water_oz = ?, ${SET_NUTRIENTS}, portions = ?, serving = ? WHERE id = ?`,
		[food.label, food.calories, food.protein_g, food.carbs_g, food.fat_g, food.water_oz, ...nutrients.params(food), portions, food.serving, rows[0].id],
	);
	const fav = (await favorites(profileId)).find((f) => sameFood(f.label, rows[0].label));
	if (fav) {
		const one = timesFood(food, 1 / portions);
		// IGNORE: renaming onto another favorite's name keeps both as they were.
		await pool.query(
			`UPDATE IGNORE nutrition_favorite SET label = ?, calories = ?, protein_g = ?, carbs_g = ?, fat_g = ?, water_oz = ?, ${SET_NUTRIENTS}, serving = ? WHERE uuid = ? AND profile_id = ?`,
			[one.label, one.calories, one.protein_g, one.carbs_g, one.fat_g, one.water_oz, ...nutrients.params(one), one.serving, fav.uuid, profileId],
		);
	}
	await fillMissing(profileId, food);
	return true;
}

async function removeEntry(profileId, uuid) {
	const [result] = await pool.query(
		`UPDATE nutrition_entry SET deleted_at = CURRENT_TIMESTAMP(3) WHERE uuid = ? AND profile_id = ? AND deleted_at IS NULL`,
		[String(uuid || ""), profileId],
	);
	return result.affectedRows > 0;
}

/** Everything the Health page's plan needs, in one read. A missing table reads as nothing set up. */
async function overview(profileId, { today } = {}) {
	const quiet = (p, empty) => p.catch((err) => {
		if (err.code === "ER_NO_SUCH_TABLE") return empty;
		throw err;
	});
	const [prog, tgt, food] = await Promise.all([
		quiet(program(profileId, { today }), null),
		quiet(targets(profileId), null),
		quiet(nutrition(profileId, { today }), null),
	]);
	return { program: prog, targets: tgt, nutrition: food };
}

// ---------------------------------------------------------------------------
// Chat grounding
// ---------------------------------------------------------------------------

const KEYWORDS = /\b(workout|cardio|aerobic|work out|training|program|gym|lift|lifting|leg day|upper|lower body|run today|tomorrow'?s (session|workout)|what am i doing|protein|calories|macros?|carbs|fat grams|nutrition|eat(en|ing)?|ate|food|meal|hydrat|water|diet|sodium|salt|fib(?:er|re)|sugar|caffeine|potassium|hypertrophy|target weight)\b/i;
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function matches(message) {
	return typeof message === "string" && KEYWORDS.test(message);
}

/**
 * Plain facts for the prompt: this week's planned sessions and what's marked,
 * today's food against targets. Adults only; null when nothing is set up.
 */
async function buildContext(profileId, { message, audience, force = false, today } = {}) {
	if (!profileId || audience !== "adult" || !(force || matches(message))) return null;
	// Their local day, the one food is logged on: in the evening the server's is already tomorrow.
	if (!today) today = await require("./foodLog").dayOf(profileId, null).then((d) => d.today).catch(() => undefined);
	const { program: prog, targets: tgt, nutrition: food } = await overview(profileId, { today });
	const lines = [];
	if (prog) {
		lines.push(`Training program "${prog.name}"${prog.goal ? ` (goal: ${prog.goal})` : ""} — week ${prog.week_number} of ${prog.weeks}, started ${prog.starts_on}. This week (person's own plan; "done" means they ticked it or a matching WHOOP workout was recorded):`);
		for (const s of prog.sessions) {
			const what = [s.title, s.focus, s.detail].filter(Boolean).join(" · ");
			const ex = s.exercises.length ? ` — ${s.exercises.join(", ")}` : "";
			lines.push(`- ${WEEKDAYS[s.weekday]} ${s.date}: ${what} [${s.kind}] — ${s.status}${s.recorded ? ` (WHOOP: ${s.recorded.sport}, ${s.recorded.minutes} min)` : ""}${ex}`);
		}
	}
	if (tgt || food?.entries.length) {
		const t = food?.totals || {};
		const of = (v, target, unit) => `${Math.round(v || 0)}${target ? ` / ${target}` : ""} ${unit}`;
		lines.push(`Food logged today (${food?.date}, by the person — Athena can't see meals they didn't log): ${of(t.calories, tgt?.calories, "kcal")}, protein ${of(t.protein_g, tgt?.protein_g, "g")}, carbs ${of(t.carbs_g, tgt?.carbs_g, "g")}, fat ${of(t.fat_g, tgt?.fat_g, "g")}, water ${of(t.water_oz, tgt?.water_oz, "oz")}.`);
		const more = Object.entries(food?.nutrients || {}).map(([key, n]) => {
			const unit = key.split("_").at(-1);
			const name = key.slice(0, -unit.length - 1).replace(/_/g, " ").replace("sat fat", "saturated fat");
			return `${name} ${n.total}${tgt?.[key] ? ` / ${tgt[key]}` : ""} ${unit}${n.known < n.foods ? ` (known for ${n.known} of ${n.foods} foods, so the real total is higher)` : ""}${n.estimated ? ` (your own estimate for ${n.estimated} of them)` : ""}`;
		});
		if (more.length) lines.push(`Other nutrients today: ${more.join(", ")}. A nutrient not listed is unknown, not zero.`);
		for (const e of (food?.entries || []).slice(-12)) lines.push(`- ${e.portions !== 1 ? `${e.portions} servings of ` : ""}${e.label}${e.calories != null ? `, ${e.calories} kcal` : ""}${e.protein_g != null ? `, ${e.protein_g} g protein` : ""}${e.water_oz != null ? `, ${e.water_oz} oz water` : ""}`);
		if (tgt?.sleep_hours) lines.push(`Sleep target: ${tgt.sleep_hours} h.`);
		const lb = (kg) => Math.round(kg * 2.20462);
		if (tgt?.target_weight_kg) lines.push(`Target weight: ${lb(tgt.target_weight_kg)} lb${tgt.start_weight_kg ? ` (started from ${lb(tgt.start_weight_kg)} lb)` : ""}.`);
		if (tgt?.target_body_fat_percent) lines.push(`Target body fat: ${tgt.target_body_fat_percent}%${tgt.start_body_fat_percent ? ` (started from ${tgt.start_body_fat_percent}%)` : ""}.`);
		if (tgt?.target_lean_mass_kg) lines.push(`Target lean mass: ${lb(tgt.target_lean_mass_kg)} lb${tgt.start_lean_mass_kg ? ` (started from ${lb(tgt.start_lean_mass_kg)} lb)` : ""}.`);
	}
	const now = dayOr(today);
	const cardio = await workoutHistory.cardioBetween(profileId, mondayOf(now), now).catch(() => null);
	if (cardio != null && (cardio || tgt?.cardio_minutes)) {
		lines.push(`Cardio this week, Monday through today: ${cardio}${tgt?.cardio_minutes ? ` of their ${tgt.cardio_minutes} minute weekly goal` : " minutes, no weekly goal set"}. Counted from WHOOP heart-rate zones: zones 2-3 once, zones 4-5 double, easier minutes and lifting not at all.`);
	}
	if (!lines.length) return null;
	const studied = await require("./research/fuel").promptLine(profileId, message);
	if (studied) lines.push(studied);
	const names = [...(food?.favorites || []), ...(food?.recent || [])].slice(0, 30).map((f) => `"${f.label}"`);
	if (names.length) lines.push(`Their starred and recent foods, by exact name (for log_food): ${names.join(", ")}.`);
	if (food?.dislikes?.length) lines.push(`Foods they've marked as disliked: ${food.dislikes.slice(0, 30).map((d) => d.label).join(", ")}.`);
	lines.push("They set the program and targets up on the Health page. Athena can log and correct food, change favorites and set targets with her actions when they are offered; she cannot change the training program.");
	return lines.join("\n");
}

module.exports = {
	KINDS, KIND_SPORTS, program, saveProgram, endProgram, markSession,
	targets, saveTargets, nutrition, history, addEntry, updateEntry, removeEntry, overview,
	favorites, recentFoods, searchLogged, saveFavorite, updateFavorite, favoriteImage, removeFavorite, logFavorite, timesFood, portionsOf, ENTRY, TARGETS,
	repeatEntry, starEntry, dislikes, saveDislike, removeDislike, isDisliked,
	matches, buildContext,
	_test: { weekdayOf, mondayOf, addDays, totalsOf, streakOf },
};
