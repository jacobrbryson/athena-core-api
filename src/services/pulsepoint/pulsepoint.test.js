const geo = require("./geo");
const calltypes = require("./calltypes");

describe("geo.milesBetween", () => {
	test("a known distance, to within a rounding error", () => {
		// Statue of Liberty -> Empire State Building. ~5.12 miles: 4.09 north,
		// 3.08 east, and sqrt(4.09^2 + 3.08^2) = 5.12.
		const liberty = { latitude: 40.6892, longitude: -74.0445 };
		const empire = { latitude: 40.7484, longitude: -73.9857 };
		expect(geo.milesBetween(liberty, empire)).toBeCloseTo(5.12, 1);
	});

	test("zero for the same point", () => {
		const p = { latitude: 41.5, longitude: -81.6 };
		expect(geo.milesBetween(p, p)).toBe(0);
	});

	test("null, never NaN, when a coordinate is missing", () => {
		const p = { latitude: 41.5, longitude: -81.6 };
		expect(geo.milesBetween(p, null)).toBeNull();
		expect(
			geo.milesBetween(p, { latitude: "41.5", longitude: -81.6 }),
		).toBeNull();
		expect(geo.milesBetween(p, { latitude: 0, longitude: 0 })).toBeNull();
	});
});

describe("geo.placesNear", () => {
	const home = { name: "Home", latitude: 41.5, longitude: -81.6 };
	// ~1.4 miles north of home.
	const incidentClose = { latitude: 41.52, longitude: -81.6 };
	// ~6.9 miles north of home.
	const incidentFar = { latitude: 41.6, longitude: -81.6 };

	test("matches inside the default three miles", () => {
		const matches = geo.placesNear(incidentClose, [home]);
		expect(matches).toHaveLength(1);
		expect(matches[0].place.name).toBe("Home");
		expect(matches[0].miles).toBeLessThan(3);
	});

	test("no match outside the radius", () => {
		expect(geo.placesNear(incidentFar, [home])).toHaveLength(0);
	});

	test("a per-place radius overrides the default", () => {
		const wide = { ...home, radiusMiles: 10 };
		expect(geo.placesNear(incidentFar, [wide])).toHaveLength(1);
	});

	test("several places come back nearest first", () => {
		const mother = { name: "Mom", latitude: 41.51, longitude: -81.6 };
		const matches = geo.placesNear(incidentClose, [home, mother]);
		expect(matches.map((m) => m.place.name)).toEqual(["Mom", "Home"]);
	});

	test("one unusable place does not break the rest", () => {
		const broken = { name: "Typo", latitude: null, longitude: -81.6 };
		const matches = geo.placesNear(incidentClose, [broken, home]);
		expect(matches.map((m) => m.place.name)).toEqual(["Home"]);
	});

	test("an incident with no coordinates matches nothing", () => {
		expect(geo.placesNear({ latitude: null, longitude: null }, [home])).toEqual(
			[],
		);
	});
});

describe("calltypes", () => {
	test("names a code a person would otherwise have to look up", () => {
		expect(calltypes.describe("SF")).toBe("Structure Fire");
		expect(calltypes.describe("ME")).toBe("Medical Emergency");
	});

	test("falls back to the raw code rather than saying nothing", () => {
		expect(calltypes.describe("ZZZ9")).toBe("ZZZ9");
		expect(calltypes.describe(null)).toBe("Unknown incident");
	});

	test("follows PulsePoint's own alertable judgement", () => {
		expect(calltypes.isAlertable("WSF")).toBe(true); // confirmed structure fire
		expect(calltypes.isAlertable("ME")).toBe(false); // routine medical call
	});

	test("an unknown code is never alertable", () => {
		expect(calltypes.isAlertable("ZZZ9")).toBe(false);
	});

	test("the table survived extraction intact", () => {
		expect(calltypes.TABLE.length).toBeGreaterThan(100);
		for (const entry of calltypes.TABLE) {
			expect(typeof entry.id).toBe("string");
			expect(entry.description).toBeTruthy();
			expect(entry.category).toBeTruthy();
			expect(typeof entry.alertable).toBe("boolean");
		}
	});
});

describe("watch", () => {
	jest.mock("../../helpers/db", () => ({ query: jest.fn() }));
	const watch = require("./watch");
	const home = { name: "Home", latitude: 35.6741, longitude: -80.9073, radiusMiles: 3 };
	const at = (id, code, lat, lon, extra = {}) => ({
		id, code, status: "active", what: calltypes.describe(code),
		category: calltypes.lookup(code)?.category || null, alertable: calltypes.isAlertable(code),
		latitude: lat, longitude: lon, locatable: lat !== null, address: "SHADY COVE RD & PERTH RD, TROUTMAN, NC",
		units: 3, receivedAt: new Date(), ...extra,
	});

	test("tree down near home is told, even though PulsePoint says not alertable", async () => {
		const hits = await watch.nearbyFor(1, { list: [at("t1", "TD", 35.69, -80.9073)], places: [home] });
		expect(hits).toHaveLength(1);
		expect(hits[0].incident.alertable).toBe(false);
	});

	test("medical calls near home are told; far calls are not", async () => {
		const list = [at("m1", "ME", 35.6745, -80.9073), at("f1", "SF", 35.9, -80.9073)];
		const hits = await watch.nearbyFor(1, { list, places: [home] });
		expect(hits.map((h) => h.incident.id)).toEqual(["m1"]);
	});

	test("recent (closed) calls are not", async () => {
		const list = [at("c1", "TD", 35.675, -80.9073, { status: "recent" })];
		expect(await watch.nearbyFor(1, { list, places: [home] })).toHaveLength(0);
	});

	test("wording names what, where and how far", async () => {
		const hits = await watch.nearbyFor(1, { list: [at("t1", "TD", 35.69, -80.9073)], places: [home] });
		expect(watch.wording(hits)).toBe("Tree Down 1.1 miles from home: Shady Cove Rd & Perth Rd (3 units).");
	});

	test("several calls become one message, nearest first", async () => {
		const list = [at("a", "TD", 35.69, -80.9073), at("b", "HC", 35.68, -80.9073)];
		const text = watch.wording(await watch.nearbyFor(1, { list, places: [home] }));
		expect(text.split("\n")[0]).toBe("2 new emergency calls near home:");
		expect(text.split("\n")[1]).toMatch(/^• Hazardous Condition/);
	});
});

