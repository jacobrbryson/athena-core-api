jest.mock("../../helpers/db", () => ({ query: jest.fn() }));

const { createStance } = require("./index");
const rules = require("./rules");

const T0 = new Date("2026-12-26T19:00:00Z");

function memoryStore() {
	const s = { cur: { stance: "home", version: 0, setBy: null, setAt: null, reason: null, plannedEnd: null, plannedEndAskedAt: null, entryCheckPending: false, lastCheckedAt: null }, proof: new Map(), offline: new Map(), history: [], checkin: null, replies: [], declined: new Set() };
	return {
		s,
		current: async () => ({ ...s.cur }),
		change: async ({ fromVersion, from, to, profileId, reason, plannedEnd, entryCheck, now }) => {
			if (s.cur.version !== fromVersion) return false;
			s.cur = { ...s.cur, stance: to, version: fromVersion + 1, setBy: profileId, setAt: now, reason, plannedEnd, plannedEndAskedAt: null, entryCheckPending: entryCheck, lastCheckedAt: null };
			s.history.push({ from, to });
			s.offline.clear();
			s.proof.clear();
			return true;
		},
		history: async () => s.history,
		nameOf: async () => "Ross",
		saveProof: async (id, at) => s.proof.set(id, at),
		proof: async (id) => s.proof.get(id) || null,
		claimEntryCheck: async () => (s.cur.entryCheckPending ? ((s.cur.entryCheckPending = false), true) : false),
		owedEntryCheck: async () => { s.cur.entryCheckPending = true; },
		markAsked: async (_, now) => { s.cur.plannedEndAskedAt = now; },
		markChecked: async (_, now) => { s.cur.lastCheckedAt = now; },
		offlineDevices: async () => new Map(s.offline),
		addOffline: async (k, label, since) => s.offline.set(k, { label, since }),
		removeOffline: async (k) => s.offline.delete(k),
		familyIdOf: async (id) => (id <= 3 ? 9 : null),
		members: async () => [{ profileId: 1, role: "owner", name: "Ross" }, { profileId: 2, role: "parent", name: "Taylor" }, { profileId: 3, role: "child", name: "Thomas" }],
		openCheckin: async ({ uuid, familyId, kind, now }) => (s.checkin ||= { id: 1, uuid, familyId, kind, openedAt: now }),
		liveCheckin: async () => s.checkin,
		closeCheckins: async () => { s.checkin = null; },
		addReply: async (_, profileId, status, at) => s.replies.push({ profileId, status, at }),
		replies: async () => new Map(s.replies.map((r) => [r.profileId, r])),
		declinedAt: async (id, topic, key) => (s.declined.has(`${id}:${key}`) ? T0 : null),
		decline: async (id, topic, key) => s.declined.add(`${id}:${key}`),
	};
}

function build(over = {}) {
	const store = memoryStore();
	const sent = [];
	const clock = { now: T0 };
	const deps = {
		store,
		recipients: () => [1, 2],
		isOwner: async (id) => id === 1,
		bridgeConfigured: () => true,
		bridgeStatus: jest.fn(async () => ({ state: "ready", devices: [{ serial: "CAM1", name: "Backyard", capabilities: ["camera"], lastSeenAt: T0.toISOString() }] })),
		clip: jest.fn(async () => Buffer.from("mp4")),
		saveClip: jest.fn(async () => ({})),
		nestDevices: jest.fn(async () => []),
		garageCheck: jest.fn(async () => ({ state: "safe" })),
		wake: jest.fn(async () => true),
		tell: jest.fn(async (profileId, n) => {
			if (sent.some((x) => x.profileId === profileId && x.dedupeKey === n.dedupeKey)) return { written: false };
			sent.push({ profileId, ...n });
			return { written: true };
		}),
		calendar: async () => ({ events: [] }),
		now: () => clock.now,
		...over,
	};
	const stance = createStance(deps);
	const set = async (to, extra = {}) => stance.change({ profileId: 1, to, ...extra });
	return { stance, store, sent, deps, clock, set };
}
const event = (over = {}) => ({ id: "motion:CAM1:1", kind: "motion", deviceSn: "CAM1", deviceName: "Backyard", at: T0.toISOString(), ...over });
const person = (label, subject_id = null) => ({ kind: "person", label, subject_id, device_name: "Backyard" });
const car = (label, subject_id = null) => ({ kind: "vehicle", label, subject_id, device_name: "Backyard" });

