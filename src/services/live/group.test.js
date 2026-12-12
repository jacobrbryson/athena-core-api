jest.mock("../../helpers/db", () => ({ query: jest.fn() }));
jest.mock("../message", () => ({ addMessage: jest.fn(async () => "m-1") }));
jest.mock("../memoryStore", () => ({ afterTurn: jest.fn() }));
jest.mock("../audience", () => ({ memoryEnabledForProfile: jest.fn(async () => true) }));
jest.mock("../family", () => ({ getFamilyForProfile: jest.fn(async () => ({ id: 1 })), listChildren: jest.fn(async () => [{ display_name: "Robin" }]) }));
jest.mock("../llm", () => ({ generateOn: jest.fn(), generateJson: jest.fn() }));
jest.mock("../memory", () => ({ upsertMemoryForProfile: jest.fn(), getFactSlot: jest.fn(async () => null) }));
jest.mock("../personUpdate", () => ({ people: jest.fn(async () => []), search: jest.fn(() => []) }));

const pool = require("../../helpers/db");
const messages = require("../message");
const memoryStore = require("../memoryStore");
const memory = require("../memory");
const llm = require("../llm");
const group = require("./group");

const SESSION = { id: 11, profile_id: 7, mode: "companion" };
const GID = "0b0f8a52-98f4-4a30-9d43-2f2b8f0c0a11";
const AUDIO = Buffer.alloc(3200).toString("base64");
let table;

/** Just enough of live_group_voice. */
beforeEach(() => {
	jest.clearAllMocks();
	table = [];
	pool.query.mockImplementation(async (sql, args = []) => {
		if (/^INSERT INTO live_group_voice/.test(sql)) {
			const cols = /voice(.*?)\)\s+VALUES/s.exec(sql.slice(sql.indexOf("profile_id, voice") + 12))[1].split(",").map((c) => c.trim()).filter(Boolean);
			const [group_uuid, session_id, profile_id, voice, ...rest] = args;
			let row = table.find((r) => r.group_uuid === group_uuid && r.voice === voice);
			if (!row) table.push((row = { id: table.length + 1, group_uuid, session_id, profile_id, voice, name: null, is_owner: 0, is_child: 0, agreed_at: null, withdrawn_at: null }));
			cols.forEach((c, i) => { row[c] = rest[i]; });
			return [{}];
		}
		if (/SELECT id FROM live_group_voice/.test(sql)) return [table.filter((r) => r.voice === args[1])];
		if (/FROM live_group_voice/.test(sql)) return [table.filter((r) => r.voice !== "*")];
		return [[]];
	});
});

const say = (voice, words, opts = { ownerName: "Sam" }) => {
	llm.generateOn.mockResolvedValue({ text: JSON.stringify({ words }) });
	return group.heard(SESSION, 7, GID, { voice, audio: AUDIO }, opts);
};

describe("agreement", () => {
	test.each([
		["I, Marcus, consent to my voice being recorded.", "Marcus"],
		["Hi Marcus, consent to my voice being recorded.", "Marcus"],
		["My name is Dana Lee and I consent to my voice being recorded.", "Dana Lee"],
	])("%s", (said, name) => expect(group.agreement(said)).toEqual({ agreed: true, name }));

	test.each([
		"I, then your name, consent to my voice being recorded.",
		"Should I, Marcus, consent to my voice being recorded?",
		"I consent to my voice being recorded.",
		"He said I, Marcus, consent to my voice being recorded.",
		"If I, Marcus, consent to my voice being recorded, what happens?",
	])("is not given by: %s", (said) => expect(group.agreement(said)?.agreed).toBeUndefined());

	test.each(["I, Marcus, do not consent to my voice being recorded.", "I would rather not be recorded."])("is refused by: %s", (said) => expect(group.agreement(said)).toEqual({ withdrawn: true }));
});

