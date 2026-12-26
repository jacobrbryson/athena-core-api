/**
 * Changing the food log, starred foods, daily targets and the symptom log from
 * a conversation (owner, 2026-12-12: "any activity the user can do in the
 * companion app" she does by request). The same writes the app makes, to the
 * person's own rows only, reached by name.
 *
 * resolve* turns untrusted params into vouched-for ones: every uuid comes from
 * the caller's own rows, every number is range-checked, and anything that
 * could mean two things is refused with the choices so she asks. apply* reads
 * the row again when it runs, so a card approved later changes what is there
 * now. Adult-only, like the pages.
 */
const healthPlan = require("./healthPlan");
const nutrients = require("./nutrients");
const symptomLog = require("./symptomLog");
const foodLog = require("./foodLog");

const invalid = (message) => Object.assign(new Error(message), { status: 400, code: "invalid_action_params" });
const gone = (what) => Object.assign(new Error(`That ${what} is no longer there`), { status: 404 });
const text = (v, max) => (typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : null);
const given = (v) => v !== undefined && v !== null && v !== "";
const yes = (v) => v === true || v === "true";
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/^(?:a|an|the|my|some) /, "");
const quoted = (names) => [...new Set(names)].slice(0, 10).map((n) => `"${n}"`).join(", ");
const EDIT_DAYS = 92;
const SYMPTOM_DAYS = 366;

async function adultOnly(profileId, what) {
	if (!profileId || !(await foodLog.adult(profileId))) throw invalid(`The ${what} is for adult accounts`);
}

/** Service validation errors are the model's to fix; anything else is a real failure. */
function checked(fn) {
	try {
		return fn();
	} catch (err) {
		throw err.status === 400 ? invalid(err.message) : err;
	}
}

/** The rows a name means: exact, else those containing it as whole words. */
function named(name, list, label) {
	const wanted = norm(name);
	if (!wanted) return [];
	const exact = list.filter((x) => norm(label(x)) === wanted);
	return exact.length ? exact : list.filter((x) => ` ${norm(label(x))} `.includes(` ${wanted} `));
}

// --- Numbers a person states -------------------------------------------------

const LIMITS = { ...Object.fromEntries(Object.entries(healthPlan.ENTRY).map(([k, [, max]]) => [k, max])), ...nutrients.DAILY, ...nutrients.MICROS };
const unitOf = (f) => (f === "calories" ? "kcal" : f === "cardio_minutes" ? "minutes a week" : f.split("_").at(-1).replace("percent", "%"));
const wordsOf = (f) => (f === "calories" ? "calories" : f.slice(0, f.lastIndexOf("_")).replace(/_/g, " ").replace("sat fat", "saturated fat"));
const said = (numbers) => Object.entries(numbers).map(([f, n]) => `${wordsOf(f)} ${n} ${unitOf(f)}`).join(", ");

/** [{ nutrient, amount }] -> { sodium_mg: 820 }. */
function numbersOf(raw) {
	const out = {};
	for (const item of Array.isArray(raw) ? raw : []) {
		const field = String(item?.nutrient || "").trim().toLowerCase();
		if (!Object.prototype.hasOwnProperty.call(LIMITS, field)) throw invalid(`food_numbers nutrient is one of ${Object.keys(LIMITS).join(", ")}`);
		const amount = given(item.amount) ? Number(item.amount) : NaN;
		if (!Number.isFinite(amount) || amount < 0 || amount > LIMITS[field]) throw invalid(`${wordsOf(field)} must be between 0 and ${LIMITS[field]} ${unitOf(field)}`);
		out[field] = amount;
	}
	return out;
}

function withNumbers(food, numbers) {
	const out = { ...food };
	for (const [f, n] of Object.entries(numbers)) {
		if (f in nutrients.MICROS) out.micros = { ...(out.micros || {}), [f]: n };
		else out[f] = n;
	}
	return out;
}

// --- Logged foods --------------------------------------------------------------

