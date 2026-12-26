jest.mock("../helpers/db", () => ({ query: jest.fn() }));
jest.mock("./llm", () => ({ generateJson: jest.fn() }));
jest.mock("./foodLog", () => ({ adult: jest.fn(async () => true) }));
const db = require("../helpers/db");
const llm = require("./llm");
const foodLog = require("./foodLog");
const { fill, quickly, missing } = require("./nutrientFill");

const food = (id, label, calories, more = {}) => ({ id, label, serving: null, calories, protein_g: null, carbs_g: null, fat_g: null, fiber_g: null, sat_fat_g: null, estimated: null, portions: 1, ...more });
let writes;
/** `lacking`/`known`: logged rows; `starred`: favorites lacking a number. */
function rows({ lacking = [], known = [], starred = [] }) {
	writes = [];
	db.query.mockReset().mockImplementation(async (sql, params) => {
		if (/^UPDATE/.test(sql)) return writes.push({ sql, params }), [{ affectedRows: 1 }];
		if (/label IN/.test(sql)) return [/FROM nutrition_entry/.test(sql) ? known : []];
		return [/FROM nutrition_entry/.test(sql) ? lacking : starred];
	});
}
const answers = (list) => llm.generateJson.mockReset().mockResolvedValue({ data: { foods: list.map(([fiber_g, sat_fat_g], id) => ({ id, fiber_g, sat_fat_g })) } });

test("one estimate a serving serves every time it was logged, and is marked", async () => {
	rows({ lacking: [food(3, "Chili", 600, { portions: 2 }), food(2, "chili", 300)], starred: [food(9, "Chili", 300)] });
	answers([[7.04, 3]]);
	const out = await fill(42);
	expect(llm.generateJson).toHaveBeenCalledTimes(1);
	expect(writes.map((w) => [w.sql.includes("nutrition_favorite"), ...w.params.slice(0, 4)])).toEqual([[false, 14.1, 6, "fiber_g,sat_fat_g", 3], [false, 7, 3, "fiber_g,sat_fat_g", 2], [true, 7, 3, "fiber_g,sat_fat_g", 9]]);
	expect(writes.every((w) => w.params[4] === 42 && /fiber_g IS NULL AND sat_fat_g IS NULL/.test(w.sql))).toBe(true);
	expect(out).toMatchObject({ filled: 3, foods: [{ label: "Chili", rows: 3 }] });
});

test("a label's number is never replaced, only what's missing is", async () => {
	rows({ lacking: [food(1, "Bar", 200, { fiber_g: 9 })] });
	answers([[2, 4]]);
	await fill(42);
	expect(writes[0].params.slice(0, 2)).toEqual([4, "sat_fat_g"]);
	expect(writes[0].sql).not.toContain("fiber_g = ?");
});

test("their own label number is used first and isn't called an estimate", async () => {
	rows({ lacking: [food(1, "Bar", 400, { portions: 2 })], known: [food(5, "Bar", 200, { fiber_g: 1, sat_fat_g: 1, estimated: "fiber_g,sat_fat_g" }), food(4, "Bar", 200, { fiber_g: 9, sat_fat_g: 2 })] });
	await fill(42);
	expect(llm.generateJson.mock.calls.length).toBe(1); // the test before's
	expect(writes[0].params.slice(0, 3)).toEqual([18, 4, null]);
});

test("arithmetic needs no model: black coffee, and no fat means no saturated fat", async () => {
	llm.generateJson.mockReset();
	rows({ lacking: [food(1, "Coffee", 3), food(2, "Jam", 50, { carbs_g: 13, fat_g: 0, fiber_g: 0.5 })] });
	await fill(42);
	expect(llm.generateJson).not.toHaveBeenCalled();
	expect(writes.map((w) => w.params.slice(0, 2))).toEqual([[0, 0], [0, "sat_fat_g"]]);
});

test("an estimate can't be more than the carbs or fat it's part of; nonsense stays unknown", async () => {
	rows({ lacking: [food(1, "Steak", 400, { carbs_g: 1, fat_g: 20 }), food(2, "Mystery", 100)] });
	answers([[6, 90], [-1, "lots"]]);
	await fill(42);
	expect(writes).toHaveLength(1);
	expect(writes[0].params.slice(0, 2)).toEqual([1, 20]);
});

test("a dry run writes nothing, a model outage leaves them unknown, and a child's log is left alone", async () => {
	rows({ lacking: [food(1, "Toast", 90)] });
	answers([[1, 0.3]]);
	expect((await fill(42, { dry: true })).foods[0]).toMatchObject({ fiber_g: 1, sat_fat_g: 0.3 });
	llm.generateJson.mockReset().mockRejectedValue(new Error("down"));
	const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
	await quickly(42);
	expect(writes).toEqual([]);
	foodLog.adult.mockResolvedValueOnce(false);
	db.query.mockClear();
	expect(await fill(7)).toEqual({ foods: [], filled: 0 });
	expect(db.query).not.toHaveBeenCalled();
	warn.mockRestore();
});

test("a slow estimate doesn't hold the log up", async () => {
	rows({ lacking: [food(1, "Toast", 90)] });
	llm.generateJson.mockReset().mockReturnValue(new Promise(() => {}));
	const began = Date.now();
	await quickly(42, 20);
	expect(Date.now() - began).toBeLessThan(1000);
});

test("water isn't a food with something missing", () => {
	expect(missing({ water_oz: 16, calories: null })).toBe(false);
	expect(missing({ calories: 100, fiber_g: 1, sat_fat_g: null })).toBe(true);
	expect(missing({ calories: 100, fiber_g: 0, sat_fat_g: 0 })).toBe(false);
});
