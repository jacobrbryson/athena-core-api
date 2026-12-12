const { providerRequest, providerGet } = require("./http");
const clock = require("../clock");

/**
 * Fitbit and Pixel Watch reads, through the Google Health API (v4).
 *
 * Fitbit's own Web API was turned off in November 2026; Google Health is its
 * replacement and speaks Google OAuth. Field names here come from Google's
 * published discovery document, not from the old Fitbit API.
 *
 * There is no recovery, readiness, strain or sleep SCORE in what Google
 * exposes, so none is returned. Nothing here may be dressed up as one.
 */

const PROVIDER = "fitbit";
/** Brand words: the person means this device, whatever else they have linked. */
const NAMED = /\b(fitbit|pixel watch|google health)\b/i;
/**
 * What only this connector answers. The shared health words ("how did I
 * sleep?", "resting heart rate") are WHOOP's keyword gate; context.js hands
 * those to whichever wearable is actually linked.
 */
const KEYWORDS =
	/\b(fitbit|pixel watch|google health|(?:active )?zone minutes|step count|how many steps|my steps|steps (?:today|yesterday|this week|did i|have i))\b/i;

const SESSION_PAGE = 25; // Google's ceiling for sleep and exercise
const MAX_PAGES = 4;
const MAX_DAYS = 30;
// The Research studies compare weeks, so they read further back than a chat turn.
const HISTORY_DAYS = 60;
const HISTORY_PAGES = 12; // 300 sleeps: two months with naps, and room to spare

// One type failing (an unticked scope, say) says nothing about the others, so
// no single read may flag the whole link — the same rule as WHOOP's.
const TYPE_READ = { invalidateOnAuthFailure: false };

function matches(message) {
	return typeof message === "string" && KEYWORDS.test(message);
}

/** int64s arrive as strings; anything unusable is null, never 0. */
function num(value) {
	if (value === null || value === undefined || value === "") return null;
	const n = Number(value);
	return Number.isFinite(n) ? n : null;
}
const round = (value, places = 0) => (value === null ? null : Number(value.toFixed(places)));

