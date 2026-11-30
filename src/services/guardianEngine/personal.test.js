jest.mock("../../helpers/db", () => ({ query: jest.fn() }));
jest.mock("../credentials", () => ({ list: jest.fn() }));
jest.mock("../connectors/work", () => ({ jira: jest.fn() }));
jest.mock("../connectors/googleTasks", () => ({ collectTasks: jest.fn() }));
jest.mock("../connectors/googleCalendar", () => ({ collectEvents: jest.fn() }));
jest.mock("../billRecords", () => ({ listTaxes: jest.fn() }));
jest.mock("../familyPeople", () => ({ overview: jest.fn() }));
jest.mock("../healthPlan", () => ({ targets: jest.fn(), nutrition: jest.fn() }));

const pool = require("../../helpers/db");
const credentials = require("../credentials");
const personal = require("./personal");

const TZ = "America/New_York";
const NOW = new Date("2026-12-01T02:00:00Z"); // 9 PM on Nov 30, a Monday

beforeEach(() => {
	jest.resetAllMocks();
	credentials.list.mockResolvedValue([{ provider: "google_tasks", status: "active" }, { provider: "google_calendar", status: "active" }]);
	require("../connectors/work").jira.mockResolvedValue({ issues: [{ key: "A-1", title: "Ship", due: "2026-12-01", statusCategory: "new" }] });
	require("../connectors/googleTasks").collectTasks.mockResolvedValue({ tasks: [{ title: "Call bank", due: "2026-11-30" }, { title: "Undated" }, { title: "Trash day", due: "2026-12-01" }] });
	require("../billRecords").listTaxes.mockResolvedValue([{ kind: "property", installments: [{ dueOn: "2026-12-03", paidOn: null }, { dueOn: "2026-12-02", paidOn: "2026-11-01" }] }]);
	require("../familyPeople").overview.mockResolvedValue({ children: [{ name: "Ada", birthday: "2016-12-02" }], links: [] });
	pool.query.mockImplementation(async (sql, params) =>
		/property_vehicle/.test(sql) ? [[{ name: "Truck", registration_due: null, inspection_due: "2026-12-01", insurance_due: "2027-01-01", service_due: null }]] : [[{ title: "Order tile", day: "2026-11-30" }].filter((r) => r.day >= params[1] && r.day <= params[2])]
	);
});

test("today includes Google Tasks; to-dos get no early notice but deadlines do", async () => {
	const { due, soon } = await personal._test.dueOf(1, NOW, TZ);
	expect(due).toEqual(["Call bank", "Order tile"]);
	expect(soon).toEqual(["Truck inspection Tue", "Ada's birthday Wed", "property tax payment Thu"]);
});

test("an unlinked Google Tasks is never read, and a failing source costs only itself", async () => {
	credentials.list.mockResolvedValue([]);
	require("../connectors/work").jira.mockRejectedValue(new Error("down"));
	const { due } = await personal._test.dueOf(1, NOW, TZ);
	expect(due).toEqual(["Order tile"]);
	expect(require("../connectors/googleTasks").collectTasks).not.toHaveBeenCalled();
});

test("tomorrow: first timed event on the household's tomorrow, the count after it, and what's due", async () => {
	require("../connectors/googleCalendar").collectEvents.mockResolvedValue({
		events: [
			{ title: "Tonight", start: "2026-12-01T03:00:00Z" },
			{ title: "Lunch", start: "2026-12-01T17:00:00Z" },
			{ title: "Standup", start: "2026-12-01T13:30:00Z" },
			{ title: "Holiday", start: "2026-12-01", allDay: true },
		],
	});
	const t = await personal._test.tomorrowOf(1, NOW, TZ);
	expect(t.first).toEqual({ at: new Date("2026-12-01T13:30:00Z"), title: "Standup" });
	expect(t.more).toBe(1);
	expect(t.due).toEqual(["A-1 Ship", "Trash day", "Truck inspection"]);
});

test("a long list says how many it left out", () => {
	expect(personal._test.capped(["a", "b", "c"], 2)).toEqual(["a", "b", "1 more"]);
});

test("evening keeps the food line when tomorrow can't be read, and the reverse", async () => {
	require("../connectors/googleCalendar").collectEvents.mockRejectedValue(new Error("down"));
	require("../healthPlan").targets.mockResolvedValue({ calories: 2000 });
	require("../healthPlan").nutrition.mockResolvedValue({ totals: { calories: 1900 }, entries: [{}] });
	const out = await personal.evening(1, { now: NOW, timeZone: TZ });
	expect(out.food).toEqual({ targets: { calories: 2000 }, totals: { calories: 1900 }, logged: true });
	expect(out.tomorrow.first).toBeNull();
	require("../healthPlan").targets.mockRejectedValue(new Error("down"));
	expect((await personal.evening(1, { now: NOW, timeZone: TZ })).food).toBeNull();
});