describe("who may change it", () => {
	const may = (o) => rules.mayChange({ authorized: true, owner: false, now: T0, ...o }).ok;
	test("raising and leaving Elevated take any authorized adult; leaving Locked Up the owner", () => {
		expect(may({ from: "home", to: "lock_down" })).toBe(true);
		expect(may({ from: "elevated", to: "home" })).toBe(true);
		expect(may({ from: "locked_up", to: "home" })).toBe(false);
		expect(may({ from: "locked_up", to: "elevated" })).toBe(false);
		expect(may({ from: "locked_up", to: "home", owner: true })).toBe(true);
		expect(may({ from: "home", to: "locked_up", authorized: false })).toBe(false);
	});
	test("leaving LOCK DOWN takes the owner with a sign-in from the last ten minutes", () => {
		const at = (min) => new Date(T0.getTime() - min * 60_000);
		for (const signedInAt of [null, undefined, at(11), new Date(T0.getTime() + 5 * 60_000), "nonsense"]) expect(may({ from: "lock_down", to: "home", owner: true, signedInAt })).toBe(false);
		expect(may({ from: "lock_down", to: "home", owner: true, signedInAt: at(9) })).toBe(true);
		expect(may({ from: "lock_down", to: "locked_up", owner: false, signedInAt: at(1) })).toBe(false);
	});
	test("a stale sign-in is never recorded, and one proof is used once", async () => {
		const { stance, set } = build();
		await set("lock_down");
		await stance.noteSignIn(1, T0.getTime() / 1000 - 3600);
		await stance.noteSignIn(1, undefined);
		await expect(set("home")).rejects.toMatchObject({ code: "fresh_sign_in" });
		await stance.noteSignIn(1, T0.getTime() / 1000 - 60);
		await set("home");
		await set("lock_down");
		await expect(set("home")).rejects.toMatchObject({ code: "fresh_sign_in" });
	});
	test("an approval made against a stance that has since changed is refused", async () => {
		const { store, set } = build();
		await set("elevated");
		await expect(set("locked_up", { from: "home" })).rejects.toMatchObject({ status: 409 });
		expect(store.s.cur.stance).toBe("elevated");
	});
});

