const credentials = require("./credentials");
const whoop = require("./connectors/whoop");
const fitbit = require("./connectors/fitbit");

/**
 * A person's nights from whichever wearable they have, in one shape, for the
 * Research studies that compare nights (sleepClimate.js, research/fuel.js).
 *
 * The two devices do not measure the same thing. WHOOP scores recovery; what
 * Google shares for a Fitbit has no score at all, so its nights are compared
 * on overnight HRV, or hours asleep. A metric always keeps its own name and
 * unit: HRV is never called recovery, and the two are never mixed in one study.
 */

/**
 * field   where a night holds it
 * minGap  the smallest difference worth calling one, given the usual value.
 *         HRV varies several-fold between people, so its gap is a share of
 *         the person's own.
 */
const METRICS = {
	avgRecovery: { field: "recovery", name: "recovery", unit: "%", gapUnit: " points", places: 0, less: "lower", more: "higher", minGap: () => 4 },
	avgPerformance: { field: "performance", name: "sleep performance", unit: "%", gapUnit: " points", places: 0, less: "lower", more: "higher", minGap: () => 4 },
	avgHrv: { field: "hrv", name: "overnight HRV", unit: " ms", gapUnit: " ms", places: 0, less: "lower", more: "higher", minGap: (usual) => Math.max(2, usual * 0.05) },
	avgHours: { field: "hours", name: "sleep", unit: " hours", gapUnit: " hours", places: 1, less: "less", more: "more", minGap: () => 0.3 },
};

/** Each wearable's metrics, the one worth comparing first. */
const SOURCES = {
	whoop: { label: "WHOOP", metrics: ["avgRecovery", "avgPerformance"] },
	fitbit: { label: "Fitbit", metrics: ["avgHrv", "avgHours"] },
};

/** The wearable to read: WHOOP when both are linked, as on the Health page. */
const pick = (links) => (links.has("whoop") ? "whoop" : links.has("fitbit") ? "fitbit" : null);

/** Active links, and the wearable among them they agreed to share, or null. */
async function linkedFor(profileId) {
	const links = new Set((await credentials.list(profileId)).filter((l) => l.status === "active").map((l) => l.provider));
	const consented = await require("./consent").hasConsentForProfile(profileId, "health_data");
	return { links, consented, source: consented ? pick(links) : null };
}

const finite = (v) => (Number.isFinite(v) ? v : null);

function fromWhoop({ sleep = [], recovery = [] } = {}) {
	const bySleep = new Map(recovery.filter((r) => r.sleep_id != null).map((r) => [String(r.sleep_id), r.recovery_score]));
	return sleep
		.filter((s) => !s.nap && s.start && s.end)
		.map((s) => ({
			// `day` is left out: WHOOP's date is UTC, so a caller that needs the local day takes it from `end`.
			date: s.date,
			start: s.start,
			end: s.end,
			recovery: s.id != null ? finite(bySleep.get(String(s.id))) : null,
			performance: finite(s.sleep_performance_percent),
		}));
}

/** One night per date: Google dates HRV by day, so only the main sleep may carry it. */
function fromFitbit({ sleep = [], hrv = [] } = {}) {
	const hrvByDay = new Map(hrv.map((d) => [d.date, d.hrv_ms]));
	const main = new Map();
	for (const s of sleep) {
		if (s.nap || !s.start || !s.end || !s.date) continue;
		const held = main.get(s.date);
		const better = !held || (s.main !== held.main ? s.main : s.hours_asleep > held.hours_asleep);
		if (better) main.set(s.date, s);
	}
	return [...main.values()].map((s) => ({
		date: s.date,
		day: s.date, // the wearer's own calendar day
		start: s.start,
		end: s.end,
		hrv: finite(hrvByDay.get(s.date)),
		hours: finite(s.hours_asleep),
	}));
}

async function load(profileId, source, { days = 60 } = {}) {
	if (source === "whoop") return fromWhoop(await whoop.sleepHistory(profileId, { days }));
	if (source === "fitbit") return fromFitbit(await fitbit.nightHistory(profileId, { days }));
	return [];
}

/** The first of the metrics measured on at least `min` nights, else the last resort. */
function metricFor(nights, metrics, min) {
	return metrics.find((m) => nights.filter((n) => Number.isFinite(n[METRICS[m].field])).length >= min) || metrics.at(-1);
}

const rounded = (value, metric) => Number(value.toFixed(METRICS[metric].places));
/** "48 ms", "62%" */
const amount = (value, metric) => `${value}${METRICS[metric].unit}`;
/** "5 ms higher", "11 points lower", from a signed difference */
const difference = (delta, metric) => `${Math.abs(delta)}${METRICS[metric].gapUnit} ${delta < 0 ? METRICS[metric].less : METRICS[metric].more}`;

module.exports = { METRICS, SOURCES, pick, linkedFor, fromWhoop, fromFitbit, load, metricFor, rounded, amount, difference };
