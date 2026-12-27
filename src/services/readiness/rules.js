/**
 * The readiness board's rules (docs/architecture/readiness-board.md): what is
 * on it, and what color each answer is. Pure: no database, no model.
 *
 * Two rules keep it honest: an old answer fades to gray "Check again" and never
 * stays green, and backup heat can't be green unless the carbon monoxide alarms
 * are.
 */
const DAY = 86_400_000;

/** level: what the three taps are called. fade: days until an answer is too old to trust. */
const ITEMS = [
	{ key: "gas", name: "Gas", group: "core", kind: "level", fade: 3, words: { good: "Half a tank or more", low: "A quarter to half", out: "Under a quarter" } },
	{ key: "cash", name: "Cash at home", group: "core", kind: "level", fade: 90, noNote: true, words: { good: "Enough", low: "Some", out: "None" } },
	{ key: "medicine", name: "Medicine", group: "core", kind: "medicine" },
	{ key: "batteries", name: "Batteries", group: "core", kind: "level", fade: 90, kids: true, words: { good: "Plenty", low: "A few", out: "None" } },
	{ key: "heat", name: "Backup heat", group: "core", kind: "level", fade: 60, words: { good: "Works, fuel for 3 days or more", low: "Works, fuel for 1 or 2 days", out: "None, or doesn't work" } },
	{ key: "co", name: "Carbon monoxide alarms", group: "core", kind: "level", fade: null, overdue: 31, words: { good: "All tested and working", low: "Some not tested", out: "One failed, is missing or is too old" } },
	{ key: "water", name: "Drinking water", group: "supply", kind: "count", fade: 90, kids: true, unit: ["gallon", "gallons"], target: 12 },
	{ key: "flashlights", name: "Flashlights", group: "supply", kind: "count", fade: 90, kids: true, unit: ["flashlight", "flashlights"], target: 4, working: true },
	{ key: "first_aid", name: "First aid kits", group: "supply", kind: "count", fade: 90, kids: true, unit: ["kit", "kits"], target: 1 },
	{ key: "shelf_food", name: "Shelf food", group: "supply", kind: "count", fade: 90, kids: true, unit: ["can or box", "cans and boxes"], target: 24 },
	{ key: "blankets", name: "Warm blankets", group: "supply", kind: "count", fade: 90, kids: true, unit: ["blanket", "blankets"], target: 4 },
];
const BY_KEY = new Map(ITEMS.map((i) => [i.key, i]));
const LEVELS = ["good", "low", "out"];
const RANK = { orange: 0, yellow: 1, gray: 2, green: 3 };
const TONE = { good: "green", low: "yellow", out: "orange" };
const OWN_WORDS = { good: "Ready", low: "Low", out: "Out" };

const isOwn = (key) => /^own-[0-9a-f]{8}$/.test(String(key || ""));
/** The definition behind a key; a family's own item borrows the plain three levels. */
const defOf = (key, label = null) => BY_KEY.get(key) || (isOwn(key) ? { key, name: label || "Your item", group: "own", kind: "level", fade: 90, words: OWN_WORDS } : null);

const daysBetween = (from, to) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / DAY);
const shortDay = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });

/** One medicine's color. Dates are YYYY-MM-DD in the family's day. */
function medicineTone(m, today) {
	const left = m.runsOutOn ? daysBetween(today, m.runsOutOn) : null;
	const expires = m.expiresOn ? daysBetween(today, m.expiresOn) : null;
	if (expires !== null && expires < 0) return { tone: "orange", reason: `${m.label} expired ${shortDay(m.expiresOn)}` };
	if (left !== null && left <= 0) return { tone: "orange", reason: `${m.label} has run out` };
	if (left !== null && left < 7) return { tone: "orange", reason: `${m.label} runs out in ${left} day${left === 1 ? "" : "s"}` };
	if (left !== null && left <= 14) return { tone: "yellow", reason: `${m.label} runs out in ${left} days` };
	if (expires !== null && expires <= 30) return { tone: "yellow", reason: `${m.label} expires ${shortDay(m.expiresOn)}` };
	return { tone: "green", reason: "Stocked and in date" };
}