describe("camera events", () => {
	const run = async (level, written, over = {}, ev = {}) => {
		const b = build(over);
		if (level !== "home") await b.set(level);
		b.sent.length = 0;
		b.deps.clip.mockClear();
		const out = await b.stance.onCameraEvent({ event: event(ev), written, unread: !!ev.unread });
		return { ...b, out, mine: b.sent.filter((n) => n.profileId === 1) };
	};
	test("Home says nothing new and records nothing", async () => {
		const r = await run("home", [person("stranger")]);
		expect(r.sent).toEqual([]);
		expect(r.deps.clip).not.toHaveBeenCalled();
	});
	test("Elevated tells about unknown people and vehicles, not family or plain motion", async () => {
		expect((await run("elevated", [person("stranger")])).mine[0].text).toMatch(/Someone I don't know at Backyard/);
		expect((await run("elevated", [person("unsure")])).mine[0].text).toMatch(/couldn't make out/);
		expect((await run("elevated", [car("blue sedan")])).mine[0].text).toMatch(/vehicle I don't know \(blue sedan\)/);
		expect((await run("elevated", [person("Taylor", 5), car("Red van", 6)])).mine).toEqual([]);
		expect((await run("elevated", [])).mine).toEqual([]);
		expect((await run("elevated", [person("stranger")])).deps.clip).not.toHaveBeenCalled();
	});
	test("Locked Up tells about every person, vehicle and motion, each to both adults, and clips only unknown people", async () => {
		const known = await run("locked_up", [person("Taylor", 5)]);
		expect(known.sent.map((n) => n.profileId)).toEqual([1, 2]);
		expect(known.deps.clip).not.toHaveBeenCalled();
		expect((await run("locked_up", [])).mine[0].text).toMatch(/^Motion at Backyard/);
		expect((await run("locked_up", [], {}, { unread: true })).mine[0].text).toMatch(/couldn't look at the picture/);
		const stranger = await run("locked_up", [person("stranger")]);
		expect(stranger.out.clip).toBe("kept");
		expect(stranger.deps.saveClip).toHaveBeenCalledWith(expect.objectContaining({ type: "clip", serial: "CAM1" }));
	});
	test("LOCK DOWN clips every person; a failed clip never costs the alert", async () => {
		const r = await run("lock_down", [person("Taylor", 5)], { clip: jest.fn(async () => { throw new Error("busy"); }) });
		expect(r.out.clip).toBe("failed");
		expect(r.mine).toHaveLength(1);
	});
	test("two events are two messages, and one person's failure doesn't stop the other", async () => {
		const b = build({ tell: jest.fn(async (id) => { if (id === 1) throw new Error("db"); return { written: true }; }) });
		await b.set("locked_up");
		b.deps.tell.mockClear();
		await b.stance.onCameraEvent({ event: event(), written: [] });
		await b.stance.onCameraEvent({ event: event({ id: "motion:CAM1:2" }), written: [] });
		const keys = b.deps.tell.mock.calls.filter(([id]) => id === 2).map(([, n]) => n.dedupeKey);
		expect(new Set(keys).size).toBe(2);
	});
});

describe("devices and thermostats", () => {
	const nest = (over = {}) => ({ name: "enterprises/p/devices/a", label: "Upstairs Thermostat", offline: false, offlineSince: null, readings: { mode: "HEAT", heatC: 20, temperatureC: 19 }, ...over });
	test("going offline is told once, coming back is told, and a device that wasn't looked at says nothing", async () => {
		const b = build();
		await b.set("elevated");
		b.sent.length = 0;
		b.deps.bridgeStatus.mockRejectedValue(new Error("down"));
		await b.stance.check();
		await b.stance.check();
		expect(b.sent.filter((n) => n.profileId === 1).map((n) => n.text)).toEqual([expect.stringMatching(/^The camera connection is offline/)]);
		b.deps.bridgeStatus.mockResolvedValue({ state: "ready", devices: [] });
		await b.stance.check();
		expect(b.sent.filter((n) => n.profileId === 1)[1].text).toMatch(/is back/);
	});
	test("Locked Up tells a changed setting but not a changed room temperature", async () => {
		const b = build({ nestDevices: jest.fn(async () => [nest()]) });
		await b.set("locked_up");
		b.sent.length = 0;
		const before = await b.stance.beforeNestEvent();
		b.deps.nestDevices.mockResolvedValue([nest({ readings: { mode: "HEAT", heatC: 20, temperatureC: 18 } })]);
		await b.stance.afterNestEvent(before, { eventId: "1" });
		expect(b.sent).toEqual([]);
		b.deps.nestDevices.mockResolvedValue([nest({ readings: { mode: "HEAT", heatC: 10, temperatureC: 18 } })]);
		await b.stance.afterNestEvent(before, { eventId: "2" });
		expect(b.sent[0].text).toMatch(/Upstairs Thermostat: heat set to 50°F \(was 68°F\)/);
	});
});

describe("the service's pass", () => {
	test("raising owes one garage check; a failed one is said and stays owed", async () => {
		const b = build({ garageCheck: jest.fn().mockRejectedValueOnce(new Error("bridge")).mockResolvedValue({ state: "safe" }) });
		await b.set("locked_up");
		expect(b.deps.wake).toHaveBeenCalled();
		expect(await b.stance.backstopDue()).toBe("stance");
		expect((await b.stance.check()).errors).toEqual(["garage check"]);
		expect(b.sent.some((n) => /couldn't check the garage/.test(n.text))).toBe(true);
		expect((await b.stance.check()).garage).toBe("safe");
		await b.stance.check();
		expect(b.deps.garageCheck).toHaveBeenCalledTimes(2);
		expect(await b.stance.backstopDue()).toBeNull();
	});
	test("a planned end asks once and never lowers the house", async () => {
		const b = build();
		await b.set("locked_up", { plannedEnd: new Date(T0.getTime() + 3600_000).toISOString() });
		b.clock.now = new Date(T0.getTime() + 2 * 3600_000);
		await b.stance.check();
		await b.stance.check();
		expect(b.sent.filter((n) => n.profileId === 1 && /Want to lower it/.test(n.text))).toHaveLength(1);
		expect(b.store.s.cur.stance).toBe("locked_up");
	});
	test("at Home the pass does nothing", async () => {
		const b = build();
		expect(await b.stance.backstopDue()).toBeNull();
		await b.stance.check();
		expect(b.deps.bridgeStatus).not.toHaveBeenCalled();
	});
});

describe("the check-in", () => {
	test("LOCK DOWN asks everyone, a child sees only their own answer, help reaches every other adult, and leaving closes it", async () => {
		const b = build();
		await b.set("lock_down");
		expect(b.sent.filter((n) => n.triggerId === "safety_checkin").map((n) => n.profileId)).toEqual([1, 2, 3]);
		const kid = await b.stance.checkin(3);
		expect(kid.people).toHaveLength(1);
		expect(b.sent.some((n) => n.throughQuiet)).toBe(false);
		b.sent.length = 0;
		await b.stance.respond(3, kid.uuid, "help");
		expect(b.sent.map((n) => n.profileId)).toEqual([1, 2]);
		expect(b.sent[0].text).toMatch(/Thomas tapped I need help/);
		await b.stance.respond(3, kid.uuid, "safe");
		// Only the call for help goes through quiet hours, never the all-clear after it.
		expect(b.sent.map((n) => !!n.throughQuiet)).toEqual([true, true, false, false]);
		expect(b.sent[2].text).toMatch(/I'm safe .* after asking for help/);
		expect((await b.stance.checkin(1)).people.map((p) => p.status)).toEqual([null, null, "safe"]);
		await expect(b.stance.respond(4, kid.uuid, "safe")).rejects.toMatchObject({ status: 409 });
		await b.stance.noteSignIn(1, T0.getTime() / 1000);
		await b.set("home");
		expect(await b.stance.checkin(1)).toBeNull();
	});
});

describe("offers", () => {
	const trip = { id: "t1", title: "Lake house", start: "2026-12-26", end: "2026-12-28", allDay: true };
	test("a trip asks whether everyone is out, changes nothing, and Not now lasts for that trip", async () => {
		const b = build({ calendar: async () => ({ events: [{ title: "Dentist", start: T0, end: T0 }, trip] }) });
		const { offer } = await b.stance.home(1);
		expect(offer.text).toMatch(/"Lake house" until Sunday, Dec 27\. Is everyone out/);
		expect(b.store.s.cur.stance).toBe("home");
		await b.stance.decline(1, offer.key);
		expect((await b.stance.home(1)).offer).toBeNull();
	});
	test("someone outside the security list gets no stance, no offer and no chat block", async () => {
		const b = build({ calendar: async () => ({ events: [trip] }) });
		expect(await b.stance.home(3)).toEqual({ stance: null, offer: null, checkin: null });
		expect(await b.stance.promptBlock(3)).toBeNull();
	});
});
