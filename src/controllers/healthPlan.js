const { resolveActor } = require("../helpers/actor");
const healthPlan = require("../services/healthPlan");
const foodScan = require("../services/foodScan");
const foodSearch = require("../services/foodSearch");
const familyFood = require("../services/familyFood");
const taste = require("../services/guardianMissions/taste");
const pool = require("../helpers/db");
const nameOf = async (profileId) => (await pool.query("SELECT full_name FROM profile WHERE id = ?", [profileId]))[0][0]?.full_name || "";

/**
 * The Health page's plan: training program, nutrition targets and food log.
 * Every call reads or writes one profile's own rows, decided here:
 *   - an adult's own, by default;
 *   - one of their children's, with `?for=<child uuid>` (a parent keeping a
 *     child's food log, 2026-12-17; familyFood.kidFor checks the family);
 *   - a child's own: none since 2026-12-18 (owner: kids don't log food). The
 *     kid branch (familyFood.kidView, no numbers) stays for a route that opts in.
 */

function failed(res, err, what) {
	// ER_BAD_FIELD_ERROR: 0073 is in but 0074 (food sources, favorites) isn't yet.
	if (err.code === "ER_NO_SUCH_TABLE" || err.code === "ER_BAD_FIELD_ERROR") return res.status(503).json({ success: false, message: "Training and nutrition aren't set up on this server yet." });
	if (err.status) return res.status(err.status).json({ success: false, message: err.message });
	console.error(`[healthPlan] ${what} failed:`, err.message);
	return res.status(500).json({ success: false, message: `Could not ${what}.` });
}

/**
 * Whose rows this request is about: { profileId, view: 'own' | 'parent' | 'kid' }.
 * Answers and returns null when the caller may not reach them.
 */
async function whose(req, res, { kid = false } = {}) {
	let who;
	try {
		who = await resolveActor(req);
	} catch (err) {
		res.status(err.status || 401).json({ success: false, message: "Unauthorized" });
		return null;
	}
	const forRef = typeof req.query?.for === "string" && req.query.for ? req.query.for : null;
	if (who.audience === "adult") {
		if (!forRef) return { profileId: who.profileId, view: "own" };
		const child = await familyFood.kidFor(who.profileId, forRef);
		if (!child) {
			res.status(404).json({ success: false, message: "That child isn't in your family." });
			return null;
		}
		return { profileId: child.profileId, view: "parent", child };
	}
	if (!kid || forRef || !(await familyFood.isChild(who.profileId))) {
		res.status(403).json({ success: false, message: "This feature is for adult accounts" });
		return null;
	}
	return { profileId: who.profileId, view: "kid" };
}

/** Wraps a handler: no-store, whose rows resolved, a child's answers made number-free, errors mapped. */
const handler = (what, fn, opts = {}) => async (req, res) => {
	res.set("Cache-Control", "no-store");
	try {
		const target = await whose(req, res, opts);
		if (!target) return;
		if (target.view === "kid") {
			const json = res.json.bind(res);
			res.json = (body) => json(familyFood.kidView(body));
		}
		return await fn(target.profileId, req, res, target);
	} catch (err) {
		return failed(res, err, what);
	}
};
// Kids no longer log food themselves (owner, 12-18): every handler here is
// grown-ups only. A parent still keeps a child's log with ?for=. A kid's only
// food activity is the Taste Quest (/guardian-missions/kid/taste). The kid
// branches below stay so turning a route back on is one `{ kid: true }`.
/** What a child may send when logging: no numbers of their own (water aside). */
const KID_FIELDS = ["eaten_on", "today", "portions", "text", "imageBase64", "mimeType", "barcode", "entry", "label", "water_oz"];
const bodyOf = (req, target) => {
	const body = req.body || {};
	return target.view === "kid" ? Object.fromEntries(KID_FIELDS.filter((k) => k in body).map((k) => [k, body[k]])) : body;
};

