/**
 * settleBackground(): a short-lived job waits for its background embeds before
 * closing the pool (news job logged "Pool is closed" for every embed, 2026-12).
 */
jest.mock("../../helpers/db", () => ({ query: jest.fn() }));
jest.mock("../llm", () => ({
	embeddingSpace: jest.fn(() => "test-space"),
	embed: jest.fn(),
}));

const pool = require("../../helpers/db");
const llm = require("../llm");
const embeddings = require("./embeddings");

describe("settleBackground", () => {
	beforeEach(() => {
		pool.query.mockReset();
		llm.embed.mockReset();
		jest.spyOn(console, "warn").mockImplementation(() => {});
	});
	afterEach(() => jest.restoreAllMocks());

	it("returns at once when nothing is running", async () => {
		await expect(embeddings.settleBackground()).resolves.toBeUndefined();
	});

	it("waits for a background embed to write before resolving", async () => {
		let release;
		pool.query.mockResolvedValueOnce([[]]).mockResolvedValue([{ insertId: 1 }]);
		llm.embed.mockReturnValue(
			new Promise((resolve) => {
				release = () => resolve({ vectors: [[0.1, 0.2]], dims: 2 });
			})
		);
		embeddings.embedInBackground([{ type: "event", id: "e1", profileId: 1, text: "hello" }]);

		let settled = false;
		const waiting = embeddings.settleBackground(5000).then(() => {
			settled = true;
		});
		await new Promise((r) => setImmediate(r));
		expect(settled).toBe(false);

		release();
		await waiting;
		expect(pool.query).toHaveBeenCalledTimes(2); // the SELECT, then the INSERT
		expect(console.warn).not.toHaveBeenCalled();
	});

	it("gives up after the timeout instead of hanging the job", async () => {
		pool.query.mockResolvedValueOnce([[]]);
		llm.embed.mockReturnValue(new Promise(() => {}));
		embeddings.embedInBackground([{ type: "event", id: "e2", profileId: 1, text: "stuck" }]);
		const started = Date.now();
		await embeddings.settleBackground(50);
		expect(Date.now() - started).toBeLessThan(2000);
	});
});