/** Google's {year, month, day} -> YYYY-MM-DD, or null. */
function isoDate(d) {
	if (!d?.year || !d?.month || !d?.day) return null;
	return `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;
}
const civilDate = (civil, fallback) => isoDate(civil?.date) || String(fallback || "").slice(0, 10) || null;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const dateParts = (iso) => {
	const [year, month, day] = iso.split("-").map(Number);
	return { date: { year, month, day } };
};

/** The last `days` calendar days including today; `end` is exclusive. */
function windowOf(days, max = MAX_DAYS) {
	const span = Math.max(1, Math.min(Number(days) || 7, max));
	const today = clock.describeNow(new Date()).iso;
	return { start: addDays(today, 1 - span), end: addDays(today, 1) };
}

/** Points of one type in the window, merged across the person's devices by Google. */
async function reconcile(profileId, type, field, days, { pageSize, maxDays, maxPages = MAX_PAGES } = {}) {
	const { start, end } = windowOf(days, maxDays);
	const points = [];
	let pageToken;
	for (let page = 0; page < maxPages; page += 1) {
		const data = await providerGet(profileId, PROVIDER, `/users/me/dataTypes/${type}/dataPoints:reconcile`, {
			...TYPE_READ,
			query: { filter: `${field} >= "${start}" AND ${field} < "${end}"`, pageSize, pageToken },
		});
		points.push(...(data?.dataPoints || []));
		pageToken = data?.nextPageToken;
		if (!pageToken) break;
	}
	return points;
}

/** One total per calendar day. A POST, but only a read (see http.js READ_POSTS). */
async function dailyTotals(profileId, type, days) {
	const { start, end } = windowOf(days);
	const data = await providerRequest(profileId, PROVIDER, `/users/me/dataTypes/${type}/dataPoints:dailyRollUp`, {
		...TYPE_READ,
		method: "POST",
		body: { range: { start: dateParts(start), end: dateParts(end) }, windowSizeDays: 1 },
	});
	return data?.rollupDataPoints || [];
}

const newestFirst = (rows, key = "date") => rows.sort((a, b) => String(b[key]).localeCompare(String(a[key])));

function sleepOf(point) {
	const s = point.sleep;
	const minutes = num(s?.summary?.minutesAsleep);
	if (!s?.interval || minutes === null) return null; // still being processed
	const inBed = num(s.summary.minutesInSleepPeriod);
	const stage = (type) => num((s.summary.stagesSummary || []).find((x) => x.type === type)?.minutes);
	return {
		date: civilDate(s.interval.civilEndTime, s.interval.endTime),
		start: s.interval.startTime || null,
		end: s.interval.endTime || null,
		nap: s.metadata?.nap === true,
		main: s.metadata?.mainSleep === true,
		hours_asleep: round(minutes / 60, 2),
		hours_in_bed: inBed === null ? null : round(inBed / 60, 2),
		deep_minutes: stage("DEEP"),
		rem_minutes: stage("REM"),
		light_minutes: stage("LIGHT"),
		awake_minutes: num(s.summary.minutesAwake),
	};
}

/** Sleep sessions, newest first. Naps are flagged. */
async function listSleep(profileId, { days = 7 } = {}) {
	const points = await reconcile(profileId, "sleep", "sleep.interval.civil_end_time", days, { pageSize: SESSION_PAGE });
	return newestFirst(points.map(sleepOf).filter(Boolean), "end");
}

function workoutOf(point) {
	const e = point.exercise;
	if (!e?.interval?.startTime) return null;
	const m = e.metricsSummary || {};
	const active = num(String(e.activeDuration || "").replace(/s$/, ""));
	const elapsed = (Date.parse(e.interval.endTime) - Date.parse(e.interval.startTime)) / 1000;
	const seconds = active ?? (Number.isFinite(elapsed) ? elapsed : null);
	const mm = num(m.distanceMillimeters);
	return {
		date: civilDate(e.interval.civilStartTime, e.interval.startTime),
		start: e.interval.startTime,
		name: e.displayName || "Workout",
		minutes: seconds === null ? null : Math.round(seconds / 60),
		average_heart_rate: num(m.averageHeartRateBeatsPerMinute),
		calories: round(num(m.caloriesKcal)),
		distance_km: mm ? round(mm / 1e6, 2) : null,
		active_zone_minutes: num(m.activeZoneMinutes),
	};
}

/** Recorded exercise, newest first. */
async function listWorkouts(profileId, { days = 7 } = {}) {
	const points = await reconcile(profileId, "exercise", "exercise.interval.civil_start_time", days, { pageSize: SESSION_PAGE });
	return newestFirst(points.map(workoutOf).filter(Boolean), "start");
}

const hrvOf = (p) => [isoDate(p.dailyHeartRateVariability?.date), round(num(p.dailyHeartRateVariability?.averageHeartRateVariabilityMilliseconds), 1)];

/** Each daily number: where it is read from and how it lands on a day's row. */
const DAILY = {
	resting_heart_rate: (id, days) =>
		reconcile(id, "daily-resting-heart-rate", "daily_resting_heart_rate.date", days).then((ps) =>
			ps.map((p) => [isoDate(p.dailyRestingHeartRate?.date), num(p.dailyRestingHeartRate?.beatsPerMinute)])),
	hrv_ms: (id, days) =>
		reconcile(id, "daily-heart-rate-variability", "daily_heart_rate_variability.date", days).then((ps) =>
			ps.map(hrvOf)),
	spo2_percent: (id, days) =>
		reconcile(id, "daily-oxygen-saturation", "daily_oxygen_saturation.date", days).then((ps) =>
			ps.map((p) => [isoDate(p.dailyOxygenSaturation?.date), round(num(p.dailyOxygenSaturation?.averagePercentage), 1)])),
	respiratory_rate: (id, days) =>
		reconcile(id, "daily-respiratory-rate", "daily_respiratory_rate.date", days).then((ps) =>
			ps.map((p) => [isoDate(p.dailyRespiratoryRate?.date), round(num(p.dailyRespiratoryRate?.breathsPerMinute), 1)])),
	steps: (id, days) =>
		dailyTotals(id, "steps", days).then((ps) => ps.map((p) => [isoDate(p.civilStartTime?.date), num(p.steps?.countSum)])),
	active_zone_minutes: (id, days) =>
		dailyTotals(id, "active-zone-minutes", days).then((ps) =>
			ps.map((p) => {
				const z = p.activeZoneMinutes;
				const zones = [z?.sumInFatBurnHeartZone, z?.sumInCardioHeartZone, z?.sumInPeakHeartZone].map(num).filter((n) => n !== null);
				// No value object at all is a day the watch wasn't worn: unknown, not zero.
				return [isoDate(p.civilStartTime?.date), z ? zones.reduce((a, b) => a + b, 0) : null];
			})),
};

/**
 * Settle named reads together. Some failing is survivable and reported in
 * `unavailable`; all of them failing is an outage (or a dead link) and throws,
 * so it can't be presented as a quiet week.
 */
async function settle(reads) {
	const names = Object.keys(reads);
	const results = await Promise.allSettled(names.map((n) => reads[n]()));
	const failed = results.filter((r) => r.status === "rejected");
	if (failed.length === names.length) throw failed[0].reason;
	const out = {};
	const unavailable = [];
	results.forEach((r, i) => {
		if (r.status === "fulfilled") out[names[i]] = r.value;
		else {
			unavailable.push(names[i]);
			console.warn(`[fitbit] ${names[i]} read failed:`, r.reason?.message);
		}
	});
	return { out, unavailable };
}

function daysFrom(out) {
	const byDate = new Map();
	for (const key of Object.keys(DAILY)) {
		for (const [date, value] of out[key] || []) {
			if (!date || value === null) continue;
			if (!byDate.has(date)) byDate.set(date, { date, ...Object.fromEntries(Object.keys(DAILY).map((k) => [k, null])) });
			byDate.get(date)[key] = value;
		}
	}
	return newestFirst([...byDate.values()]);
}

const dailyReads = (profileId, days) =>
	Object.fromEntries(Object.entries(DAILY).map(([key, read]) => [key, () => read(profileId, days)]));

/** Heart, breathing and movement numbers, one row per day, newest first. */
async function listDays(profileId, { days = 7 } = {}) {
	const { out, unavailable } = await settle(dailyReads(profileId, days));
	return { days: daysFrom(out), unavailable };
}

/**
 * Weeks of sleep with each day's HRV, for the Research studies
 * (wearableNights.js). Google keeps the history; nothing is stored here.
 *
 * HRV sits behind its own box on Google's consent page, so a refusal there
 * leaves the sleep usable. Any other failure throws: a study must not quietly
 * change what it compares because one read timed out.
 */
async function nightHistory(profileId, { days = HISTORY_DAYS } = {}) {
	const far = { maxDays: HISTORY_DAYS, maxPages: HISTORY_PAGES };
	const [sleep, hrv] = await Promise.all([
		reconcile(profileId, "sleep", "sleep.interval.civil_end_time", days, { ...far, pageSize: SESSION_PAGE }),
		reconcile(profileId, "daily-heart-rate-variability", "daily_heart_rate_variability.date", days, far).catch((err) => {
			if (err?.code === "not_connected") return [];
			throw err;
		}),
	]);
	return {
		sleep: newestFirst(sleep.map(sleepOf).filter(Boolean), "end"),
		hrv: hrv.map(hrvOf).filter(([date, value]) => date && value !== null).map(([date, hrv_ms]) => ({ date, hrv_ms })),
	};
}

/** Everything the Health page and a chat turn need, in one go. */
async function summary(profileId, { days = 14 } = {}) {
	const { out, unavailable } = await settle({
		...dailyReads(profileId, days),
		sleep: () => listSleep(profileId, { days }),
		workouts: () => listWorkouts(profileId, { days }),
	});
	return { days: daysFrom(out), sleep: out.sleep || [], workouts: out.workouts || [], unavailable };
}

const LABELS = {
	resting_heart_rate: "resting heart rate", hrv_ms: "HRV", spo2_percent: "blood oxygen", respiratory_rate: "breathing rate",
	steps: "steps", active_zone_minutes: "active zone minutes", sleep: "sleep", workouts: "workouts",
};

const joined = (bits) => bits.filter(Boolean).join(", ");
const has = (value, text) => (value === null || value === undefined ? null : text);

function formatDay(d) {
	return `- ${d.date} — ${joined([
		has(d.steps, `${d.steps} steps`),
		has(d.active_zone_minutes, `${d.active_zone_minutes} active zone min`),
		has(d.resting_heart_rate, `RHR ${d.resting_heart_rate}`),
		has(d.hrv_ms, `HRV ${d.hrv_ms}ms`),
		has(d.spo2_percent, `SpO2 ${d.spo2_percent}%`),
		has(d.respiratory_rate, `${d.respiratory_rate} breaths/min`),
	])}`;
}
function formatSleep(s) {
	return `- ${s.date} — ${joined([
		`${s.hours_asleep}h asleep`,
		has(s.deep_minutes, `deep ${s.deep_minutes}m`),
		has(s.rem_minutes, `REM ${s.rem_minutes}m`),
		has(s.light_minutes, `light ${s.light_minutes}m`),
		has(s.awake_minutes, `awake ${s.awake_minutes}m`),
	])}${s.nap ? " (nap)" : ""}`;
}
/** The one free-text field: a workout the person named themselves. */
const oneLine = (text) => String(text).replace(/\s+/g, " ").trim().slice(0, 60);
function formatWorkout(w) {
	return `- ${w.date} — ${joined([
		oneLine(w.name),
		has(w.minutes, `${w.minutes} min`),
		has(w.distance_km, `${w.distance_km} km`),
		has(w.average_heart_rate, `avg HR ${w.average_heart_rate}`),
		has(w.calories, `${w.calories} kcal`),
	])}`;
}

/** Grounding block for the system prompt. Throws only when nothing could be read. */
async function buildContext(profileId, { days = 7 } = {}) {
	const data = await summary(profileId, { days });
	const lines = [`Fitbit — last ${days} days:`];
	if (data.days.length) lines.push("Daily numbers, newest first (today's steps are so far):", ...data.days.map(formatDay));
	if (data.sleep.length) lines.push("Sleep, newest first:", ...data.sleep.map(formatSleep));
	if (data.workouts.length) lines.push("Workouts, newest first:", ...data.workouts.map(formatWorkout));
	if (lines.length === 1 && !data.unavailable.length) {
		return (
			`Fitbit: connected, but Google has no data for that account in the last ${days} days. Either the watch hasn't synced, ` +
			"or the Google account they connected isn't the one the watch uses (disconnect it in Connected apps and connect the right one)."
		);
	}
	if (data.unavailable.length) {
		lines.push(`Could not be read just now: ${data.unavailable.map((k) => LABELS[k]).join(", ")}. Say so if asked; don't guess.`);
	}
	// Required here, not at the top: sleepClimate reads this module. Only its own
	// nights: with a WHOOP linked too, that block already carries the finding.
	const bedroom = await require("../sleepClimate").promptLine(profileId, { source: PROVIDER });
	if (bedroom) lines.push(bedroom);
	lines.push("Fitbit gives you no recovery, readiness, strain or sleep score. Never state or estimate one; talk from the numbers above.");
	return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Gemini tools
