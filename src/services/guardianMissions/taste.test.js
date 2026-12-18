jest.mock("../../helpers/db", () => ({ query: jest.fn() }));
jest.mock("./index", () => ({ completeStep: jest.fn() }));
jest.mock("../healthPlan", () => ({ saveDislike: jest.fn() }));

const pool = require("../../helpers/db");
const missions = require("./index");
const healthPlan = require("../healthPlan");
const taste = require("./taste");
const { FOODS } = require("../../config/tasteFoods");

const KID = { id: 7, family_id: 1, profile_id: 3, display_name: "Thomas Bryson" };
const OPENS = new Date("2026-12-18T14:00:00Z");
const missionRow = (over = {}) => ({ id: 40, uuid: "m-1", title: "The Taste Test", family_id: 1, status: "running", phase: "live", planned_for: OPENS, plan: JSON.stringify({ game: { kind: "taste" } }), step_id: 90, step_uuid: "s-1", step_status: "waiting_kids", ...over });

/** Route the queries taste.js makes by their SQL. */
function db({ mission = missionRow(), answers = [], prior = null, count = 0 } = {}) {
	pool.query.mockImplementation(async (sql) => {
		if (/FROM athena_gm_mission m/.test(sql)) return [mission ? [mission] : []];
		if (/SELECT food_key, rating, answer/.test(sql)) return [answers];
		if (/SELECT rating, answer FROM athena_food_rating/.test(sql)) return [[prior].filter(Boolean)];
		if (/COUNT\(\*\)/.test(sql)) return [[{ n: count }]];
		return [{ affectedRows: 1 }];
	});
}

beforeEach(() => jest.clearAllMocks());

describe("the food list", () => {
	test("has 100 foods with unique keys", () => {
		expect(FOODS).toHaveLength(100);
		expect(new Set(FOODS.map((f) => f.key)).size).toBe(100);
	});
});

