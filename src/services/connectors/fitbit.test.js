const mockAccessToken = jest.fn();
const mockInvalidate = jest.fn();
const mockList = jest.fn();
jest.mock("./oauth", () => ({
	accessToken: (...a) => mockAccessToken(...a),
	invalidate: (...a) => mockInvalidate(...a),
	reviveFlagged: jest.fn(async () => false),
}));
jest.mock("../credentials", () => ({ list: (...a) => mockList(...a), STATUS_NEEDS_REAUTH: "needs_reauth" }));
jest.mock("../../helpers/db", () => ({ query: jest.fn(async () => [[]]) }));
// No cache in the way: every read below reaches the mocked fetch.
jest.mock("../readCache", () => ({ read: jest.fn((_o, load) => load()), invalidate: jest.fn(async () => {}), hash: () => "fp" }));
jest.mock("../attention", () => ({ promptBlock: jest.fn(async () => null) }));
jest.mock("../sleepClimate", () => ({ promptLine: jest.fn(async () => null) }));

const readCache = require("../readCache");
const fitbit = require("./fitbit");
const context = require("./context");
const { getProvider, groupOf } = require("./registry");

const PROFILE = 42;
const day = (year, month, d) => ({ year, month, day: d });
const reply = (body, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });

// Shapes from Google's discovery document: int64s are strings, dates are parts.
const DATA = {
	sleep: { dataPoints: [
		{ sleep: {
			interval: { startTime: "2026-12-10T04:00:00Z", endTime: "2026-12-10T11:30:00Z", civilEndTime: { date: day(2026, 12, 10) } },
			metadata: { mainSleep: true },
			summary: { minutesAsleep: "405", minutesInSleepPeriod: "450", minutesAwake: "45",
				stagesSummary: [{ type: "DEEP", minutes: "70" }, { type: "REM", minutes: "95" }, { type: "LIGHT", minutes: "240" }] },
		} },
		// Detected, still processing: no summary yet.
		{ sleep: { interval: { startTime: "2026-12-11T04:00:00Z", endTime: "2026-12-11T11:00:00Z" }, metadata: { processed: false } } },
	] },
	"daily-resting-heart-rate": { dataPoints: [
		{ dailyRestingHeartRate: { date: day(2026, 12, 9), beatsPerMinute: "61" } },
		{ dailyRestingHeartRate: { date: day(2026, 12, 10), beatsPerMinute: "59" } },
	] },
	"daily-heart-rate-variability": { dataPoints: [{ dailyHeartRateVariability: { date: day(2026, 12, 10), averageHeartRateVariabilityMilliseconds: 38.26 } }] },
	"daily-oxygen-saturation": { dataPoints: [{ dailyOxygenSaturation: { date: day(2026, 12, 10), averagePercentage: 96.44 } }] },
	"daily-respiratory-rate": { dataPoints: [{ dailyRespiratoryRate: { date: day(2026, 12, 10), breathsPerMinute: 14.8 } }] },
	steps: { rollupDataPoints: [
		{ civilStartTime: { date: day(2026, 12, 10) }, steps: { countSum: "8430" } },
		{ civilStartTime: { date: day(2026, 12, 9) } }, // not worn
	] },
	"active-zone-minutes": { rollupDataPoints: [
		{ civilStartTime: { date: day(2026, 12, 10) }, activeZoneMinutes: { sumInFatBurnHeartZone: "12", sumInCardioHeartZone: "20" } },
		{ civilStartTime: { date: day(2026, 12, 9) } },
	] },
	exercise: { dataPoints: [{ exercise: {
		interval: { startTime: "2026-12-10T22:00:00Z", endTime: "2026-12-10T22:40:00Z", civilStartTime: { date: day(2026, 12, 10) } },
		displayName: "Walking", activeDuration: "2100.5s",
		metricsSummary: { averageHeartRateBeatsPerMinute: "112", caloriesKcal: 181.4, distanceMillimeters: 3120000, activeZoneMinutes: "18" },
	} }] },
};
const typeOf = (url) => String(url).match(/dataTypes\/([^/]+)\//)[1];
const serve = (overrides = {}) => {
	global.fetch = jest.fn(async (url) => overrides[typeOf(url)] || reply(DATA[typeOf(url)]));
};

beforeEach(() => {
	jest.clearAllMocks();
	mockAccessToken.mockResolvedValue("live-token");
	mockList.mockResolvedValue([{ provider: "fitbit", status: "active" }]);
	serve();
	jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe("reads", () => {
	it("puts every daily number on its day, and leaves an unworn day unknown rather than zero", async () => {
		const { days, unavailable } = await fitbit.listDays(PROFILE, { days: 7 });
		expect(unavailable).toEqual([]);
		expect(days).toEqual([
			{ date: "2026-12-10", resting_heart_rate: 59, hrv_ms: 38.3, spo2_percent: 96.4, respiratory_rate: 14.8, steps: 8430, active_zone_minutes: 32 },
			{ date: "2026-12-09", resting_heart_rate: 61, hrv_ms: null, spo2_percent: null, respiratory_rate: null, steps: null, active_zone_minutes: null },
		]);
	});

	it("reads sleep stages and skips a night still being processed", async () => {
		const nights = await fitbit.listSleep(PROFILE, { days: 7 });
		expect(nights).toHaveLength(1);
		expect(nights[0]).toMatchObject({ date: "2026-12-10", nap: false, main: true, hours_asleep: 6.75, hours_in_bed: 7.5, deep_minutes: 70, rem_minutes: 95, light_minutes: 240, awake_minutes: 45 });
	});

	it("reads workouts", async () => {
		expect(await fitbit.listWorkouts(PROFILE)).toEqual([
			{ date: "2026-12-10", start: "2026-12-10T22:00:00Z", name: "Walking", minutes: 35, average_heart_rate: 112, calories: 181, distance_km: 3.12, active_zone_minutes: 18 },
		]);
	});

	it("filters sleep by when it ended and follows pages", async () => {
		global.fetch = jest.fn()
			.mockResolvedValueOnce(reply({ ...DATA.sleep, nextPageToken: "p2" }))
			.mockResolvedValueOnce(reply({ dataPoints: [], nextPageToken: "" }));
		await fitbit.listSleep(PROFILE, { days: 3 });
		const first = new URL(fetch.mock.calls[0][0]);
		expect(first.origin + first.pathname).toBe("https://health.googleapis.com/v4/users/me/dataTypes/sleep/dataPoints:reconcile");
		expect(first.searchParams.get("filter")).toMatch(/^sleep\.interval\.civil_end_time >= "\d{4}-\d\d-\d\d" AND sleep\.interval\.civil_end_time < "\d{4}-\d\d-\d\d"$/);
		expect(first.searchParams.get("pageSize")).toBe("25");
		expect(new URL(fetch.mock.calls[1][0]).searchParams.get("pageToken")).toBe("p2");
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("asks for daily totals with a POST that never counts as a write", async () => {
		await fitbit.listDays(PROFILE, { days: 7 });
		const call = fetch.mock.calls.find(([u]) => typeOf(u) === "steps");
		expect(call[1].method).toBe("POST");
		const { range } = JSON.parse(call[1].body);
		const at = ({ date: d }) => Date.UTC(d.year, d.month - 1, d.day);
		expect((at(range.end) - at(range.start)) / 86400_000).toBe(7);
		// A write would fence the cache on both sides and empty every other read.
		expect(readCache.invalidate).not.toHaveBeenCalled();
		expect(readCache.read.mock.calls.some(([o]) => o.key.some((k) => k?.range))).toBe(true);
	});
});

describe("history for the studies", () => {
	it("reads sixty days of sleep and HRV, past the chat's thirty", async () => {
		const out = await fitbit.nightHistory(PROFILE);
		expect(out.hrv).toEqual([{ date: "2026-12-10", hrv_ms: 38.3 }]);
		expect(out.sleep).toHaveLength(1);
		expect(fetch).toHaveBeenCalledTimes(2);
		for (const [url] of fetch.mock.calls) {
			const [from, to] = new URL(url).searchParams.get("filter").match(/\d{4}-\d\d-\d\d/g);
			expect((Date.parse(to) - Date.parse(from)) / 86400_000).toBe(60);
		}
	});

	it("keeps the sleep when HRV wasn't ticked, but doesn't hide an outage", async () => {
		const hrv = "daily-heart-rate-variability";
		serve({ [hrv]: reply({ error: { status: "PERMISSION_DENIED", message: "insufficient scope" } }, 403) });
		expect(await fitbit.nightHistory(PROFILE)).toMatchObject({ hrv: [], sleep: [{ date: "2026-12-10" }] });
		serve({ [hrv]: reply({ error: { message: "backend" } }, 503) });
		await expect(fitbit.nightHistory(PROFILE)).rejects.toMatchObject({ code: "provider_error" });
	});
});

describe("failures", () => {
	it("names what could not be read, keeps the rest, and leaves the link alone", async () => {
		serve({ sleep: reply({ error: { status: "PERMISSION_DENIED", message: "insufficient scope" } }, 403) });
		const data = await fitbit.summary(PROFILE);
		expect(data.unavailable).toEqual(["sleep"]);
		expect(data.days).toHaveLength(2);
		expect(mockInvalidate).not.toHaveBeenCalled();
		expect(await fitbit.buildContext(PROFILE)).toMatch(/Could not be read just now: sleep/);
	});

	it("throws when nothing could be read, with Google's reason", async () => {
		global.fetch = jest.fn(async () => reply({ error: { status: "FAILED_PRECONDITION", message: "Account not linked" } }, 400));
		await expect(fitbit.summary(PROFILE)).rejects.toMatchObject({ code: "provider_error", providerDetail: "Account not linked" });
	});
});

describe("chat", () => {
	it("gives the numbers and forbids inventing a score", async () => {
		const text = await fitbit.buildContext(PROFILE);
		expect(text).toMatch(/2026-12-10 — 8430 steps, 32 active zone min, RHR 59/);
		expect(text).toMatch(/6\.75h asleep, deep 70m, REM 95m/);
		expect(text).toMatch(/no recovery, readiness, strain or sleep score/);
	});

	it("explains an account Google has nothing for, which answers {} rather than an error", async () => {
		global.fetch = jest.fn(async () => reply({}));
		expect(await fitbit.summary(PROFILE)).toEqual({ days: [], sleep: [], workouts: [], unavailable: [] });
		expect(await fitbit.buildContext(PROFILE)).toMatch(/connected, but Google has no data for that account/);
	});

	it("answers a sleep question from the Fitbit without mentioning an unlinked WHOOP", async () => {
		const text = await context.buildContext(PROFILE, { message: "how did I sleep last night?" });
		expect(text).toMatch(/^Fitbit —/);
		expect(text).not.toMatch(/Whoop/);
		const tools = await context.toolsFor(PROFILE, "how did I sleep last night?");
		expect(tools.map((t) => t.name)).toEqual(["get_fitbit_days", "get_fitbit_sleep", "get_fitbit_workouts"]);
	});

	it("leaves a WHOOP wearer's answers as they were", async () => {
		mockList.mockResolvedValue([{ provider: "whoop", status: "active" }]);
		global.fetch = jest.fn(async () => reply({ records: [] }));
		const text = await context.buildContext(PROFILE, { message: "how did I sleep last night?" });
		expect(text).toMatch(/Whoop/);
		expect(text).not.toMatch(/Fitbit/);
	});

	it("says a wearable isn't connected when the person names it", async () => {
		mockList.mockResolvedValue([{ provider: "whoop", status: "active" }]);
		global.fetch = jest.fn(async () => reply({ records: [] }));
		expect(await context.buildContext(PROFILE, { message: "what does my fitbit say about my sleep?" })).toMatch(/Fitbit: NOT connected/);
	});

	it.each([["what are the next steps on the deck?", false], ["how many steps did I take?", true], ["check my Fitbit", true]])("gates %j", (message, expected) => {
		expect(fitbit.matches(message)).toBe(expected);
	});
});

describe("the link", () => {
	it("needs health consent, only reads, and stays out of Google sign-in", () => {
		const p = getProvider("fitbit");
		expect(p.consentType).toBe("health_data");
		expect(p.scopes.every((s) => s.endsWith(".readonly"))).toBe(true);
		expect(groupOf("fitbit")).toBeNull();
		// Revoking a Google token would end the person's Gmail and Calendar links too.
		expect(p.revokeUrl).toBeNull();
		expect(p.authorizeParams).not.toHaveProperty("include_granted_scopes");
		// The watch's Google account is often not the one the browser is signed in to.
		expect(p.authorizeParams.prompt).toBe("select_account consent");
	});

	it("identifies the account by Google's health user id", async () => {
		global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ healthUserId: "1112", legacyUserId: "ABC" }) }));
		const p = getProvider("fitbit");
		expect(await p.identifyAsync({}, { accessToken: "t", apiBase: p.apiBase })).toEqual({ externalAccountId: "1112", displayName: "Fitbit" });
		expect(fetch.mock.calls[0][0]).toBe("https://health.googleapis.com/v4/users/me/identity");
	});
});