describe("situation assessment", () => {
	const watch = require("./watch");
	const home = { name: "Home", latitude: 35.6741, longitude: -80.9073, radiusMiles: 3 };
	const call = (id, code, lat) => ({
		id, code, status: "active", what: calltypes.describe(code),
		category: calltypes.lookup(code)?.category || null, alertable: calltypes.isAlertable(code),
		latitude: lat, longitude: -80.9073, locatable: true, address: "PERTH RD, TROUTMAN, NC",
		units: 2, receivedAt: new Date(),
	});
	const hitsFor = (list) => watch.nearbyFor(1, { list, places: [home] });

	test("two trees down is urgent even though neither is 'alertable' — the owner's rule", async () => {
		const hits = await hitsFor([call("a", "TD", 35.69), call("b", "TD", 35.68)]);
		expect(watch.floorLevel(hits)).toBe("urgent");
	});

	test("one serious call alone is urgent; one routine call is watch", async () => {
		expect(watch.floorLevel(await hitsFor([call("f", "SF", 35.69)]))).toBe("urgent");
		expect(watch.floorLevel(await hitsFor([call("t", "TD", 35.69)]))).toBe("watch");
		expect(watch.floorLevel([])).toBe("none");
	});

	test("the model writes the words but cannot talk the level down", async () => {
		const hits = await hitsFor([call("a", "TD", 35.69), call("b", "HC", 35.68)]);
		const generate = async () => ({ data: { level: "watch", headline: "Storm damage near home.", body: "Two calls on Perth Rd." }, model: "test" });
		const s = await watch.assess(hits, { generate });
		expect(s.level).toBe("urgent");
		expect(s.headline).toBe("Storm damage near home");
		expect(s.body).toBe("Two calls on Perth Rd.");
		expect(s.assessedBy).toBe("test");
	});

	test("the model may raise the level", async () => {
		const hits = await hitsFor([call("t", "TD", 35.69)]);
		const generate = async () => ({ data: { level: "urgent", headline: "Tree down", body: "On Perth Rd." } });
		expect((await watch.assess(hits, { generate })).level).toBe("urgent");
	});

	test("a failing model still produces the alert, from the rules", async () => {
		const hits = await hitsFor([call("a", "TD", 35.69), call("b", "TD", 35.68)]);
		const s = await watch.assess(hits, { generate: async () => { throw new Error("down"); } });
		expect(s.level).toBe("urgent");
		expect(s.assessedBy).toBe("rules");
		expect(s.headline).toBe("2 emergencies near home");
		expect(s.body).toMatch(/Tree Down/);
	});

	test("a model answer with no words falls back rather than sending an empty alert", async () => {
		const hits = await hitsFor([call("f", "SF", 35.69)]);
		const s = await watch.assess(hits, { generate: async () => ({ data: { level: "urgent", headline: "", body: "" } }) });
		expect(s.assessedBy).toBe("rules");
		expect(s.headline).toBe("Structure Fire near home");
	});
});

describe("dashboard alert merge", () => {
	jest.mock("../llm", () => ({}));
	jest.mock("../dashboard", () => ({}));
	jest.mock("../actions", () => ({}));
	jest.mock("../readCache", () => ({}));
	const { mergeAlert } = require("../dashboardPriority");
	const urgent = { level: "urgent", headline: "Fires near home", body: "Two calls." };

	test("an urgent situation shows even when the model raised nothing", () => {
		expect(mergeAlert(null, urgent)).toMatchObject({ level: "urgent", source: "emergencies" });
	});
	test("the model cannot downgrade it", () => {
		expect(mergeAlert({ level: "watch", headline: "x", body: "y" }, urgent).level).toBe("urgent");
	});
	test("a model flight claim is discarded without a flight status source", () => {
		expect(mergeAlert({ level: "urgent", headline: "Flight in 40 min", body: "Leave now." }, { level: "none" })).toBeNull();
	});
	test("a model alert is a heads-up; only the incident feed can be urgent", () => {
		expect(mergeAlert({ level: "urgent", headline: "Low recovery", body: "Take it easy." }, { level: "none" })).toMatchObject({ source: "athena", level: "watch" });
	});
	test("most days: nothing", () => {
		expect(mergeAlert(null, { level: "none" })).toBeNull();
	});
});

