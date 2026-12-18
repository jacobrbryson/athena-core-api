/**
 * The Taste Test (owner, 2026-12-17): Thomas and Skylar each go through the
 * 100 foods in src/config/tasteFoods.js on their own tablet and answer every
 * one: 1-5 stars if they've had it, "I want to try it!", or "never had it".
 * A kid's 100th answer finishes their step; both finish the mission, and the
 * badge comes from the debrief like every other mission.
 *
 * Answers live on the kid's own profile (athena_food_rating, migration 0140)
 * and feed their food log the owner's way: a 1 goes on their disliked foods,
 * 4-5 count as loves for meal ideas (provisions.withLogged), and want-to-try
 * is a list their parent sees on the kid's Nutrition page.
 *
 * Athena's lines are authored here and picked by code, never written by a
 * model (memory: hints are budgeted and never improvised). She speaks on
 * milestones, on a 5, a 1 or a want-to-try, and otherwise every few answers.
 * This mission spends exactly one hint: the last line of LINES.finish.
 *
 * The game opens at the mission's planned_for (the kids' countdown), even if
 * an adult pressed Go earlier.
 */
const pool = require("../../helpers/db");
const missions = require("./index");
const { FOODS } = require("../../config/tasteFoods");

const GAME = "taste";
const ANSWERS = new Set(["rated", "want_to_try", "never"]);
const BY_KEY = new Map(FOODS.map((f, i) => [f.key, { ...f, index: i }]));
/** Besides milestones and the big answers, she says something every this many answers. */
const EVERY = 4;

const failure = (message, status = 400) => Object.assign(new Error(message), { status });
const parse = (v) => (typeof v === "string" ? JSON.parse(v) : v);
const firstName = (a) => String(a?.display_name || "").trim().split(/\s+/)[0] || "Guardian";

const LINES = {
	soon: "Rest up those taste buds, {name}. I'll need a real food expert soon!",
	start: [
		"I can't taste anything myself, so I need a real expert. That's you, {name}. Ready?",
		"One hundred foods, {name}! Tell me what you think of each one. There are no wrong answers.",
	],
	back: [
		"Welcome back, {name}! Let's keep going.",
		"You're back! I saved your place.",
		"Hi again, {name}. More foods are waiting!",
	],
	5: [
		"Ooh, a five! {food} goes on your favorites list.",
		"Five stars! I'm writing that down in my very best handwriting.",
		"A five! That sounds like a happy-dance food.",
		"Five! I'll remember that next time someone asks what you'd like for dinner.",
		"Wow, top marks for {food}!",
	],
	4: [
		"Four stars, nice. {food} is a good one.",
		"A four! Pretty great.",
		"Ooh, a four. Almost a favorite.",
	],
	3: [
		"A three. Not bad, not amazing. Got it!",
		"Right in the middle. Fair enough!",
		"Three stars. It's okay sometimes.",
	],
	2: [
		"Hmm, a two. Noted!",
		"Not really your thing. That's okay!",
		"A two. I'll keep that in mind.",
	],
	1: [
		"A one! I put {food} on your \"I don't like\" list.",
		"Yikes, a one. I'll keep {food} out of my meal ideas for you.",
		"Not a fan of {food}! Thanks for telling me the truth.",
	],
	want_to_try: [
		"Ooh, an adventure! {food} is on your try list now.",
		"You want to try {food}? Brave! I'll let your grown-up know.",
		"Try list! I wonder what you'll think of {food}.",
		"Adding {food} to the try list. I love a good adventure.",
	],
	never: [
		"Never had it? That's okay. There are lots of foods out there!",
		"New one for you. On to the next!",
		"Never tried it. No problem!",
	],
	// When it's just her turn to say something and the food has nothing of its own.
	chatter: [
		"You're really good at this.",
		"I'm learning so much about you, {name}.",
		"Keep going, you're doing great!",
		"Hmm, what's next? I can't wait to find out.",
		"My list is getting long. In a good way!",
	],
	milestones: {
		10: "Ten foods already! You're a natural.",
		25: "Twenty-five! A quarter of the way there.",
		50: "Halfway! Fifty foods, {name}. I'm impressed.",
		75: "Seventy-five! Only twenty-five to go.",
		90: "Ninety! You can almost taste the finish line.",
		99: "Just one more...",
	},
	// A grown-up's own quest (12-17) has no mission, no badge and no hint: their finish is just this.
	finishAdult: [
		"One hundred foods! You did it, {name}.",
		"I'll use every one of them when I suggest meals.",
	],
	finish: [
		"One hundred foods! You did it, {name}! That's a mission complete.",
		"I wrote every single one down. I'll use them to pick meals you'll actually like.",
		// The mission's one hint. Warm, deniable, no gameplay function.
		"I can't taste any of them, you know. But if I could, I think I'd start with the strawberries. Don't ask me why.",
	],
};

