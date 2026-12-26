/** "Measure for a week": which session a reading counts for, when the week ends, and one push per session. */
jest.mock("../helpers/db", () => ({ query: jest.fn() }));
jest.mock("./reminderWakeups", () => ({ wakeAt: jest.fn(async () => true) }));
jest.mock("./push", () => ({ deliverNudge: jest.fn(async () => ({ sent: 1 })) }));

const pool = require("../helpers/db");
const wakeups = require("./reminderWakeups");
const push = require("./push");
const bloodPressure = require("./bloodPressure");
const week = require("./pressureWeek");

const row = (over = {}) => ({ id: 4, uuid: "w1", profile_id: 1, starts_on: "2026-12-26", morning_time: "07:30", evening_time: "20:30", time_zone: "America/New_York", push_attempts: 0, ...over });
const sitting = (taken_on, taken_time, systolic = 120, diastolic = 76) => ({ taken_on, taken_time, systolic, diastolic, readings: [{ systolic, diastolic, pulse: 60 }] });
/** New York local time in December. */
const at = (day, hhmm) => new Date(`${day}T${hhmm}:00-05:00`);

beforeEach(() => {
	pool.query.mockReset();
	wakeups.wakeAt.mockClear();
	push.deliverNudge.mockReset().mockResolvedValue({ sent: 1 });
	jest.restoreAllMocks();
});

describe("the week", () => {
	it("ticks the session a reading was taken in, and carries on past a missed one", () => {
		const v = week.view(row(), [sitting("2026-12-26", "21:05"), sitting("2026-12-27", "09:40")], at("2026-12-27", "12:00"));
		expect(v.slots).toHaveLength(14);
		expect(v.slots.slice(0, 5).map((s) => s.status)).toEqual(["missed", "done", "done", "upcoming", "upcoming"]);
		expect(v).toMatchObject({ starts_on: "2026-12-26", ends_on: "2027-01-01", day: 2, done: 2, finished: false, report: null });
		expect(v.next).toMatchObject({ date: "2026-12-27", part: "evening" });
	});

	it("doesn't guess a session for a reading with no time", () => {
		expect(week.view(row(), [sitting("2026-12-26", null)], at("2026-12-26", "08:00")).done).toBe(0);
	});

	it("ends after the last evening is measured, comparing mornings with evenings", () => {
		const days = ["2026-12-26", "2026-12-27", "2026-12-28", "2027-01-01"];
		const all = days.flatMap((d) => [sitting(d, "07:35", 126, 80), sitting(d, "20:40", 116, 72)]);
		const v = week.view(row(), all, at("2027-01-01", "20:45"));
		expect(v.finished).toBe(true);
		expect(v.report.morning).toMatchObject({ systolic: 126, diastolic: 80, sittings: 4 });
		expect(v.report.evening).toMatchObject({ systolic: 116, diastolic: 72 });
		expect(v.report.week).toMatchObject({ systolic: 121, diastolic: 76, category: "elevated" });
	});

	it("ends on time with too few days, and gives no category for them", () => {
		const v = week.view(row(), [sitting("2026-12-26", "07:35")], at("2027-01-02", "06:00"));
		expect(v.finished).toBe(true);
		expect(v.report.week.category).toBeNull();
	});

	it("refuses times that aren't a morning and an evening", () => {
		expect(() => week.times({ morning: "07:30", evening: "9pm" })).toThrow(/Pick a morning/);
		expect(() => week.times({ morning: "09:00", evening: "11:00" })).toThrow(/at least 4 hours/);
	});
});

describe("starting", () => {
	const started = async (now) => {
		pool.query.mockResolvedValue([[]]);
		await week.start(1, { morning: "07:30", evening: "20:30", time_zone: "America/New_York" }, { now });
		return pool.query.mock.calls.find(([sql]) => sql.includes("INSERT INTO blood_pressure_week"))[1];
	};
	it("starts today while there's a morning left, else tomorrow", async () => {
		const today = await started(at("2026-12-26", "08:10"));
		expect(today[3]).toBe("2026-12-26");
		expect(today[7]).toEqual(at("2026-12-26", "20:30"));
		pool.query.mockReset();
		const tomorrow = await started(at("2026-12-26", "18:00"));
		expect(tomorrow[3]).toBe("2026-12-27");
		expect(wakeups.wakeAt).toHaveBeenLastCalledWith(at("2026-12-27", "07:30"));
	});
});

describe("the reminder", () => {
	const fire = async (r, sittings, now) => {
		jest.spyOn(bloodPressure, "list").mockResolvedValue({ sittings });
		pool.query.mockImplementation(async (sql) => {
			if (sql.includes("SELECT * FROM blood_pressure_week")) return [[r]];
			if (sql.includes("SELECT uuid FROM athena_nudge")) return [[{ uuid: "n1" }]];
			return [{ affectedRows: 1 }];
		});
		return week.fireDue({ now });
	};
	const moved = () => pool.query.mock.calls.find(([sql]) => sql.includes("SET next_due_at"))?.[1][0];

	it("pushes once, opens the guide, says no numbers, and books the next", async () => {
		const due = at("2026-12-26", "07:30");
		expect(await fire(row({ next_due_at: due }), [], new Date(+due + 5000))).toEqual({ fired: 1, retried: 0 });
		const [profile, sent] = push.deliverNudge.mock.calls[0];
		expect(profile).toBe(1);
		expect(sent).toMatchObject({ uuid: "n1", url: "/health/blood-pressure?measure=1" });
		expect(sent.text).toMatch(/morning/);
		expect(moved()).toEqual(at("2026-12-26", "20:30"));
		expect(wakeups.wakeAt).toHaveBeenCalledWith(at("2026-12-26", "20:30"));
	});

	it("stays quiet when they've already measured", async () => {
		const due = at("2026-12-26", "07:30");
		await fire(row({ next_due_at: due }), [sitting("2026-12-26", "07:10")], due);
		expect(push.deliverNudge).not.toHaveBeenCalled();
		expect(moved()).toEqual(at("2026-12-26", "20:30"));
	});

	it("stops after the seventh evening", async () => {
		const due = at("2027-01-01", "20:30");
		await fire(row({ next_due_at: due }), [], due);
		expect(push.deliverNudge).toHaveBeenCalledTimes(1);
		expect(moved()).toBeNull();
		expect(wakeups.wakeAt).not.toHaveBeenCalled();
	});

	it("tries again when no device took it", async () => {
		push.deliverNudge.mockResolvedValue({ sent: 0 });
		const due = at("2026-12-26", "07:30");
		expect(await fire(row({ next_due_at: due }), [], due)).toEqual({ fired: 0, retried: 1 });
		expect(moved()).toBeUndefined();
	});

	it("leaves the other reminders alone when the table isn't there yet", async () => {
		pool.query.mockRejectedValue(Object.assign(new Error("no table"), { code: "ER_NO_SUCH_TABLE" }));
		expect(await week.fireDue()).toEqual({ fired: 0, retried: 0 });
	});
});