describe("answer check", () => {
	const { checkAnswer } = require("./watch");
	const ok = { level: "urgent", headline: "Fire near home", body: "A structure fire on Brer Fox Trail and a hazard on Neill Farm Road." };
	test("accepts an answer that names every call", () => {
		expect(checkAnswer(ok, ["brer", "neill"])).toBe(true);
	});
	test("rejects one that drops a call, so the router tries a stronger model", () => {
		expect(checkAnswer({ ...ok, body: "Fire on Brer Fox Trail." }, ["brer", "neill"])).toMatch(/missing: neill/);
	});
	test("with more than three calls it only needs the shape", () => {
		expect(checkAnswer({ ...ok, body: "Five calls nearby." }, ["a1", "b1", "c1", "d1"])).toBe(true);
	});
});

describe("cadence", () => {
	const { isDue, rhythmFor } = require("./watch");
	// The database measures both of these, so the tests speak in seconds-ago
	// and seconds-from-now rather than in timestamps — see hotUntil().
	const health = (over = {}) => ({ hotInSeconds: null, sinceAttemptSeconds: null, ...over });

	test("quiet: every 15 minutes", () => {
		expect(rhythmFor(health()).everyMs).toBe(15 * 60000);
		expect(isDue(health({ sinceAttemptSeconds: 10 * 60 })).due).toBe(false);
		expect(isDue(health({ sinceAttemptSeconds: 15 * 60 })).due).toBe(true);
	});

	test("something nearby: every 5 minutes until the hour runs out", () => {
		const hot = health({ hotInSeconds: 30 * 60, sinceAttemptSeconds: 5 * 60 });
		expect(rhythmFor(hot).everyMs).toBe(5 * 60000);
		expect(isDue(hot).due).toBe(true);
		const cooled = health({ hotInSeconds: -60, sinceAttemptSeconds: 5 * 60 });
		expect(isDue(cooled).due).toBe(false);
	});

	test("a scheduler tick a few seconds early still counts", () => {
		expect(isDue(health({ sinceAttemptSeconds: 15 * 60 - 20 })).due).toBe(true);
	});

	test("never read: due immediately", () => {
		expect(isDue(health()).due).toBe(true);
	});
});

describe("weather alerts", () => {
	const nws = require("./nws");
	const watch = require("./watch");
	const soon = () => new Date(Date.now() + 3600_000).toISOString();
	const feature = (over = {}) => ({
		properties: {
			id: "urn:oid:1.2.3",
			event: "Tornado Warning",
			severity: "Extreme",
			urgency: "Immediate",
			status: "Actual",
			messageType: "Alert",
			areaDesc: "Iredell, NC",
			headline: "Tornado Warning issued...",
			instruction: "Take shelter now.",
			expires: soon(),
			...over,
		},
	});
	const place = { name: "Home" };

	test("keeps a live warning, with the service's own advice", () => {
		const a = nws.alert(feature(), place);
		expect(a).toMatchObject({ event: "Tornado Warning", serious: true, place: "Home", instruction: "Take shelter now." });
	});

	test("keeps what the alert is about, not just its name", () => {
		const fog =
			"...PATCHY AND LOCALLY DENSE FOG THIS MORNING...\n\nPatchy fog will continue through mid-morning in the\nNorth Carolina Piedmont. Fog is expected to improve by 930 AM this morning.";
		const a = nws.alert(feature({ event: "Special Weather Statement", severity: "Moderate", urgency: "Expected", description: fog, instruction: null }), place);
		expect(a.about).toBe("Patchy and locally dense fog this morning");
		expect(a.description).toMatch(/^\.\.\.PATCHY.*Piedmont\. Fog is expected to improve by 930 AM/);
		expect(nws.about("* WHAT...Visibility one quarter mile or less in dense fog.\n\n* WHERE...Iredell.")).toBe(
			"Visibility one quarter mile or less in dense fog"
		);
		expect(nws.about("Strong winds are expected tonight. More text.")).toBe("Strong winds are expected tonight");
		expect(nws.about("")).toBeNull();
	});

	test("the fallback push says what a vague alert is about", async () => {
		const alerts = [{ id: "w2", event: "Special Weather Statement", severity: "Moderate", urgency: "Expected", area: "Iredell", about: "Patchy and locally dense fog this morning", instruction: null, place: "Home", serious: false }];
		const s = await watch.assess([], { weather: alerts, generate: async () => { throw new Error("no model"); } });
		expect(s.body).toBe("Special Weather Statement: Patchy and locally dense fog this morning.");
	});

	test("a slow or 5xx answer is tried once more, with a longer limit", async () => {
		const timeout = Object.assign(new Error("The weather service did not answer in time."), { retryable: true });
		const calls = [];
		const request = async (path, ms) => {
			calls.push(ms);
			if (calls.length === 1) throw timeout;
			return { features: [] };
		};
		expect(await nws.get("/alerts/active?point=1,2", { request, delayMs: 0 })).toEqual({ features: [] });
		expect(calls).toEqual([10_000, 20_000]);
	});

	test("a second failure is reported; a 4xx is not retried", async () => {
		let n = 0;
		const timeout = Object.assign(new Error("The weather service did not answer in time."), { retryable: true });
		await expect(nws.get("/x", { request: async () => { n++; throw timeout; }, delayMs: 0 })).rejects.toThrow("did not answer in time");
		expect(n).toBe(2);
		n = 0;
		const notFound = Object.assign(new Error("The weather service answered 404."), { retryable: false });
		await expect(nws.get("/x", { request: async () => { n++; throw notFound; }, delayMs: 0 })).rejects.toThrow("404");
		expect(n).toBe(1);
		expect(nws.retryable({ code: "ECONNRESET" })).toBe(true);
	});

	test("a watch is kept but is not 'serious' — it has not started", () => {
		expect(nws.alert(feature({ event: "Tornado Watch", severity: "Severe", urgency: "Future" }), place).serious).toBe(false);
	});

	test("drops advisories, tests, cancellations and expired alerts", () => {
		expect(nws.alert(feature({ severity: "Minor" }), place)).toBeNull();
		expect(nws.alert(feature({ status: "Test" }), place)).toBeNull();
		expect(nws.alert(feature({ messageType: "Cancel" }), place)).toBeNull();
		expect(nws.alert(feature({ expires: new Date(Date.now() - 1000).toISOString() }), place)).toBeNull();
		expect(nws.alert(feature({ urgency: "Past" }), place)).toBeNull();
	});

	test("one serious weather alert alone is urgent; a watch alone is watch", () => {
		const warning = [{ serious: true }];
		const watchOnly = [{ serious: false }];
		expect(watch.floorLevel([], warning)).toBe("urgent");
		expect(watch.floorLevel([], watchOnly)).toBe("watch");
		// a call plus any weather alert is two things at once
		expect(watch.floorLevel([{ serious: false }], watchOnly)).toBe("urgent");
	});

	test("the assessment covers weather even with no calls at all", async () => {
		const alerts = [{ id: "w1", event: "Tornado Warning", severity: "Extreme", urgency: "Immediate", area: "Iredell", instruction: "Take shelter now.", place: "Home", serious: true }];
		const s = await watch.assess([], { weather: alerts, generate: async () => { throw new Error("no model"); } });
		expect(s.level).toBe("urgent");
		expect(s.headline).toMatch(/Tornado Warning/);
		expect(s.body).toMatch(/Take shelter now/);
	});
});

