/**
 * The action layer: the four gates, and the registry validation that decides
 * what a model is even allowed to ask for.
 *
 * Weighted deliberately toward refusal. An action layer that executes the
 * right thing is worth much less than one that cannot be talked into
 * executing the wrong thing, so most of what follows is a proposal being
 * turned down.
 */
jest.mock("../../helpers/db", () => ({ query: jest.fn() }));
jest.mock("../../security/access", () => ({ assertModelAccess: jest.fn() }));
jest.mock("../consent", () => ({ hasConsentForProfile: jest.fn() }));
jest.mock("../credentials", () => ({ list: jest.fn() }));
jest.mock("../family", () => ({ getFamilyForProfile: jest.fn() }));
jest.mock("../connectors/googleCalendar", () => ({ createEvent: jest.fn(), deleteEvent: jest.fn() }));
jest.mock("../lookRequests", () => ({ create: jest.fn() }));
jest.mock("../codeAgents", () => ({
	REPOS: { core_api: { full: "o/core", about: "backend" }, companion: { full: "o/companion", about: "app" } },
	mayUse: jest.fn(async () => false),
	openInvestigation: jest.fn(),
	openFix: jest.fn(),
	parseRef: (ref) => {
		const m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(String(ref || ""));
		return m ? { full: m[1], number: Number(m[2]) } : null;
	},
}));
jest.mock("../memory", () => ({
	CATEGORIES: new Set(["interest", "routine", "other"]),
	upsertMemoryForProfile: jest.fn(),
}));

jest.mock("../push", () => ({
	sendMediaControl: jest.fn(async () => ({ asked: 1 })),
	hasReachablePhone: jest.fn(async () => true),
}));

const pool = require("../../helpers/db");
const access = require("../../security/access");
const push = require("../push");
const consent = require("../consent");
const credentials = require("../credentials");
const family = require("../family");
const googleCalendar = require("../connectors/googleCalendar");
const memory = require("../memory");
const lookRequests = require("../lookRequests");
const codeAgents = require("../codeAgents");
const actions = require("./index");
const registry = require("./registry");

const PROFILE = 42;
const UUID = "11111111-2222-4333-8444-555555555555";

/** A start/end pair safely in the future, with a real UTC offset. */
function soon(hoursFromNow = 24, lengthHours = 1) {
	const start = new Date(Date.now() + hoursFromNow * 3600000);
	const end = new Date(start.getTime() + lengthHours * 3600000);
	return { start: start.toISOString(), end: end.toISOString() };
}

/** The same pair with no UTC offset at all, which is what models emit. */
function local(hoursFromNow = 48, lengthHours = 1) {
	const { start, end } = soon(hoursFromNow, lengthHours);
	return { start: start.slice(0, 19), end: end.slice(0, 19) };
}

/** The row shape services/actions selects back after a write. */
function actionRow(over = {}) {
	return {
		uuid: UUID,
		action_id: "create_calendar_event",
		params: JSON.stringify({ title: "Dentist", ...soon() }),
		rationale: "You asked me to book it",
		summary: 'Add "Dentist" to your calendar',
		status: "pending",
		approval: null,
		result_ref: null,
		error: null,
		created_at: new Date(),
		expires_at: new Date(Date.now() + 600000),
		decided_at: null,
		executed_at: null,
		...over,
	};
}