async function findEntry(profileId, raw, now) {
	await adultOnly(profileId, "food log");
	const { day, today } = await foodLog.dayOf(profileId, raw.food_day, { now, back: EDIT_DAYS });
	const { entries } = await healthPlan.nutrition(profileId, { today: day });
	const name = text(raw.food_entry, 200);
	if (!name) throw invalid("Say which logged food");
	const when = day === today ? "today" : `on ${day}`;
	const hits = named(name, entries, (e) => e.label);
	if (!hits.length) throw invalid(entries.length ? `Nothing called "${name}" is logged ${when}. Logged: ${quoted(entries.map((e) => e.label))}` : `Nothing is logged ${when}`);
	if (new Set(hits.map((e) => norm(e.label))).size > 1) throw invalid(`"${name}" could be ${quoted(hits.map((e) => e.label))}: ask which one`);
	// The same food twice in a day: the latest.
	return { entry: hits.at(-1), day };
}

async function resolveFoodEdit(profileId, raw = {}, now = new Date()) {
	const { entry, day } = await findEntry(profileId, raw, now);
	const numbers = numbersOf(raw.food_numbers);
	const servings = given(raw.food_new_servings) ? checked(() => healthPlan.portionsOf({ portions: raw.food_new_servings })) : null;
	const name = text(raw.food_new_name, 120);
	if (servings === null && !name && !Object.keys(numbers).length) throw invalid("Say what to change: the servings, the name or a number");
	return { uuid: entry.uuid, label: entry.label, eaten_on: day, ...(servings !== null ? { servings } : {}), ...(name ? { name } : {}), ...(Object.keys(numbers).length ? { numbers } : {}) };
}

function summarizeFoodEdit(p) {
	const bits = [p.servings && `${p.servings} serving${p.servings === 1 ? "" : "s"}`, p.name && `the name "${p.name}"`, p.numbers && `${said(p.numbers)} a serving`].filter(Boolean);
	return `Change ${p.label}, logged ${p.eaten_on}, to ${bits.join("; ")}`.slice(0, 500);
}

async function applyFoodEdit(profileId, p) {
	const { entries } = await healthPlan.nutrition(profileId, { today: p.eaten_on });
	const now = entries.find((e) => e.uuid === p.uuid);
	if (!now) throw gone("food");
	const n = p.servings || now.portions;
	// Straight from the stored total when only the servings change, so it isn't rounded twice.
	const food = p.numbers ? healthPlan.timesFood(withNumbers(healthPlan.timesFood(now, 1 / now.portions), p.numbers), n) : healthPlan.timesFood(now, n / now.portions);
	if (!(await healthPlan.updateEntry(profileId, p.uuid, { ...food, label: p.name || now.label, portions: n }))) throw gone("food");
	return { ref: p.uuid, detail: food.calories != null ? `Now ${Math.round(food.calories)} kcal` : null };
}

async function resolveFoodRemoval(profileId, raw = {}, now = new Date()) {
	const { entry, day } = await findEntry(profileId, raw, now);
	return { uuid: entry.uuid, label: entry.label, calories: entry.calories, eaten_on: day };
}
const summarizeFoodRemoval = (p) => `Remove ${p.label}${p.calories != null ? ` (${Math.round(p.calories)} kcal)` : ""} from the food log for ${p.eaten_on}`;
async function applyFoodRemoval(profileId, p) {
	if (!(await healthPlan.removeEntry(profileId, p.uuid))) throw gone("food");
	return { ref: p.uuid, detail: null };
}

// --- Starred foods ---------------------------------------------------------------

