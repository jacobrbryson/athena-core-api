jest.mock("../../helpers/db", () => ({ query: jest.fn() }));

const pool = require("../../helpers/db");
const { createHeadsUp } = require("./index");
const rules = require("./rules");
const signals = require("./signals");

const T0 = new Date("2026-12-26T19:00:00Z"); // 2 PM in New York
const hours = (n) => new Date(T0.getTime() + n * 3600_000).toISOString();
const sig = (group, over = {}) => ({ group, id: `${group}:1`, text: `${group} thing`, outside: !["supplies"].includes(group), severe: false, startsAt: null, at: T0.toISOString(), ...over });
const ice = sig("weather", { text: "Ice Storm Warning from 9 PM", startsAt: hours(7) });
const gas = sig("supplies", { id: "fuel:1", text: "BMW is at 18% gas" });

describe("when it speaks", () => {
	test.each([
		["one kind", [ice], null],
		["one cause twice", [ice, sig("weather", { id: "b" })], null],
		["nothing outside", [gas, sig("home", { outside: false })], null],
		["two kinds", [ice, gas], "yellow"],
		["three kinds", [ice, gas, sig("nearby")], "orange"],
		["two with a severe event under way", [sig("weather", { severe: true }), gas], "orange"],
		["the storm is three days off", [{ ...ice, startsAt: hours(72) }, gas], null],
	])("%s", (_, list, level) => expect(rules.judge(list, T0).level).toBe(level));

	test("official headlines count only from official pages and only for real notices", () => {
		expect(rules.isOfficial({ host: "www.wake.gov" })).toBe(true);
		expect(rules.isOfficial({ host: "news.example.com", label: "Daily Tech" })).toBe(false);
		for (const t of ["County roads closed after 8 PM", "Curfew in effect tonight", "Wake County schools will close Friday", "Warming shelter opens at 6"]) expect(rules.NOTICE.test(t)).toBe(true);
		for (const t of ["Library hosts a book fair", "Board approves the budget"]) expect(rules.NOTICE.test(t)).toBe(false);
	});
});

function build(list, over = {}) {
	const state = { list, unchecked: [], failedGroups: [], on: true, rows: [], declined: null, now: T0 };
	const sent = [];
	const store = {
		enabled: async () => state.on,
		enabledProfiles: async () => [1],
		setEnabled: async (_, on) => { state.on = on; },
		open: async () => state.rows.find((r) => r.open) || null,
		insert: async (r) => { if (state.rows.some((x) => x.open)) return false; state.rows.push({ id: state.rows.length + 1, open: true, revision: 1, mutedAt: null, gotItAt: null, openedAt: r.now, updatedAt: r.now, ...r }); return true; },
		remove: async (uuid) => { state.rows = state.rows.filter((r) => r.uuid !== uuid); },
		update: async (id, f) => Object.assign(state.rows.find((r) => r.id === id), f),
		close: async (id) => { state.rows.find((r) => r.id === id).open = false; },
		react: async (_, uuid, reaction) => { const r = state.rows.find((x) => x.uuid === uuid); if (!r) return false; if (reaction === "mute") r.mutedAt = T0; return true; },
	};
	const tell = jest.fn(async (id, n) => { sent.push(n); return { written: true }; });
	const h = createHeadsUp({
		store, tell, read: async () => ({ signals: state.list, unchecked: state.unchecked, failedGroups: state.failedGroups }), place: async () => ({ name: "Home" }), household: () => true,
		audience: async () => "adult", notifications: async () => true, offers: { declinedAt: async () => state.declined, decline: async () => { state.declined = state.now; } }, now: () => state.now, ...over,
	});
	return { h, state, sent, tell };
}

describe("one situation, one thread", () => {
	test("opens once with why, by when and what couldn't be checked", async () => {
		const b = build([ice, gas]);
		b.state.unchecked = ["911 calls"];
		await b.h.evaluate(1);
		await b.h.evaluate(1);
		expect(b.sent).toHaveLength(1);
		expect(b.sent[0].text).toBe("Heads-up: separate warnings are adding up. Why: Ice Storm Warning from 9 PM. BMW is at 18% gas. Worth doing before 9:00 PM: fill up the car; check the pantry and grocery list. Couldn't check: 911 calls.");
	});
	test("updates for a new kind and an earlier start, not for the same thing again", async () => {
		const b = build([ice, gas]);
		await b.h.evaluate(1);
		b.state.list = [ice, gas, sig("nearby", { text: "Structure fire 1 mile from home" })];
		await b.h.evaluate(1);
		expect(b.sent[1].text).toMatch(/New: Structure fire 1 mile from home\. This is now urgent\./);
		b.state.list = [{ ...ice, startsAt: hours(4) }, gas];
		await b.h.evaluate(1);
		expect(b.sent[2].text).toMatch(/expected sooner, from 6:00 PM/);
		b.state.list = [{ ...ice, startsAt: hours(4) }, gas, sig("nearby")];
		await b.h.evaluate(1);
		expect(b.sent).toHaveLength(3);
		expect(new Set(b.sent.map((n) => n.dedupeKey)).size).toBe(3);
	});
	test("closes with one all-clear naming what's left, but never because a source went quiet", async () => {
		const b = build([ice, gas]);
		await b.h.evaluate(1);
		b.state.list = [gas];
		b.state.failedGroups = ["weather"];
		expect((await b.h.evaluate(1)).state).toBe("unsure");
		b.state.failedGroups = [];
		expect((await b.h.evaluate(1)).state).toBe("closed");
		expect(b.sent[1].text).toMatch(/Still open: BMW is at 18% gas/);
		expect((await b.h.evaluate(1)).state).toBe("quiet");
	});
	test("muting covers this situation only", async () => {
		const b = build([ice, gas]);
		await b.h.evaluate(1);
		await b.h.react(1, b.state.rows[0].uuid, "mute");
		b.state.list = [ice, gas, sig("nearby")];
		await b.h.evaluate(1);
		b.state.list = [];
		await b.h.evaluate(1);
		expect(b.sent).toHaveLength(1);
		b.state.list = [ice, gas];
		await b.h.evaluate(1);
		expect(b.sent).toHaveLength(2);
	});
	test("a message that couldn't be written is tried again, and a child never gets one", async () => {
		const b = build([ice, gas]);
		b.tell.mockRejectedValueOnce(new Error("db"));
		expect((await b.h.runAll())[0].state).toBe("failed");
		expect((await b.h.runAll())[0].state).toBe("opened");
		const kid = build([ice, gas], { audience: async () => "child" });
		await kid.h.evaluate(1);
		expect(kid.sent).toEqual([]);
	});
});