// ---------------------------------------------------------------------------

const DAYS_PARAMETER = {
	type: "OBJECT",
	properties: { days: { type: "NUMBER", description: `How many days back to look. Default 7, maximum ${MAX_DAYS}.` } },
};

const FUNCTION_DECLARATIONS = [
	{
		name: "get_fitbit_days",
		description:
			"Daily Fitbit numbers: steps, active zone minutes, resting heart rate, HRV, blood oxygen and breathing rate. " +
			'Use for "how many steps", "how is my HRV" or "how active have I been". There is no readiness or recovery score. Newest first.',
		parameters: DAYS_PARAMETER,
	},
	{
		name: "get_fitbit_sleep",
		description:
			'Fitbit sleep sessions with hours asleep and minutes of deep, REM and light sleep. Use for "how did I sleep". Naps are flagged.',
		parameters: DAYS_PARAMETER,
	},
	{
		name: "get_fitbit_workouts",
		description: "Workouts recorded by Fitbit: what, when, how long, distance, average heart rate and calories. Newest first.",
		parameters: DAYS_PARAMETER,
	},
];

async function executeTool(name, args = {}, { profileId }) {
	if (name === "get_fitbit_days") return listDays(profileId, { days: args.days });
	if (name === "get_fitbit_sleep") return { sleep: await listSleep(profileId, { days: args.days }) };
	if (name === "get_fitbit_workouts") return { workouts: await listWorkouts(profileId, { days: args.days }) };
	throw new Error(`Unknown Fitbit tool: ${name}`);
}

module.exports = {
	PROVIDER,
	NAMED,
	matches,
	listDays,
	listSleep,
	listWorkouts,
	nightHistory,
	summary,
	buildContext,
	FUNCTION_DECLARATIONS,
	executeTool,
};