async function resolveFavorite(profileId, raw = {}) {
	await adultOnly(profileId, "food log");
	const change = text(raw.favorite_change, 10)?.toLowerCase();
	if (!["save", "edit", "remove"].includes(change)) throw invalid("favorite_change is save, edit or remove");
	const name = text(raw.favorite_food, 120);
	if (!name) throw invalid("Say which food");
	const numbers = numbersOf(raw.food_numbers);
	const serving = text(raw.favorite_serving, 60);
	const newName = text(raw.food_new_name, 120);
	const starred = await healthPlan.favorites(profileId);
	const only = (list) => {
		const hits = named(name, list, (f) => f.label);
		if (new Set(hits.map((f) => norm(f.label))).size > 1) throw invalid(`"${name}" could be ${quoted(hits.map((f) => f.label))}: ask which one`);
		return hits[0] || null;
	};
	if (change === "save") {
		if (starred.some((f) => norm(f.label) === norm(name))) throw invalid(`"${name}" is already a favorite; use edit to change it`);
		const hit = only(await healthPlan.recentFoods(profileId, starred));
		if (!hit && !Object.keys(numbers).length) throw invalid(`They haven't logged "${name}" lately, so ask for its calories or macros`);
		const { uuid: _unused, ...food } = withNumbers(hit || { label: name }, numbers);
		return { change, food: { ...food, label: newName || food.label, serving: serving || food.serving || null } };
	}
	const hit = only(starred);
	if (!hit) throw invalid(`No favorite is called "${name}"${starred.length ? `. Theirs: ${quoted(starred.map((f) => f.label))}` : ""}`);
	if (change === "remove") return { change, uuid: hit.uuid, label: hit.label };
	if (!newName && !serving && !Object.keys(numbers).length) throw invalid("Say what to change about it");
	return { change, uuid: hit.uuid, label: hit.label, ...(newName ? { name: newName } : {}), ...(serving ? { serving } : {}), ...(Object.keys(numbers).length ? { numbers } : {}) };
}

function summarizeFavorite(p) {
	if (p.change === "remove") return `Remove "${p.label}" from your favorite foods`;
	if (p.change === "save") return `Save "${p.food.label}"${p.food.calories != null ? ` (${Math.round(p.food.calories)} kcal a serving)` : ""} as a favorite food`;
	const bits = [p.name && `name "${p.name}"`, p.serving && `serving ${p.serving}`, p.numbers && said(p.numbers)].filter(Boolean);
	return `Change the favorite "${p.label}": ${bits.join("; ")}`.slice(0, 500);
}

async function applyFavorite(profileId, p) {
	if (p.change === "save") return { ref: (await healthPlan.saveFavorite(profileId, p.food))?.uuid || null, detail: null };
	if (p.change === "remove") {
		if (!(await healthPlan.removeFavorite(profileId, p.uuid))) throw gone("favorite");
		return { ref: p.uuid, detail: null };
	}
	const now = (await healthPlan.favorites(profileId)).find((f) => f.uuid === p.uuid);
	if (!now) throw gone("favorite");
	const food = { ...withNumbers(now, p.numbers || {}), label: p.name || now.label, serving: p.serving || now.serving };
	if (!(await healthPlan.updateFavorite(profileId, p.uuid, food))) throw gone("favorite");
	return { ref: p.uuid, detail: null };
}

// --- Targets ---------------------------------------------------------------------------

const LB_PER_KG = 2.20462;
/** The name she uses -> the stored column. Weights are said in pounds and kept in kilograms. */
const TARGET_NAMES = Object.fromEntries(Object.keys(healthPlan.TARGETS).map((k) => [k.replace(/_kg$/, "_lb"), k]));

async function resolveTargets(profileId, raw = {}) {
	await adultOnly(profileId, "food log");
	const known = (name) => {
		const key = String(name || "").trim().toLowerCase();
		if (!Object.prototype.hasOwnProperty.call(TARGET_NAMES, key)) throw invalid(`A target is one of ${Object.keys(TARGET_NAMES).join(", ")}`);
		return key;
	};
	const set = {};
	for (const item of Array.isArray(raw.nutrition_targets) ? raw.nutrition_targets : []) {
		const name = known(item?.target);
		const amount = given(item.amount) ? Number(item.amount) : NaN;
		const [min, max] = healthPlan.TARGETS[TARGET_NAMES[name]].map((v) => (name.endsWith("_lb") ? Math.round(v * LB_PER_KG) : v));
		if (!Number.isFinite(amount) || amount < min || amount > max) throw invalid(`The ${wordsOf(name)} target must be between ${min} and ${max} ${unitOf(name)}`);
		set[name] = amount;
	}
	const clear = [...new Set((Array.isArray(raw.nutrition_targets_clear) ? raw.nutrition_targets_clear : []).map(known))].filter((n) => !(n in set));
	if (!Object.keys(set).length && !clear.length) throw invalid("Say which target and what to set it to");
	return { set, clear };
}