/** The lowest gas among connected cars read within the fade, or null. */
function lowestCar(cars, now) {
	const fresh = (cars || []).filter((c) => Number.isFinite(c.percent) && c.at && now - new Date(c.at).getTime() <= 3 * DAY);
	return fresh.sort((a, b) => a.percent - b.percent)[0] || null;
}

/** One item's color and why, before backup heat is held to the alarms. */
function evaluate(def, row, { now, today, cars = [], medicines = [] }) {
	if (def.key === "medicine") {
		if (!medicines.length) return { tone: "gray", reason: "Not checked" };
		return medicines.map((m) => medicineTone(m, today)).sort((a, b) => RANK[a.tone] - RANK[b.tone])[0];
	}
	const at = row?.checkedAt ? new Date(row.checkedAt).getTime() : null;
	if (def.key === "gas") {
		const car = lowestCar(cars, now);
		// The car's own reading wins unless someone answered after it was taken.
		if (car && !(at && at > new Date(car.at).getTime())) {
			const tone = car.percent >= 50 ? "green" : car.percent >= 25 ? "yellow" : "orange";
			return { tone, reason: `${car.name} is at ${Math.round(car.percent)}%`, source: "car", at: new Date(car.at).toISOString() };
		}
	}
	if (!at) return { tone: "gray", reason: "Not checked" };
	const age = (now - at) / DAY;
	if (def.fade && age > def.fade) return { tone: "gray", reason: "Check again" };
	if (def.kind === "count") {
		const target = row.target ?? def.target;
		const usable = row.working ?? row.amount ?? 0;
		const said = `${usable} ${def.unit[usable === 1 ? 0 : 1]}${def.working && row.working != null && row.working !== row.amount ? ` working of ${row.amount}` : ""}`;
		if (usable >= target) return { tone: "green", reason: said };
		return { tone: usable > 0 ? "yellow" : "orange", reason: usable > 0 ? `${said}, goal is ${target}` : `None, goal is ${target}` };
	}
	if (def.overdue && age > def.overdue && row.level !== "out") return { tone: "yellow", reason: `Not tested in ${Math.floor(age / 7)} weeks` };
	return TONE[row.level] ? { tone: TONE[row.level], reason: def.words[row.level] } : { tone: "gray", reason: "Not checked" };
}

/**
 * The whole board, worst first. `rows` is a Map of item_key to stored row.
 * Hidden items are returned apart so they can be brought back; they never
 * color anything, but hiding the alarms doesn't let the heater go green.
 */
function board({ rows, cars = [], medicines = [], now, today }) {
	const defs = [...ITEMS, ...[...rows.values()].filter((r) => isOwn(r.key)).map((r) => defOf(r.key, r.label))];
	const ctx = { now: now.getTime(), today, cars, medicines };
	const all = defs.map((def) => {
		const row = rows.get(def.key);
		return { def, row, hidden: !!row?.hidden, ...evaluate(def, row, ctx) };
	});
	const alarms = all.find((i) => i.def.key === "co");
	const heat = all.find((i) => i.def.key === "heat");
	if (heat.tone === "green" && (alarms.hidden || alarms.tone !== "green")) Object.assign(heat, { tone: "yellow", reason: "Heater ready, but test the alarms first" });
	const shown = all.filter((i) => !i.hidden).sort((a, b) => RANK[a.tone] - RANK[b.tone]);
	const attention = shown.filter((i) => i.tone === "orange" || i.tone === "yellow");
	return { items: shown, hidden: all.filter((i) => i.hidden), tone: shown[0]?.tone || "gray", attention: attention.length, unchecked: shown.filter((i) => i.tone === "gray").length };
}

module.exports = { ITEMS, LEVELS, defOf, isOwn, board, evaluate, medicineTone };
