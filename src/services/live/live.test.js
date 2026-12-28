jest.mock("../llm/adapters/gemini", () => ({ liveToken: jest.fn() }));
jest.mock("../needs", () => {
	const actual = jest.requireActual("../needsSchema");
	return {
		SOURCES: actual.SOURCE_IDS.map((id) => ({ id, doc: `doc for ${id}` })),
		available: jest.fn(),
		clean: jest.fn(),
		fetch: jest.fn(),
	};
});
jest.mock("../message", () => ({ getMessages: jest.fn(), addMessage: jest.fn() }));
jest.mock("../memoryStore", () => ({ afterTurn: jest.fn() }));
jest.mock("../memory", () => ({ getMemorySummaryForProfileId: jest.fn() }));
jest.mock("../audience", () => ({ audienceForSession: jest.fn(), memoryEnabledForProfile: jest.fn() }));
jest.mock("../selfKnowledge", () => ({ buildCapabilityBlock: jest.fn(() => "# What I can actually do\n- things") }));
jest.mock("../actions", () => ({ availableFor: jest.fn(), attempt: jest.fn(), confirmVerbal: jest.fn() }));
jest.mock("../location", () => ({ getPref: jest.fn(async () => ({ enabled: false })) }));
jest.mock("../llm/telemetry", () => ({ recordCall: jest.fn() }));
jest.mock("../whereabouts", () => ({ buildContext: jest.fn() }));
jest.mock("./sources", () => ({
	IDS: ["missions", "property"],
	available: jest.fn(async () => []),
	docFor: (id) => (["missions", "property"].includes(id) ? `doc for ${id}` : null),
	fetch: jest.fn(async (_p, asked) => asked.map((n) => `# ${n.source} block`)),
}));
jest.mock("../../helpers/db", () => ({ query: jest.fn(async () => [[{ full_name: "Sam Rivers" }]]) }));

const gemini = require("../llm/adapters/gemini");
const needs = require("../needs");
const messageService = require("../message");
const memoryStore = require("../memoryStore");
const { getMemorySummaryForProfileId } = require("../memory");
const audience = require("../audience");
const { CORE_MISSION } = require("../../security/mission");
const actions = require("../actions");
const location = require("../location");
const whereabouts = require("../whereabouts");
const liveSources = require("./sources");
const live = require(".");

const SESSION = { id: 11, uuid: "s-1", profile_id: 7, mode: "companion" };

beforeEach(() => {
	jest.clearAllMocks();
	audience.audienceForSession.mockResolvedValue("adult");
	audience.memoryEnabledForProfile.mockResolvedValue(true);
	needs.available.mockResolvedValue(["calendar", "weather", "web"]);
	getMemorySummaryForProfileId.mockResolvedValue([{ category: "family", key: "dog", value: "Wynter" }]);
	messageService.getMessages.mockResolvedValue([
		{ is_human: 1, text: "Morning" },
		{ is_human: 0, text: "Morning, Sam." },
	]);
	actions.availableFor.mockResolvedValue([{ id: "add_calendar_event", describe: "Add an event.", params: { title: "the title" } }]);
	gemini.liveToken.mockResolvedValue({ token: "auth_tokens/abc", expiresAt: "2026-11-28T12:30:00Z" });
});

