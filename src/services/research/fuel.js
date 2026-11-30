const pool = require("../../helpers/db");

/**
 * Food against recovery and weight (docs/capabilities/research.md).
 *
 * Two questions over the same food log:
 *
 *   - Maintenance: the calories a day that would hold this person's weight,
 *     from what they logged and how the scale actually moved. Energy balance
 *     only: average intake minus the weight change's energy.
 *   - Recovery: whether the nights after their lightest days, or after food
 *     logged late, scored differently from the rest.
 *
 * A day counts only when it looks fully logged, because an unlogged dinner
 * reads exactly like a light day. Meal times aren't recorded, so "late" is
 * when the entry was LOGGED, and an entry back-filled on another day has no
 * time at all. All arithmetic, no model, no new table; patterns, never cause.
 */

const WINDOW_DAYS = 60;
const MIN_DAYS = 14; // complete days before anything is said
const MIN_WEIGH_INS = 8;
const MIN_SPAN_DAYS = 14; // first to last weigh-in
const MIN_COVERAGE = 0.7; // of the days between them fully logged
const MIN_GROUP = 5; // nights on each side of a recovery comparison
const MIN_GAP = 4; // recovery points; less is noise in a score that moves this much
const COMPLETE_ENTRIES = 3;
const COMPLETE_KCAL = 1000;
const LATE_HOUR = 21;
const KCAL_PER_KG = 7700;
const DAY_MS = 86_400_000;
const CACHE_MS = 6 * 3_600_000;

const cache = new Map(); // profileId -> { at, result }

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const dayNumber = (day) => Math.round(Date.parse(`${day}T12:00:00Z`) / DAY_MS);
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const dayIn = (at, timeZone) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
const hourIn = (at, timeZone) => Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(new Date(at)));

/** Entries folded into days; `late` is null when no entry was logged on its own day. */
function daysOf(entries, timeZone) {
	const days = new Map();
	for (const e of entries) {
		const d = days.get(e.day) || { day: e.day, kcal: 0, entries: 0, lastHour: null };
		d.kcal += Number(e.calories) || 0;
		if (Number(e.calories) > 0) {
			d.entries += 1;
			if (dayIn(e.created_at, timeZone) === e.day) d.lastHour = Math.max(d.lastHour ?? 0, hourIn(e.created_at, timeZone));
		}
		days.set(e.day, d);
	}
	return [...days.values()]
		.map((d) => ({ day: d.day, kcal: d.kcal, complete: d.entries >= COMPLETE_ENTRIES && d.kcal >= COMPLETE_KCAL, late: d.lastHour === null ? null : d.lastHour >= LATE_HOUR }))
		.sort((a, b) => a.day.localeCompare(b.day));
}

/** Least-squares kg per day through one weight per day. */
function slope(points) {
	const mx = mean(points.map((p) => p.x));
	const my = mean(points.map((p) => p.y));
	const den = points.reduce((s, p) => s + (p.x - mx) ** 2, 0);
	return den ? points.reduce((s, p) => s + (p.x - mx) * (p.y - my), 0) / den : 0;
}

/**
 * Calories that would hold their weight, from the longest recent stretch that
 * was logged well enough, or null. A gap a month ago shouldn't silence three
 * solid weeks since.
 */
function maintenance(days, weights) {
	const last = weights.at(-1)?.day;
	if (!last) return null;
	for (const window of [WINDOW_DAYS, 42, 28, 21]) {
		const from = addDays(last, -window);
		const out = balance(days, weights.filter((w) => w.day >= from));
		if (out) return out;
	}
	return null;
}

