const pool = require("../helpers/db");
const catalog = require("./preventionCatalog");
const { isDate } = require("./labResults");

/**
 * The person's own prevention checklist (migration 0144): what they've had, and
 * so what's due, for their age. Private to them: every query is keyed by the
 * caller's profile id and the routes are adult-only.
 *
 * An item nobody has recorded is "no date yet", never "overdue": they may well
 * have had it. Their logged blood pressure and labs count without being typed
 * again. It keeps dates and says what the guidelines say; it doesn't diagnose.
 */

/** This close to due counts as due, so there's time to book it. */
const SOON_DAYS = 45;
/** How far ahead "coming later" looks. */
const LATER_YEARS = 15;
const SEASON_MONTH = 8; // flu shots for a winter start arriving in August
const SCREENINGS = ["men", "women", "both"];

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });
const ymd = (v) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Months on, held to the month's last day (Jan 31 + 1 month is Feb 28). */
function addMonths(day, n) {
	const [y, m, d] = day.split("-").map(Number);
	const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
	return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last), 12)).toISOString().slice(0, 10);
}
const todayOr = (raw) => (isDate(raw) ? raw : new Date().toISOString().slice(0, 10));
const ageOn = (born, day) => Number(day.slice(0, 4)) - Number(born.slice(0, 4)) - (day.slice(5) < born.slice(5) ? 1 : 0);

/** The latest of their own readings and results that answer an item. A result marked fasting unknown isn't a sugar test. */
async function evidence(profileId) {
	const [[bp], [labs]] = await Promise.all([
		pool.query(`SELECT DATE_FORMAT(MAX(taken_on), '%Y-%m-%d') AS on_day FROM blood_pressure_reading WHERE profile_id = ? AND deleted_at IS NULL`, [profileId]),
		pool.query(
			`SELECT CASE WHEN r.marker IN ('ldl','ldl_direct','total_cholesterol') THEN 'cholesterol' WHEN r.marker IN ('lpa_nmol','lpa_mg') THEN 'lpa' ELSE 'diabetes' END AS what,
			   DATE_FORMAT(MAX(p.collected_on), '%Y-%m-%d') AS on_day
			 FROM lab_result r JOIN lab_report p ON p.id = r.report_id
			 WHERE p.profile_id = ? AND p.deleted_at IS NULL AND r.deleted_at IS NULL
			   AND (r.marker IN ('ldl','ldl_direct','total_cholesterol','lpa_nmol','lpa_mg','a1c') OR (r.marker = 'glucose' AND (p.fasting = 1 OR p.fasting_hours >= 8)))
			 GROUP BY what`,
			[profileId],
		),
	]);
	return { blood_pressure: bp[0]?.on_day || null, ...Object.fromEntries(labs.map((r) => [r.what, r.on_day])) };
}

/** When an item is next due, given when it was last done. Null: never again, or nobody can say. */
function dueAfter(item, doneOn, nextOn) {
	if (nextOn) return nextOn;
	if (item.once || !doneOn) return null;
	if (item.season) {
		const [y, m] = doneOn.split("-").map(Number);
		return `${m >= SEASON_MONTH ? y + 1 : y}-0${SEASON_MONTH}-01`;
	}
	return addMonths(doneOn, item.every);
}

/**
 * Where one item belongs for this person, or null when it isn't theirs:
 * todo (due, or no date yet), ask, done, later, off (they said it's not for them).
 */
function place(item, { born, screenings, today }, record, seen) {
	if (item.who && screenings !== "both" && screenings !== item.who) return null;
	const age = ageOn(born, today);
	const bornYear = Number(born.slice(0, 4));
	if (item.bornFrom && bornYear < item.bornFrom) return null;
	const doneOn = [record?.status === "done" ? ymd(record.done_on) : null, seen].filter(Boolean).sort().at(-1) || null;
	const done = record?.status === "done" || !!seen;
	// A test newer than what they typed sets its own next date.
	const nextOn = record?.status === "done" && ymd(record.done_on) === doneOn ? ymd(record.next_on) : null;
	const due = dueAfter(item, doneOn, nextOn);
	const out = { id: item.id, done_on: doneOn, had: done, due_on: due, from_records: !!seen && seen === doneOn && !(record?.status === "done" && ymd(record.done_on) === doneOn) };
	if (record?.status === "not_for_me") return { ...out, group: "off" };
	if (item.to && age > item.to) return done ? { ...out, due_on: null, group: "done" } : null;
	if (item.from && age < item.from) {
		if (done) return { ...out, group: "done" };
		const starts = bornYear + item.from;
		return item.from - age <= LATER_YEARS ? { ...out, group: "later", from_age: item.from, from_year: starts } : null;
	}
	// Had, with no date to count from: enough for a one-time item, a question for the rest.
	if (done && (item.once ? !due || due > addDays(today, SOON_DAYS) : due && due > addDays(today, SOON_DAYS))) return { ...out, group: "done" };
	const ask = item.ask || (item.askFrom && age >= item.askFrom) || (item.askTo && age <= item.askTo);
	return { ...out, group: ask ? "ask" : "todo", overdue: !!due && due < today };
}

