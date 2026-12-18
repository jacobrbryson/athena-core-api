/**
 * Logging food from a conversation (the log_food action; owner, 2026-11-28).
 *
 * The same writes the Health page makes, reached by name. A name the person
 * has starred or logged lately takes the numbers they already have; anything
 * else is looked up by foodScan.describe when the action runs, exactly as
 * "Tell Athena" does on the page. The model never supplies a number.
 *
 * Adult-only, like the page: resolve() refuses anyone else before a card
 * exists.
 */
const pool = require("../helpers/db");
const healthPlan = require("./healthPlan");
const foodScan = require("./foodScan");

const MAX_FOODS = 6;
const MAX_BACK_DAYS = 7;
const DEFAULT_ZONE = "America/New_York";
/** "My usual breakfast" names something of theirs; it must never be looked up on the web. */
const THEIRS = /\b(usual|regular|same (?:as|thing)|my favou?rite)\b/i;

const invalid = (message) => Object.assign(new Error(message), { status: 400, code: "invalid_action_params" });
const norm = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ").replace(/^(?:a|an|the|my|some)\s+/, "").replace(/^(?:usual|regular)\s+/, "");
const NUMBERS = ["calories", "protein_g", "carbs_g", "fat_g", "water_oz", "serving"];

async function zoneOf(profileId) {
	const [rows] = await pool.query("SELECT timezone FROM athena_initiative_pref WHERE profile_id = ?", [profileId]).catch(() => [[]]);
	return rows[0]?.timezone || DEFAULT_ZONE;
}

const dayIn = (at, timeZone) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Their own adult account. */
async function adult(profileId) {
	const [rows] = await pool.query("SELECT google_id FROM profile WHERE id = ?", [profileId]);
	if (!rows[0]?.google_id) return false;
	return (await require("./audience").audienceForProfile(profileId)) === "adult";
}

/**
 * The food of theirs a name means: an exact name, else the only one that
 * contains it. Starred foods win over recent ones. Null when none fits; an
 * ambiguous name throws with the choices, so she asks instead of guessing.
 */
function match(name, known) {
	const wanted = norm(name);
	if (!wanted) return null;
	const exact = known.find((f) => norm(f.label) === wanted);
	if (exact) return exact;
	// One plain word ("coffee", "eggs") describes what they had; it only means a
	// particular food of theirs when they said it's their usual one.
	if (!wanted.includes(" ") && !THEIRS.test(name)) return null;
	const near = known.filter((f) => ` ${norm(f.label)} `.includes(` ${wanted} `));
	if (near.length > 1) throw invalid(`"${name}" could be ${near.slice(0, 4).map((f) => `"${f.label}"`).join(" or ")}: ask which one`);
	return near[0] || null;
}

/** "today", "yesterday" or a date, as their local day, no further back than `back` days. */
async function dayOf(profileId, raw, { now = new Date(), back = MAX_BACK_DAYS } = {}) {
	const today = dayIn(now, await zoneOf(profileId));
	let day = today;
	const asked = typeof raw === "string" ? raw.trim().toLowerCase() : "";
	if (asked === "yesterday") day = addDays(today, -1);
	else if (asked && asked !== "today") {
		if (!/^\d{4}-\d{2}-\d{2}$/.test(asked) || Number.isNaN(Date.parse(asked))) throw invalid("A day (food_day, symptom_day) is today, yesterday or a date, YYYY-MM-DD");
		day = asked;
	}
	if (day > today) throw invalid("That day hasn't happened yet");
	if (day < addDays(today, -back)) throw invalid(`That's more than ${back} days back; older days are in the app`);
	return { day, today };
}

/** Untrusted names in, vouched-for foods out. */
async function resolve(profileId, raw = {}, now = new Date()) {
	// Fails closed: a lookup that throws refuses the proposal.
	if (!(await adult(profileId))) throw invalid("The food log is for adult accounts");
	return foodsFor(profileId, raw, { now });
}

/**
 * A parent logging a child's food (log_kid_food; owner, 2026-12-17). The
 * child is named in words and must be one of the parent's own children
 * (familyFood.kidByName); their foods match the CHILD's starred and recent
 * ones, and the day is the parent's local day.
 */
async function resolveKid(profileId, raw = {}, now = new Date()) {
	if (!(await adult(profileId))) throw invalid("Only a parent can log a child's food");
	const familyFood = require("./familyFood");
	const kid = await familyFood.kidByName(profileId, typeof raw.kid === "string" ? raw.kid.slice(0, 80) : "");
	if (!kid) {
		const kids = await familyFood.kidsOf(profileId);
		throw invalid(kids.length ? `Name one of their children: ${kids.map((k) => k.firstName).join(", ")}` : "They have no child profiles in their family");
	}
	return { kid: { uuid: kid.uuid, name: kid.firstName }, ...(await foodsFor(kid.profileId, raw, { now, dayFrom: profileId })) };
}

