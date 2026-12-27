jest.mock("uuid", () => ({ v4: () => "id" }));
jest.mock("../../helpers/db", () => ({ query: jest.fn(), getConnection: jest.fn() }));
jest.mock("../connectors/smartcar", () => ({ stored: jest.fn(async () => []) }));
jest.mock("../memory", () => ({ CATEGORIES: new Set(["other"]), resolveProfileId: jest.fn(async () => ({ familyId: 1 })) }));
jest.mock("../audience", () => ({ audienceForProfile: jest.fn(async (id) => (id === 3 ? "child" : "adult")) }));

const pool = require("../../helpers/db");
const smartcar = require("../connectors/smartcar");
const rules = require("./rules");
const readiness = require("./index");
const action = require("../actions/registry").get("update_readiness");

const NOW = new Date("2026-12-27T17:00:00Z");
const ago = (days) => new Date(NOW.getTime() - days * 86_400_000);
const board = (rows, extra = {}) => rules.board({ rows: new Map(rows.map((r) => [r.key, r])), now: NOW, today: "2026-12-27", ...extra });
const item = (b, key) => b.items.find((i) => i.def.key === key);

const conn = { beginTransaction: jest.fn(), query: jest.fn(async () => [{}]), commit: jest.fn(), rollback: jest.fn(async () => undefined), release: jest.fn() };
let stored, medicines;
beforeEach(() => {
	jest.clearAllMocks();
	stored = []; medicines = [];
	pool.getConnection.mockResolvedValue(conn);
	pool.query.mockImplementation(async (sql) => (/FROM athena_readiness_item i LEFT JOIN/.test(sql) ? [stored] : /SELECT uuid, label/.test(sql) ? [medicines] : [{ affectedRows: 1 }]));
});

describe("colors", () => {
	test("never answered is gray, and so is an answer that got old", () => {
		const b = board([{ key: "cash", level: "good", checkedAt: ago(91) }, { key: "batteries", level: "good", checkedAt: ago(89) }]);
		expect(item(b, "heat")).toMatchObject({ tone: "gray", reason: "Not checked" });
		expect(item(b, "cash")).toMatchObject({ tone: "gray", reason: "Check again" });
		expect(item(b, "batteries").tone).toBe("green");
	});
	test("backup heat can't be green unless the alarms are, even hidden ones", () => {
		const heat = { key: "heat", level: "good", checkedAt: ago(1) };
		expect(item(board([heat]), "heat")).toMatchObject({ tone: "yellow", reason: expect.stringMatching(/test the alarms/) });
		expect(item(board([heat, { key: "co", level: "good", checkedAt: ago(40) }]), "heat").tone).toBe("yellow");
		expect(item(board([heat, { key: "co", level: "good", checkedAt: ago(1), hidden: true }]), "heat").tone).toBe("yellow");
		expect(item(board([heat, { key: "co", level: "good", checkedAt: ago(1) }]), "heat").tone).toBe("green");
	});
	test("an overdue alarm test is yellow, a failed alarm stays orange", () => {
		expect(item(board([{ key: "co", level: "good", checkedAt: ago(36) }]), "co")).toMatchObject({ tone: "yellow", reason: "Not tested in 5 weeks" });
		expect(item(board([{ key: "co", level: "out", checkedAt: ago(36) }]), "co").tone).toBe("orange");
	});
	test("counts go by what works and the family's own goal", () => {
		const f = (over) => item(board([{ key: "flashlights", amount: 6, working: 4, checkedAt: ago(1), ...over }]), "flashlights");
		expect(f({})).toMatchObject({ tone: "green", reason: "4 flashlights working of 6" });
		expect(f({ target: 5 }).tone).toBe("yellow");
		expect(f({ working: 0 }).tone).toBe("orange");
	});
	test("medicine follows its worst date", () => {
		const m = (o) => item(board([], { medicines: [{ label: "Fine", runsOutOn: "2027-06-01" }, { label: "Inhaler", ...o }] }), "medicine").tone;
		expect(m({ runsOutOn: "2027-01-02" })).toBe("orange");
		expect(m({ runsOutOn: "2027-01-05" })).toBe("yellow");
		expect(m({ expiresOn: "2027-01-09" })).toBe("yellow");
		expect(m({ expiresOn: "2026-12-26" })).toBe("orange");
		expect(m({ runsOutOn: "2027-03-01", expiresOn: "2027-03-01" })).toBe("green");
	});
	test("gas takes the lowest fresh car, unless someone answered later", () => {
		const cars = [{ name: "Van", percent: 70, at: ago(1) }, { name: "BMW", percent: 18, at: ago(1) }, { name: "Old", percent: 2, at: ago(9) }];
		expect(item(board([], { cars }), "gas")).toMatchObject({ tone: "orange", reason: "BMW is at 18%" });
		expect(item(board([{ key: "gas", level: "good", checkedAt: ago(0.5) }], { cars }), "gas").tone).toBe("green");
	});
	test("the board takes its worst color, and hidden items don't count", () => {
		const b = board([{ key: "cash", level: "out", checkedAt: ago(1), hidden: true }, { key: "water", amount: 3, checkedAt: ago(1) }]);
		expect(b).toMatchObject({ tone: "yellow", attention: 1 });
		expect(b.hidden.map((i) => i.def.key)).toEqual(["cash"]);
	});
});