async function person(profileId) {
	const [[rows], [setup]] = await Promise.all([
		pool.query(`SELECT DATE_FORMAT(birthday, '%Y-%m-%d') AS birthday FROM profile WHERE id = ?`, [profileId]),
		pool.query(`SELECT screenings, birth_year FROM prevention_setup WHERE profile_id = ?`, [profileId]),
	]);
	const birthday = rows[0]?.birthday || null;
	const year = setup[0]?.birth_year || null;
	// Only a year: the middle of it, so an age is at most half a year out.
	return { born: birthday || (year ? `${year}-07-01` : null), knows_birthday: !!birthday, screenings: setup[0]?.screenings || null, birth_year: year };
}

const ORDER = { todo: 0, ask: 1, done: 2, later: 3, off: 4 };
/** Their whole checklist. `needs_setup` until it knows an age and which screenings to show. */
async function list(profileId, { today } = {}) {
	const day = todayOr(today);
	const who = await person(profileId);
	const setup = { screenings: who.screenings, birth_year: who.birth_year, knows_birthday: who.knows_birthday };
	if (!who.born || !who.screenings) return { today: day, needs_setup: true, setup, items: [] };
	const [[records], seen] = await Promise.all([
		pool.query(`SELECT item, status, done_on, next_on FROM prevention_record WHERE profile_id = ?`, [profileId]),
		// The checklist still stands without them.
		evidence(profileId).catch((err) => { console.warn("[prevention] own records:", err.code || err.name); return {}; }),
	]);
	const byItem = new Map(records.map((r) => [r.item, r]));
	const items = catalog.ITEMS.flatMap((item) => {
		const at = place(item, { ...who, today: day }, byItem.get(item.id), item.auto ? seen[item.auto] : null);
		const { id, kind, name, when, by, why, once = false, choices } = item;
		return at ? [{ id, kind, name, when, by, why, once, choices: choices?.map((c) => ({ id: c.id, name: c.name })) || null, ...at }] : [];
	});
	items.sort((a, b) => ORDER[a.group] - ORDER[b.group] || Number(!!b.overdue) - Number(!!a.overdue) || (a.group === "later" ? a.from_age - b.from_age : 0));
	return { today: day, needs_setup: false, setup, items };
}

async function saveSetup(profileId, body = {}) {
	if (!SCREENINGS.includes(body.screenings)) throw badRequest("Pick which screenings to show.");
	const who = await person(profileId);
	const given = body.birth_year === null || body.birth_year === undefined || body.birth_year === "" ? null : Number(body.birth_year);
	const thisYear = new Date().getUTCFullYear();
	if (given !== null && (!Number.isInteger(given) || given < thisYear - 120 || given > thisYear - 18)) throw badRequest("Enter the year you were born, like 1985.");
	if (!who.born && given === null) throw badRequest("Enter the year you were born, so I know which ones apply.");
	await pool.query(
		`INSERT INTO prevention_setup (profile_id, screenings, birth_year) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE screenings = VALUES(screenings), birth_year = COALESCE(VALUES(birth_year), birth_year)`,
		[profileId, body.screenings, given],
	);
}