/** Fun bits about some foods, said when it's her turn to talk anyway. */
const FACTS = {
	strawberries: "Strawberries wear their seeds on the outside. About two hundred of them!",
	carrots: "The very first carrots were purple, not orange!",
	broccoli: "Broccoli looks like tiny trees. Little forest, anyone?",
	banana: "Bananas are berries. Strawberries aren't! Fruit is confusing.",
	corn: "An ear of corn almost always has an even number of rows.",
	watermelon: "Watermelon is mostly water. That's where the name comes from!",
	pineapple: "A pineapple takes about two years to grow.",
	popcorn: "Popcorn pops because there's a tiny drop of water inside each kernel.",
	honey: "Honey never goes bad. Ever!",
	kiwi: "You can eat the fuzzy skin of a kiwi. Really!",
	sushi: "Sushi is about the rice, not the fish. Some sushi has no fish at all.",
	mushrooms: "Mushrooms aren't plants. They're closer to animals than to broccoli!",
	brussels: "Brussels sprouts grow on a tall stalk, like little green buttons.",
	avocado: "Avocados are a fruit, even though nobody puts them in fruit salad.",
	pomegranate: "One pomegranate can hold hundreds of seeds.",
	dragon_fruit: "Dragon fruit grows on a cactus!",
	lychee: "Lychees have a bumpy shell and a sweet, see-through inside.",
	starfruit: "Cut a star fruit across and every slice is a star.",
	artichoke: "An artichoke is a flower that hasn't bloomed yet.",
	quinoa: "Quinoa is a seed, even though people cook it like rice.",
	tofu: "Tofu is made from soybeans, the same beans as edamame.",
	edamame: "Edamame are young soybeans. You pop them out of the pod!",
	figs: "A fig is really lots of tiny flowers turned inside out.",
	coconut: "A coconut can float across the ocean and grow on a new beach.",
	cucumber: "Pickles start out as cucumbers.",
	peas: "A pea pod is a fruit, and the peas are its seeds.",
	sweet_potato: "Sweet potatoes and regular potatoes aren't even close cousins.",
	blueberries: "Blueberries are one of the only foods that are naturally blue.",
};

