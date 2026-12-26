jest.mock("../helpers/db", () => ({ query: jest.fn() }));
jest.mock("./foodLog", () => ({ adult: jest.fn(async () => true), dayOf: jest.fn(async (_id, raw) => ({ day: raw === "today" || !raw ? "2026-12-26" : raw, today: "2026-12-26" })) }));
const db = require("../helpers/db");
const foodLog = require("./foodLog");
const prevention = require("./prevention");
const catalog = require("./preventionCatalog");
const chat = require("./preventionChat");
const { place, dueAfter, addMonths, ageOn } = prevention._test;

const today = "2026-12-26";
const man41 = { born: "1985-03-10", screenings: "men", today };
const at = (id, who = man41, record = null, seen = null) => place(catalog.get(id), who, record, seen);
const done = (done_on, next_on = null) => ({ status: "done", done_on, next_on });

test("ages turn over on the birthday, and months stay inside the month", () => {
	expect(ageOn("1985-12-27", today)).toBe(40);
	expect(ageOn("1985-12-26", today)).toBe(41);
	expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
	expect(addMonths("2016-12-15", 120)).toBe("2026-12-15");
});

test("what a 41-year-old man sees", () => {
	const group = (g) => catalog.ITEMS.filter((i) => at(i.id)?.group === g).map((i) => i.id);
	expect(group("todo")).toEqual(["flu", "tdap", "hepb", "mmr", "blood_pressure", "cholesterol", "lpa", "diabetes", "hepc", "hiv"]);
	expect(group("ask")).toEqual(["hpv", "covid"]);
	expect(group("later")).toEqual(["shingles", "pneumococcal", "rsv", "colon", "prostate", "lung"]);
	expect(at("colon")).toMatchObject({ from_age: 45, from_year: 2030 });
	expect(at("breast")).toBeNull();
	expect(at("aaa")).toBeNull(); // 24 years off
});

test("nothing recorded isn't overdue; past due is", () => {
	expect(at("tdap")).toMatchObject({ group: "todo", overdue: false, had: false });
	expect(at("tdap", man41, done("2015-06-01"))).toMatchObject({ group: "todo", overdue: true, due_on: "2025-06-01" });
	expect(at("tdap", man41, done("2019-06-01"))).toMatchObject({ group: "done", due_on: "2029-06-01" });
	// Due within weeks shows up in time to book it.
	expect(at("tdap", man41, done("2017-01-20"))).toMatchObject({ group: "todo", overdue: false });
});

test("a flu shot lasts its season", () => {
	const flu = catalog.get("flu");
	expect(dueAfter(flu, "2026-10-02")).toBe("2027-08-01");
	expect(dueAfter(flu, "2026-01-15")).toBe("2026-08-01");
	expect(at("flu", man41, done("2026-10-02")).group).toBe("done");
	expect(at("flu", man41, done("2025-10-02"))).toMatchObject({ group: "todo", overdue: true });
});

test("their own readings and labs count, and the newer of the two wins", () => {
	expect(at("cholesterol", man41, null, "2026-11-05")).toMatchObject({ group: "done", from_records: true, due_on: "2031-11-05" });
	expect(at("blood_pressure", man41, done("2024-01-01"), "2026-11-05")).toMatchObject({ done_on: "2026-11-05", from_records: true, group: "done" });
	expect(at("blood_pressure", man41, done("2026-12-01"), "2026-11-05")).toMatchObject({ done_on: "2026-12-01", from_records: false });
});

test("the test they had sets when it's next, and once is once", () => {
	const colon = catalog.get("colon");
	expect(prevention.valid(colon, { status: "done", done_on: "2026-02-01", choice: "colonoscopy" }, today).next_on).toBe("2036-02-01");
	expect(prevention.valid(colon, { status: "done", done_on: "2026-02-01", choice: "stool" }, today).next_on).toBe("2027-02-01");
	expect(() => prevention.valid(colon, { status: "done", done_on: "2026-02-01" }, today)).toThrow("Which one was it");
	// Had early on a doctor's advice: kept, not hidden until 45.
	expect(at("colon", man41, done("2026-02-01", "2036-02-01"))).toMatchObject({ group: "done", due_on: "2036-02-01" });
	expect(at("hepc", man41, done(null))).toMatchObject({ group: "done", had: true, due_on: null });
	expect(at("hiv", man41, { status: "not_for_me" }).group).toBe("off");
});