describe("offering it", () => {
	test("off: offered in the app, never sent; Not now lasts 30 days", async () => {
		const b = build([ice, gas]);
		b.state.on = false;
		expect((await b.h.overview(1)).offer.text).toMatch(/Want me to send these/);
		await b.h.decline(1);
		expect((await b.h.overview(1)).offer).toBeNull();
		b.state.now = new Date(T0.getTime() + 31 * 86_400_000);
		b.state.list = [{ ...ice, startsAt: null }, gas];
		expect((await b.h.overview(1)).offer).not.toBeNull();
		expect(b.sent).toEqual([]);
	});
});

describe("reading the sources", () => {
	const ctx = { now: T0, clock: () => "9 PM", place: { name: "Home", kind: "home" }, household: true };
	test("a failed source is named, not taken as quiet", async () => {
		const bad = { group: "weather", name: "weather warnings", read: async () => { throw new Error("down"); } };
		expect(await signals.readAll(1, ctx, [bad])).toEqual({ signals: [], unchecked: ["weather warnings"], failedGroups: ["weather", "official"] });
	});
	test("a civil warning on the weather feed is an official notice; a severe warning under way is severe", async () => {
		const alerts = async () => [{ id: "1", event: "Evacuation Immediate", severity: "Extreme", onset: hours(-1) }, { id: "2", event: "Ice Storm Warning", severity: "Severe", onset: hours(7) }, { id: "3", event: "High Wind Warning", severity: "Severe", onset: hours(-1) }];
		const { signals: out } = await signals.weather(1, { ...ctx, alerts });
		expect(out.map((s) => [s.group, s.severe])).toEqual([["official", true], ["weather", false], ["weather", true]]);
	});
	test("old gas readings are listed as unchecked, low fresh ones count", async () => {
		const cars = async () => [{ id: "a", vehicleName: "BMW", fuel: { percent: 18 }, syncedAt: hours(-2) }, { id: "b", vehicleName: "Van", fuel: { percent: 5 }, syncedAt: hours(-80) }];
		const out = await signals.supplies(1, { ...ctx, cars });
		expect(out.signals.map((s) => s.text)).toEqual(["BMW is at 18% gas"]);
		expect(out.unchecked).toBe("Van's gas");
	});
	test("911 calls count when serious, recent and near home", async () => {
		const call = (over) => ({ id: "1", what: "Structure Fire", serious: true, receivedAt: hours(-1), miles: 0.8, place: "Home", ...over });
		const situation = async () => ({ incidents: [call(), call({ id: "2", serious: false }), call({ id: "3", receivedAt: hours(-9) }), call({ id: "4", place: "Work" })] });
		expect((await signals.nearby(1, { ...ctx, situation })).signals.map((s) => s.id)).toEqual(["911:1"]);
	});
	test("official pages: only real notices, and a page that can't be read is named", async () => {
		pool.query.mockReset()
			.mockResolvedValueOnce([[{ id: 5, host: "wake.gov", label: "Wake County", last_checked_at: hours(-1), consecutive_failures: 2 }, { id: 6, host: "blog.com", label: "Blog" }]])
			.mockResolvedValueOnce([[{ id: 1, source_id: 5, title: "Roads closed after 8 PM", first_seen_at: hours(-1), url: "https://wake.gov/a" }, { id: 2, source_id: 5, title: "Book fair", first_seen_at: hours(-1) }, { id: 3, source_id: 5, title: "Roads closed", first_seen_at: hours(-1), published_at: hours(-900) }]]);
		const out = await signals.official(1, ctx);
		expect(out.signals.map((s) => s.id)).toEqual(["news:1"]);
		expect(out.unchecked).toBe("Wake County");
	});
});