beforeEach(() => {
	jest.clearAllMocks();
	pool.query.mockResolvedValue([[], {}]);
	access.assertModelAccess.mockResolvedValue(undefined);
	consent.hasConsentForProfile.mockResolvedValue(true);
	credentials.list.mockResolvedValue([{ provider: "google_calendar", status: "active" }]);
	family.getFamilyForProfile.mockResolvedValue({ id: 7 });
	jest.spyOn(console, "warn").mockImplementation(() => {});
	jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

// ---------------------------------------------------------------------------
// Registry validation — the untrusted-input boundary
// ---------------------------------------------------------------------------

describe("create_calendar_event params", () => {
	const action = registry.get("create_calendar_event");
	const normalize = (over) => action.normalize({ title: "Dentist", ...soon(), ...over });

	test("a well-formed event normalizes", () => {
		const p = normalize();
		expect(p.title).toBe("Dentist");
		expect(p.start).toBeTruthy();
		expect(p.end).toBeTruthy();
	});

	test("an offsetless start with no time_zone is refused, not guessed", () => {
		// The single most likely model output, and the most dangerous: "2pm" in
		// an unknown zone books the wrong hour silently.
		const { start, end } = local();
		expect(() => normalize({ start, end })).toThrow(/UTC offset|time_zone/);
	});

	test("an offsetless start IS accepted when a zone is supplied", () => {
		const { start, end } = local();
		const p = normalize({ start, end, time_zone: "America/New_York" });
		expect(p.time_zone).toBe("America/New_York");
		expect(p.start).toBe(start);
	});

	test("attendees are refused rather than dropped", () => {
		// Dropping them silently would create an event the person approved.
		// Refusing is right because the version they approved had guests in it,
		// and inviting people mails them.
		expect(() => normalize({ attendees: ["someone@example.com"] })).toThrow(/cannot invite/i);
		expect(() => normalize({ guests: ["someone@example.com"] })).toThrow(/cannot invite/i);
	});

	test("a model-chosen calendar is refused", () => {
		expect(() => normalize({ calendar_id: "family@group.calendar.google.com" })).toThrow(
			/primary calendar/i
		);
	});

	test("an event ending before it starts is refused", () => {
		const { start, end } = soon();
		expect(() => normalize({ start: end, end: start })).toThrow(/cannot end before/i);
	});

	test("a date a year out is refused", () => {
		const far = soon(24 * 400);
		expect(() => normalize(far)).toThrow(/too far in the future/i);
	});

	test("an event in the past is refused", () => {
		const past = soon(-72);
		expect(() => normalize(past)).toThrow(/in the past/i);
	});

	test("a title is required", () => {
		expect(() => action.normalize({ ...soon() })).toThrow(/title/i);
		expect(() => action.normalize({ title: "   ", ...soon() })).toThrow(/title/i);
	});

	test("an injected time_zone is rejected on shape", () => {
		const { start, end } = local();
		// The zone fails the shape check, which leaves the offsetless start
		// with nothing to be read in — so the whole proposal is refused
		// rather than booked in a zone nobody chose.
		expect(() =>
			normalize({ start, end, time_zone: "'; DROP TABLE athena_action; --" })
		).toThrow(/UTC offset|time_zone/);
	});

	test("an all-day event gets Google's exclusive end date", () => {
		const p = action.normalize({
			title: "Holiday",
			all_day: true,
			start: "2030-06-01",
			end: "2030-06-01",
		});
		// One day long: Google reads `end` as exclusive, so it must be the 2nd.
		expect(p).toMatchObject({ all_day: true, start: "2030-06-01", end: "2030-06-02" });
	});

	test("fields the registry does not vouch for cannot reach execute", () => {
		const p = normalize({ sendUpdates: "all", organizer: "someone@example.com", colorId: 3 });
		expect(Object.keys(p).sort()).toEqual(["end", "start", "title"]);
	});

	test("the summary names what the person is approving", () => {
		const p = normalize({ title: "Dentist", location: "Main St" });
		expect(action.summarize(p)).toMatch(/Dentist/);
		expect(action.summarize(p)).toMatch(/Main St/);
	});
});

describe("remember_fact params", () => {
	const action = registry.get("remember_fact");

	test("a known category normalizes", () => {
		expect(action.normalize({ category: "Routine", key: "gym", value: "Tuesdays" })).toEqual({
			category: "routine",
			key: "gym",
			value: "Tuesdays",
		});
	});

	test("an unknown category is refused, not coerced to 'other'", () => {
		// memory.js would silently coerce it. Coercion here would file a fact
		// under a category the person never saw on the card.
		expect(() => action.normalize({ category: "nonsense", key: "k", value: "v" })).toThrow(
			/Category must be one of/
		);
	});

	test("key and value are required", () => {
		expect(() => action.normalize({ category: "other", value: "v" })).toThrow(/key/i);
		expect(() => action.normalize({ category: "other", key: "k" })).toThrow(/value/i);
	});
});

// ---------------------------------------------------------------------------
// Gate 1 + 2: propose
// ---------------------------------------------------------------------------

describe("look_through_camera params", () => {
	const look = registry.get("look_through_camera");

	test("a look with no stated reason is refused", () => {
		// A camera that opens without a reason the person can read is not
		// something to ship, so the reason is the one required parameter.
		expect(() => look.normalize({})).toThrow(/reason/i);
		expect(() => look.normalize({ reason: "   " })).toThrow(/reason/i);
		expect(() => look.normalize({ reason: 42 })).toThrow(/reason/i);
		expect(() => look.normalize({ prefer: "front" })).toThrow(/reason/i);
	});

	test("an unrecognised camera hint is refused, not ignored", () => {
		// Dropping it silently would open a camera the person did not expect.
		expect(() => look.normalize({ reason: "ok", prefer: "rear" })).toThrow(/front/i);
		expect(() => look.normalize({ reason: "ok", prefer: "both" })).toThrow(/front/i);
	});

	test("accepts a reason alone, and both hints", () => {
		expect(look.normalize({ reason: "You asked what I think of it." })).toEqual({
			reason: "You asked what I think of it.",
		});
		expect(look.normalize({ reason: "ok", prefer: "FRONT" })).toEqual({
			reason: "ok",
			prefer: "front",
		});
		expect(look.normalize({ reason: "ok", prefer: "room" })).toEqual({
			reason: "ok",
			prefer: "room",
		});
	});

	test("the reason the person reads is the reason she gave", () => {
		expect(look.summarize({ reason: "You are showing me something." })).toBe(
			"Take a look through your camera: You are showing me something."
		);
	});

	test("it is not reversible, and the card must not imply otherwise", () => {
		// A look cannot be taken back, and a notable one becomes a memory.
		expect(look.reversible).toBe(false);
		expect(look.standing).toBe(true);
		expect(look.consentType).toBe("action_authority");
	});

	test("executing records a request rather than reaching a camera", async () => {
		lookRequests.create.mockResolvedValue({ uuid: "look-1" });
		const result = await look.execute(7, { reason: "ok", prefer: "front" }, { actionUuid: "act-1" });
		expect(lookRequests.create).toHaveBeenCalledWith(7, {
			reason: "ok",
			prefer: "front",
			actionUuid: "act-1",
		});
		expect(result.ref).toBe("look-1");
	});

	test("fails rather than queueing when she already has looks outstanding", async () => {
		// Several cameras opening at once the moment a device appears is what
		// the cap exists to prevent, so this must not silently succeed.
		lookRequests.create.mockResolvedValue(null);
		await expect(look.execute(7, { reason: "ok" }, {})).rejects.toThrow(/already has a look/i);
	});
});

describe("propose", () => {
	test("an unknown action id is dropped, never stored", async () => {
		const result = await actions.propose(PROFILE, 1, { id: "delete_everything", params: {} });
		expect(result).toBeNull();
		expect(pool.query).not.toHaveBeenCalled();
	});

	test("an action whose provider is not linked is dropped", async () => {
		credentials.list.mockResolvedValue([]);
		const result = await actions.propose(PROFILE, 1, {
			id: "create_calendar_event",
			params: { title: "Dentist", ...soon() },
		});
		expect(result).toBeNull();
	});

	test("a stale link (not active) does not count as linked", async () => {
		credentials.list.mockResolvedValue([
			{ provider: "google_calendar", status: "needs_reauth" },
		]);
		const result = await actions.propose(PROFILE, 1, {
			id: "create_calendar_event",
			params: { title: "Dentist", ...soon() },
		});
		expect(result).toBeNull();
	});

	test("without the family consent, the calendar action is not proposable", async () => {
		consent.hasConsentForProfile.mockResolvedValue(false);
		const result = await actions.propose(PROFILE, 1, {
			id: "create_calendar_event",
			params: { title: "Dentist", ...soon() },
		});
		expect(result).toBeNull();
	});

	test("invalid params are dropped without a row", async () => {
		const result = await actions.propose(PROFILE, 1, {
			id: "create_calendar_event",
			params: { title: "Dentist" }, // no start
		});
		expect(result).toBeNull();
		expect(pool.query).not.toHaveBeenCalledWith(
			expect.stringContaining("INSERT INTO athena_action"),
			expect.anything()
		);
	});

	test("a valid proposal is stored as pending, with the normalized params", async () => {
		pool.query.mockImplementation(async (sql) => {
			if (sql.includes("INSERT INTO athena_action\n")) return [{ affectedRows: 1 }];
			if (sql.includes("SELECT") && sql.includes("FROM athena_action WHERE uuid"))
				return [[actionRow()]];
			return [[], {}];
		});
		const result = await actions.propose(PROFILE, 9, {
			id: "create_calendar_event",
			params: { title: "Dentist", ...soon() },
			rationale: "You asked",
		});
		expect(result).toMatchObject({ status: "pending", action_id: "create_calendar_event" });

		const insert = pool.query.mock.calls.find((c) => c[0].includes("INSERT INTO athena_action\n"));
		const stored = JSON.parse(insert[1][4]);
		// What is stored is normalize()'s output, not the model's object.
		expect(Object.keys(stored).sort()).toEqual(["end", "start", "title"]);
		// 'pending' is a literal in the SQL, never a bindable parameter, so no
		// caller can insert a row that starts out already approved.
		expect(insert[0]).toContain("'pending'");
		expect(insert[1][7]).toBe(actions.PROPOSAL_TTL_MS / 1000);
	});

	test("nothing is proposed for a profileless session", async () => {
		expect(await actions.propose(null, 1, { id: "remember_fact", params: {} })).toBeNull();
		expect(pool.query).not.toHaveBeenCalled();
	});

	test("an unreadable credential list means no actions, not all actions", async () => {
		credentials.list.mockRejectedValue(new Error("db down"));
		expect(await actions.availableFor(PROFILE)).toEqual([]);
	});

	test("an unreadable consent means no actions", async () => {
		consent.hasConsentForProfile.mockRejectedValue(new Error("db down"));
		expect(await actions.availableFor(PROFILE)).toEqual([]);
	});
});

describe("attempt: saying why there is no card (2026-10-10)", () => {
	test("invalid params come back with normalize()'s own reason", async () => {
		const { proposal, rejected } = await actions.attempt(PROFILE, 1, {
			id: "create_calendar_event",
			params: { title: "Dentist" },
		});
		expect(proposal).toBeNull();
		expect(rejected).toMatchObject({ stage: "params", actionId: "create_calendar_event" });
		expect(rejected.reason).toMatch(/start/i);
	});

	test("an unknown or unavailable action says which", async () => {
		expect((await actions.attempt(PROFILE, 1, { id: "nope", params: {} })).rejected.stage).toBe("unknown");
		credentials.list.mockResolvedValue([]);
		const out = await actions.attempt(PROFILE, 1, { id: "create_calendar_event", params: {} });
		expect(out.rejected).toMatchObject({ stage: "unavailable", actionId: "create_calendar_event" });
	});

	test("a rejection writes nothing", async () => {
		await actions.attempt(PROFILE, 1, { id: "create_calendar_event", params: { title: "x" } });
		expect(pool.query).not.toHaveBeenCalledWith(expect.stringContaining("INSERT INTO athena_action"), expect.anything());
	});

	test("a standing execution that fails at the provider returns the failed card and the reason", async () => {
		pool.query.mockImplementation(async (sql) => {
			if (sql.includes("FROM athena_action_authority")) return [[{ id: 3, expires_at: null }]];
			if (sql.includes("INSERT INTO athena_action\n")) return [{ affectedRows: 1 }];
			if (sql.includes("SET status = 'executing'")) return [{ affectedRows: 1 }];
			if (sql.includes("SELECT action_id, params")) return [[actionRow()]];
			if (sql.includes("FROM athena_action WHERE uuid"))
				return [[actionRow({ status: "failed", error: "Calendar said no" })]];
			return [[], {}];
		});
		googleCalendar.createEvent.mockRejectedValue(new Error("Calendar said no"));
		const out = await actions.attempt(PROFILE, 1, {
			id: "create_calendar_event",
			params: { title: "Dentist", ...soon() },
		});
		expect(out.proposal).toMatchObject({ status: "failed" });
		expect(out.rejected).toMatchObject({ stage: "execute", reason: "Calendar said no" });
		// propose() keeps its old contract: the execution error is thrown.
		await expect(
			actions.propose(PROFILE, 1, { id: "create_calendar_event", params: { title: "Dentist", ...soon() } })
		).rejects.toThrow(/Calendar said no/);
	});
});

describe("supersedes: replacing a card (2026-10-10)", () => {
	const OLD = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
	function stored({ withdrawn = 1 } = {}) {
		pool.query.mockImplementation(async (sql) => {
			if (sql.includes("INSERT INTO athena_action\n")) return [{ affectedRows: 1 }];
			if (sql.includes("Replaced by a corrected proposal")) return [{ affectedRows: withdrawn }];
			if (sql.includes("FROM athena_action WHERE uuid")) return [[actionRow()]];
			return [[], {}];
		});
	}
	const corrected = (supersedes) => ({
		id: "create_calendar_event",
		params: { title: "Text your brother", ...soon() },
		supersedes,
	});

	test("the old card is withdrawn only after the new one exists, scoped to this person", async () => {
		stored();
		const out = await actions.propose(PROFILE, 1, corrected(OLD));
		expect(out.supersedes).toBe(OLD);
		const calls = pool.query.mock.calls.map((c) => c[0]);
		const insertAt = calls.findIndex((q) => q.includes("INSERT INTO athena_action\n"));
		const withdrawAt = calls.findIndex((q) => q.includes("Replaced by a corrected proposal"));
		expect(withdrawAt).toBeGreaterThan(insertAt);
		const withdraw = pool.query.mock.calls[withdrawAt];
		expect(withdraw[0]).toContain("status = 'pending'");
		expect(withdraw[0]).toContain("profile_id = ?");
		expect(withdraw[1]).toEqual([OLD, PROFILE]);
		expect(pool.query).toHaveBeenCalledWith(expect.stringContaining("athena_access_audit"), [PROFILE.toString(), "action_superseded", "create_calendar_event"]);
	});

	test("a rejected correction leaves the old card alone", async () => {
		stored();
		await actions.propose(PROFILE, 1, { id: "create_calendar_event", params: { title: "x" }, supersedes: OLD });
		expect(pool.query).not.toHaveBeenCalledWith(expect.stringContaining("Replaced by a corrected proposal"), expect.anything());
	});

	test("nothing to withdraw (not theirs, not pending, or not a uuid) changes nothing", async () => {
		stored({ withdrawn: 0 });
		expect((await actions.propose(PROFILE, 1, corrected(OLD))).supersedes).toBeUndefined();
		stored();
		expect((await actions.propose(PROFILE, 1, corrected("'; DROP TABLE x; --"))).supersedes).toBeUndefined();
		expect(pool.query).not.toHaveBeenCalledWith(expect.stringContaining("Replaced by"), [expect.stringContaining("DROP"), PROFILE]);
	});
});

describe("investigate_code (coding agents, 2026-10-09)", () => {
	const action = registry.get("investigate_code");
	const ctx = { profileId: PROFILE };
	const ok = { repo: "core_api", symptom: "The Jira card shows last month's tickets" };

	beforeEach(() => codeAgents.mayUse.mockResolvedValue(true));

	test("accepts a listed repo and a real symptom, and keeps nothing else", async () => {
		const p = await action.normalize({ ...ok, details: "Started Monday", title: "x", labels: ["y"] }, ctx);
		expect(p).toEqual({ ...ok, details: "Started Monday" });
		expect(action.standing).toBe(true);
	});

	test("refuses a repo that isn't on the list", async () => {
		await expect(action.normalize({ ...ok, repo: "o/core" }, ctx)).rejects.toThrow(/Repo must be one of/);
		await expect(action.normalize({ ...ok, repo: "../secrets" }, ctx)).rejects.toThrow(/Repo must be one of/);
		await expect(action.normalize({ ...ok, repo: "toString" }, ctx)).rejects.toThrow(/Repo must be one of/);
	});

	test("refuses an empty or token symptom", async () => {
		await expect(action.normalize({ repo: "core_api" }, ctx)).rejects.toThrow(/what is wrong/);
		await expect(action.normalize({ repo: "core_api", symptom: "bug" }, ctx)).rejects.toThrow(/what is wrong/);
	});

	test("refuses anyone not on the owner's list, at proposal and again at execution", async () => {
		codeAgents.mayUse.mockResolvedValue(false);
		await expect(action.normalize(ok, ctx)).rejects.toThrow(/not available/);
		await expect(action.normalize(ok, {})).rejects.toThrow(/not available/);
		await expect(action.execute(PROFILE, ok)).rejects.toThrow(/not available/);
		expect(codeAgents.openInvestigation).not.toHaveBeenCalled();
	});

	test("executes by opening the investigation and records its reference", async () => {
		codeAgents.openInvestigation.mockResolvedValue({ ref: "o/core#12", url: "https://x", number: 12 });
		expect(await action.execute(PROFILE, ok)).toEqual({ ref: "o/core#12", detail: null });
		expect(codeAgents.openInvestigation).toHaveBeenCalledWith(ok);
	});

	test("is only offered to people its own check allows", async () => {
		credentials.list.mockResolvedValue([]);
		consent.hasConsentForProfile.mockResolvedValue(true);
		codeAgents.mayUse.mockResolvedValue(false);
		expect((await actions.availableFor(PROFILE)).map((a) => a.id)).not.toContain("investigate_code");
		codeAgents.mayUse.mockResolvedValue(true);
		expect((await actions.availableFor(PROFILE)).map((a) => a.id)).toContain("investigate_code");
		codeAgents.mayUse.mockRejectedValue(new Error("secret manager down"));
		const offered = (await actions.availableFor(PROFILE)).map((a) => a.id);
		expect(offered).not.toContain("investigate_code");
		// A failing check removes only that action, never the others.
		expect(offered).toContain("remember_fact");
	});
});

describe("fix_code (code fixes, owner-authorized 2026-10-10)", () => {
	const action = registry.get("fix_code");
	const ctx = { profileId: PROFILE };
	const ok = { repo: "core_api", change: "Use the sprint's own date range in the Jira query instead of 30 days" };

	beforeEach(() => codeAgents.mayUse.mockResolvedValue(true));

	test("is never eligible for a standing approval, and says it can't be undone", async () => {
		expect(action.standing).toBe(false);
		expect(action.reversible).toBe(false);
		await expect(actions.grantAuthority(PROFILE, "fix_code")).rejects.toMatchObject({ code: "standing_not_allowed" });
	});

	test("accepts a listed repo and a specific change, defaulting to Claude, and keeps nothing else", async () => {
		const p = await action.normalize({ ...ok, branch: "main", merge: "now", files: ["x"] }, ctx);
		expect(p).toEqual({ ...ok, agent: "claude" });
		expect(await action.normalize({ ...ok, agent: "codex" }, ctx)).toMatchObject({ agent: "codex" });
	});

	test("keeps an investigation only from the same repository", async () => {
		expect(await action.normalize({ ...ok, investigation: "o/core#12" }, ctx)).toMatchObject({ investigation: "o/core#12" });
		await expect(action.normalize({ ...ok, investigation: "o/companion#3" }, ctx)).rejects.toThrow(/same repository/);
		await expect(action.normalize({ ...ok, investigation: "someone/else#1" }, ctx)).rejects.toThrow(/same repository/);
		await expect(action.normalize({ ...ok, investigation: "not a ref" }, ctx)).rejects.toThrow(/same repository/);
	});

	test("refuses an unlisted repo, a vague change, or an unknown agent", async () => {
		await expect(action.normalize({ ...ok, repo: "o/core" }, ctx)).rejects.toThrow(/Repo must be one of/);
		await expect(action.normalize({ ...ok, change: "fix it" }, ctx)).rejects.toThrow(/exactly what to change/);
		await expect(action.normalize({ ...ok, agent: "gpt" }, ctx)).rejects.toThrow(/Agent must be/);
	});

	test("refuses anyone not on the owner's list, at proposal and at execution", async () => {
		codeAgents.mayUse.mockResolvedValue(false);
		await expect(action.normalize(ok, ctx)).rejects.toThrow(/not available/);
		await expect(action.execute(PROFILE, { ...ok, agent: "claude" })).rejects.toThrow(/not available/);
		expect(codeAgents.openFix).not.toHaveBeenCalled();
	});

	test("executes by opening the fix and records its reference", async () => {
		codeAgents.openFix.mockResolvedValue({ ref: "o/core#13", url: "https://x", number: 13 });
		expect(await action.execute(PROFILE, { ...ok, agent: "claude" })).toEqual({ ref: "o/core#13", detail: null });
		expect(codeAgents.openFix).toHaveBeenCalledWith({ ...ok, agent: "claude" });
	});

	test("a vague change tells the model which field to fill, and the person something plain", async () => {
		const err = await action.normalize({ repo: "core_api", symptom: "Reduce the top margin above the greeting" }, ctx).catch((e) => e);
		expect(err.message).toMatch(/^Say exactly what to change/);
		expect(err.message).not.toMatch(/params|symptom|investigate_code/);
		expect(err.hint).toMatch(/params\.change/);
		expect(err.hint).toMatch(/investigate_code/);
	});

	test("its card says it merges and deploys by itself", () => {
		expect(action.summarize({ ...ok, agent: "claude" })).toMatch(/merges and deploys by itself/);
	});
});

// ---------------------------------------------------------------------------
// Gate 3 + 4: confirm
// ---------------------------------------------------------------------------

describe("confirm", () => {
	/** Claim wins, row comes back, provider succeeds. */
	function happyPath({ claimed = 1, row = actionRow() } = {}) {
		pool.query.mockImplementation(async (sql) => {
			if (sql.includes("SET status = 'executing'")) return [{ affectedRows: claimed }];
			if (sql.includes("SELECT action_id, params")) return [[row]];
			if (sql.includes("FROM athena_action WHERE uuid"))
				return [[{ ...row, status: "done", result_ref: "evt_1" }]];
			return [[], {}];
		});
	}

	test("live access is re-checked before anything else", async () => {
		access.assertModelAccess.mockRejectedValue(
			Object.assign(new Error("Guardian access or owner approval required"), { status: 403 })
		);
		happyPath();
		await expect(actions.confirm(PROFILE, UUID)).rejects.toThrow(/access/i);
		// Nothing was claimed, so nothing can have executed.
		expect(googleCalendar.createEvent).not.toHaveBeenCalled();
		const claimed = pool.query.mock.calls.some((c) => c[0].includes("SET status = 'executing'"));
		expect(claimed).toBe(false);
	});

	test("a granted access check leads to exactly one provider call", async () => {
		happyPath();
		googleCalendar.createEvent.mockResolvedValue({ ref: "evt_1", html_link: "https://cal" });
		const result = await actions.confirm(PROFILE, UUID);
		expect(googleCalendar.createEvent).toHaveBeenCalledTimes(1);
		expect(result).toMatchObject({ status: "done", result_ref: "evt_1" });
	});

	test("the claim is guarded on status AND expiry AND owner", async () => {
		happyPath();
		googleCalendar.createEvent.mockResolvedValue({ ref: "evt_1" });
		await actions.confirm(PROFILE, UUID);
		const claim = pool.query.mock.calls.find((c) => c[0].includes("SET status = 'executing'"));
		expect(claim[0]).toContain("status = 'pending'");
		expect(claim[0]).toContain("expires_at > NOW()");
		expect(claim[0]).toContain("profile_id = ?");
		expect(claim[1]).toContain(PROFILE);
	});

	test("a spoken approval runs the same gates and is recorded as verbal", async () => {
		happyPath();
		googleCalendar.createEvent.mockResolvedValue({ ref: "evt_1" });
		await actions.confirmVerbal(PROFILE, UUID);
		const claim = pool.query.mock.calls.find((c) => c[0].includes("SET status = 'executing'"));
		expect(claim[0]).toContain("status = 'pending'");
		expect(claim[1][0]).toBe("verbal");
		expect(access.assertModelAccess).toHaveBeenCalled();
		const audited = pool.query.mock.calls.some((c) => c[0].includes("athena_access_audit") && c[1].includes("action_verbal_approval"));
		expect(audited).toBe(true);
		expect(googleCalendar.createEvent).toHaveBeenCalledTimes(1);
	});

	test("a spoken approval still loses to access being revoked", async () => {
		access.assertModelAccess.mockRejectedValue(Object.assign(new Error("Guardian access or owner approval required"), { status: 403 }));
		happyPath();
		await expect(actions.confirmVerbal(PROFILE, UUID)).rejects.toThrow(/access/i);
		expect(googleCalendar.createEvent).not.toHaveBeenCalled();
	});

	test("a second press loses the race and executes nothing", async () => {
		// affectedRows 0 is what the database says when another request already
		// moved the row out of pending.
		happyPath({ claimed: 0 });
		await expect(actions.confirm(PROFILE, UUID)).rejects.toMatchObject({ code: "not_pending" });
		expect(googleCalendar.createEvent).not.toHaveBeenCalled();
	});

	test("someone else's proposal is indistinguishable from a missing one", async () => {
		pool.query.mockImplementation(async (sql) => {
			if (sql.includes("SET status = 'executing'")) return [{ affectedRows: 0 }];
			return [[], {}]; // get() finds nothing: not theirs
		});
		await expect(actions.confirm(PROFILE, UUID)).rejects.toThrow("No such request");
	});

	test("an action id that has left the registry fails closed", async () => {
		happyPath({ row: actionRow({ action_id: "retired_action" }) });
		await expect(actions.confirm(PROFILE, UUID)).rejects.toMatchObject({
			code: "unknown_action",
		});
		const settle = pool.query.mock.calls.find((c) => c[0].includes("SET status = ?, result_ref"));
		expect(settle[1][0]).toBe("failed");
	});

	test("a provider failure marks the row failed and re-throws", async () => {
		happyPath();
		googleCalendar.createEvent.mockRejectedValue(
			Object.assign(new Error("re-link Google Calendar"), { code: "needs_reauth" })
		);
		await expect(actions.confirm(PROFILE, UUID)).rejects.toMatchObject({ code: "needs_reauth" });
		const settle = pool.query.mock.calls.find((c) => c[0].includes("SET status = ?, result_ref"));
		expect(settle[1][0]).toBe("failed");
		expect(settle[1][2]).toMatch(/re-link/);
	});

	test("every execution writes an audit row", async () => {
		happyPath();
		googleCalendar.createEvent.mockResolvedValue({ ref: "evt_1" });
		await actions.confirm(PROFILE, UUID);
		const audits = pool.query.mock.calls.filter((c) =>
			c[0].includes("INSERT INTO athena_access_audit")
		);
		expect(audits.map((a) => a[1][1])).toContain("action_executed");
	});

	test("an audit write that fails does not undo a completed execution", async () => {
		pool.query.mockImplementation(async (sql) => {
			if (sql.includes("INSERT INTO athena_access_audit")) throw new Error("audit table gone");
			if (sql.includes("SET status = 'executing'")) return [{ affectedRows: 1 }];
			if (sql.includes("SELECT action_id, params")) return [[actionRow()]];
			if (sql.includes("FROM athena_action WHERE uuid"))
				return [[actionRow({ status: "done", result_ref: "evt_1" })]];
			return [[], {}];
		});
		googleCalendar.createEvent.mockResolvedValue({ ref: "evt_1" });
		const result = await actions.confirm(PROFILE, UUID);
		expect(result.status).toBe("done");
		expect(console.error).toHaveBeenCalledWith(
			expect.stringContaining("AUDIT WRITE FAILED"),
			expect.anything(),
			expect.anything(),
			expect.anything()
		);
	});

	test("remember_fact records 'ai' provenance, a value memory.js accepts", async () => {
		pool.query.mockImplementation(async (sql) => {
			if (sql.includes("SET status = 'executing'")) return [{ affectedRows: 1 }];
			if (sql.includes("SELECT action_id, params"))
				return [
					[
						{
							action_id: "remember_fact",
							params: JSON.stringify({ category: "routine", key: "gym", value: "Tuesdays" }),
						},
					],
				];
			if (sql.includes("FROM athena_action WHERE uuid"))
				return [[actionRow({ action_id: "remember_fact", status: "done" })]];
			return [[], {}];
		});
		memory.upsertMemoryForProfile.mockResolvedValue({ uuid: "mem-1" });
		await actions.confirm(PROFILE, UUID, { familyId: 7 });
		expect(memory.upsertMemoryForProfile).toHaveBeenCalledWith(
			PROFILE,
			7,
			expect.objectContaining({ source: "ai", key: "gym" })
		);
	});
});

// ---------------------------------------------------------------------------
// Standing approvals
// ---------------------------------------------------------------------------

describe("standing approvals", () => {
	test("a standing authority executes inline, recorded as 'standing'", async () => {
		pool.query.mockImplementation(async (sql) => {
			if (sql.includes("FROM athena_action_authority")) return [[{ id: 3, expires_at: null }]];
			if (sql.includes("INSERT INTO athena_action\n")) return [{ affectedRows: 1 }];
			if (sql.includes("SET status = 'executing'")) return [{ affectedRows: 1 }];
			if (sql.includes("SELECT action_id, params")) return [[actionRow()]];
			if (sql.includes("FROM athena_action WHERE uuid"))
				return [[actionRow({ status: "done", approval: "standing" })]];
			return [[], {}];
		});
		googleCalendar.createEvent.mockResolvedValue({ ref: "evt_1" });
		const result = await actions.propose(PROFILE, 1, {
			id: "create_calendar_event",
			params: { title: "Dentist", ...soon() },
		});
		expect(result).toMatchObject({ status: "done", approval: "standing" });

		const claim = pool.query.mock.calls.find((c) => c[0].includes("SET status = 'executing'"));
		expect(claim[1][0]).toBe("standing");
		expect(claim[1][1]).toBe(3); // the authority is named on the row
	});

	test("askFirst asks with a card even under a standing authority", async () => {
		pool.query.mockImplementation(async (sql) => {
			if (sql.includes("FROM athena_action_authority")) return [[{ id: 3, expires_at: null }]];
			if (sql.includes("INSERT INTO athena_action\n")) return [{ affectedRows: 1 }];
			if (sql.includes("FROM athena_action WHERE uuid")) return [[actionRow()]];
			return [[], {}];
		});
		const { proposal } = await actions.attempt(PROFILE, 1, { id: "create_calendar_event", params: { title: "Dentist", ...soon() } }, { askFirst: true });
		expect(proposal.status).toBe("pending");
		expect(pool.query.mock.calls.some((c) => c[0].includes("SET status = 'executing'"))).toBe(false);
	});

	test("a standing authority does NOT skip the live access check", async () => {
		access.assertModelAccess.mockRejectedValue(new Error("denied"));
		pool.query.mockImplementation(async (sql) => {
			if (sql.includes("FROM athena_action_authority")) return [[{ id: 3, expires_at: null }]];
			if (sql.includes("INSERT INTO athena_action\n")) return [{ affectedRows: 1 }];
			return [[], {}];
		});
		// propose() lets the execution error out; the row stays pending, so the
		// person can still approve it by hand later.
		await expect(
			actions.propose(PROFILE, 1, {
				id: "create_calendar_event",
				params: { title: "Dentist", ...soon() },
			})
		).rejects.toThrow(/denied/);
		expect(googleCalendar.createEvent).not.toHaveBeenCalled();
	});

	test("a revoked authority is not live", async () => {
		pool.query.mockResolvedValue([[], {}]);
		expect(await actions.liveAuthority(PROFILE, "create_calendar_event")).toBeNull();
		const q = pool.query.mock.calls[0][0];
		expect(q).toContain("revoked_at IS NULL");
		expect(q).toContain("expires_at IS NULL OR expires_at > NOW()");
	});

	test("granting requires the action's consent", async () => {
		consent.hasConsentForProfile.mockResolvedValue(false);
		await expect(actions.grantAuthority(PROFILE, "create_calendar_event")).rejects.toMatchObject(
			{ code: "consent_required" }
		);
	});

	test("granting an unknown action is refused", async () => {
		await expect(actions.grantAuthority(PROFILE, "nope")).rejects.toMatchObject({
			code: "unknown_action",
		});
	});

	test("the granter is the caller's own profile, never a body field", async () => {
		pool.query.mockResolvedValue([[], {}]);
		await actions.grantAuthority(PROFILE, "remember_fact");
		const insert = pool.query.mock.calls.find((c) =>
			c[0].includes("INSERT INTO athena_action_authority")
		);
		// profile_id, action_id, granted_by, expires_at
		expect(insert[1][0]).toBe(PROFILE);
		expect(insert[1][2]).toBe(PROFILE);
	});
});

// ---------------------------------------------------------------------------
// Repeats — the same request twice is done once (2026-10-11)
// ---------------------------------------------------------------------------

describe("repeats", () => {
	const REPEAT_SQL = "AND created_at > DATE_SUB(NOW(), INTERVAL ? HOUR)";
	const when = soon(3, 2.5);

	/** Earlier rows the repeat check finds, plus a live standing authority. */
	function withEarlier(rows) {
		pool.query.mockImplementation(async (sql) => {
			if (sql.includes(REPEAT_SQL)) return [rows];
			if (sql.includes("FROM athena_action_authority")) return [[{ id: 3, expires_at: null }]];
			return [[], {}];
		});
	}
	const inserted = () => pool.query.mock.calls.some((c) => c[0].includes("INSERT INTO athena_action\n"));

	test("'yes please' after a standing execution does not add the event again", async () => {
		// The conversation that prompted this: the first reply had already added
		// it with a location; the second proposal left the location out.
		withEarlier([
			actionRow({
				status: "done",
				approval: "standing",
				params: JSON.stringify({ title: "Taylor's house", ...when, location: "Taylor's house" }),
			}),
		]);
		const outcome = await actions.attempt(PROFILE, 1, {
			id: "create_calendar_event",
			params: { title: "Going to Taylor's house", ...when },
		});
		expect(outcome).toMatchObject({ proposal: null, rejected: null, repeat: { uuid: UUID, status: "done" } });
		expect(inserted()).toBe(false);
		expect(googleCalendar.createEvent).not.toHaveBeenCalled();
	});

	test("the same title at another time is a new event", async () => {
		withEarlier([actionRow({ status: "done", params: JSON.stringify({ title: "Taylor's house", ...when }) })]);
		pool.query.mockImplementation(async (sql) => {
			if (sql.includes(REPEAT_SQL)) return [[actionRow({ status: "done", params: JSON.stringify({ title: "Taylor's house", ...when }) })]];
			if (sql.includes("FROM athena_action WHERE uuid")) return [[actionRow()]];
			return [[], {}];
		});
		const outcome = await actions.attempt(PROFILE, 1, {
			id: "create_calendar_event",
			params: { title: "Taylor's house", ...soon(27, 2.5) },
		});
		expect(outcome.repeat).toBeUndefined();
		expect(inserted()).toBe(true);
	});

	test("the same time written in a zone instead of an offset is still a repeat", async () => {
		const at = { start: "2026-12-01T13:30:00-05:00", end: "2026-12-01T16:00:00-05:00" };
		withEarlier([actionRow({ status: "done", params: JSON.stringify({ title: "Dentist", ...at }) })]);
		jest.useFakeTimers({ now: new Date("2026-11-30T12:00:00Z"), doNotFake: ["nextTick", "setImmediate"] });
		try {
			const outcome = await actions.attempt(PROFILE, 1, {
				id: "create_calendar_event",
				params: { title: "dentist", start: "2026-12-01T13:30:00", end: "2026-12-01T16:00:00", time_zone: "America/New_York" },
			});
			expect(outcome.repeat).toMatchObject({ status: "done" });
		} finally {
			jest.useRealTimers();
		}
	});

	test("a reworded investigation into the same repo is not a second issue", async () => {
		codeAgents.mayUse.mockResolvedValue(true);
		withEarlier([
			actionRow({
				action_id: "investigate_code",
				status: "done",
				params: JSON.stringify({ repo: "core_api", symptom: "The weather card shows yesterday's forecast" }),
			}),
		]);
		const outcome = await actions.attempt(PROFILE, 1, {
			id: "investigate_code",
			params: { repo: "core_api", symptom: "Weather card is showing yesterday's forecast again" },
		});
		expect(outcome.repeat).toMatchObject({ status: "done" });
		expect(codeAgents.openInvestigation).not.toHaveBeenCalled();
	});

	test("a different problem in the same repo is a new investigation", async () => {
		codeAgents.mayUse.mockResolvedValue(true);
		pool.query.mockImplementation(async (sql) => {
			if (sql.includes(REPEAT_SQL))
				return [[actionRow({ action_id: "investigate_code", status: "done", params: JSON.stringify({ repo: "core_api", symptom: "The weather card shows yesterday's forecast" }) })]];
			if (sql.includes("FROM athena_action WHERE uuid")) return [[actionRow({ action_id: "investigate_code" })]];
			return [[], {}];
		});
		const outcome = await actions.attempt(PROFILE, 1, {
			id: "investigate_code",
			params: { repo: "core_api", symptom: "Place reminders never fire when I get home" },
		});
		expect(outcome.repeat).toBeUndefined();
		expect(inserted()).toBe(true);
	});

	test("the repeat check only counts live, pending or done rows", async () => {
		await actions.attempt(PROFILE, 1, { id: "create_calendar_event", params: { title: "Dentist", ...when } });
		const check = pool.query.mock.calls.find((c) => c[0].includes(REPEAT_SQL));
		expect(check[0]).toMatch(/status IN \('executing', 'done'\) OR \(status = 'pending' AND expires_at > NOW\(\)\)/);
		expect(check[1]).toEqual([PROFILE, "create_calendar_event", actions.REPEAT_WINDOW_HOURS]);
	});

	test("propose() hands back the earlier one, so the email panel isn't told it failed", async () => {
		withEarlier([actionRow({ status: "done" })]);
		const result = await actions.propose(PROFILE, null, { id: "create_calendar_event", params: JSON.parse(actionRow().params) });
		expect(result).toMatchObject({ uuid: UUID, status: "done" });
	});

	test("the prompt says what is already done and which actions run without asking", () => {
		const block = actions.promptBlock([registry.get("create_calendar_event")], { standing: ["create_calendar_event"] });
		expect(block).toMatch(/standing approval.*DOES it/s);
		expect(actions.promptBlock([registry.get("create_calendar_event")])).not.toMatch(/standing approval for this/);
		const recent = actions.recentBlock([
			{ status: "done", summary: 'Add "Taylor\'s house" to your calendar', created_at: new Date() },
			{ status: "declined", summary: "Not this one", created_at: new Date() },
			{ status: "done", summary: "Too old", created_at: new Date(Date.now() - 7 * 3600000) },
		]);
		expect(recent).toMatch(/Taylor's house/);
		expect(recent).not.toMatch(/Not this one|Too old/);
		expect(actions.recentBlock([])).toBeNull();
	});
});

// ---------------------------------------------------------------------------
// Decline, expiry, prompt block
// ---------------------------------------------------------------------------

describe("decline and expiry", () => {
	test("a decline is recorded, not deleted", async () => {
		pool.query.mockImplementation(async (sql) => {
			if (sql.includes("SET status = 'declined'")) return [{ affectedRows: 1 }];
			if (sql.includes("FROM athena_action WHERE uuid"))
				return [[actionRow({ status: "declined" })]];
			return [[], {}];
		});
		const result = await actions.decline(PROFILE, UUID);
		expect(result.status).toBe("declined");
		// The audit names the action, not the proposal uuid, so a scan of the
		// access audit reads the same way for a refusal as for an execution.
		const audits = pool.query.mock.calls.filter((c) =>
			c[0].includes("INSERT INTO athena_access_audit")
		);
		expect(audits[0][1]).toEqual([
			String(PROFILE),
			"action_declined",
			"create_calendar_event",
		]);
		expect(
			pool.query.mock.calls.some((c) => c[0].includes("DELETE FROM athena_action"))
		).toBe(false);
	});

	test("declining something already decided is refused", async () => {
		pool.query.mockResolvedValue([{ affectedRows: 0 }]);
		await expect(actions.decline(PROFILE, UUID)).rejects.toMatchObject({ code: "not_pending" });
	});

	test("expireStale only touches pending rows that are past due", async () => {
		pool.query.mockResolvedValue([{ affectedRows: 4 }]);
		expect(await actions.expireStale()).toBe(4);
		const sql = pool.query.mock.calls[0][0];
		expect(sql).toContain("status = 'pending'");
		expect(sql).toContain("expires_at <= NOW()");
	});

	test("listPending hides expired rows", async () => {
		pool.query.mockResolvedValue([[], {}]);
		await actions.listPending(PROFILE);
		expect(pool.query.mock.calls[0][0]).toContain("expires_at > NOW()");
	});
});

describe("promptBlock", () => {
	test("no available actions means no block at all", () => {
		expect(actions.promptBlock([])).toBeNull();
		expect(actions.promptBlock(null)).toBeNull();
	});

	test("the block tells her she cannot execute, and names each action", () => {
		const block = actions.promptBlock(registry.ACTIONS);
		expect(block).toMatch(/cannot perform any of these yourself/i);
		expect(block).toMatch(/never claim it is done/i);
		for (const action of registry.ACTIONS) expect(block).toContain(action.id);
	});

	test("it caps her at one proposal per reply", () => {
		expect(actions.promptBlock(registry.ACTIONS)).toMatch(/at most ONE action per reply/i);
	});

	test("it tells her to offer before proposing, and never to stop at \"I can't\"", () => {
		const block = actions.promptBlock(registry.ACTIONS);
		expect(block).toMatch(/Offer first, then propose/);
		expect(block).toMatch(/Never leave them at "I can't"/);
	});

	test("each action's alternatives are shown with it", () => {
		const block = actions.promptBlock(registry.ACTIONS.filter((a) => a.id === "remind_at_place"));
		expect(block).toMatch(/If this doesn't fit: .*remind_at_time/);
	});
});

describe("pendingBlock", () => {
	test("nothing pending means no block", () => {
		expect(actions.pendingBlock([])).toBeNull();
		expect(actions.pendingBlock(null)).toBeNull();
	});

	test("names each waiting card by uuid and its stored summary", () => {
		const block = actions.pendingBlock([
			{ uuid: UUID, action_id: "create_calendar_event", summary: 'Add "Text your brother" at 7:00 pm' },
		]);
		expect(block).toContain(UUID);
		expect(block).toContain('Add "Text your brother" at 7:00 pm');
		expect(block).toMatch(/supersedes/);
	});
});

describe("the reply schema's params (2026-10-04)", () => {
	// Gemini structured output fills an object with no declared properties as
	// {} — every chat proposal arrived empty until params were spelled out.
	const schema = registry.paramsSchema();

	test("actions added since the schema filled up take one JSON string, checked like any other", async () => {
		const action = { jsonParams: true };
		expect(schema.properties.params_json).toEqual({ type: "string" });
		expect(registry.withJsonParams(action, { params_json: '{"food_entry":"lasagna"}' })).toEqual({ food_entry: "lasagna" });
		expect(registry.withJsonParams(action, { food_entry: "lasagna" })).toEqual({ food_entry: "lasagna" });
		for (const bad of ["", "nope", "[1]", "null", '"x"']) expect(() => registry.withJsonParams(action, { params_json: bad })).toThrow("one JSON object");
		// An action with its own fields never reads it.
		expect(registry.withJsonParams({}, { params_json: '{"a":1}' })).toEqual({ params_json: '{"a":1}' });
		expect(actions.promptBlock([registry.get("log_symptom")])).toContain("params.params_json");
		// Past roughly this many, Gemini refuses the whole reply schema (measured
		// 2026-12-12). A new action belongs in jsonParams, not in a higher number.
		expect(Object.keys(schema.properties).length).toBeLessThanOrEqual(150);
	});

	test("names every param every other action declares, so the model can write them", () => {
		for (const action of registry.ACTIONS.filter((a) => !a.jsonParams)) {
			for (const name of Object.keys(action.params)) {
				expect(schema.properties[name]).toBeDefined();
			}
		}
		expect(Object.keys(schema.properties).length).toBeGreaterThan(0);
	});

	test("requires none of them — normalize() decides, per action", () => {
		expect(schema.required).toBeUndefined();
	});

	test("types follow what normalize() reads", () => {
		expect(schema.properties.all_day.type).toBe("boolean");
		expect(schema.properties.email_triage_uuids.type).toBe("array");
		expect(schema.properties.items.type).toBe("array");
		expect(schema.properties.reminder.type).toBe("string");
	});

	// Gemini writes fields in a fixed order and can't go back for an earlier one
	// (2026-10-11): alphabetical order made fix_code put its change in `value`
	// and remind_at_time put its time there too.
	test("orders the fields so every action's own params come in its own order", () => {
		expect(schema.propertyOrdering.sort()).toEqual(Object.keys(schema.properties).sort());
		const order = registry.paramsSchema().propertyOrdering;
		for (const action of registry.ACTIONS.filter((a) => !a.jsonParams)) {
			const positions = Object.keys(action.params).map((n) => order.indexOf(n));
			expect({ id: action.id, inOrder: positions.every((p, i) => i === 0 || p > positions[i - 1]) }).toEqual({
				id: action.id,
				inOrder: true,
			});
		}
	});

	test("closes the sets a model would otherwise invent values for", () => {
		expect(schema.properties.repo.enum).toEqual(Object.keys(codeAgents.REPOS));
		expect(schema.properties.agent.enum).toEqual(["claude", "codex"]);
	});
});

describe("media_control (YouTube Music on the phone)", () => {
	const action = registry.get("media_control");

	test("accepts exactly the six buttons and nothing else", async () => {
		for (const control of ["play", "pause", "next", "previous", "volume_up", "volume_down"]) {
			expect(action.normalize({ control })).toEqual({ control });
		}
		for (const control of ["stop", "play_playlist", "seek", "", null, "next; rm -rf"]) {
			await expect(Promise.resolve().then(() => action.normalize({ control }))).rejects.toMatchObject({
				code: "invalid_action_params",
			});
		}
		// A field it doesn't declare never reaches execute().
		expect(action.normalize({ control: "NEXT", package: "com.evil", query: "x" })).toEqual({ control: "next" });
	});

	test("is standing-eligible, reversible, and marked for the phone's instant path", () => {
		expect(action.standing).toBe(true);
		expect(action.reversible).toBe(true);
		expect(action.deviceInstant).toBe(true);
		expect(actions.DEVICE_INSTANT.has("media_control")).toBe(true);
	});

	test("the phone's instant path is media_control and nothing else", () => {
		expect([...actions.DEVICE_INSTANT]).toEqual(["media_control"]);
		const marked = registry.ACTIONS.filter((a) => a.deviceInstant).map((a) => a.id);
		expect(marked).toEqual(["media_control"]);
	});

	test("execute pushes the one control to the phone, and fails honestly when no phone answers", async () => {
		await expect(action.execute(PROFILE, { control: "pause" })).resolves.toEqual({ ref: "pause", detail: null });
		expect(push.sendMediaControl).toHaveBeenCalledWith(PROFILE, "pause");
		push.sendMediaControl.mockResolvedValueOnce({ asked: 0 });
		await expect(action.execute(PROFILE, { control: "next" })).rejects.toThrow(/couldn't be reached/);
	});

	test("is only offered to someone with a reachable phone", async () => {
		push.hasReachablePhone.mockResolvedValueOnce(false);
		const offered = (await actions.availableFor(PROFILE)).map((a) => a.id);
		expect(offered).not.toContain("media_control");
	});
});

describe("reportDeviceExecution (done on the phone, recorded after)", () => {
	const inserted = () => pool.query.mock.calls.find((c) => c[0].includes("INSERT INTO athena_action"));
	const audited = () =>
		pool.query.mock.calls.filter((c) => c[0].includes("athena_access_audit")).map((c) => c[1][1]);

	test("with a live standing approval: recorded done, standing, naming the authority", async () => {
		pool.query.mockImplementation(async (sql) => {
			if (sql.includes("FROM athena_action_authority")) return [[{ id: 9, expires_at: null }]];
			if (sql.includes("FROM athena_action WHERE uuid"))
				return [[actionRow({ action_id: "media_control", status: "done", approval: "standing" })]];
			return [{ affectedRows: 1 }];
		});
		const { approved } = await actions.reportDeviceExecution(PROFILE, "media_control", { control: "next" });
		expect(approved).toBe(true);
		const args = inserted()[1];
		expect(args).toContain("standing");
		expect(args).toContain(9);
		expect(args).toContain(JSON.stringify({ control: "next" }));
		expect(audited()).toEqual(["action_device_executed"]);
	});

	test("without one: still recorded (it happened), but as unapproved, with its own audit line", async () => {
		pool.query.mockImplementation(async (sql) => {
			if (sql.includes("FROM athena_action_authority")) return [[]];
			return [{ affectedRows: 1 }];
		});
		const { approved } = await actions.reportDeviceExecution(PROFILE, "media_control", { control: "pause" });
		expect(approved).toBe(false);
		const args = inserted()[1];
		expect(args).toContain("unapproved");
		expect(args).not.toContain("standing");
		expect(args).toContain("Done on the phone without a live standing approval");
		expect(audited()).toEqual(["action_device_unapproved"]);
	});

	test("refuses every other action, even standing-eligible ones, and writes nothing", async () => {
		for (const id of ["create_calendar_event", "set_porch_light", "fix_code", "nope"]) {
			await expect(actions.reportDeviceExecution(PROFILE, id, {})).rejects.toMatchObject({
				status: 403,
				code: "not_device_instant",
			});
		}
		expect(inserted()).toBeUndefined();
	});

	test("refuses params normalize() won't vouch for, and writes nothing", async () => {
		await expect(
			actions.reportDeviceExecution(PROFILE, "media_control", { control: "delete_library" })
		).rejects.toMatchObject({ status: 400 });
		expect(inserted()).toBeUndefined();
	});

	test("a stale or future timestamp is recorded as now, not as claimed", async () => {
		pool.query.mockImplementation(async (sql) => {
			if (sql.includes("FROM athena_action_authority")) return [[{ id: 9 }]];
			return [{ affectedRows: 1 }];
		});
		const before = Date.now();
		await actions.reportDeviceExecution(PROFILE, "media_control", { control: "play" }, { at: "2020-01-01T00:00:00Z" });
		const stamps = inserted()[1].filter((v) => v instanceof Date);
		expect(stamps.length).toBeGreaterThan(0);
		for (const d of stamps) expect(d.getTime()).toBeGreaterThanOrEqual(before - 5);

		pool.query.mockClear();
		await actions.reportDeviceExecution(PROFILE, "media_control", { control: "play" }, {
			at: new Date(Date.now() + 3600_000).toISOString(),
		});
		for (const d of inserted()[1].filter((v) => v instanceof Date)) expect(d.getTime()).toBeLessThanOrEqual(Date.now() + 5);
	});
});