/** The foods named, against `profileId`'s own foods; the day is `dayFrom`'s local day (theirs by default). */
async function foodsFor(profileId, raw = {}, { now = new Date(), dayFrom = profileId } = {}) {
	const asked = (Array.isArray(raw.foods) ? raw.foods : [raw.foods]).map((f) => (typeof f === "string" ? f.replace(/\s+/g, " ").trim().slice(0, 200) : ""));
	const names = asked.filter((f) => f.length >= 2);
	if (!names.length) throw invalid("Say what they ate or drank");
	if (names.length > MAX_FOODS) throw invalid(`At most ${MAX_FOODS} foods at a time`);

	const counts = raw.food_servings === undefined || raw.food_servings === null ? [] : [].concat(raw.food_servings);
	if (counts.length && counts.length !== asked.length) throw invalid("food_servings needs one number for each food, in the same order");
	const servings = counts.map(Number).filter((_, i) => asked[i].length >= 2);
	if (servings.some((n) => !Number.isFinite(n) || n < 0.1 || n > 100)) throw invalid("Servings must be between 0.1 and 100");
	const { day, today } = await dayOf(dayFrom, raw.food_day, { now });

	const starred = await healthPlan.favorites(profileId);
	const recent = await healthPlan.recentFoods(profileId, starred);
	const known = [...starred.map((f) => ({ ...f, starred: true })), ...recent];
	const foods = names.map((name, i) => {
		const many = servings[i] && servings[i] !== 1 ? { portions: Math.round(servings[i] * 100) / 100 } : {};
		const hit = match(name, known);
		if (hit) return { label: hit.label, known: true, starred: !!hit.starred, barcode: hit.barcode || null, ...Object.fromEntries(NUMBERS.map((k) => [k, hit[k] ?? null])), ...many };
		if (THEIRS.test(name)) {
			const list = known.slice(0, 12).map((f) => `"${f.label}"`).join(", ");
			throw invalid(`Nothing they've starred or logged lately is called "${name}"${list ? `. Theirs: ${list}` : ""}. Ask what was in it`);
		}
		return { label: name, known: false, ...many };
	});
	return { foods, eaten_on: day, is_today: day === today, ...(raw.food_again === true || raw.food_again === "true" ? { again: true } : {}) };
}

const many = (f) => (f.portions ? `${f.portions} servings of ` : "");

function summarize(p) {
	const one = (f) => many(f) + (f.known ? `${f.label}${f.calories != null ? ` (${Math.round(f.calories * (f.portions || 1))} kcal)` : ""}` : `"${f.label}" (I'll look up the numbers)`);
	return `Log ${p.foods.map(one).join(", ")}${p.kid ? ` to ${p.kid.name}'s food log` : ""}${p.is_today ? "" : ` for ${p.eaten_on}`}`.slice(0, 500);
}

/**
 * The same foods on the same day is the same request ("yes please" after a
 * standing approval already logged it), unless they said it was another one.
 */
function sameAs(earlier, params) {
	if (params.again) return false;
	const key = (p) => `${p?.kid?.uuid || ""}|${p?.eaten_on}|${(p?.foods || []).map((f) => `${norm(f.label)}*${f.portions || 1}`).sort().join("|")}`;
	return key(earlier) === key(params);
}

/**
 * Write them. Known foods first: they can't miss. A food whose numbers can't
 * be found is named in `detail` rather than failing the rest, because a failed
 * action invites a retry that would log the others twice.
 */
async function log(profileId, params) {
	const done = [];
	const looked = [];
	const missed = [];
	for (const f of params.foods.filter((x) => x.known)) {
		done.push(await healthPlan.addEntry(profileId, { ...(f.portions ? healthPlan.timesFood(f, f.portions) : f), eaten_on: params.eaten_on, source: f.starred ? "favorite" : "manual" }));
	}
	for (const f of params.foods.filter((x) => !x.known)) {
		try {
			const { entry } = await foodScan.describe(profileId, { text: many(f) + f.label, eaten_on: params.eaten_on });
			done.push(entry);
			looked.push(entry);
		} catch (err) {
			console.warn("[foodLog] lookup failed:", err.message);
			missed.push(f.label);
		}
	}
	if (!done.length) throw Object.assign(new Error(`I couldn't find numbers for ${missed.join(", ")}. Enter it on the Health page`), { status: 422 });
	const bits = [];
	if (looked.length) bits.push(looked.map((e) => `${e.label}${e.calories != null ? `: ${Math.round(e.calories)} kcal` : ""}${e.protein_g != null ? `, ${Math.round(e.protein_g)} g protein` : ""}`).join("; "));
	if (missed.length) bits.push(`Couldn't find numbers for ${missed.join(", ")}, so that isn't logged`);
	return { ref: done[0].uuid, detail: bits.join(". ") || null };
}

/**
 * Write a child's foods. The child is checked again now, against the parent
 * running it: a proposal approved after the child left the family writes nothing.
 */
async function logKid(profileId, params) {
	const kid = await require("./familyFood").kidFor(profileId, params?.kid?.uuid);
	if (!kid) throw Object.assign(new Error("That child isn't in your family any more"), { status: 403 });
	return log(kid.profileId, params);
}

module.exports = { resolve, resolveKid, logKid, summarize, sameAs, log, adult, zoneOf, dayOf, dayIn, addDays, MAX_FOODS, _test: { match, norm } };