describe("what is kept", () => {
	test("nothing from someone who hasn't agreed, nor from an unclear voice", async () => {
		expect(await say("B", "I can't have dairy.")).toMatchObject({ saved: false, words: "I can't have dairy." });
		expect(await say(null, "I can't have dairy.")).toMatchObject({ saved: false });
		expect(messages.addMessage).not.toHaveBeenCalled();
	});

	test("an agreed voice is saved under its name, marked as not the owner's, and never learned as the owner's", async () => {
		expect(await say("B", "I, Marcus, consent to my voice being recorded.")).toMatchObject({ saved: true, voices: [{ voice: "B", name: "Marcus", agreed: true, owner: false }] });
		await say("B", "I can't have dairy.");
		expect(messages.addMessage).toHaveBeenLastCalledWith(11, true, "[Marcus said] I can't have dairy.", "companion", null, null, { voiceId: 1 });
		expect(memoryStore.afterTurn).not.toHaveBeenCalled();
	});

	test("taking it back stops it", async () => {
		await say("B", "I, Marcus, consent to my voice being recorded.");
		messages.addMessage.mockClear();
		await say("B", "I don't want my voice recorded.");
		await say("B", "I can't have dairy.");
		expect(messages.addMessage).not.toHaveBeenCalled();
	});

	test("nearly the sentence never counts, and she's told to ask for it again, even for an unclear voice or an echo", async () => {
		const isEcho = async () => true;
		for (const voice of ["B", null]) {
			const out = await say(voice, "Marcus, consent to my voice being recorded.", { ownerName: "Sam", isEcho });
			expect(out).toMatchObject({ saved: false, voices: [] });
			expect(out.note).toMatch(/doesn't count yet/);
		}
		expect((await say(null, "I, then your name, consent to my voice being recorded.", { ownerName: "Sam", isEcho })).note).toBeUndefined();
		expect(messages.addMessage).not.toHaveBeenCalled();
	});

	test("a child of the family can't agree", async () => {
		expect(await say("C", "I, Robin, consent to my voice being recorded.")).toMatchObject({ saved: false, voices: [{ child: true, agreed: false }] });
	});

	test("claiming the owner's name doesn't make a voice the owner's; a tap does", async () => {
		const out = await say("A", "I, Sam, consent to my voice being recorded.");
		expect(out).toMatchObject({ saved: false, voices: [] });
		expect(await group.mayRead(SESSION, 7, GID, "A")).toBe(false);
		await group.tap(SESSION, 7, GID, { voice: "A", owner: true }, { ownerName: "Sam" });
		expect(await group.mayRead(SESSION, 7, GID, "A")).toBe(true);
		expect(await group.mayRead(SESSION, 7, GID, "B")).toBe(false);
		expect(await group.mayRead(SESSION, 7, GID, null)).toBe(false);
		await say("A", "I have the dentist at five.");
		expect(messages.addMessage).toHaveBeenLastCalledWith(11, true, "I have the dentist at five.", "companion", 7);
		expect(memoryStore.afterTurn).toHaveBeenCalled();
	});

	test("her answer to someone who hasn't agreed isn't kept either: it repeats their words", async () => {
		expect(await group.saveHers(SESSION, 7, GID, "So no dairy for you.", { voice: "B" })).toEqual({ saved: [] });
		expect(await group.saveHers(SESSION, 7, GID, "So no dairy for you.", { voice: null })).toEqual({ saved: [] });
		expect((await group.saveHers(SESSION, 7, GID, "Hello, everyone.", {})).saved).toEqual(["m-1"]);
	});

	test("her own voice coming back isn't anyone's, but the sentence still counts", async () => {
		const isEcho = async () => true;
		expect(await say("B", "welcome to talk", { ownerName: "Sam", isEcho })).toMatchObject({ words: "", saved: false });
		expect(await say("B", "I, Marcus, consent to my voice being recorded.", { ownerName: "Sam", isEcho })).toMatchObject({ saved: true });
	});
});

describe("learning", () => {
	test("goes on the person's own entry, added to what was there, from their lines only", async () => {
		const row = { id: 2, session_id: 11, profile_id: 7, name: "Marcus", agreed_at: new Date() };
		pool.query.mockImplementation(async (sql) => {
			if (/FROM live_group_voice/.test(sql)) return [[row]];
			if (/FROM message/.test(sql)) { expect(sql).toMatch(/voice_id = \? AND is_human = 1/); return [[{ text: "[Marcus said] I'm allergic to dairy." }]]; }
			return [{}];
		});
		const person = require("../personUpdate");
		person.search.mockReturnValue([{ own: 1, p: { key: "Marcus", category: "person", value: "Works with Sam" } }]);
		llm.generateJson.mockResolvedValue({ data: { details: ["allergic to dairy"] } });
		expect(await group.learn({ groupId: GID, profileId: 7 })).toEqual({ voices: 1, details: 1 });
		expect(memory.upsertMemoryForProfile).toHaveBeenCalledWith(7, null, expect.objectContaining({ category: "person", key: "Marcus", value: "Works with Sam; allergic to dairy" }));
	});
});
