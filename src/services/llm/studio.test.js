jest.mock("../../security/access", () => ({ assertModelAccess: jest.fn() }));
const { assertModelAccess } = require("../../security/access");
const { studio } = require("./adapters/openaiCompat");

const endpoint = { id: "openai", baseUrl: "https://api.example/v1", apiKey: "k", models: { studio: "big", studioImage: "draw" } };
const stream = (events, size = 7) => {
	const bytes = Buffer.from(events.map((e) => `event: ${e.type}\r\ndata: ${JSON.stringify(e)}\r\n\r\n`).join(""));
	return (async function* () {
		for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
	})();
};
const ok = (events, size) => ({ ok: true, status: 200, body: stream(events, size) });
const b64 = Buffer.from("picture").toString("base64");

beforeEach(() => {
	assertModelAccess.mockReset().mockResolvedValue();
	global.fetch = jest.fn();
});

test("denied access never reaches the provider", async () => {
	assertModelAccess.mockRejectedValue(new Error("denied"));
	await expect(studio(endpoint, { content: [] })).rejects.toThrow("denied");
	expect(fetch).not.toHaveBeenCalled();
});

test("forces one image call, stores nothing, and reads the picture from the stream", async () => {
	const partials = [];
	fetch.mockResolvedValue(ok([
		{ type: "response.image_generation_call.partial_image", partial_image_b64: b64 },
		{ type: "response.output_item.done", item: { type: "image_generation_call", result: b64, revised_prompt: "é revised", size: "4x4" } },
		{ type: "response.completed", response: { usage: { total_tokens: 3 }, tool_usage: { image_gen: { total_tokens: 9 } } } },
	]));
	const out = await studio(endpoint, { instructions: "draw", content: [{ type: "input_text", text: "a fox" }], mask: "data:x", size: "auto", safetyId: "hash", onPartial: (b, n) => partials.push([b.toString(), n]) });
	expect(out).toEqual({ b64, revisedPrompt: "é revised", size: "4x4", usage: { text: { total_tokens: 3 }, image: { total_tokens: 9 } } });
	expect(partials).toEqual([["picture", 1]]);
	const body = JSON.parse(fetch.mock.calls[0][1].body);
	expect(body).toMatchObject({ model: "big", store: false, tool_choice: { type: "image_generation" }, safety_identifier: "hash" });
	expect(body.tools).toEqual([expect.objectContaining({ type: "image_generation", model: "draw", input_image_mask: { image_url: "data:x" } })]);
});

test("a preview that can't be shown doesn't lose the picture", async () => {
	fetch.mockResolvedValue(ok([
		{ type: "response.image_generation_call.partial_image", partial_image_b64: b64 },
		{ type: "response.output_item.done", item: { type: "image_generation_call", result: b64 } },
	]));
	await expect(studio(endpoint, { content: [], onPartial: async () => { throw new Error("bucket"); } })).resolves.toMatchObject({ b64 });
});

test.each([
	["a moderation block", [{ type: "response.failed", response: { error: { code: "moderation_blocked", message: "no" } } }], true],
	["an answer in words", [{ type: "response.output_text.done", text: "I can't" }], true],
	["a provider failure", [{ type: "response.failed", response: { error: { code: "server_error", message: "oops" } } }], false],
	["a stream that just ends", [], false],
])("%s is an error, refused: %#", async (_, events, refused) => {
	fetch.mockResolvedValue(ok(events));
	await expect(studio(endpoint, { content: [] })).rejects.toMatchObject({ refused });
});

test("HTTP errors: a bad request is about the request, 429 is about the provider", async () => {
	fetch.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ error: { code: "invalid", message: "bad" } }) });
	await expect(studio(endpoint, { content: [] })).rejects.toMatchObject({ refused: true });
	fetch.mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({ error: { code: "rate_limit_exceeded" } }) });
	await expect(studio(endpoint, { content: [] })).rejects.toMatchObject({ refused: false, message: expect.stringContaining("429") });
});
