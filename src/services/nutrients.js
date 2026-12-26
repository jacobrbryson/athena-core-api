/**
 * The nutrients a food can carry beyond calories, macros and water
 * (migration 0136): the ones worth watching daily are columns, the long tail
 * is one JSON object. The unit is in the name.
 *
 * Null means unknown, never zero. Sums therefore say how many of the day's
 * foods they cover, so a low number from missing labels can't pass for a low day.
 *
 * `estimated` (migration 0143) names the numbers nutrientFill.js estimated, so
 * an estimate never passes for a label's number. It travels with the food.
 */

/** Column -> most one entry accepts. */
const DAILY = { fiber_g: 200, sugar_g: 1000, sat_fat_g: 300, sodium_mg: 30000, potassium_mg: 30000, caffeine_mg: 2000, alcohol_g: 500 };
/** Key inside `micros` -> most one entry accepts. */
const MICROS = {
	cholesterol_mg: 5000, calcium_mg: 10000, iron_mg: 500, magnesium_mg: 5000, zinc_mg: 500,
	vitamin_a_mcg: 30000, vitamin_b6_mg: 500, vitamin_b12_mcg: 10000, vitamin_c_mg: 10000, vitamin_d_mcg: 2500, folate_mcg: 10000,
};
const FIELDS = Object.keys(DAILY);
const COLUMNS = [...FIELDS, "micros", "estimated"];
/** For a SELECT or an INSERT's column list. */
const SQL = COLUMNS.join(", ");

/** Open Food Facts' name for each, all of them in grams there. */
const OFF_KEYS = {
	fiber_g: "fiber", sugar_g: "sugars", sat_fat_g: "saturated-fat", sodium_mg: "sodium", potassium_mg: "potassium", caffeine_mg: "caffeine",
	cholesterol_mg: "cholesterol", calcium_mg: "calcium", iron_mg: "iron", magnesium_mg: "magnesium", zinc_mg: "zinc",
	vitamin_a_mcg: "vitamin-a", vitamin_b6_mg: "vitamin-b6", vitamin_b12_mcg: "vitamin-b12", vitamin_c_mg: "vitamin-c", vitamin_d_mcg: "vitamin-d", folate_mcg: "vitamin-b9",
};
const PER_GRAM = { g: 1, mg: 1e3, mcg: 1e6 };
/** USDA FoodData Central's nutrient numbers. */
const USDA_IDS = {
	fiber_g: 1079, sugar_g: 2000, sat_fat_g: 1258, sodium_mg: 1093, potassium_mg: 1092, caffeine_mg: 1057, alcohol_g: 1018,
	cholesterol_mg: 1253, calcium_mg: 1087, iron_mg: 1089, magnesium_mg: 1090, zinc_mg: 1095,
	vitamin_a_mcg: 1106, vitamin_b6_mg: 1175, vitamin_b12_mcg: 1178, vitamin_c_mg: 1162, vitamin_d_mcg: 1114, folate_mcg: 1177,
};
const USDA_UNITS = { G: "g", MG: "mg", UG: "mcg" };

const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
const round = (v) => Math.round(v * 10) / 10;

function microsOf(raw) {
	let value = raw;
	if (typeof raw === "string") {
		try { value = JSON.parse(raw); } catch { return null; }
	}
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const out = {};
	for (const key of Object.keys(MICROS)) {
		const v = num(value[key]);
		if (v !== null && Number.isFinite(v)) out[key] = v;
	}
	return Object.keys(out).length ? out : null;
}

/** The fields named as estimates that have a number, from a stored "a,b" or a list; null when none. */
function estimatedOf(raw, food) {
	const names = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [];
	const out = FIELDS.filter((f) => names.includes(f) && num(food[f]) !== null);
	return out.length ? out : null;
}

/** A stored row's nutrients, as the app sees them. */
function fromRow(row) {
	return { ...Object.fromEntries(FIELDS.map((f) => [f, num(row[f])])), micros: microsOf(row.micros), estimated: estimatedOf(row.estimated, row) };
}

/** A request's nutrients, refused when out of range. Unknown micros are dropped. */
function fromBody(body) {
	const check = (field, raw, max) => {
		const value = num(raw);
		if (value === null) return null;
		if (!Number.isFinite(value) || value < 0 || value > max) throw Object.assign(new Error(`${field.replace(/_/g, " ")} must be between 0 and ${max}.`), { status: 400 });
		return value;
	};
	const out = Object.fromEntries(FIELDS.map((f) => [f, check(f, body[f], DAILY[f])]));
	const micros = {};
	const given = body.micros && typeof body.micros === "object" && !Array.isArray(body.micros) ? body.micros : {};
	for (const [key, max] of Object.entries(MICROS)) {
		const value = check(key, given[key], max);
		if (value !== null) micros[key] = value;
	}
	return { ...out, micros: Object.keys(micros).length ? micros : null, estimated: estimatedOf(body.estimated, out) };
}