function summarizeTargets(p) {
	const bits = Object.keys(p.set).length ? [said(p.set)] : [];
	if (p.clear.length) bits.push(`no target for ${p.clear.map(wordsOf).join(" or ")}`);
	return `Set your targets: ${bits.join("; ")}`.slice(0, 500);
}

async function applyTargets(profileId, p) {
	const body = {};
	for (const [name, n] of Object.entries(p.set)) {
		const [min, max] = healthPlan.TARGETS[TARGET_NAMES[name]];
		body[TARGET_NAMES[name]] = name.endsWith("_lb") ? Math.min(max, Math.max(min, Math.round((n / LB_PER_KG) * 100) / 100)) : n;
	}
	for (const name of p.clear) body[TARGET_NAMES[name]] = null;
	await healthPlan.saveTargets(profileId, body);
	return { ref: null, detail: null };
}

// --- Symptoms -------------------------------------------------------------------------

const SEVERITY = ["", "barely there", "mild", "moderate", "bad", "the worst"];

/** "headache" -> a known kind; anything else is kept in their words as "other". */
function kindOf(raw) {
	const name = text(raw, 80);
	if (!name) return null;
	const kind = Object.keys(symptomLog.KINDS).find((k) => k !== "other" && [norm(k), norm(symptomLog.KINDS[k])].includes(norm(name)));
	return kind ? { kind, label: null } : { kind: "other", label: name };
}

/** Only the fields that were said, as symptomLog names them. */
async function symptomFields(profileId, raw, now) {
	const out = {};
	const day = async (value) => (await foodLog.dayOf(profileId, value, { now, back: SYMPTOM_DAYS })).day;
	if (given(raw.symptom_severity)) out.severity = Number(raw.symptom_severity);
	if (given(raw.symptom_day)) out.started_on = await day(raw.symptom_day);
	if (given(raw.symptom_time)) out.started_time = String(raw.symptom_time).trim();
	if (given(raw.symptom_ended_day)) out.ended_on = await day(raw.symptom_ended_day);
	if (given(raw.symptom_ended_time)) out.ended_time = String(raw.symptom_ended_time).trim();
	const note = text(raw.symptom_note, 500);
	if (note) out.notes = note;
	return out;
}

async function resolveSymptom(profileId, raw = {}, now = new Date()) {
	await adultOnly(profileId, "symptom log");
	const what = kindOf(raw.symptom);
	if (!what) throw invalid("Say what the symptom is");
	const { today } = await foodLog.dayOf(profileId, null, { now });
	const fields = await symptomFields(profileId, raw, now);
	const started_on = fields.started_on || today;
	const ongoing = yes(raw.symptom_ongoing) && !fields.ended_on;
	const clean = checked(() => symptomLog.valid({ ...what, ...fields, started_on, ended_on: ongoing ? null : fields.ended_on || started_on }));
	return { ...clean, ongoing };
}

const symptomName = (s) => s.label || symptomLog.KINDS[s.kind];
const symptomSays = (s) => [
	symptomName(s),
	s.severity ? `${s.severity} of 5 (${SEVERITY[s.severity]})` : null,
	`${s.started_on}${s.started_time ? ` ${s.started_time}` : ""}`,
	s.ended_on === null ? "still going" : s.ended_on !== s.started_on || s.ended_time ? `ended ${s.ended_on}${s.ended_time ? ` ${s.ended_time}` : ""}` : null,
	s.notes ? `"${s.notes}"` : null,
].filter(Boolean).join(", ");
const summarizeSymptom = (p) => `Log in your private symptom history: ${symptomSays(p)}`.slice(0, 500);