describe("phone alerts (PulsePoint's own notifications)", () => {
	const phone = require("./phoneAlerts");
	const region = "TROUTMAN, NC";

	test("reads the call type and a street address", () => {
		const p = phone.parse({ title: "Structure Fire", text: "101 Brer Fox Trl", region });
		expect(p).toMatchObject({ ok: true, code: "SF", what: "Structure Fire", address: "101 Brer Fox Trl", serious: true });
		expect(p.query).toBe("101 Brer Fox Trl, TROUTMAN, NC");
	});

	test("reads an intersection", () => {
		const p = phone.parse({ title: "PulsePoint", text: "Tree Down - Shady Cove Rd & Perth Rd", region });
		expect(p).toMatchObject({ ok: true, what: "Tree Down", address: "Shady Cove Rd & Perth Rd" });
	});

	test("prefers the longest matching call type", () => {
		expect(phone.parse({ title: "Confirmed Structure Fire", text: "12 Oak Dr", region }).what).toBe("Confirmed Structure Fire");
	});

	test("does not match a call type inside another word", () => {
		// "Fire" inside "Firearms" is not a fire.
		expect(phone.callTypeIn("Firearms seized at 12 Oak Dr")).toBeNull();
	});

	test("medical calls are read like any other; drills are not news", () => {
		expect(phone.parse({ title: "Medical Emergency", text: "12 Oak Dr", region })).toMatchObject({ ok: true, code: "ME" });
		expect(phone.parse({ title: "Training", text: "12 Oak Dr", region }).why).toBe("not worth telling");
	});

	test("tries every town it is given, in order, when the text names none", () => {
		const p = phone.parse({ title: "Medical Emergency", text: "200 S Center St", regions: ["28677", "Statesville, NC", "TROUTMAN, NC"] });
		expect(p.queries).toEqual(["200 S Center St, 28677", "200 S Center St, Statesville, NC", "200 S Center St, TROUTMAN, NC"]);
		expect(p.query).toBe("200 S Center St, 28677");
	});

	test("refuses to guess when there is no call type or no address", () => {
		expect(phone.parse({ title: "PulsePoint", text: "Welcome to PulsePoint", region }).ok).toBe(false);
		expect(phone.parse({ title: "Vehicle Fire", text: "somewhere in the county", region }).ok).toBe(false);
	});

	test("keeps a town that is already in the text", () => {
		expect(phone.parse({ title: "Vehicle Fire", text: "400 Main St, Mooresville, NC", region }).query).toBe(
			"400 Main St, Mooresville, NC"
		);
	});

	test("the agency's 911 is not a street number", () => {
		// Real 2026-10-08 notification text: every one was read as "911 936 E ...".
		const p = phone.parse({ title: "", text: "Traffic Collision • Iredell 911 936 E GARNER BAGNAL BLVD, STATESVILLE", region });
		expect(p).toMatchObject({ ok: true, what: "Traffic Collision", address: "936 E GARNER BAGNAL BLVD, STATESVILLE" });
		const x = phone.parse({ title: "", text: "Expanded Traffic Collision • Iredell 911 CONCORDIA CHURCH RD & W NC 152 HWY, ROWAN", region });
		expect(x.address).toBe("CONCORDIA CHURCH RD & W NC 152 HWY, ROWAN");
		// A real address that happens to start with 911 is kept.
		expect(phone.parse({ title: "Structure Fire", text: "911 Oak Dr", region }).address).toBe("911 Oak Dr");
	});

	test("drops a suite, and adds the state to a town that has none", () => {
		const p = phone.parse({ title: "", text: "Gas Leak • Iredell 911 637 WILLIAMSON RD, STE 100, MOORESVILLE", region });
		expect(p.address).toBe("637 WILLIAMSON RD, MOORESVILLE");
		expect(p.queries).toEqual(["637 WILLIAMSON RD, MOORESVILLE", "637 WILLIAMSON RD, MOORESVILLE, NC"]);
		expect(p.wide).toBe("637 WILLIAMSON RD, NC");
	});

	test("an ST street suffix is not a state", () => {
		const p = phone.parse({ title: "Vehicle Fire", text: "101 Main ST", regions: ["28677", "Statesville, NC"] });
		expect(p.queries).toEqual(["101 Main ST, 28677", "101 Main ST, Statesville, NC"]);
	});

	test("a phone-sourced call expires on its own clock; a feed call never does", () => {
		const old = { via: "phone", receivedAt: new Date(Date.now() - 4 * 3600_000).toISOString() };
		const recent = { via: "phone", receivedAt: new Date().toISOString() };
		expect(phone.expired(old)).toBe(true);
		expect(phone.expired(recent)).toBe(false);
		expect(phone.expired({ receivedAt: new Date(0).toISOString() })).toBe(false);
	});

	test("the incident it builds looks like any other call on the board", () => {
		const parsed = phone.parse({ title: "Vehicle Fire", text: "101 Brer Fox Trl", region });
		const incident = phone.incidentFrom(parsed, { latitude: 35.6865, longitude: -80.9031 }, { miles: 0.93, place: { name: "Home" } }, null);
		expect(incident).toMatchObject({ what: "Vehicle Fire", miles: 0.9, place: "Home", serious: true, via: "phone" });
		expect(incident.id.startsWith("ph:")).toBe(true);
	});
});