/**
 * An edited food against what was kept: a number the person changed is theirs
 * now, not an estimate. The edit form rounds to one serving and back, so a
 * hair's difference is no change.
 */
function stillEstimated(kept, food, portions = 1) {
	return estimatedOf((kept.estimated || []).filter((f) => num(food[f]) !== null && Math.abs(food[f] - kept[f]) <= 0.1 + 0.01 * portions), food);
}

/** A lookup's or a model's numbers: kept in range, and a negative or missing one is unknown. */
function clamped(raw) {
	const keep = (v, max) => {
		const value = num(v);
		return value === null || !Number.isFinite(value) || value < 0 ? null : round(Math.min(value, max));
	};
	const out = Object.fromEntries(FIELDS.map((f) => [f, keep(raw[f], DAILY[f])]));
	const micros = {};
	for (const [key, max] of Object.entries(MICROS)) {
		const value = keep(raw.micros?.[key], max);
		if (value !== null) micros[key] = value;
	}
	return { ...out, micros: Object.keys(micros).length ? micros : null };
}

/** `per(name)` gives one serving's grams of an Open Food Facts nutriment, or null. */
function fromOpenFoodFacts(per) {
	const raw = { micros: {} };
	for (const [key, name] of Object.entries(OFF_KEYS)) {
		const grams = per(name);
		if (grams === null || !Number.isFinite(grams)) continue;
		const value = grams * PER_GRAM[key.split("_").at(-1)];
		if (key in DAILY) raw[key] = value;
		else raw.micros[key] = value;
	}
	return clamped(raw);
}

/** `list` is a USDA search result's foodNutrients, per 100 g or 100 ml. */
function fromUsda(list) {
	const byId = new Map((list || []).map((n) => [n.nutrientId, n]));
	const raw = { micros: {} };
	for (const [key, id] of Object.entries(USDA_IDS)) {
		const unit = USDA_UNITS[String(byId.get(id)?.unitName || "").toUpperCase()];
		const value = num(byId.get(id)?.value);
		if (!unit || value === null || !Number.isFinite(value)) continue;
		const converted = (value / PER_GRAM[unit]) * PER_GRAM[key.split("_").at(-1)];
		if (key in DAILY) raw[key] = converted;
		else raw.micros[key] = converted;
	}
	return clamped(raw);
}

/** Every nutrient times `k`; unknown stays unknown. */
function scaled(food, k) {
	const times = (v) => (num(v) === null ? null : round(Number(v) * k));
	const micros = microsOf(food.micros);
	return { ...Object.fromEntries(FIELDS.map((f) => [f, times(food[f])])), micros: micros && Object.fromEntries(Object.entries(micros).map(([key, v]) => [key, times(v)])), estimated: estimatedOf(food.estimated, food) };
}

/** Whether anything at all is known. */
const known = (food) => FIELDS.some((f) => num(food[f]) !== null) || !!microsOf(food.micros);

/** Values in COLUMNS order, for a write. */
const params = (food) => [...FIELDS.map((f) => food[f] ?? null), food.micros ? JSON.stringify(food.micros) : null, food.estimated?.length ? food.estimated.join(",") : null];

/**
 * A day's sums: { sodium_mg: { total, known, foods } }, where `known` of the
 * day's `foods` had a number, and `estimated` of those (when any) are estimates.
 * A nutrient no food had a number for is absent.
 */
function sums(entries, isFood) {
	const foods = entries.filter((e) => isFood(e) || known(e));
	const out = {};
	for (const e of foods) {
		for (const [key, value] of Object.entries({ ...Object.fromEntries(FIELDS.map((f) => [f, e[f]])), ...(e.micros || {}) })) {
			if (value === null || value === undefined) continue;
			out[key] = out[key] || { total: 0, known: 0, foods: foods.length };
			out[key].total += value;
			out[key].known += 1;
			if (e.estimated?.includes(key)) out[key].estimated = (out[key].estimated || 0) + 1;
		}
	}
	for (const s of Object.values(out)) s.total = round(s.total);
	return out;
}

module.exports = { DAILY, MICROS, FIELDS, COLUMNS, SQL, fromRow, fromBody, clamped, fromOpenFoodFacts, fromUsda, scaled, known, params, sums, stillEstimated };