async function applySymptom(profileId, p) {
	return { ref: (await symptomLog.add(profileId, { ...p, source: "chat" })).uuid, detail: null };
}

async function findSymptom(profileId, raw, now) {
	await adultOnly(profileId, "symptom log");
	const name = text(raw.symptom_entry, 120);
	if (!name) throw invalid("Say which logged symptom");
	const { today } = await foodLog.dayOf(profileId, null, { now });
	const { entries } = await symptomLog.list(profileId, { today, days: SYMPTOM_DAYS });
	let hits = named(name, entries, (e) => e.name);
	if (given(raw.symptom_entry_day)) {
		const { day } = await foodLog.dayOf(profileId, raw.symptom_entry_day, { now, back: SYMPTOM_DAYS });
		hits = hits.filter((e) => e.started_on <= day && (e.ended_on === null || e.ended_on >= day));
	}
	const says = (list) => quoted(list.map((e) => `${e.name} ${e.started_on}${e.started_time ? ` ${e.started_time}` : ""}`));
	if (!hits.length) throw invalid(`No logged symptom fits "${name}"${entries.length ? `. Logged: ${says(entries)}` : ""}`);
	const going = hits.filter((e) => e.ongoing);
	if (hits.length > 1 && going.length === 1) hits = going;
	if (hits.length > 1) throw invalid(`There are several: ${says(hits)}. Ask which one`);
	return { entry: hits[0], today };
}

async function resolveSymptomEdit(profileId, raw = {}, now = new Date()) {
	const { entry, today } = await findSymptom(profileId, raw, now);
	const changes = await symptomFields(profileId, raw, now);
	if (given(raw.symptom)) Object.assign(changes, kindOf(raw.symptom));
	if (yes(raw.symptom_ongoing) && !changes.ended_on) Object.assign(changes, { ended_on: null, ended_time: null });
	// "It stopped at 3" or "it's over" with no day means today.
	else if (entry.ongoing && !changes.ended_on && (changes.ended_time || raw.symptom_ongoing === false)) changes.ended_on = today;
	if (!Object.keys(changes).length) throw invalid("Say what to change about it");
	const after = checked(() => symptomLog.valid({ ...entry, ...changes }));
	return { uuid: entry.uuid, name: entry.name, started_on: entry.started_on, changes, after };
}
const summarizeSymptomEdit = (p) => `Update ${p.name} from ${p.started_on} in your symptom history to: ${symptomSays(p.after)}${p.changes.ended_on === p.after.started_on && !p.after.ended_time ? ", over the same day" : ""}`.slice(0, 500);
async function applySymptomEdit(profileId, p) {
	if (!(await symptomLog.update(profileId, p.uuid, p.changes))) throw gone("symptom");
	return { ref: p.uuid, detail: null };
}

async function resolveSymptomRemoval(profileId, raw = {}, now = new Date()) {
	const { entry } = await findSymptom(profileId, raw, now);
	return { uuid: entry.uuid, name: entry.name, started_on: entry.started_on };
}
const summarizeSymptomRemoval = (p) => `Remove ${p.name} from ${p.started_on} from your symptom history`;
async function applySymptomRemoval(profileId, p) {
	if (!(await symptomLog.remove(profileId, p.uuid))) throw gone("symptom");
	return { ref: p.uuid, detail: null };
}

module.exports = {
	resolveFoodEdit, summarizeFoodEdit, applyFoodEdit, resolveFoodRemoval, summarizeFoodRemoval, applyFoodRemoval,
	resolveFavorite, summarizeFavorite, applyFavorite, resolveTargets, summarizeTargets, applyTargets,
	resolveSymptom, summarizeSymptom, applySymptom, resolveSymptomEdit, summarizeSymptomEdit, applySymptomEdit,
	resolveSymptomRemoval, summarizeSymptomRemoval, applySymptomRemoval,
	NUTRIENT_NAMES: Object.keys(LIMITS), TARGET_NAMES: Object.keys(TARGET_NAMES),
};
