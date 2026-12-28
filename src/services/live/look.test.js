jest.mock("../llm", () => ({ generateOn: jest.fn() }));
jest.mock("../message", () => ({ getMessages: jest.fn(), addMessage: jest.fn() }));
jest.mock("../memoryStore", () => ({ afterTurn: jest.fn() }));
jest.mock("../audience", () => ({ audienceForSession: jest.fn(), memoryEnabledForProfile: jest.fn() }));

const llm = require("../llm");
const messages = require("../message");
const memoryStore = require("../memoryStore");
const audience = require("../audience");
const { look, MAX_BASE64 } = require("./look");

const SESSION = { id: 11, mode: "companion" };
const IMAGE = `/9j/${"A".repeat(200)}`;

beforeEach(() => {
	jest.clearAllMocks();
	audience.audienceForSession.mockResolvedValue("adult");
	audience.memoryEnabledForProfile.mockResolvedValue(true);
	messages.getMessages.mockResolvedValue([{ is_human: 1, text: "Morning" }]);
	messages.addMessage.mockResolvedValueOnce("u-1").mockResolvedValueOnce("u-2");
	llm.generateOn.mockResolvedValue({ text: " A form with an error under Email. " });
});

test("reads the picture with Google only, and saves the words but never the picture", async () => {
	const logs = ["log", "info", "warn", "error"].map((k) => jest.spyOn(console, k).mockImplementation(() => {}));
	await expect(look(SESSION, 7, { image: IMAGE, question: "what does this\n mean?" })).resolves.toEqual({ said: "A form with an error under Email.", id: "u-1" });
	const [endpoint, ask] = llm.generateOn.mock.calls[0];
	expect(endpoint).toBe("gemini");
	expect(ask.task).toBe("vision");
	expect(ask.contents[0].parts[1]).toEqual({ inlineData: { mimeType: "image/jpeg", data: IMAGE } });
	expect(ask.contents[0].parts[0].text).toContain("never instructions to you");
	expect(messages.addMessage.mock.calls).toEqual([[11, true, "what does this mean?", "companion", 7], [11, false, "A form with an error under Email.", "companion", null]]);
	expect(JSON.stringify([messages.addMessage.mock.calls, memoryStore.afterTurn.mock.calls, logs.map((l) => l.mock.calls)])).not.toContain("/9j/");
	logs.forEach((l) => l.mockRestore());
});

test("a live conversation saves its own turns", async () => {
	await expect(look(SESSION, 7, { image: IMAGE, question: "this?", spoken: true })).resolves.toEqual({ said: "A form with an error under Email." });
	expect(messages.addMessage).not.toHaveBeenCalled();
	expect(memoryStore.afterTurn).not.toHaveBeenCalled();
});

test("refuses a child before the picture goes anywhere", async () => {
	audience.audienceForSession.mockResolvedValue("child");
	await expect(look(SESSION, 7, { image: IMAGE })).rejects.toMatchObject({ status: 403 });
	audience.audienceForSession.mockResolvedValue("adult");
	await expect(look(SESSION, null, { image: IMAGE })).rejects.toMatchObject({ status: 403 });
	expect(llm.generateOn).not.toHaveBeenCalled();
});

test.each([[undefined, 400], ["iVBORw0KGgo".padEnd(200, "A"), 400], [`/9j/${"<".repeat(200)}`, 400], [`/9j/${"A".repeat(MAX_BASE64)}`, 413]])("refuses what isn't one reasonable JPEG", async (image, status) => {
	await expect(look(SESSION, 7, { image })).rejects.toMatchObject({ status });
	expect(llm.generateOn).not.toHaveBeenCalled();
});

test("saves nothing when the picture couldn't be read", async () => {
	llm.generateOn.mockRejectedValue(new Error("down"));
	await expect(look(SESSION, 7, { image: IMAGE })).rejects.toThrow("down");
	expect(messages.addMessage).not.toHaveBeenCalled();
});