test("past the age range it drops off, unless they had it", () => {
	const old = { born: "1946-01-01", screenings: "both", today };
	expect(at("colon", old)).toBeNull();
	expect(at("colon", old, done("2015-01-01", "2025-01-01"))).toMatchObject({ group: "done", due_on: null });
	expect(at("mmr", old)).toBeNull();
	expect(at("rsv", old).group).toBe("todo");
	expect(at("rsv", { ...old, born: "1960-01-01" }).group).toBe("ask");
});

test("dates that can't be are refused before anything is written", async () => {
	const tdap = catalog.get("tdap");
	expect(() => prevention.valid(tdap, { status: "done", done_on: "2027-05-01" }, today)).toThrow("hasn't happened");
	expect(() => prevention.valid(tdap, { status: "done", done_on: "last year" }, today)).toThrow("YYYY-MM-DD");
	expect(() => prevention.valid(tdap, { status: "done" }, today)).toThrow("about when");
	db.query.mockReset();
	await expect(prevention.save(42, "made_up", { status: "done" })).resolves.toBe(false);
	await expect(prevention.saveSetup(42, { screenings: "robots" })).rejects.toThrow("Pick");
	expect(db.query).not.toHaveBeenCalled();
});

test("every read and write is the caller's own; it asks before guessing an age or sex", async () => {
	db.query.mockReset().mockImplementation(async (sql) => (/FROM profile/.test(sql) ? [[{ birthday: null }]] : /prevention_setup/.test(sql) ? [[]] : [[]]));
	expect(await prevention.list(42, { today })).toMatchObject({ needs_setup: true, items: [] });
	await expect(prevention.saveSetup(42, { screenings: "men" })).rejects.toThrow("year you were born");
	db.query.mockReset().mockImplementation(async (sql) => {
		if (/FROM profile /.test(sql)) return [[{ birthday: "1985-03-10" }]];
		if (/prevention_setup/.test(sql)) return [[{ screenings: "men", birth_year: null }]];
		if (/blood_pressure_reading/.test(sql)) return [[{ on_day: "2026-11-05" }]];
		if (/lab_result/.test(sql)) return [[{ what: "cholesterol", on_day: "2026-11-05" }]];
		return [[{ item: "tdap", status: "done", done_on: "2010-01-01", next_on: null }]];
	});
	const { items } = await prevention.list(42, { today });
	expect(items[0]).toMatchObject({ id: "tdap", overdue: true });
	expect(items.find((i) => i.id === "cholesterol").group).toBe("done");
	expect(db.query.mock.calls.every(([, p]) => p[0] === 42)).toBe(true);
	const text = await prevention.buildContext(42, { message: "am I due for any vaccines?", audience: "adult", today });
	expect(text).toMatch(/Tetanus booster.*last had 2010-01-01; next due 2020-01-01/);
	expect(await prevention.buildContext(42, { message: "any vaccines?", audience: "child", today })).toBeNull();
	expect(await prevention.buildContext(42, { message: "what's for dinner", audience: "adult", today })).toBeNull();
});

test("by talking: only a known item, a stated date, and the card says it back", async () => {
	const p = await chat.resolve(42, { prevention_item: "flu", prevention_day: "today" });
	expect(chat.summarize(p)).toBe("Record on your prevention checklist: Flu shot, had on 2026-12-26");
	await expect(chat.resolve(42, { prevention_item: "flu" })).rejects.toMatchObject({ code: "invalid_action_params" });
	await expect(chat.resolve(42, { prevention_item: "botox" })).rejects.toMatchObject({ code: "invalid_action_params" });
	await expect(chat.resolve(42, { prevention_item: "colon", prevention_day: "2025-03-01" })).rejects.toThrow("which test");
	expect(await chat.resolve(42, { prevention_item: "hepb" })).toMatchObject({ status: "done", done_on: null });
	foodLog.adult.mockResolvedValueOnce(false);
	await expect(chat.resolve(7, { prevention_item: "flu", prevention_day: "today" })).rejects.toThrow("adult");
	db.query.mockReset().mockResolvedValue([{ affectedRows: 1 }]);
	await chat.apply(42, p);
	expect(db.query.mock.calls[0][1]).toEqual([42, "flu", "done", "2026-12-26", null, "chat"]);
});