describe("recordPhoneAlert (where the phone is, and calls that cannot be placed)", () => {
	const db = require("../../helpers/db");
	const geocode = require("./geocode");
	const phone = require("./phoneAlerts");
	const watch = require("./watch");
	const home = { uuid: "h", name: "Home", address: "1 Home Rd, Troutman, NC", latitude: 35.6741, longitude: -80.9073, radius_miles: 3, enabled: 1 };
	// Downtown Statesville, ~8 miles north of home: only "you" covers it.
	const dinner = { latitude: 35.7826, longitude: -80.8873 };

	// Unplaced calls kept or told, as athena_incident_elsewhere rows.
	let elsewhere = [];
	const noTrips = async () => ({ trips: [], failed: null });
	const says = (tell, reason = "it is near their town") => jest.fn().mockResolvedValue({ data: { tell, reason } });

	function fakeDb({ live = true, elsewhereFails = false } = {}) {
		const nudges = [];
		elsewhere = [];
		db.query.mockImplementation(async (sql, params) => {
			if (/FROM athena_watch_place/.test(sql)) return [[home]];
			if (/INSERT IGNORE INTO athena_incident_elsewhere/.test(sql)) {
				if (elsewhereFails) throw new Error("Table 'athena_incident_elsewhere' doesn't exist");
				elsewhere.push(params);
				return [{ affectedRows: 1 }];
			}
			if (/FROM athena_location_sample/.test(sql)) return [live ? [{ ...dinner, observed_at: new Date() }] : []];
			if (/INSERT IGNORE INTO athena_nudge/.test(sql)) {
				nudges.push(params);
				return [{ affectedRows: 1 }];
			}
			if (/INSERT/.test(sql) || /UPDATE/.test(sql) || /DELETE/.test(sql)) return [{ affectedRows: 1 }];
			return [[]];
		});
		return nudges;
	}

	beforeEach(() => {
		phone._resetCache();
		jest.restoreAllMocks();
		jest.spyOn(require("../push"), "deliverNudge").mockResolvedValue({ sent: 1 });
		jest.spyOn(require("../push"), "sendToProfile").mockResolvedValue({ sent: 1 });
	});

	test("a Statesville street is looked up in Statesville, not the home town", async () => {
		fakeDb();
		jest.spyOn(geocode, "regionsAt").mockResolvedValue(["28677", "Statesville, NC"]);
		const lookup = jest.spyOn(geocode, "lookup").mockImplementation(async (q) =>
			q === "200 S Center St, 28677" ? [{ latitude: 35.7810, longitude: -80.8870 }] : []
		);
		const out = await watch.recordPhoneAlert(1, {
			title: "Medical Emergency",
			text: "200 S Center St",
			generate: async () => { throw new Error("no model"); },
		});
		expect(lookup.mock.calls[0][0]).toBe("200 S Center St, 28677");
		expect(out.incident).toMatchObject({ what: "Medical Emergency", place: "you" });
		expect(out.told).toBe(true);
	});

	test("an interstate block number is placed by its mile marker, with no geocoder", async () => {
		fakeDb();
		jest.spyOn(geocode, "regionsAt").mockResolvedValue(["28677"]);
		const lookup = jest.spyOn(geocode, "lookup").mockResolvedValue([]);
		// Mile 42 is the Troutman exit, inside home's ring.
		const out = await watch.recordPhoneAlert(1, {
			title: "",
			text: "Traffic Collision • Iredell 911 4200 N I77, TROUTMAN",
			generate: async () => { throw new Error("no model"); },
		});
		expect(lookup).not.toHaveBeenCalled();
		expect(out.incident).toMatchObject({ what: "Traffic Collision", place: "Home" });
		expect(out.incident.miles).toBeLessThan(3);
	});

	test("a far interstate call is not told", async () => {
		const nudges = fakeDb({ live: false });
		jest.spyOn(geocode, "regionsAt").mockResolvedValue([]);
		const out = await watch.recordPhoneAlert(1, { title: "", text: "Vehicle Fire • Iredell 911 6400 N I77, HARMONY" });
		expect(out.ignored).toBe("not near a watched place");
		expect(nudges).toHaveLength(0);
	});

	test("a street searched state-wide is only trusted when it is unique", async () => {
		const nudges = fakeDb({ live: false });
		jest.spyOn(geocode, "regionsAt").mockResolvedValue([]);
		jest.spyOn(geocode, "lookup").mockImplementation(async (q) =>
			q === "12 Oak Dr, NC" ? [{ latitude: 35.68, longitude: -80.9073 }, { latitude: 35.2, longitude: -78.6 }] : []
		);
		const out = await watch.recordPhoneAlert(1, {
			title: "Structure Fire",
			text: "12 Oak Dr, ALEXANDER",
			suggest: async () => ({ data: { candidates: [] } }),
			trips: noTrips,
			judge: says(true),
		});
		expect(out.unplaced).toBe("could not place the address");
		expect(nudges).toHaveLength(1);
	});

	test("a model's rewrite is used once the geocoder finds it in the call's own town", async () => {
		fakeDb({ live: false });
		jest.spyOn(geocode, "regionsAt").mockResolvedValue([]);
		jest.spyOn(geocode, "lookup").mockImplementation(async (q) =>
			q === "100 Wagner St, Troutman, NC" ? [{ label: "100 WAGNER ST, TROUTMAN, NC, 28166", latitude: 35.68, longitude: -80.9 }] : []
		);
		const suggest = jest.fn().mockResolvedValue({ data: { candidates: ["100 Wagner St, Troutman, NC"] } });
		const out = await watch.recordPhoneAlert(1, {
			title: "",
			text: "Structure Fire • Iredell 911 WAGNER ST & RAMP, TROUTMAN",
			suggest,
			generate: async () => { throw new Error("no model"); },
		});
		expect(suggest.mock.calls[0][0]).toMatch(/WAGNER ST & RAMP, TROUTMAN/);
		expect(out.incident).toMatchObject({ what: "Structure Fire", place: "Home", estimated: true });
	});

	test("a model's rewrite in another town is refused", async () => {
		const nudges = fakeDb({ live: false });
		jest.spyOn(geocode, "regionsAt").mockResolvedValue([]);
		jest.spyOn(geocode, "lookup").mockImplementation(async (q) =>
			q === "100 Wagner St, Mooresville, NC" ? [{ label: "100 WAGNER ST, MOORESVILLE, NC, 28117", latitude: 35.68, longitude: -80.9 }] : []
		);
		const out = await watch.recordPhoneAlert(1, {
			title: "",
			text: "Structure Fire • Iredell 911 WAGNER ST & RAMP, TROUTMAN",
			suggest: async () => ({ data: { candidates: ["100 Wagner St, Mooresville, NC"] } }),
			trips: noTrips,
			judge: says(true),
		});
		expect(out.unplaced).toBe("could not place the address");
		expect(nudges).toHaveLength(1);
	});

	test("the rescue's answer shape is checked", () => {
		expect(phone.checkRescue({ candidates: [] })).toBe(true);
		expect(phone.checkRescue({ candidates: "1 Main St" })).not.toBe(true);
		expect(phone.checkRescue({ candidates: ["a", "b", "c", "d"] })).not.toBe(true);
	});

	// Owner, 2026-10-12: no pushes for unplaced wrecks and medical calls, but
	// keep a record; tell anything that might reach the community or a trip;
	// and any failed check means tell, saying it failed.
	const unplaceable = () => {
		jest.spyOn(geocode, "regionsAt").mockResolvedValue(["28677", "Statesville, NC"]);
		jest.spyOn(geocode, "lookup").mockResolvedValue([]);
	};
	const noRescue = async () => ({ data: { candidates: [] } });

	test("an unplaced medical call with no trip coming up is kept quietly, without asking a model", async () => {
		const nudges = fakeDb();
		unplaceable();
		const judge = says(true);
		const out = await watch.recordPhoneAlert(1, {
			title: "Medical Emergency",
			text: "9 Nowhere Ln",
			suggest: noRescue,
			trips: noTrips,
			judge,
		});
		expect(out).toMatchObject({ told: false, kept: true, decidedBy: "rules", unplaced: "could not place the address" });
		expect(judge).not.toHaveBeenCalled();
		expect(nudges).toHaveLength(0);
		// told = 0, decided by the rules.
		expect(elsewhere).toHaveLength(1);
		expect(elsewhere[0][2]).toBe("Medical Emergency");
		expect(elsewhere[0][6]).toBe(0);
		expect(elsewhere[0][7]).toBe("rules");
	});

	test("an unplaced wreck is judged against an upcoming trip, and told when it is on the way", async () => {
		const nudges = fakeDb({ live: false });
		unplaceable();
		const judge = says(true, "It is on I-77 north, the way to your 3pm in Elkin.");
		const trips = async () => ({ trips: ["- Mon 2026-10-12 15:00 — Meeting @ 100 Main St, Elkin, NC"], failed: null });
		const out = await watch.recordPhoneAlert(1, {
			title: "",
			text: "Traffic Collision • Iredell 911 WESTMINSTER DR & HICKORY HWY, STATESVILLE",
			suggest: noRescue,
			trips,
			judge,
		});
		expect(judge.mock.calls[0][0]).toMatch(/Elkin/);
		expect(out).toMatchObject({ told: true, decidedBy: "model" });
		expect(nudges[0][5]).toMatch(/may affect you: It is on I-77 north, the way to your 3pm in Elkin\. "/);
	});

	test("a call the model says stays elsewhere is kept quietly", async () => {
		const nudges = fakeDb({ live: false });
		unplaceable();
		const out = await watch.recordPhoneAlert(1, {
			title: "",
			text: "Gas Leak • Iredell 911 637 WILLIAMSON RD, MOORESVILLE",
			suggest: noRescue,
			trips: noTrips,
			judge: says(false, "A small leak in Mooresville, far from Troutman."),
		});
		expect(out).toMatchObject({ told: false, decidedBy: "model", reason: "A small leak in Mooresville, far from Troutman." });
		expect(nudges).toHaveLength(0);
		expect(elsewhere[0][6]).toBe(0);
	});

	test("when the model check fails it tells them, and says the check failed", async () => {
		const nudges = fakeDb({ live: false });
		unplaceable();
		const out = await watch.recordPhoneAlert(1, {
			title: "Structure Fire",
			text: "9 Nowhere Ln",
			suggest: noRescue,
			trips: noTrips,
			judge: async () => { throw new Error("no model"); },
		});
		expect(out).toMatchObject({ told: true, decidedBy: "failed" });
		expect(nudges[0][5]).toMatch(/couldn't place it on a map, and my check of whether it affects you failed \(no model\)/);
		expect(elsewhere[0][7]).toBe("failed");
	});

	test("an unreadable calendar means a wreck is told, saying why", async () => {
		const nudges = fakeDb({ live: false });
		unplaceable();
		const out = await watch.recordPhoneAlert(1, {
			title: "Traffic Collision",
			text: "9 Nowhere Ln",
			suggest: noRescue,
			trips: async () => ({ trips: [], failed: "I couldn't read your calendar to check for trips (500)" }),
			judge: says(false),
		});
		expect(out).toMatchObject({ told: true, decidedBy: "failed" });
		expect(nudges[0][5]).toMatch(/couldn't read your calendar/);
	});

	test("a call that cannot be kept quietly is told rather than lost", async () => {
		const nudges = fakeDb({ live: false, elsewhereFails: true });
		unplaceable();
		const out = await watch.recordPhoneAlert(1, {
			title: "Medical Emergency",
			text: "9 Nowhere Ln",
			suggest: noRescue,
			trips: noTrips,
		});
		expect(out).toMatchObject({ told: true, decidedBy: "failed" });
		expect(nudges[0][5]).toMatch(/couldn't save it quietly/);
	});

	test("Harmony's stretch of I-77 is placed now, not 'couldn't place it'", async () => {
		const nudges = fakeDb({ live: false });
		jest.spyOn(geocode, "regionsAt").mockResolvedValue([]);
		const out = await watch.recordPhoneAlert(1, { title: "", text: "Traffic Collision • 6600 S I77, HARMONY" });
		expect(out.ignored).toBe("not near a watched place");
		expect(nudges).toHaveLength(0);
	});

	test("the judge's answer shape is checked", () => {
		expect(phone.checkJudge({ tell: false, reason: "Far away in Harmony." })).toBe(true);
		expect(phone.checkJudge({ tell: "no", reason: "Far away." })).not.toBe(true);
		expect(phone.checkJudge({ tell: true })).not.toBe(true);
	});

	test("chat can still mention a call kept quietly", async () => {
		db.query.mockImplementation(async (sql) => {
			if (/FROM athena_incident_elsewhere/.test(sql)) {
				return [[{ what: "Traffic Collision", address: "6600 S I77, HARMONY", reason: "a traffic collision elsewhere, with no trip coming up", minutes: 12 }]];
			}
			return [[]];
		});
		const block = await watch.promptBlock(1);
		expect(block).toMatch(/Calls elsewhere in the county, not raised with them/);
		expect(block).toMatch(/- Traffic Collision — 6600 S I77, HARMONY, 12 min ago/);
	});

	test("a reverse-lookup failure falls back to the saved places' towns", async () => {
		fakeDb({ live: false });
		jest.spyOn(geocode, "regionsAt").mockRejectedValue(new Error("down"));
		const lookup = jest.spyOn(geocode, "lookup").mockResolvedValue([{ latitude: 35.68, longitude: -80.9073 }]);
		const out = await watch.recordPhoneAlert(1, {
			title: "Vehicle Fire",
			text: "12 Oak Dr",
			generate: async () => { throw new Error("no model"); },
		});
		expect(lookup.mock.calls[0][0]).toBe("12 Oak Dr, Troutman, NC");
		expect(out.incident).toMatchObject({ place: "Home" });
	});
});

describe('"Got it" buries an alert forever (owner, 2026-10-04)', () => {
	const db = require("../../helpers/db");
	const watch = require("./watch");
	const geocode = require("./geocode");
	const phone = require("./phoneAlerts");
	const home = { uuid: "h", name: "Home", address: "1 Home Rd, Troutman, NC", latitude: 35.6741, longitude: -80.9073, radius_miles: 3, enabled: 1 };
	const wreck = { id: "ph:wreck", what: "Traffic Collision", where: "Main St", miles: 1, place: "Home", via: "phone", receivedAt: new Date(), serious: false };
	const fire = { id: "ph:fire", what: "Structure Fire", where: "Oak Dr", miles: 2, place: "Home", via: "phone", receivedAt: new Date(), serious: true };

	function fakeDb({ incidents, key = "k1", acked = [] }) {
		const ackRows = new Set(acked);
		const nudges = [];
		db.query.mockImplementation(async (sql, params) => {
			if (/FROM athena_incident_situation/.test(sql)) {
				return [[{ level: "watch", headline: "A wreck on Main St", body: "A wreck on Main St, 1 mile from Home.", incidents: JSON.stringify(incidents), weather: "[]", incident_key: key }]];
			}
			if (/FROM athena_alert_ack_item/.test(sql)) return [[...ackRows].map((item_id) => ({ item_id }))];
			if (/INSERT IGNORE INTO athena_alert_ack_item/.test(sql)) {
				for (let i = 1; i < params.length; i += 2) ackRows.add(params[i]);
				return [{ affectedRows: 1 }];
			}
			if (/FROM athena_watch_place/.test(sql)) return [[home]];
			if (/INSERT IGNORE INTO athena_nudge/.test(sql)) {
				nudges.push(params);
				return [{ affectedRows: 1 }];
			}
			if (/INSERT/.test(sql) || /UPDATE/.test(sql) || /DELETE/.test(sql)) return [{ affectedRows: 1 }];
			return [[]];
		});
		return { ackRows, nudges };
	}

	beforeEach(() => {
		phone._resetCache();
		jest.restoreAllMocks();
		jest.spyOn(require("../push"), "deliverNudge").mockResolvedValue({ sent: 1 });
		jest.spyOn(require("../push"), "sendToProfile").mockResolvedValue({ sent: 1 });
	});

	test("Got it on the current banner buries every call on it, and the banner goes quiet", async () => {
		const { ackRows } = fakeDb({ incidents: [wreck] });
		const out = await watch.acknowledge(1, "k1");
		expect(out).toMatchObject({ buried: 1, stale: false });
		expect(ackRows.has("ph:wreck")).toBe(true);
		const shown = await watch.alertFor(1);
		expect(shown.level).toBe("none");
		expect(shown.incidents).toEqual([]);
		expect(await watch.promptBlock(1)).toBeNull();
	});

	test("a new call brings back only itself, worded without the buried one", async () => {
		fakeDb({ incidents: [wreck, fire], key: "k2", acked: ["ph:wreck"] });
		const shown = await watch.visibleSituation(1);
		expect(shown.incidents.map((i) => i.id)).toEqual(["ph:fire"]);
		expect(shown.key).not.toBe("k2");
		expect(`${shown.headline} ${shown.body}`).not.toMatch(/Main St|Collision/);
		expect(await watch.promptBlock(1)).not.toMatch(/Main St/);
	});

	test("a tap on an older banner never buries a call they have not seen", async () => {
		const { ackRows } = fakeDb({ incidents: [wreck, fire], key: "k2" });
		const out = await watch.acknowledge(1, "k1");
		expect(out).toMatchObject({ buried: 0, stale: true });
		expect(ackRows.size).toBe(0);
	});

	test("the same call forwarded again after Got it stays buried", async () => {
		fakeDb({ incidents: [], key: null });
		jest.spyOn(geocode, "regionsAt").mockResolvedValue([]);
		jest.spyOn(geocode, "lookup").mockResolvedValue([{ latitude: 35.68, longitude: -80.9073 }]);
		const first = await watch.recordPhoneAlert(1, { title: "Vehicle Fire", text: "12 Oak Dr", generate: async () => { throw new Error("no model"); } });
		const { nudges } = fakeDb({ incidents: [], key: null, acked: [first.incident.id] });
		const again = await watch.recordPhoneAlert(1, { title: "Vehicle Fire", text: "12 Oak Dr", generate: async () => { throw new Error("no model"); } });
		expect(again).toMatchObject({ ignored: "already acknowledged" });
		expect(nudges).toHaveLength(0);
	});

	test("an unreadable ack table hides nothing", async () => {
		fakeDb({ incidents: [wreck] });
		const base = db.query.getMockImplementation();
		db.query.mockImplementation(async (sql, params) => {
			if (/FROM athena_alert_ack_item/.test(sql)) throw new Error("no such table");
			return base(sql, params);
		});
		const shown = await watch.visibleSituation(1);
		expect(shown.incidents).toHaveLength(1);
	});
});

describe("Acknowledge on an emergency push", () => {
	const db = require("../../helpers/db");
	const watch = require("./watch");

	test("buries exactly the calls that push named", async () => {
		const buried = [];
		db.query.mockImplementation(async (sql, params) => {
			if (/FROM athena_nudge/.test(sql)) return [[{ trigger_id: "nearby_incident", facts: JSON.stringify({ incidentIds: ["ph:a", "w:b"] }) }]];
			if (/INSERT IGNORE INTO athena_alert_ack_item/.test(sql)) buried.push(...params.filter((_, i) => i % 2 === 1));
			return [[]];
		});
		expect(await watch.acknowledgeNudge(1, "n-1")).toEqual({ buried: 2 });
		expect(buried).toEqual(["ph:a", "w:b"]);
	});

	test("any other nudge buries nothing", async () => {
		db.query.mockImplementation(async (sql) => (/FROM athena_nudge/.test(sql) ? [[{ trigger_id: "place_reminder", facts: "{}" }]] : [[]]));
		expect(await watch.acknowledgeNudge(1, "n-2")).toEqual({ buried: 0 });
	});
});