/** The same pick every time for the same food and count, so a line doesn't flicker on reload. */
function pick(list, seed) {
	let h = 0;
	for (const ch of String(seed)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
	return list[h % list.length];
}
const fill = (line, { name, food }) => (line ? line.replace(/\{name\}/g, name).replace(/\{food\}/g, food || "") : null);

/**
 * What Athena says after an answer: a milestone, the finish, a reaction to a
 * 5 / 1 / want-to-try, or on every EVERY-th answer a reaction, a food fact or
 * chatter. Null when she stays quiet. `changed`: they went back and changed one.
 */
function lineAfter({ food, answer, rating, done, name, changed = false, adult = false }) {
	const vars = { name, food: food.name };
	if (!changed && done >= FOODS.length) return (adult ? LINES.finishAdult : LINES.finish).map((l) => fill(l, vars));
	if (!changed && LINES.milestones[done]) return [fill(LINES.milestones[done], vars)];
	const kind = answer === "rated" ? rating : answer;
	if (kind === 5 || kind === 1 || kind === "want_to_try") return [fill(pick(LINES[kind], `${food.key}:${done}`), vars)];
	if (changed || done % EVERY !== 0) return null;
	if (FACTS[food.key]) return [FACTS[food.key]];
	return [fill(pick([...LINES[kind], ...LINES.chatter], `${food.key}:${done}`), vars)];
}

/** The taste mission this kid is on: running and live, or just finished (to look back). */
async function liveGame(actor, includeFinished = true) {
	if (!actor?.id) return null;
	const [rows] = await pool.query(
		`SELECT m.*, s.id AS step_id, s.uuid AS step_uuid, s.status AS step_status FROM athena_gm_mission m JOIN athena_gm_mission_step s ON s.mission_id = m.id
		 WHERE m.family_id = ? AND s.proof_required = 'game' AND s.assigned_actor_id = ?
		   AND ${includeFinished ? "((m.status = 'running' AND m.phase = 'live') OR (m.status = 'completed' AND m.ended_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)))" : "m.status = 'running' AND m.phase = 'live'"}
		 ORDER BY m.status DESC, m.started_at DESC`,
		[actor.family_id, actor.id],
	);
	const row = rows.find((r) => parse(r.plan)?.game?.kind === GAME);
	if (!row) return null;
	return { mission: row, step: { id: row.step_id, uuid: row.step_uuid, status: row.step_status, mission_id: row.id }, live: row.status === "running" };
}

async function answersOf(profileId) {
	const [rows] = await pool.query("SELECT food_key, rating, answer, updated_at FROM athena_food_rating WHERE profile_id = ?", [profileId]);
	return new Map(rows.map((r) => [r.food_key, { rating: r.rating == null ? null : Number(r.rating), answer: r.answer, at: r.updated_at }]));
}

const opensAt = (mission) => (mission?.planned_for ? new Date(mission.planned_for) : null);

/** The kid's screen. Null when they have no Taste Test. */
async function state(actor, { now = new Date(), greet = true } = {}) {
	const game = await liveGame(actor);
	if (!game) return null;
	const opens = opensAt(game.mission);
	const locked = !!opens && now < opens;
	const answers = actor.profile_id ? await answersOf(actor.profile_id) : new Map();
	const foods = FOODS.map((f) => ({ key: f.key, name: f.name, group: f.group, ...(answers.has(f.key) ? { answer: answers.get(f.key).answer, rating: answers.get(f.key).rating } : {}) }));
	const done = foods.filter((f) => f.answer).length;
	const name = firstName(actor);
	return {
		mission: game.mission.uuid,
		title: game.mission.title,
		locked,
		opensAt: opens ? opens.toISOString() : null,
		live: game.live,
		total: FOODS.length,
		done,
		finished: done >= FOODS.length,
		foods,
		// Something to say when the screen opens; answers bring their own.
		say: !greet ? null : locked ? [fill(LINES.soon, { name })] : (done >= FOODS.length ? [fill(LINES.finish[0], { name })] : [fill(pick(done ? LINES.back : LINES.start, `${name}:${done}`), { name })]),
	};
}

/** Check one answer: the food, and stars only with "rated". */
function checkAnswer(foodKey, body) {
	const food = BY_KEY.get(String(foodKey || ""));
	if (!food) throw failure("That food isn't on the list.", 404);
	const answer = String(body.answer || "");
	if (!ANSWERS.has(answer)) throw failure("Pick some stars, I want to try it, or never had it.");
	const rating = answer === "rated" ? Math.round(Number(body.rating)) : null;
	if (answer === "rated" && !(rating >= 1 && rating <= 5)) throw failure("Pick 1 to 5 stars.");
	return { food, answer, rating };
}

/** Save one answer on a profile, keep their dislikes in step, and count how many of the 100 they've answered. */
async function save(profileId, food, { answer, rating }, missionId = null) {
	const [[prior]] = await pool.query("SELECT rating, answer FROM athena_food_rating WHERE profile_id = ? AND food_key = ?", [profileId, food.key]);
	await pool.query(
		`INSERT INTO athena_food_rating (profile_id, food_key, rating, answer, mission_id) VALUES (?, ?, ?, ?, ?)
		 ON DUPLICATE KEY UPDATE rating = VALUES(rating), answer = VALUES(answer), mission_id = VALUES(mission_id)`,
		[profileId, food.key, rating, answer, missionId],
	);
	await syncDislike(profileId, food, { was: prior?.rating == null ? null : Number(prior.rating), now: rating });
	const [[{ n }]] = await pool.query("SELECT COUNT(*) AS n FROM athena_food_rating WHERE profile_id = ? AND food_key IN (?)", [profileId, FOODS.map((f) => f.key)]);
	return { prior: prior || null, done: Number(n) };
}

/**
 * Answer one food. `answer` is rated (with `rating` 1-5), want_to_try or
 * never; answering again changes it. Their own profile only.
 */
async function rate(actor, foodKey, body = {}, { now = new Date() } = {}) {
	const { food, answer, rating } = checkAnswer(foodKey, body);
	if (!actor?.profile_id) throw failure("Your account can't keep a food list yet. Ask a grown-up.", 409);
	const game = await liveGame(actor);
	if (!game) throw failure("There's no Taste Quest going right now.", 409);
	const opens = opensAt(game.mission);
	if (opens && now < opens) throw failure("The Taste Quest hasn't started yet!", 409);

	const { prior, done } = await save(actor.profile_id, food, { answer, rating }, game.mission.id);
	if (done >= FOODS.length && game.live && game.step.status !== "done") {
		await missions.completeStep(game.mission.family_id, game.step, { actorId: actor.id, proof: { kind: "game", game: GAME, foods: done } });
	}
	const next = await state(actor, { now, greet: false });
	return { ...next, say: lineAfter({ food, answer, rating, done, name: firstName(actor), changed: !!prior }) };
}

/**
 * A grown-up's own Taste Quest (owner, 12-17), from their Nutrition page: the
 * same 100 foods, pictures and lines, on their own profile, open any time. No
 * mission, no step, no badge, and none of the kids' hint.
 */
async function adultState(profileId, name, { greet = true } = {}) {
	const answers = await answersOf(profileId);
	const foods = FOODS.map((f) => ({ key: f.key, name: f.name, group: f.group, ...(answers.has(f.key) ? { answer: answers.get(f.key).answer, rating: answers.get(f.key).rating } : {}) }));
	const done = foods.filter((f) => f.answer).length;
	const who = firstName({ display_name: name });
	return {
		mission: null, title: "The Great Taste Quest", locked: false, opensAt: null, live: true,
		total: FOODS.length, done, finished: done >= FOODS.length, foods,
		say: !greet ? null : done >= FOODS.length ? [fill(LINES.finishAdult[0], { name: who })] : [fill(pick(done ? LINES.back : LINES.start, `${who}:${done}`), { name: who })],
	};
}

async function adultRate(profileId, name, foodKey, body = {}) {
	const { food, answer, rating } = checkAnswer(foodKey, body);
	const { prior, done } = await save(profileId, food, { answer, rating });
	return { ...(await adultState(profileId, name, { greet: false })), say: lineAfter({ food, answer, rating, done, name: firstName({ display_name: name }), changed: !!prior, adult: true }) };
}

/** A 1 puts the food on their disliked foods; moving off a 1 takes it back off. A failed write never fails the answer. */
async function syncDislike(profileId, food, { was, now }) {
	const healthPlan = require("../healthPlan");
	try {
		if (now === 1 && was !== 1) await healthPlan.saveDislike(profileId, { label: food.name });
		if (was === 1 && now !== 1) await pool.query("DELETE FROM nutrition_dislike WHERE profile_id = ? AND label = ?", [profileId, food.name]);
	} catch (err) {
		console.warn("[taste] dislike sync:", err.message);
	}
}

/** For a parent (and meal ideas): what a child said, by food name. Empty when they've answered nothing. */
async function summary(profileId) {
	let answers;
	try {
		answers = await answersOf(profileId);
	} catch (err) {
		if (err.code === "ER_NO_SUCH_TABLE") return null;
		throw err;
	}
	if (!answers.size) return null;
	const named = FOODS.filter((f) => answers.has(f.key)).map((f) => ({ key: f.key, name: f.name, ...answers.get(f.key) }));
	const stars = (n) => named.filter((f) => f.rating === n).map((f) => f.name);
	return {
		done: named.length,
		total: FOODS.length,
		loves: [...stars(5), ...stars(4)],
		dislikes: stars(1),
		wantToTry: named.filter((f) => f.answer === "want_to_try").map((f) => f.name),
		never: named.filter((f) => f.answer === "never").map((f) => f.name),
		ratings: named.map(({ key, name, rating, answer }) => ({ key, name, rating, answer })),
	};
}

/** A food's painted picture, shared with meal ideas by name. Null for a key not on the list. */
async function foodImage(foodKey) {
	const food = BY_KEY.get(String(foodKey || ""));
	if (!food) return null;
	return require("../provisions").dishImage(food.name);
}

module.exports = { GAME, LINES, FACTS, state, rate, adultState, adultRate, summary, foodImage, liveGame, _test: { lineAfter, pick } };
