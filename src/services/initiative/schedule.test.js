jest.mock("../../helpers/db", () => ({ query: jest.fn() }));
jest.mock("../../security/access", () => ({ context: { run: jest.fn((_ctx, fn) => fn()) } }));
jest.mock("../guardianEngine/dispatch", () => ({ wakeAt: jest.fn(), dispatchNow: jest.fn(), verifyCaller: jest.fn() }));
jest.mock("uuid", () => ({ v4: () => "u" }));
jest.mock("../leaveBy", () => ({ starts: jest.fn(), wakes: jest.fn() }));
jest.mock("./index", () => ({ enabledProfiles: jest.fn(), getPref: jest.fn(), releaseHeld: jest.fn(), evaluateProfile: jest.fn(), listMutes: jest.fn() }));

const pool = require("../../helpers/db");
const access = require("../../security/access");
const dispatch = require("../guardianEngine/dispatch");
const leaveBy = require("../leaveBy");
const initiative = require("./index");
const schedule = require("./schedule");
const { passWith } = require("../../controllers/initiativePass");

const NOW = new Date("2026-12-05T15:00:00Z");
const plus = (m) => new Date(NOW.getTime() + m * 60_000);

beforeEach(() => {
	jest.clearAllMocks();
	process.env.GUARDIAN_DISPATCH_AUDIENCE = "https://core.example";
	pool.query.mockResolvedValue([[{ google_id: "g1" }]]);
	initiative.enabledProfiles.mockResolvedValue([1]);
	initiative.getPref.mockResolvedValue({ enabled: true });
	initiative.releaseHeld.mockResolvedValue({ released: 1 });
	initiative.evaluateProfile.mockResolvedValue({ nudges: [{}], held: 0 });
	initiative.listMutes.mockResolvedValue([]);
	leaveBy.starts.mockResolvedValue([plus(40)]);
	leaveBy.wakes.mockResolvedValue([plus(26), plus(50)]);
	dispatch.wakeAt.mockResolvedValue(true);
});

test("runs as each opted-in person, then books one look per minute", async () => {
	const r = await schedule.pass({ now: NOW });
	expect(r).toEqual({ profiles: 1, sent: 1, held: 0, released: 1, errors: 0, booked: 2 });
	expect(access.context.run.mock.calls[0][0]).toEqual({ identity: { google_id: "g1" } });
	expect(dispatch.wakeAt.mock.calls.map((c) => c[0])).toEqual([plus(26), plus(50)]);
	expect(dispatch.wakeAt.mock.calls[0][1]).toMatchObject({ url: "https://core.example/internal/initiative/pass", name: "initiative" });
});

test("nobody opted in: nothing is read or booked", async () => {
	initiative.enabledProfiles.mockResolvedValue([]);
	await schedule.pass({ now: NOW });
	expect(initiative.evaluateProfile).not.toHaveBeenCalled();
	expect(dispatch.wakeAt).not.toHaveBeenCalled();
});

test("a muted trigger gets no looks of its own", async () => {
	initiative.listMutes.mockResolvedValue(["leave_by", "calendar_next_up"]);
	await schedule.pass({ now: NOW });
	expect(leaveBy.wakes).not.toHaveBeenCalled();
	expect(leaveBy.starts).not.toHaveBeenCalled();
	expect(initiative.evaluateProfile).toHaveBeenCalled();
});

test("one person's failure or a missing calendar never stops the rest", async () => {
	jest.spyOn(console, "warn").mockImplementation(() => {});
	jest.spyOn(console, "info").mockImplementation(() => {});
	initiative.enabledProfiles.mockResolvedValue([1, 2]);
	initiative.evaluateProfile.mockRejectedValueOnce(new Error("no access"));
	leaveBy.starts.mockRejectedValueOnce(new Error("not linked"));
	const r = await schedule.pass({ now: NOW });
	expect(r).toMatchObject({ profiles: 2, sent: 1, errors: 1, booked: 2 });
});

test("the look lands inside calendar_next_up's 10 to 25 minute window", () => {
	expect(schedule._test.NEXT_UP_MS).toBeGreaterThan(11 * 60_000);
	expect(schedule._test.NEXT_UP_MS).toBeLessThan(25 * 60_000);
});

test("the endpoint refuses a caller it can't verify", async () => {
	const res = { set: jest.fn(), status: jest.fn(() => res), json: jest.fn() };
	const run = jest.fn();
	await passWith({}, res, { verify: async () => false, run });
	expect(res.status).toHaveBeenCalledWith(401);
	expect(run).not.toHaveBeenCalled();
});

test("leave_by keeps quiet hours: only freeze_risk goes through them", () => {
	const { TRIGGERS } = jest.requireActual("./triggers");
	expect(TRIGGERS.filter((t) => t.piercesQuiet).map((t) => t.id)).toEqual(["freeze_risk"]);
	expect(TRIGGERS.find((t) => t.id === "leave_by").sources).toEqual(["google_calendar"]);
});