function balance(days, weights) {
	if (weights.length < MIN_WEIGH_INS) return null;
	const first = weights[0].day;
	const last = weights.at(-1).day;
	const span = dayNumber(last) - dayNumber(first);
	if (span < MIN_SPAN_DAYS) return null;
	const inSpan = days.filter((d) => d.complete && d.day >= first && d.day < last);
	const coverage = inSpan.length / span;
	if (inSpan.length < MIN_DAYS || coverage < MIN_COVERAGE) return null;
	const perDayKg = slope(weights.map((w) => ({ x: dayNumber(w.day), y: w.kg })));
	const intake = mean(inSpan.map((d) => d.kcal));
	const kcal = intake - perDayKg * KCAL_PER_KG;
	// Outside this the inputs are wrong (half-logged days, someone else on the scale).
	if (kcal < 1000 || kcal > 6000) return null;
	return { kcal: Math.round(kcal / 50) * 50, intake: Math.round(intake), lbPerWeek: Math.round(perDayKg * 7 * 2.20462 * 10) / 10, days: inSpan.length, weighIns: weights.length, coverage: Math.round(coverage * 100) };
}

/** Two sides of one split, or null without enough nights on both. */
function compare(id, pairs, side) {
	const a = pairs.filter((p) => side(p) === true).map((p) => p.recovery);
	const b = pairs.filter((p) => side(p) === false).map((p) => p.recovery);
	if (a.length < MIN_GROUP || b.length < MIN_GROUP) return null;
	return { id, nights: a.length, avg: Math.round(mean(a)), others: b.length, othersAvg: Math.round(mean(b)), gap: Math.round(mean(a) - mean(b)) };
}

/** `recoveryByDay`: the recovery scored the morning of that local day. */
function summarize({ days, weights, recoveryByDay }) {
	const complete = days.filter((d) => d.complete);
	if (complete.length < MIN_DAYS) return { status: "gathering", have: complete.length, needed: MIN_DAYS };
	const pairs = complete.map((d) => ({ ...d, recovery: recoveryByDay.get(addDays(d.day, 1)) })).filter((p) => Number.isFinite(p.recovery));
	let light = null;
	let cut = null;
	if (pairs.length >= MIN_GROUP * 3) {
		const sorted = pairs.map((p) => p.kcal).sort((a, b) => a - b);
		cut = sorted[Math.floor(sorted.length / 3)];
		light = compare("light", pairs, (p) => p.kcal < cut);
	}
	const late = compare("late", pairs, (p) => p.late);
	const hold = maintenance(days, weights);
	const base = { have: complete.length, needed: MIN_DAYS, maintenance: hold, light: light && { ...light, under: Math.round(cut / 50) * 50 }, late, nights: pairs.length };
	if (!hold && !light && !late) return { ...base, status: "flat" };
	const strong = (c) => c && Math.abs(c.gap) >= MIN_GAP;
	return { ...base, status: "ready", confidence: (hold && hold.days >= 28) || (pairs.length >= 40 && (strong(light) || strong(late))) ? "moderate" : "low" };
}

function comparisonText(c, what) {
	const dir = Math.abs(c.gap) < MIN_GAP ? null : c.gap < 0 ? "lower" : "higher";
	return dir
		? `After ${what}, recovery averaged ${c.avg}%, ${Math.abs(c.gap)} points ${dir} than after your other days (${c.nights} vs. ${c.others} nights).`
		: `Recovery after ${what} was about the same as after your other days (${c.avg}% vs. ${c.othersAvg}%).`;
}

function sentence(r) {
	if (r.status === "gathering") return `I have ${r.have} of the ${r.needed} fully logged days I need before I can compare your food with your recovery and weight.`;
	if (r.status === "flat") return "Your fully logged days don't yet line up with enough weigh-ins or scored nights to compare.";
	const out = [];
	if (r.maintenance) {
		const m = r.maintenance;
		const moved = m.lbPerWeek === 0 ? "held steady" : `${m.lbPerWeek > 0 ? "rose" : "fell"} about ${Math.abs(m.lbPerWeek)} lb a week`;
		out.push(`You logged about ${m.intake.toLocaleString("en-US")} calories a day while your weight ${moved}, so about ${m.kcal.toLocaleString("en-US")} would hold it (${m.days} days, ${m.weighIns} weigh-ins).`);
	}
	if (r.light) out.push(comparisonText(r.light, `your lightest days (under about ${r.light.under.toLocaleString("en-US")} calories)`));
	if (r.late) out.push(comparisonText(r.late, "days with food logged after 9 PM"));
	out.push("Only as good as the log, and a pattern rather than proof of cause.");
	return out.join(" ");
}