describe("state", () => {
	test("is locked until the mission's start time", async () => {
		db();
		const s = await taste.state(KID, { now: new Date("2026-12-18T13:59:00Z") });
		expect(s).toMatchObject({ locked: true, done: 0, total: 100 });
		expect(s.say[0]).toMatch(/taste buds, Thomas/);
	});

	test("opens on time with a hello, and shows what they've answered", async () => {
		db({ answers: [{ food_key: "pizza", rating: 5, answer: "rated" }] });
		const s = await taste.state(KID, { now: new Date("2026-12-18T14:01:00Z") });
		expect(s.locked).toBe(false);
		expect(s.done).toBe(1);
		expect(s.foods[0]).toMatchObject({ key: "pizza", rating: 5, answer: "rated" });
		expect(s.say[0]).toMatch(/Welcome back|You're back|Hi again/);
	});

	test("is null without a Taste Test", async () => {
		db({ mission: null });
		expect(await taste.state(KID)).toBeNull();
	});
});

describe("rate", () => {
	const now = new Date("2026-12-18T15:00:00Z");

	test("refuses before it opens", async () => {
		db();
		await expect(taste.rate(KID, "pizza", { answer: "rated", rating: 4 }, { now: new Date("2026-12-18T12:00:00Z") })).rejects.toMatchObject({ status: 409 });
	});

	test("refuses a food that isn't on the list, and a bad rating", async () => {
		db();
		await expect(taste.rate(KID, "caviar", { answer: "rated", rating: 4 }, { now })).rejects.toMatchObject({ status: 404 });
		await expect(taste.rate(KID, "pizza", { answer: "rated", rating: 9 }, { now })).rejects.toMatchObject({ status: 400 });
		await expect(taste.rate(KID, "pizza", { answer: "maybe" }, { now })).rejects.toMatchObject({ status: 400 });
	});

	test("saves on the kid's own profile", async () => {
		db({ count: 3 });
		await taste.rate(KID, "pizza", { answer: "rated", rating: 3 }, { now });
		const insert = pool.query.mock.calls.find(([sql]) => /INSERT INTO athena_food_rating/.test(sql));
		expect(insert[1]).toEqual([3, "pizza", 3, "rated", 40]);
	});

	test("a 1 goes on their disliked foods, and moving off a 1 takes it off", async () => {
		db({ count: 2 });
		await taste.rate(KID, "olives", { answer: "rated", rating: 1 }, { now });
		expect(healthPlan.saveDislike).toHaveBeenCalledWith(3, { label: "Olives" });
		db({ count: 2, prior: { rating: 1, answer: "rated" } });
		await taste.rate(KID, "olives", { answer: "rated", rating: 3 }, { now });
		expect(pool.query.mock.calls.some(([sql, p]) => /DELETE FROM nutrition_dislike/.test(sql) && p[1] === "Olives")).toBe(true);
	});

	test("want-to-try saves no rating and Athena reacts", async () => {
		db({ count: 6 });
		const out = await taste.rate(KID, "sushi", { answer: "want_to_try", rating: 5 }, { now });
		const insert = pool.query.mock.calls.find(([sql]) => /INSERT INTO athena_food_rating/.test(sql));
		expect(insert[1][2]).toBeNull();
		expect(out.say[0]).toMatch(/Sushi roll|adventure|try/i);
	});

	test("the 100th answer finishes their step", async () => {
		db({ count: 100 });
		const out = await taste.rate(KID, "brownie", { answer: "rated", rating: 5 }, { now });
		expect(missions.completeStep).toHaveBeenCalledWith(1, expect.objectContaining({ id: 90 }), expect.objectContaining({ actorId: 7 }));
		expect(out.say).toHaveLength(3);
	});

	test("a finished step isn't finished twice", async () => {
		db({ count: 100, mission: missionRow({ step_status: "done" }) });
		await taste.rate(KID, "brownie", { answer: "rated", rating: 5 }, { now });
		expect(missions.completeStep).not.toHaveBeenCalled();
	});
});

describe("Athena's lines", () => {
	const { lineAfter } = taste._test;
	const food = FOODS[0];

	test("milestones beat everything but the finish", () => {
		expect(lineAfter({ food, answer: "rated", rating: 2, done: 50, name: "Skylar" })[0]).toMatch(/Halfway! Fifty foods, Skylar/);
		expect(lineAfter({ food, answer: "rated", rating: 2, done: 100, name: "Skylar" })).toHaveLength(3);
	});

	test("she stays quiet most of the time on a middling answer", () => {
		const said = [1, 2, 3, 5, 6, 7].map((done) => lineAfter({ food, answer: "rated", rating: 3, done, name: "T" }));
		expect(said.every((s) => s === null)).toBe(true);
		expect(lineAfter({ food, answer: "rated", rating: 3, done: 8, name: "T" })).not.toBeNull();
	});

	test("changing an old answer doesn't replay a milestone", () => {
		expect(lineAfter({ food, answer: "rated", rating: 3, done: 50, name: "T", changed: true })).toBeNull();
	});

	test("the one authored hint is in the finish and nowhere else", () => {
		const all = JSON.stringify({ ...taste.LINES, finish: taste.LINES.finish.slice(0, 2) });
		expect(all).not.toMatch(/can't taste any of them/);
		expect(taste.LINES.finish[2]).toMatch(/can't taste any of them/);
	});
});

describe("summary", () => {
	test("sorts a child's answers for their parent", async () => {
		pool.query.mockResolvedValueOnce([[
			{ food_key: "pizza", rating: 5, answer: "rated" },
			{ food_key: "olives", rating: 1, answer: "rated" },
			{ food_key: "sushi", rating: null, answer: "want_to_try" },
			{ food_key: "apple", rating: 4, answer: "rated" },
		]]);
		expect(await taste.summary(3)).toMatchObject({ done: 4, loves: ["Pizza", "Apple"], dislikes: ["Olives"], wantToTry: ["Sushi roll"] });
	});

	test("is null with no answers or no table", async () => {
		pool.query.mockResolvedValueOnce([[]]);
		expect(await taste.summary(3)).toBeNull();
		pool.query.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "ER_NO_SUCH_TABLE" }));
		expect(await taste.summary(3)).toBeNull();
	});
});

describe("a grown-up's own quest", () => {
	test("is open any time, on their own profile, with no mission", async () => {
		db({ mission: null });
		const s = await taste.adultState(1, "Ross Bryson");
		expect(s).toMatchObject({ locked: false, mission: null, total: 100 });
		expect(s.say[0]).toMatch(/Ross/);
	});

	test("saves with no mission, finishes no step, and has no hint", async () => {
		db({ mission: null, count: 100 });
		const out = await taste.adultRate(1, "Ross Bryson", "olives", { answer: "rated", rating: 1 });
		const insert = pool.query.mock.calls.find(([sql]) => /INSERT INTO athena_food_rating/.test(sql));
		expect(insert[1]).toEqual([1, "olives", 1, "rated", null]);
		expect(healthPlan.saveDislike).toHaveBeenCalledWith(1, { label: "Olives" });
		expect(missions.completeStep).not.toHaveBeenCalled();
		expect(out.say.join(" ")).toMatch(/One hundred foods! You did it, Ross\./);
		expect(out.say.join(" ")).not.toMatch(/can't taste any of them|mission/);
	});
});
