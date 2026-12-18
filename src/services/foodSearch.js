const healthPlan = require("./healthPlan");
const nutrients = require("./nutrients");
const secrets = require("./secrets");

/**
 * The Log Food window's search bar: what they've logged before, then USDA
 * FoodData Central. Their favorites and recent foods are already on the phone,
 * so the app matches those itself as they type.
 *
 * Two USDA sets: the survey foods (everyday names, with portions like "1 egg")
 * and branded products (the label's own serving). Only the words typed are
 * sent, never who typed them. Without a key, or when USDA is down, the search
 * still answers with their own foods and says why there are no others.
 */

const URL = "https://api.nal.usda.gov/fdc/v1/foods/search";
const KEY = "USDA_FDC_API_KEY";
const TIMEOUT_MS = 6000;
const MIN_CHARS = 3;
const CACHE_MS = 24 * 3_600_000;
const CACHE_MAX = 400;
const cache = new Map(); // "everyday|egg*" -> { at, foods }

const round = (v) => Math.round(v * 10) / 10;
/** "GREEK YOGURT" is shouting; "Greek Yogurt" isn't. */
const calm = (s) => (s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s(/-])([a-z])/g, (_, a, b) => a + b.toUpperCase()) : s);

/** The label's own serving, tidied: "2 onz" is ounces, "8 oza" fluid ounces, "1 bag | null" a bag. Null when it only repeats the weight. */
function householdOf(raw) {
	const s = String(raw || "").split("|")[0].trim().toLowerCase().replace(/\boza\b/g, "fl oz").replace(/\bonz\b/g, "oz");
	return /[a-z]/.test(s) && !/^[\d.]+\s*(g|ml|grm|mlt)$/.test(s) ? s.slice(0, 40) : null;
}

/** Plain words only, the last one open-ended because it's still being typed. */
function queryOf(q) {
	const words = String(q || "").toLowerCase().replace(/[^\p{L}\p{N}' -]/gu, " ").replace(/(^|\s)-+/g, " ").split(/\s+/).filter(Boolean).slice(0, 8);
	return words.length ? `${words.join(" ")}*` : "";
}

/** One USDA result, per 100 g (or ml) with the portions people use. Null without calories. */
function foodOf(f) {
	const value = (id) => {
		const v = Number((f.foodNutrients || []).find((n) => n.nutrientId === id)?.value);
		return Number.isFinite(v) && v >= 0 ? round(v) : null;
	};
	const calories = value(1008);
	if (calories === null || !f.description) return null;
	const unit = /^ML/i.test(f.servingSizeUnit || "") ? "ml" : "g";
	const portions = (f.foodMeasures || [])
		.filter((m) => m.gramWeight > 0 && m.disseminationText && !/not specified|guideline/i.test(m.disseminationText))
		.sort((a, b) => a.rank - b.rank)
		.map((m) => ({ name: String(m.disseminationText).slice(0, 40), amount: m.gramWeight }));
	if (f.servingSize > 0) {
		portions.unshift({ name: householdOf(f.householdServingFullText) || "1 serving", amount: round(f.servingSize) });
	}
	portions.push({ name: `100 ${unit}`, amount: 100 });
	const brand = f.brandName || f.brandOwner || null;
	return {
		id: f.fdcId, label: calm(String(f.description)).slice(0, 120), brand: brand ? calm(String(brand)).slice(0, 60) : null,
		barcode: /^\d{8,14}$/.test(f.gtinUpc || "") ? f.gtinUpc : null, unit, portions: portions.slice(0, 12),
		per100: { calories, protein_g: value(1003), carbs_g: value(1005), fat_g: value(1004), ...nutrients.fromUsda(f.foodNutrients) },
	};
}

/** The plainest match first: names starting with what they typed, then short ones. */
function ranked(foods, q) {
	const words = String(q).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
	const score = (f) => {
		const name = f.label.toLowerCase();
		const baby = /\bbaby\b|\btoddler\b/.test(name) && !words.some((w) => "baby toddler".includes(w));
		return (baby ? 1000 : 0) + (name.startsWith(words[0] || "") ? 0 : 200) + name.length;
	};
	const seen = new Set();
	return foods.map((f) => [score(f), f]).sort((a, b) => a[0] - b[0]).map(([, f]) => f).filter((f) => {
		const key = `${f.label}|${f.brand || ""}`.toLowerCase();
		return seen.has(key) ? false : seen.add(key);
	});
}

async function ask(key, set, dataType, q, pageSize) {
	const query = queryOf(q);
	const id = `${set}|${query}`;
	const hit = cache.get(id);
	if (hit && Date.now() - hit.at < CACHE_MS) return hit.foods;
	const res = await fetch(URL, {
		method: "POST",
		headers: { "Content-Type": "application/json", "X-Api-Key": key },
		body: JSON.stringify({ query, dataType: [dataType], requireAllWords: true, pageSize }),
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	if (!res.ok) throw new Error(`USDA returned HTTP ${res.status}`);
	const body = await res.json();
	const foods = ranked((body.foods || []).map(foodOf).filter(Boolean), q);
	if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
	cache.set(id, { at: Date.now(), foods });
	return foods;
}

/** `status`: ok, short (keep typing), off (no key), or failed. */
async function usda(q) {
	if (queryOf(q).length - 1 < MIN_CHARS) return { status: "short", foods: [] };
	const key = await secrets.getSecret(KEY, { optional: true }).catch(() => null);
	if (!key) return { status: "off", foods: [] };
	const [everyday, branded] = await Promise.allSettled([ask(key, "everyday", "Survey (FNDDS)", q, 50), ask(key, "branded", "Branded", q, 25)]);
	for (const r of [everyday, branded]) if (r.status === "rejected") console.warn("[foodSearch] USDA:", r.reason?.message);
	if (everyday.status === "rejected" && branded.status === "rejected") return { status: "failed", foods: [] };
	return { status: "ok", foods: [...(everyday.value || []).slice(0, 8), ...(branded.value || []).slice(0, 6)] };
}

async function search(profileId, q) {
	const text = typeof q === "string" ? q.trim().slice(0, 80) : "";
	if (!text) return { mine: [], usda: { status: "short", foods: [] } };
	const [mine, found, disliked] = await Promise.all([healthPlan.searchLogged(profileId, text), usda(text), healthPlan.dislikes(profileId)]);
	// A food whose name holds one of their dislikes says so; it is still offered.
	const mark = (f) => (disliked.length && healthPlan.isDisliked(f.label, disliked) ? { ...f, disliked: true } : f);
	return { mine: mine.map(mark), usda: { ...found, foods: found.foods.map(mark) } };
}

module.exports = { search, _test: { queryOf, householdOf, foodOf, ranked, cache } };
