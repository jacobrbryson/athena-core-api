jest.mock("../../helpers/db", () => ({ query: jest.fn() }));
jest.mock("./index", () => ({ completeStep: jest.fn() }));
jest.mock("./scout", () => ({ storeProofPhoto: jest.fn(async () => ({ uuid: "p", path: "gs://b/p" })) }));
jest.mock("../readiness", () => ({ check: jest.fn(), answerFor: jest.requireActual("../readiness").answerFor }));

const pool = require("../../helpers/db");
const missions = require("./index");
const board = require("../readiness");
const scout = require("./scout");
const keepers = require("./readiness");
const planning = require("./planning");

const THOMAS = { id: 7, family_id: 1, profile_id: 3, actor_key: "thomas", display_name: "Thomas B" };
const mission = (over = {}) => ({ id: 50, title: "The Ready Keepers", family_id: 1, status: "running", phase: "live", planned_for: null, plan: JSON.stringify({ game: { kind: "readiness", players: ["thomas", "skylar"] } }), step_id: 9, step_uuid: "s", step_status: "sent", ...over });
let row, rows;
beforeEach(() => {
	jest.clearAllMocks();
	row = mission(); rows = [];
	pool.query.mockImplementation(async (sql) => (/FROM athena_gm_mission m/.test(sql) ? [row ? [row] : []] : /FROM athena_readiness_check/.test(sql) ? [rows] : [{ insertId: 77 }]));
	board.check.mockImplementation(async (_f, key, input) => { rows.push({ item_key: key, level: input.level ?? null, amount: input.amount ?? null, working: input.working ?? null, photo_id: null }); });
});

test("two kids split every kid-safe item with none shared, and nothing adult", () => {
	const a = keepers.shareOf(["thomas", "skylar"], "thomas"), b = keepers.shareOf(["thomas", "skylar"], "skylar");
	expect([a.length, b.length]).toEqual([3, 3]);
	expect(new Set([...a, ...b]).size).toBe(6);
	for (const k of ["cash", "medicine", "gas", "heat", "co"]) expect(keepers.KEYS).not.toContain(k);
});
test("a kid sees only their own share, and nothing before it opens", async () => {
	expect((await keepers.state(THOMAS)).items.map((i) => i.key)).toEqual(["water", "shelf_food", "first_aid"]);
	row = mission({ planned_for: new Date("2026-12-28T14:00:00Z") });
	expect(await keepers.state(THOMAS, { now: new Date("2026-12-28T13:00:00Z") })).toMatchObject({ locked: true, items: [] });
	await expect(keepers.report(THOMAS, "water", { amount: 4 }, { now: new Date("2026-12-28T13:00:00Z") })).rejects.toMatchObject({ status: 409 });
});
test("a report goes straight to the board with the kid's name and mission", async () => {
	const s = await keepers.report(THOMAS, "water", { amount: 4 });
	expect(board.check).toHaveBeenCalledWith(1, "water", expect.objectContaining({ amount: 4 }), { profileId: 3, via: "kid", missionId: 50, photoId: null });
	expect(s).toMatchObject({ done: 1, finished: false });
	expect(missions.completeStep).not.toHaveBeenCalled();
});
test("someone else's item, an adult item and a finished mission are refused", async () => {
	await expect(keepers.report(THOMAS, "flashlights", { amount: 4 })).rejects.toMatchObject({ status: 404 });
	await expect(keepers.report(THOMAS, "cash", { level: "good" })).rejects.toMatchObject({ status: 404 });
	row = mission({ status: "completed" });
	await expect(keepers.report(THOMAS, "water", { amount: 4 })).rejects.toMatchObject({ status: 409 });
	expect(board.check).not.toHaveBeenCalled();
});
test("a bad count is refused before its photo is kept", async () => {
	await expect(keepers.report(THOMAS, "water", { amount: "lots", image: "aGk=" })).rejects.toThrow(/how many/);
	expect(scout.storeProofPhoto).not.toHaveBeenCalled();
});
test("the last item finishes the step once, with the one hint last", async () => {
	await keepers.report(THOMAS, "water", { amount: 12 });
	await keepers.report(THOMAS, "shelf_food", { amount: 30 });
	const s = await keepers.report(THOMAS, "first_aid", { amount: 1 });
	expect(s.finished).toBe(true);
	expect(s.say[1]).toBe(keepers.LINES.finish[1]);
	expect(missions.completeStep).toHaveBeenCalledTimes(1);
	row = mission({ step_status: "done" });
	await keepers.report(THOMAS, "water", { amount: 11 });
	expect(missions.completeStep).toHaveBeenCalledTimes(1);
});
test("planning keeps the game and its players", () => {
	expect(planning.normalize({ game: { kind: "readiness", players: ["thomas", "thomas", "Bad Key"] } }, []).plan.game).toEqual({ kind: "readiness", players: ["thomas"] });
});