async function load(profileId, now) {
	const credentials = require("../credentials");
	const links = new Set((await credentials.list(profileId)).filter((l) => l.status === "active").map((l) => l.provider));
	// WHOOP and the scale are health data: both are read only with that consent.
	const consented = await require("../consent").hasConsentForProfile(profileId, "health_data");
	const whoopOn = consented && links.has("whoop");
	const scaleOn = consented && links.has("vesync");
	if (!whoopOn && !scaleOn) return null;
	const timeZone = await require("../foodLog").zoneOf(profileId);
	const since = dayIn(now.getTime() - WINDOW_DAYS * DAY_MS, timeZone);
	const today = dayIn(now, timeZone);
	const [[entries], history, weighIns] = await Promise.all([
		// Today is still being eaten.
		pool.query(
			`SELECT DATE_FORMAT(eaten_on, '%Y-%m-%d') AS day, calories, created_at FROM nutrition_entry
			 WHERE profile_id = ? AND deleted_at IS NULL AND eaten_on >= ? AND eaten_on < ?`,
			[profileId, since, today]
		),
		whoopOn ? require("../connectors/whoop").sleepHistory(profileId, { days: WINDOW_DAYS }).catch(() => null) : null,
		scaleOn ? require("../connectors/vesync").listWeighIns(profileId, { days: WINDOW_DAYS }).catch(() => []) : [],
	]);
	const recoveryByDay = new Map();
	const bySleep = new Map((history?.recovery || []).filter((r) => r.sleep_id != null).map((r) => [String(r.sleep_id), r.recovery_score]));
	for (const s of history?.sleep || []) {
		const score = bySleep.get(String(s.id));
		if (!s.nap && s.end && Number.isFinite(score)) recoveryByDay.set(dayIn(s.end, timeZone), score);
	}
	// One weight a day, the day's first: the steadiest reading of the same morning.
	const perDay = new Map();
	for (const w of [...weighIns].sort((a, b) => a.at.localeCompare(b.at))) {
		const day = dayIn(w.at, timeZone);
		if (Number.isFinite(w.weight_kg) && !perDay.has(day)) perDay.set(day, { day, kg: w.weight_kg });
	}
	return { days: daysOf(entries, timeZone), weights: [...perDay.values()], recoveryByDay };
}

async function analyze(profileId, { now = new Date(), fresh = false } = {}) {
	const hit = cache.get(profileId);
	if (!fresh && hit && now.getTime() - hit.at < CACHE_MS) return hit.result;
	const data = await load(profileId, now);
	// Not cached: linking a source should show up at once.
	if (!data) return { status: "not_linked" };
	const summary = summarize(data);
	const result = { ...summary, sentence: sentence(summary), checkedAt: now.toISOString() };
	cache.set(profileId, { at: now.getTime(), result });
	return result;
}

const ASKED = /\b(maintenance|deficit|surplus|burn(?:ing)?|cutting|bulking|lose weight|gain weight|eat(?:ing)? late|late (?:snack|dinner|meal)|how many calories should)\b/i;

/** One line for the chat prompt when the message is about this, else null. Never throws, never waits long. */
async function promptLine(profileId, message, { timeoutMs = 4000 } = {}) {
	if (typeof message !== "string" || !ASKED.test(message)) return null;
	try {
		const result = await Promise.race([
			analyze(profileId),
			new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs).unref?.()),
		]);
		if (!result || result.status === "not_linked") return null;
		return `Their own food log against weight and recovery (Research; a measurement, not diet advice): ${result.sentence}`;
	} catch {
		return null;
	}
}

module.exports = { analyze, promptLine, _reset: () => cache.clear(), summarize, sentence, daysOf, maintenance, slope, MIN_DAYS };