module.exports = {
	overview: handler("load your plan", async (profileId, req, res) => res.json(await healthPlan.overview(profileId, { today: req.query.today }))),
	saveProgram: handler("save that program", async (profileId, req, res) => {
		await healthPlan.saveProgram(profileId, req.body || {});
		return res.status(201).json({ program: await healthPlan.program(profileId, { today: req.body?.today }) });
	}),
	endProgram: handler("end that program", async (profileId, req, res) => res.json({ ended: await healthPlan.endProgram(profileId) })),
	markSession: handler("mark that session", async (profileId, req, res) => {
		const status = req.body?.status === undefined ? null : req.body.status;
		if (!(await healthPlan.markSession(profileId, req.params.uuid, { date: req.body?.date, status }))) return res.status(404).json({ success: false, message: "Not found." });
		return res.json({ program: await healthPlan.program(profileId, { today: req.body?.today }) });
	}),
	saveTargets: handler("save those targets", async (profileId, req, res) => res.json({ targets: await healthPlan.saveTargets(profileId, req.body || {}) })),
	addEntry: handler("log that", async (profileId, req, res, target) => {
		const body = bodyOf(req, target);
		// A child logs water here; food goes through Tell Athena, a photo, a favorite or a repeat.
		if (target.view === "kid") {
			if (!(Number(body.water_oz) > 0)) return res.status(400).json({ success: false, message: "Tell Athena what you ate, or pick one of your foods." });
			delete body.label;
		}
		await healthPlan.addEntry(profileId, body);
		return res.status(201).json({ nutrition: await healthPlan.nutrition(profileId, { today: body.today || body.eaten_on }) });
	}),
	/** Log one of their entries again ("same as yesterday"). */
	repeatEntry: handler("log that", async (profileId, req, res, target) => {
		const body = bodyOf(req, target);
		if (!(await healthPlan.repeatEntry(profileId, req.params.uuid, { eaten_on: body.eaten_on, portions: body.portions }))) return res.status(404).json({ success: false, message: "Not found." });
		return res.status(201).json({ nutrition: await healthPlan.nutrition(profileId, { today: body.today || body.eaten_on }) });
	}),
	/** One day's food log, for paging back through past days. Never ahead of the person's today. */
	day: handler("load that day", async (profileId, req, res) => {
		const { date, today } = req.query;
		if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) return res.status(400).json({ success: false, message: "A date (YYYY-MM-DD) is required." });
		if (typeof today === "string" && date > today) return res.status(400).json({ success: false, message: "That day hasn't happened yet." });
		return res.json({ nutrition: await healthPlan.nutrition(profileId, { today: date }) });
	}),
	/** The Nutrition page: today, the targets, and up to three months of days and entries. */
	history: handler("load your nutrition", async (profileId, req, res) => res.json(await healthPlan.history(profileId, { today: req.query.today, days: req.query.days }))),
	updateEntry: handler("save that", async (profileId, req, res) => {
		if (!(await healthPlan.updateEntry(profileId, req.params.uuid, req.body || {}))) return res.status(404).json({ success: false, message: "Not found." });
		return res.json({ nutrition: await healthPlan.nutrition(profileId, { today: req.body?.today }) });
	}),
	scan: handler("look at that", async (profileId, req, res, target) => {
		const body = bodyOf(req, target);
		const { entry, how, note } = await foodScan.scan(profileId, body);
		return res.status(201).json({ entry, how, note, nutrition: await healthPlan.nutrition(profileId, { today: body.today || body.eaten_on }) });
	}),
	/** The Log Food window's search bar. */
	searchFoods: handler("search foods", async (profileId, req, res) => res.json(await foodSearch.search(profileId, req.query.q))),
	describe: handler("look that up", async (profileId, req, res, target) => {
		const body = bodyOf(req, target);
		const { entry, how, note } = await foodScan.describe(profileId, body);
		return res.status(201).json({ entry, how, note, nutrition: await healthPlan.nutrition(profileId, { today: body.today || body.eaten_on }) });
	}),
	/** Star a food: its numbers, or `entry`: one of their logged foods as it was logged (the only way a child stars one). */
	saveFavorite: handler("star that", async (profileId, req, res, target) => {
		const body = bodyOf(req, target);
		if (body.entry) {
			if (!(await healthPlan.starEntry(profileId, body.entry))) return res.status(404).json({ success: false, message: "Not found." });
		} else if (target.view === "kid") {
			return res.status(400).json({ success: false, message: "Star one of the foods you logged." });
		} else await healthPlan.saveFavorite(profileId, body);
		return res.status(201).json({ nutrition: await healthPlan.nutrition(profileId, { today: body.today }) });
	}),
	updateFavorite: handler("save that favorite", async (profileId, req, res) => {
		if (!(await healthPlan.updateFavorite(profileId, req.params.uuid, req.body || {}))) return res.status(404).json({ success: false, message: "Not found." });
		return res.json({ nutrition: await healthPlan.nutrition(profileId, { today: req.body?.today }) });
	}),
	/** A favorite's picture: stored, or painted on first view (a few seconds). */
	favoriteImage: async (req, res) => {
		try {
			const target = await whose(req, res);
			if (!target) return;
			const img = await healthPlan.favoriteImage(target.profileId, req.params.uuid);
			if (!img) return res.status(404).end();
			res.set("Content-Type", img.mime);
			res.set("Cache-Control", "private, max-age=604800");
			return res.end(img.bytes);
		} catch (err) {
			if (err?.code === "ER_NO_SUCH_TABLE") return res.status(404).end();
			console.warn("[healthPlan] favorite image", err?.message || err);
			return res.status(503).end();
		}
	},
	removeFavorite: handler("unstar that", async (profileId, req, res) => {
		if (!(await healthPlan.removeFavorite(profileId, req.params.uuid))) return res.status(404).json({ success: false, message: "Not found." });
		return res.json({ nutrition: await healthPlan.nutrition(profileId, { today: req.query.today }) });
	}),
	logFavorite: handler("log that", async (profileId, req, res) => {
		if (!(await healthPlan.logFavorite(profileId, req.params.uuid, { eaten_on: req.body?.eaten_on, portions: req.body?.portions }))) return res.status(404).json({ success: false, message: "Not found." });
		return res.status(201).json({ nutrition: await healthPlan.nutrition(profileId, { today: req.body?.today || req.body?.eaten_on }) });
	}),
	removeEntry: handler("remove that", async (profileId, req, res) => {
		if (!(await healthPlan.removeEntry(profileId, req.params.uuid))) return res.status(404).json({ success: false, message: "Not found." });
		return res.json({ nutrition: await healthPlan.nutrition(profileId, { today: req.query.today }) });
	}),
	/** Disliked foods (0139): mark one, or take the mark off. Answered with the day, which carries the list. */
	saveDislike: handler("mark that", async (profileId, req, res) => {
		await healthPlan.saveDislike(profileId, req.body || {});
		return res.status(201).json({ nutrition: await healthPlan.nutrition(profileId, { today: req.body?.today }) });
	}),
	removeDislike: handler("unmark that", async (profileId, req, res) => {
		if (!(await healthPlan.removeDislike(profileId, req.params.uuid))) return res.status(404).json({ success: false, message: "Not found." });
		return res.json({ nutrition: await healthPlan.nutrition(profileId, { today: req.query.today }) });
	}),
	/** The children whose food logs this adult keeps, for the Health and Family pages. */
	// The Great Taste Quest for a grown-up (owner, 12-17): their own answers only, no mission, no badge.
	tasteState: handler("load the Taste Quest", async (profileId, req, res, target) => {
		if (target.view !== "own") return res.status(403).json({ success: false, message: "The Taste Quest is your own; a child plays theirs on their tablet." });
		return res.json({ taste: await taste.adultState(profileId, await nameOf(profileId)) });
	}),
	tasteRate: handler("save that answer", async (profileId, req, res, target) => {
		if (target.view !== "own") return res.status(403).json({ success: false, message: "The Taste Quest is your own; a child plays theirs on their tablet." });
		return res.json({ taste: await taste.adultRate(profileId, await nameOf(profileId), req.params.key, req.body || {}) });
	}),
	tasteImage: handler("load that picture", async (profileId, req, res) => {
		const img = await taste.foodImage(req.params.key);
		if (!img) return res.status(404).end();
		res.set("Content-Type", img.mime);
		res.set("Cache-Control", "private, max-age=604800");
		return res.end(img.bytes);
	}),
	kids: handler("load your kids", async (profileId, req, res, target) => {
		if (target.view !== "own") return res.status(400).json({ success: false, message: "Ask from your own account." });
		return res.json({ kids: (await familyFood.kidsOf(profileId)).map((k) => ({ uuid: k.uuid, name: k.name, first_name: k.firstName })) });
	}),
};