describe("answers", () => {
	const by = { profileId: 1, via: "tap" };
	test("cash keeps no note, whatever is sent", async () => {
		await readiness.check(1, "cash", { level: "good", note: "$400 in the blue tin" }, by);
		expect(JSON.stringify(conn.query.mock.calls)).not.toMatch(/blue tin/);
	});
	test("bad answers are refused before anything is written", async () => {
		await expect(readiness.check(1, "water", { amount: -1 }, by)).rejects.toThrow(/how many/);
		await expect(readiness.check(1, "water", { amount: 2.5 }, by)).rejects.toThrow(/how many/);
		await expect(readiness.check(1, "flashlights", { amount: 2, working: 3 }, by)).rejects.toThrow(/can't be more/);
		await expect(readiness.check(1, "heat", { level: "great" }, by)).rejects.toThrow(/good, low or out/);
		await expect(readiness.check(1, "heat", { same: true }, by)).rejects.toThrow(/hasn't been checked/);
		await expect(readiness.check(1, "own-12345678", { level: "good" }, by)).rejects.toMatchObject({ status: 404 });
		await expect(readiness.check(null, "cash", { level: "good" }, by)).rejects.toMatchObject({ status: 409 });
		expect(conn.query).not.toHaveBeenCalled();
	});
	test("impossible dates are refused", async () => {
		await expect(readiness.saveMedicine(1, 1, { label: "Inhaler", expiresOn: "2027-02-30" })).rejects.toThrow(/isn't a date/);
		await expect(readiness.saveMedicine(1, 1, { label: "Inhaler" })).rejects.toThrow(/Add the day/);
	});
	test("a car that can't be read leaves the rest of the board standing", async () => {
		smartcar.stored.mockRejectedValueOnce(new Error("down"));
		expect((await readiness.overview({ profileId: 1, familyId: 1 }, { now: NOW })).items).toHaveLength(11);
	});
});

describe("in chat", () => {
	test("only on a turn about it, never for a child, and medicine labels stay out", async () => {
		medicines = [{ uuid: "u", label: "Secret pills", runs_out_on: "2020-01-01", expires_on: null }];
		expect(await readiness.promptBlock(1, "what's for dinner")).toBeNull();
		expect(await readiness.promptBlock(3, "how many batteries do we have")).toBeNull();
		const text = await readiness.promptBlock(1, "are we ready for a storm? how are the batteries");
		expect(text).toMatch(/Medicine \[medicine\]: orange, one needs attention/);
		expect(text).not.toMatch(/Secret pills/);
	});
});

describe("update_readiness (owner-authorized 2026-12-27)", () => {
	test("never stands and is for adults", async () => {
		expect(action).toMatchObject({ standing: false, jsonParams: true, consentType: "action_authority" });
		expect(action.direct || action.deviceInstant).toBeFalsy();
		expect(await action.availableTo(3)).toBe(false);
	});
	test("records one answer about one item, and drops anything else sent", async () => {
		const p = await action.normalize({ readiness_item: "CO alarms", state: "Good", note: "x", hidden: true, target: 1 }, { profileId: 1 });
		expect(p).toEqual({ item: "co", name: "Carbon monoxide alarms", says: "All tested and working", level: "good" });
		expect(action.summarize(p)).toBe("Readiness board: Carbon monoxide alarms, checked today. All tested and working.");
		expect(await action.normalize({ readiness_item: "flashlights", amount: 6, working: "4" }, { profileId: 1 })).toMatchObject({ amount: 6, working: 4, says: "6 flashlights, 4 working" });
	});
	test("refuses medicine, unknown items and vague states", async () => {
		await expect(action.normalize({ readiness_item: "medicine", state: "good" }, { profileId: 1 })).rejects.toThrow(/dates/);
		await expect(action.normalize({ readiness_item: "the moat", state: "good" }, { profileId: 1 })).rejects.toThrow(/Which item/);
		await expect(action.normalize({ readiness_item: "backup heat", state: "fine I think" }, { profileId: 1 })).rejects.toThrow(/good, low or out/);
	});
	test("runs through the same check, marked as chat", async () => {
		expect(await action.execute(1, { item: "co", level: "good" })).toMatchObject({ ref: "readiness:co" });
		expect(conn.query.mock.calls[1][1]).toEqual([1, "co", "good", null, null, 1, "chat", null, null]);
	});
});