describe("start", () => {
	test("locks her instructions, voice and tool into the token", async () => {
		const out = await live.start(SESSION, 7, { timeZone: "America/New_York" });
		expect(out).toMatchObject({ token: "auth_tokens/abc", model: live.MODEL, sources: ["calendar", "weather", "web"] });

		const { model, config } = gemini.liveToken.mock.calls[0][0];
		expect(model).toBe(live.MODEL);
		expect(config.responseModalities).toEqual(["AUDIO"]);
		expect(config.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe("Aoede");
		expect(config.inputAudioTranscription).toEqual({});
		expect(config.outputAudioTranscription).toEqual({});

		const text = config.systemInstruction.parts[0].text;
		expect(text.startsWith(CORE_MISSION)).toBe(true);
		expect(text).toContain("to Sam");
		expect(text).toContain("dog: Wynter");
		expect(text).toContain("You: Morning, Sam.");
		expect(text).toContain("doc for calendar");
		expect(text).not.toContain("doc for email"); // not connected

		const decls = config.tools[0].functionDeclarations;
		expect(decls.map((d) => d.name)).toEqual(["look_up", "act", "end_conversation"]);
		const decl = decls[0];
		expect(decl.name).toBe("look_up");
		expect(decl.behavior).toBe("NON_BLOCKING");
		expect(decls[1].parameters.properties.action.enum).toEqual(["add_calendar_event"]);
		expect(text).toContain("- add_calendar_event(title): Add an event.");
		expect(text).not.toContain("## add_calendar_event"); // the full spec is fetched on demand
		expect(text).toContain("IS their approval");
		expect(text).not.toMatch(/one to three sentences/);
		expect(decl.parameters.properties.needs.items.properties.source.enum).toEqual(["calendar", "weather", "web"]);
	});

	test("children never get a Live session, and no token is minted", async () => {
		audience.audienceForSession.mockResolvedValue("child");
		await expect(live.start(SESSION, 7)).rejects.toMatchObject({ status: 403 });
		expect(gemini.liveToken).not.toHaveBeenCalled();
	});

	test("no profile, no session", async () => {
		await expect(live.start(SESSION, null)).rejects.toMatchObject({ status: 403 });
		expect(gemini.liveToken).not.toHaveBeenCalled();
	});

	test("nothing connected: no tool is offered", async () => {
		needs.available.mockResolvedValue([]);
		await live.start(SESSION, 7);
		const { config } = gemini.liveToken.mock.calls[0][0];
		expect(config.tools[0].functionDeclarations.map((d) => d.name)).toEqual(["act", "end_conversation"]);
		expect(config.systemInstruction.parts[0].text).toContain("Nothing of theirs is connected");
	});

	test("an access refusal at the adapter is passed through", async () => {
		gemini.liveToken.mockRejectedValue(Object.assign(new Error("Guardian access or owner approval required"), { status: 403 }));
		await expect(live.start(SESSION, 7)).rejects.toMatchObject({ status: 403 });
	});
});

describe("lookUp", () => {
	test("model output goes through needs.clean against this person's sources", async () => {
		needs.clean.mockReturnValue([{ source: "calendar", range: "today" }]);
		needs.fetch.mockResolvedValue({ blocks: ["# Calendar\nSoccer 5:30"], sources: [] });
		const out = await live.lookUp(7, { needs: [{ source: "calendar", range: "today" }, { source: "email" }] });
		expect(needs.clean).toHaveBeenCalledWith(
			[{ source: "calendar", range: "today" }, { source: "email" }],
			["calendar", "weather", "web"],
			expect.any(Set),
			{ max: live.MAX_LOOKUPS }
		);
		expect(needs.fetch).toHaveBeenCalledWith(7, [{ source: "calendar", range: "today" }], expect.objectContaining({ audience: "adult" }));
		expect(out.result).toContain("Soccer 5:30");
	});

	test("nothing readable: nothing is fetched", async () => {
		needs.clean.mockReturnValue([]);
		const out = await live.lookUp(7, { needs: "garbage" });
		expect(needs.fetch).not.toHaveBeenCalled();
		expect(out.result).toMatch(/can be read/);
	});

	test("missions, property and the rest are read through live/sources, only when offered", async () => {
		liveSources.available.mockResolvedValueOnce(["missions"]);
		needs.clean.mockReturnValue([]);
		const out = await live.lookUp(7, { needs: [{ source: "missions" }, { source: "property" }] });
		expect(needs.clean.mock.calls[0][1]).not.toContain("missions");
		expect(liveSources.fetch).toHaveBeenCalledWith(7, [{ source: "missions" }], expect.any(Object));
		expect(out.result).toContain("# missions block");
		expect(out.result).not.toContain("# property block");
	});
});

describe("saveTurn", () => {
	test("writes both sides and runs memory extraction on what they said", async () => {
		messageService.addMessage.mockResolvedValueOnce("u-1").mockResolvedValueOnce("u-2");
		const out = await live.saveTurn(SESSION, 7, { heard: "  what's on tonight ", said: "Soccer at five thirty." });
		expect(out.saved).toEqual(["u-1", "u-2"]);
		expect(messageService.addMessage).toHaveBeenNthCalledWith(1, 11, true, "what's on tonight", "companion", 7);
		expect(messageService.addMessage).toHaveBeenNthCalledWith(2, 11, false, "Soccer at five thirty.", "companion", null);
		expect(memoryStore.afterTurn).toHaveBeenCalledWith(SESSION, "what's on tonight", { audience: "adult", memoryEnabled: true });
	});

	test("a cut-off reply is marked as cut off", async () => {
		await live.saveTurn(SESSION, 7, { heard: "stop", said: "So the thing about", interrupted: true });
		expect(messageService.addMessage).toHaveBeenLastCalledWith(11, false, "So the thing about —", "companion", null);
	});

	test("an empty exchange writes nothing", async () => {
		const out = await live.saveTurn(SESSION, 7, { heard: " ", said: "" });
		expect(out.saved).toEqual([]);
		expect(messageService.addMessage).not.toHaveBeenCalled();
	});
});

describe("location", () => {
	test("offered only with location context on, and read through whereabouts", async () => {
		location.getPref.mockResolvedValue({ enabled: true });
		const out = await live.start(SESSION, 7);
		expect(out.sources).toContain("location");
		needs.clean.mockReturnValue([]);
		whereabouts.buildContext.mockResolvedValue("# Where they are\nAt home.");
		const got = await live.lookUp(7, { needs: [{ source: "location" }] });
		expect(whereabouts.buildContext).toHaveBeenCalledWith(7, "", { audience: "adult", force: true });
		expect(got.result).toContain("At home.");
	});

	test("location context off: not offered, and asking for it reads nothing", async () => {
		location.getPref.mockResolvedValue({ enabled: false });
		const out = await live.start(SESSION, 7);
		expect(out.sources).not.toContain("location");
		needs.clean.mockReturnValue([]);
		const got = await live.lookUp(7, { needs: [{ source: "location" }] });
		expect(whereabouts.buildContext).not.toHaveBeenCalled();
		expect(got.result).toMatch(/can be read/);
	});
});

describe("her own voice", () => {
	test.each([
		["I do not", "I do not have access to your current location."],
		["to your", "I do not have access to your GPS."],
		["I've noted that the", "I've noted that the microphone is cutting in and out."],
	])("%p is an echo of what she said", (heard, said) => {
		expect(live.isOwnEcho(heard, [said])).toBe(true);
	});

	test.each([
		["Do you know where I'm at right now?", "I don't know your current location."],
		["Freddy Krueger", "No worries. Is there anything else?"],
		["yes", "Do you want me to add it, yes or no?"],
	])("%p is theirs", (heard, said) => {
		expect(live.isOwnEcho(heard, [said])).toBe(false);
	});

	test("an echoed turn saves only her side", async () => {
		await live.saveTurn(SESSION, 7, { heard: "I do not", said: "I do not have access to your GPS." });
		expect(messageService.addMessage).toHaveBeenCalledTimes(1);
		expect(messageService.addMessage).toHaveBeenCalledWith(11, false, "I do not have access to your GPS.", "companion", null);
		expect(memoryStore.afterTurn).not.toHaveBeenCalled();
	});

	test("\"<no speech detected>\" is not saved as something she said", async () => {
		const out = await live.saveTurn(SESSION, 7, { heard: "", said: "<no speech detected>" });
		expect(out.saved).toEqual([]);
	});
});

describe("act", () => {
	const raw = { action: "add_calendar_event", params_json: '{"title":"Dinner"}', request: "add dinner" };

	test("their spoken request is the approval: proposed, then confirmed as verbal", async () => {
		actions.attempt.mockResolvedValue({ proposal: { uuid: "a-1", status: "pending", summary: "Dinner" }, rejected: null });
		actions.confirmVerbal.mockResolvedValue({ uuid: "a-1", status: "done", summary: "Dinner, Sat 7 PM" });
		const out = await live.act(SESSION, 7, raw, { heard: "add dinner tomorrow at seven" });
		expect(actions.attempt).toHaveBeenCalledWith(7, 11, expect.objectContaining({ id: "add_calendar_event", params: { title: "Dinner" } }));
		expect(actions.confirmVerbal).toHaveBeenCalledWith(7, "a-1", {});
		expect(out.result).toBe("Done: Dinner, Sat 7 PM");
	});

	test("nothing heard from them: nothing runs", async () => {
		const out = await live.act(SESSION, 7, raw, { heard: "  " });
		expect(actions.attempt).not.toHaveBeenCalled();
		expect(out.result).toMatch(/Nothing was done/);
	});

	test("the action layer's refusal is passed back and nothing is confirmed", async () => {
		actions.attempt.mockResolvedValue({ proposal: null, rejected: { reason: "That time is in the past" } });
		const out = await live.act(SESSION, 7, raw, { heard: "add dinner" });
		expect(actions.confirmVerbal).not.toHaveBeenCalled();
		expect(out.result).toMatch(/past/);
	});

	test("params_json \"?\" returns the full description and runs nothing, even unheard", async () => {
		const out = await live.act(SESSION, 7, { action: "add_calendar_event", params_json: "?" }, { heard: "" });
		expect(actions.attempt).not.toHaveBeenCalled();
		expect(actions.confirmVerbal).not.toHaveBeenCalled();
		expect(out.result).toContain("Nothing was done yet");
		expect(out.result).toContain("## add_calendar_event");
		expect(out.result).toContain("- title: the title");
	});

	test("asking about an action they don't have reveals nothing", async () => {
		const out = await live.act(SESSION, 7, { action: "fix_code", params_json: "?" }, { heard: "" });
		expect(actions.attempt).not.toHaveBeenCalled();
		expect(out.result).toMatch(/isn't one of theirs/);
	});

	test("a refusal carries the full description so she can fix the parameters", async () => {
		actions.attempt.mockResolvedValue({ proposal: null, rejected: { reason: "title is required" } });
		const out = await live.act(SESSION, 7, raw, { heard: "add dinner" });
		expect(out.result).toMatch(/^Nothing was done: title is required/);
		expect(out.result).toContain("- title: the title");
	});

	test("a repeat is not done twice", async () => {
		actions.attempt.mockResolvedValue({ proposal: null, rejected: null, repeat: { status: "done", summary: "Dinner" } });
		const out = await live.act(SESSION, 7, raw, { heard: "add dinner" });
		expect(actions.confirmVerbal).not.toHaveBeenCalled();
		expect(out.result).toMatch(/Already done/);
	});

	test("bad params JSON: nothing runs", async () => {
		const out = await live.act(SESSION, 7, { ...raw, params_json: "{nope" }, { heard: "add dinner" });
		expect(actions.attempt).not.toHaveBeenCalled();
		expect(out.result).toMatch(/JSON/);
	});

	test("a failed execution is said plainly", async () => {
		actions.attempt.mockResolvedValue({ proposal: { uuid: "a-2", status: "pending", summary: "x" }, rejected: null });
		actions.confirmVerbal.mockRejectedValue(new Error("Calendar refused"));
		const out = await live.act(SESSION, 7, raw, { heard: "add it" });
		expect(out.result).toMatch(/failed: Calendar refused/);
	});
});

test("transcription markers are not saved", async () => {
	await live.saveTurn(SESSION, 7, { heard: "bye", said: "See you! <no speech>{pause}" });
	expect(messageService.addMessage).toHaveBeenLastCalledWith(11, false, "See you!", "companion", null);
});

describe("phone report", () => {
	test("keeps known fields with sane values and drops the rest", () => {
		const out = live.cleanReport({
			durationMs: 61234.4, connectMs: 812, callPath: true, endedBy: "goodbye",
			firstSoundMs: [640.2, "x", 910], echoMean: 512, heardWords: "never this", turns: "3",
		});
		expect(out).toEqual({ durationMs: 61234.4, connectMs: 812, callPath: true, endedBy: "goodbye", firstSoundMs: [640, 910], echoMean: 512 });
	});

	test("an unknown ending label is dropped", () => {
		expect(live.cleanReport({ endedBy: "<script>" })).toEqual({});
		expect(live.cleanReport(null)).toEqual({});
	});
});

test("a child's session is refused even though everything was read in parallel", async () => {
	audience.audienceForSession.mockResolvedValue("child");
	await expect(live.start(SESSION, 7)).rejects.toMatchObject({ status: 403 });
	expect(gemini.liveToken).not.toHaveBeenCalled();
});

describe("2026-11-28 phone session: language, fillers, location", () => {
	const systemOf = () => gemini.liveToken.mock.calls[0][0].config.systemInstruction.parts[0].text;

	test("English only, whatever she thinks she heard", async () => {
		await live.start(SESSION, 7);
		expect(systemOf()).toMatch(/ALWAYS SPEAK ENGLISH/);
	});

	test("a client with recorded fillers is told not to announce lookups; an older one still is", async () => {
		await live.start(SESSION, 7, { fillers: true });
		const { config } = gemini.liveToken.mock.calls[0][0];
		expect(config.systemInstruction.parts[0].text).toMatch(/Call it straight away/);
		expect(JSON.stringify(config.tools)).not.toMatch(/Say a few words first/);
		gemini.liveToken.mockClear();
		await live.start(SESSION, 7);
		expect(systemOf()).toMatch(/Say a few natural words/);
		expect(JSON.stringify(gemini.liveToken.mock.calls[0][0].config.tools)).toMatch(/Say a few words first/);
	});

	test("what the phone said about its location reaches whereabouts", async () => {
		location.getPref.mockResolvedValue({ enabled: true });
		needs.clean.mockReturnValue([]);
		whereabouts.buildContext.mockResolvedValue("# Where");
		await live.lookUp(7, { needs: [{ source: "location" }] }, { phoneLocation: "background_only" });
		expect(whereabouts.buildContext).toHaveBeenCalledWith(7, "", { audience: "adult", force: true, phone: "background_only" });
		location.getPref.mockResolvedValue({ enabled: false });
	});

	test("a report's labels are checked per field", () => {
		expect(live.cleanReport({ location: "background_only", endedBy: "quiet", fillers: 3 })).toEqual({ location: "background_only", endedBy: "quiet", fillers: 3 });
		expect(live.cleanReport({ location: "quiet", endedBy: "sent" })).toEqual({});
	});
});

describe("Live token usage (2026-12-06)", () => {
	const telemetry = require("../llm/telemetry");

	test("audio and text are logged as separate rows with their tokens", () => {
		const u = live.recordUsage(
			{ promptAudio: 52000, promptText: 170000, toolUse: 900, responseAudio: 2100, responseText: 300, thoughts: 50, cachedText: 1000, messages: 40 },
			{ durationMs: 240000 }
		);
		expect(u.promptAudio).toBe(52000);
		const rows = telemetry.recordCall.mock.calls.map((c) => c[0]);
		expect(rows.map((r) => r.task)).toEqual(["live-audio", "live-text"]);
		expect(rows[0]).toMatchObject({ endpointId: "gemini", model: live.MODEL, latencyMs: 240000, usage: { input_tokens: 52000, output_tokens: 2100 } });
		expect(rows[1].usage).toEqual({ input_tokens: 170900, output_tokens: 350, input_tokens_details: { cached_tokens: 1000 } });
	});

	test("client input is bounded: junk, negatives and unknown fields are dropped", () => {
		const u = live.cleanUsage({ promptAudio: -5, promptText: "12.6", responseAudio: 1e12, bogus: 9 });
		expect(u).toMatchObject({ promptAudio: 0, promptText: 13, responseAudio: 50000000 });
		expect(u).not.toHaveProperty("bogus");
	});

	test("nothing reported, nothing logged", () => {
		expect(live.recordUsage(null)).toBeNull();
		expect(live.recordUsage({ messages: 3 })).toBeNull();
		expect(telemetry.recordCall).not.toHaveBeenCalled();
	});
});


describe("several people in the room", () => {
	const GID = "0b0f8a52-98f4-4a30-9d43-2f2b8f0c0a11";
	const raw = { action: "add_calendar_event", params_json: '{"title":"Dinner"}', request: "add dinner" };

	test("what she knows about the owner, and this chat, stay out of the room", async () => {
		const out = await live.start(SESSION, 7, { room: true });
		expect(out.groupId).toMatch(/^[0-9a-f-]{36}$/);
		const { config } = gemini.liveToken.mock.calls[0][0];
		const text = config.systemInstruction.parts[0].text;
		expect(text).not.toContain("Wynter");
		expect(text).not.toContain("Morning, Sam.");
		expect(text).not.toContain("IS their approval");
		expect(text).toContain("word for word");
		expect(text).toContain("consent to my voice being recorded. From anyone who doesn't, I keep nothing");
		expect(config.tools[0].functionDeclarations.map((d) => d.name)).toContain("stay_quiet");
	});

	test("the switch to a group is offered only by a client that can do it", async () => {
		await live.start(SESSION, 7, {});
		await live.start(SESSION, 7, { canGroup: true });
		const names = gemini.liveToken.mock.calls.map(([c]) => c.config.tools[0].functionDeclarations.map((d) => d.name));
		expect(names[0]).not.toContain("start_group");
		expect(names[1]).toContain("start_group");
	});

	test("nobody's voice approves an action: always a card, never confirmVerbal", async () => {
		actions.attempt.mockResolvedValue({ proposal: { uuid: "a-1", status: "pending", summary: "Dinner" }, rejected: null });
		const out = await live.act(SESSION, 7, raw, { heard: "add dinner", groupId: GID });
		expect(actions.attempt).toHaveBeenCalledWith(7, 11, expect.anything(), { askFirst: true });
		expect(actions.confirmVerbal).not.toHaveBeenCalled();
		expect(out).toMatchObject({ card: true });
		expect(out.result).toContain("Not done yet");
	});

	test("the owner's sources are refused to any other voice; the weather isn't", async () => {
		needs.clean.mockImplementation((asked, ids) => asked.filter((n) => ids.includes(n.source)));
		needs.fetch.mockResolvedValue({ blocks: ["# Weather"], sources: [] });
		expect((await live.lookUp(7, { needs: [{ source: "calendar" }] }, { onlyPublic: true })).result).toContain("Not read");
		expect(needs.fetch).not.toHaveBeenCalled();
		expect((await live.lookUp(7, { needs: [{ source: "weather" }, { source: "calendar" }] }, { onlyPublic: true })).result).toContain("# Weather");
		expect(needs.fetch.mock.calls[0][1]).toEqual([{ source: "weather" }]);
	});
});

test("she can look at a screen only when the client can ask them first, and never in a group", async () => {
	const config = () => gemini.liveToken.mock.calls.at(-1)[0].config;
	const has = () => config().tools[0].functionDeclarations.some((d) => d.name === live.LOOK);
	await live.start(SESSION, 7);
	expect(has()).toBe(false);
	expect(config().systemInstruction.parts[0].text).not.toContain(live.LOOK);
	await live.start(SESSION, 7, { screen: true });
	expect(has()).toBe(true);
	expect(config().systemInstruction.parts[0].text).toContain(live.LOOK);
	await live.start(SESSION, 7, { screen: true, room: true });
	expect(has()).toBe(false);
});