/** { status, done_on, next_on } for a row, from { status, done_on, choice, next_on }. Refuses what can't be. */
function valid(item, body, today) {
	if (body.status === "not_for_me") return { status: "not_for_me", done_on: null, next_on: null };
	if (body.status !== "done") throw badRequest("Say whether you've had it, or that it isn't for you.");
	const doneOn = body.done_on || null;
	if (doneOn !== null && !isDate(doneOn)) throw badRequest("The date must be YYYY-MM-DD.");
	if (doneOn && doneOn > addDays(today, 1)) throw badRequest("That day hasn't happened yet.");
	if (doneOn && doneOn < "1900-01-01") throw badRequest("Check the year.");
	if (!doneOn && !item.once) throw badRequest("Say about when you had it, so I know when it's next due.");
	let nextOn = body.next_on || null;
	if (nextOn !== null && (!isDate(nextOn) || (doneOn && nextOn <= doneOn))) throw badRequest("The next date must come after you had it.");
	if (item.choices && !nextOn) {
		const choice = item.choices.find((c) => c.id === body.choice);
		if (!choice) throw badRequest(`Which one was it: ${item.choices.map((c) => c.name).join(", ")}?`);
		nextOn = addMonths(doneOn, choice.months);
	}
	return { status: "done", done_on: doneOn, next_on: nextOn };
}

/** Record one item. False when there's no such item. */
async function save(profileId, id, body = {}) {
	const item = catalog.get(id);
	if (!item) return false;
	const r = valid(item, body, todayOr(body.today));
	await pool.query(
		`INSERT INTO prevention_record (profile_id, item, status, done_on, next_on, source) VALUES (?, ?, ?, ?, ?, ?)
		 ON DUPLICATE KEY UPDATE status = VALUES(status), done_on = VALUES(done_on), next_on = VALUES(next_on), source = VALUES(source)`,
		[profileId, item.id, r.status, r.done_on, r.next_on, body.source === "chat" ? "chat" : "manual"],
	);
	return true;
}

/** Forget what was recorded for one item. */
async function clear(profileId, id) {
	const [r] = await pool.query(`DELETE FROM prevention_record WHERE profile_id = ? AND item = ?`, [profileId, String(id || "")]);
	return r.affectedRows > 0;
}

// ---------------------------------------------------------------------------
// Chat grounding
// ---------------------------------------------------------------------------

const KEYWORDS = /\b(vaccin\w*|immuni[sz]\w*|booster|tetanus|tdap|shingles|shingrix|pneumonia shot|(?:flu|covid|rsv) (?:shot|vaccine|jab)|hepatitis|mmr|hpv|screenings?|colonoscop\w*|cologuard|colon cancer|mammogram|pap (?:test|smear)|psa|prostate|bone density|prevent(?:ion|ive|ative)\w*|check-?up|physical exam|annual physical|due for|longevity)\b/i;
const matches = (message) => typeof message === "string" && KEYWORDS.test(message);
const TITLES = { todo: "To do", ask: "To raise with their doctor", done: "Up to date", later: "Coming later" };

/** Their checklist, for the prompt. Adults only; null until it's set up. */
async function buildContext(profileId, { message, audience, force = false, today } = {}) {
	if (!profileId || audience !== "adult" || !(force || matches(message))) return null;
	const day = today || (await require("./foodLog").dayOf(profileId, null).then((d) => d.today).catch(() => undefined));
	const data = await list(profileId, { today: day });
	if (data.needs_setup) return force ? null : "They have a prevention checklist (Health → Prevention) for vaccines and screenings, not set up yet: it needs them to pick which screenings to show. Don't guess what they've had.";
	const line = (i) => `- ${i.name} [${i.id}]: ${[i.when, i.done_on ? `last had ${i.done_on}` : i.had ? "had it, date unknown" : i.group === "later" ? null : "nothing recorded", i.due_on && `next due ${i.due_on}`, i.group === "later" && `from age ${i.from_age} (${i.from_year})`].filter(Boolean).join("; ")}`;
	return [
		"Their own prevention checklist, for someone their age at ordinary risk (Health → Prevention). Private to them: don't bring it up in front of others. \"Nothing recorded\" means they haven't said, not that they never had it. Say what the guidelines say; never diagnose, and leave decisions to them and their doctor.",
		...Object.entries(TITLES).flatMap(([group, title]) => {
			const those = data.items.filter((i) => i.group === group);
			return those.length ? [`${title}:`, ...those.map(line)] : [];
		}),
	].join("\n");
}

module.exports = { list, save, clear, saveSetup, valid, matches, buildContext, _test: { place, dueAfter, addMonths, ageOn } };
