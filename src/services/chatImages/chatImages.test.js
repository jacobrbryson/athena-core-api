jest.mock("uuid", () => ({ v4: () => "00000000-0000-4000-8000-000000000000" }));
jest.mock("../../helpers/db", () => ({ query: jest.fn() }));
jest.mock("../llm", () => ({ studio: jest.fn(), studioReady: jest.fn(() => true) }));

const pool = require("../../helpers/db");
const llm = require("../llm");
const store = require("./store");
const request = require("./request");
const studio = require("./studio");

const A = "aaaaaaaa-0000-4000-8000-000000000000";
const B = "bbbbbbbb-0000-4000-8000-000000000000";
const M = "cccccccc-0000-4000-8000-000000000000";
const png = (w = 4, h = 3) => {
	const b = Buffer.alloc(40);
	b.writeUInt32BE(0x89504e47, 0);
	b.writeUInt32BE(w, 16);
	b.writeUInt32BE(h, 20);
	return b;
};

const saved = new Map();
const deleted = [];
beforeEach(() => {
	jest.clearAllMocks();
	llm.studioReady.mockReturnValue(true);
	saved.clear();
	deleted.length = 0;
	pool.query.mockReset().mockResolvedValue([[]]);
	store._setStorage({
		bucket: () => ({
			file: (name) => ({
				save: async (buf) => void saved.set(name, buf),
				delete: async () => void deleted.push(name),
				download: async () => [png()],
			}),
		}),
	});
	jest.spyOn(console, "warn").mockImplementation(() => {});
});

describe("request", () => {
	const available = [{ uuid: A, kind: "upload" }, { uuid: B, kind: "made", brief: "a dark dashboard" }];

	test("keeps only images she was shown, main one first", () => {
		const [job] = request.clean({ request: "redesign it", use: ["img-bbbbbbbb", "img-deadbeef", "IMG-AAAAAAAA"] }, { message: "go", available });
		expect(job).toMatchObject({ brief: "redesign it", said: "go", inputs: [B, A], mask: null, shape: "auto" });
	});

	test("what they attached is always used, even if she named nothing", () => {
		expect(request.clean({ request: "x" }, { available, current: [available[0]] })[0].inputs).toEqual([A]);
	});

	test("no request and no image mode is no image", () => {
		expect(request.clean(null, { message: "hi", available, current: [available[0]] })).toBeNull();
		expect(request.clean({ request: "  " }, { message: "hi" })).toBeNull();
	});

	test("image mode makes one from their own words, and its choices win", () => {
		const jobs = request.clean({ request: "", shape: "square" }, { message: "a fox", mode: request.parseMode({ shape: "wide", quality: "high", count: 2, transparent: true }) });
		expect(jobs).toHaveLength(2);
		expect(jobs[1]).toMatchObject({ brief: "a fox", shape: "wide", quality: "high", transparent: true, option: 2, of: 2 });
	});

	test("counts and shapes are bounded", () => {
		expect(request.clean({ request: "x", count: 50, shape: "constructor" }, {})).toHaveLength(4);
		expect(request.clean({ request: "x", shape: "constructor" }, {})[0].shape).toBe("auto");
		expect(request.parseMode({ shape: "__proto__", quality: "max", count: 99 })).toEqual({ shape: "auto", quality: "auto", transparent: false, count: 4 });
		expect(request.parseMode(null)).toBeNull();
	});

	test("a painted selection edits that one image, once", () => {
		const mode = { ...request.parseMode({ count: 3, shape: "wide" }), edit: { image: B, mask: M } };
		const jobs = request.clean({ request: "green", use: ["img-aaaaaaaa"] }, { message: "green", available, mode });
		expect(jobs).toHaveLength(1);
		expect(jobs[0]).toMatchObject({ inputs: [B, A], mask: M, shape: "auto" });
	});

	test("her notes never reach what she says", () => {
		expect(request.stripNotes("On it. [your image img-bbbbbbbb]")).toBe("On it.");
		expect(request.stripNotes("Using img-aaaaaaaa now")).toBe("Using now");
		expect(request.historyNote({ images: [{ uuid: A, kind: "upload", status: "ready" }, { uuid: B, kind: "made", status: "deleted" }] })).toBe("[attached image img-aaaaaaaa]");
	});

	test("the block says image text can't ask for images", () => {
		expect(request.promptBlock({ available })).toMatch(/Only their own request/);
		expect(request.promptBlock({ available })).toMatch(/img-bbbbbbbb: one you made/);
	});
});

describe("store", () => {
	test("the bytes decide the type, whatever it was called", async () => {
		await expect(store.saveUpload({ profileId: 1, buf: Buffer.from("<svg onload=x>".repeat(5)) })).rejects.toMatchObject({ status: 400 });
		await expect(store.saveUpload({ profileId: 1, buf: Buffer.concat([png(), Buffer.alloc(store.MAX_BYTES)]) })).rejects.toMatchObject({ status: 413 });
		const image = await store.saveUpload({ profileId: 1, buf: png(8, 6), name: "shot.png" });
		expect(image).toMatchObject({ kind: "upload", status: "ready", width: 8, height: 6, name: "shot.png" });
		expect(JSON.stringify(image)).not.toContain("gs://");
	});

	test("a row that can't be written leaves no bytes behind", async () => {
		pool.query.mockRejectedValueOnce(new Error("db"));
		await expect(store.saveUpload({ profileId: 1, buf: png() })).rejects.toThrow("db");
		expect(deleted).toHaveLength(1);
	});

	test("reading asks for ownership or a message this person can see", async () => {
		pool.query.mockResolvedValueOnce([[{ uuid: B }, { uuid: A }]]);
		const rows = await store.readable([A, B, "'; DROP", null], 7);
		expect(rows.map((r) => r.uuid)).toEqual([A, B]);
		const [sql, params] = pool.query.mock.calls[0];
		expect(sql).toMatch(/session_participant/);
		expect(sql).toMatch(/private_profile_id/);
		expect(params).toEqual([[A, B], 7, 7, 7]);
	});

	test("no viewer reads nothing", async () => {
		expect(await store.readable([A], undefined)).toEqual([]);
		expect(pool.query).not.toHaveBeenCalled();
	});

	test("a transcript survives without the table", async () => {
		pool.query.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "ER_NO_SUCH_TABLE" }));
		const messages = [{ uuid: "m1", text: "hi" }];
		expect(await store.attach(messages)).toBe(messages);
	});

	test("an image whose process died reads as failed", () => {
		const old = new Date(Date.now() - store.STALE_MS - 1000);
		expect(store.shape({ uuid: A, kind: "made", status: "working", created_at: old, started_at: old })).toMatchObject({ status: "failed" });
		expect(store.shape({ uuid: A, kind: "made", status: "working", created_at: old, started_at: new Date() })).toMatchObject({ status: "working" });
	});

	test("a result for a deleted or retaken image is dropped", async () => {
		pool.query.mockResolvedValueOnce([{ affectedRows: 0 }]);
		expect(await store.finish({ uuid: A, profile_id: 1, started_at: new Date() }, { buf: png() })).toBe(false);
		expect(deleted).toHaveLength(1);
	});
});

describe("studio", () => {
	const row = (job) => ({ uuid: A, profile_id: 1, started_at: new Date(), job: JSON.stringify(job) });

	test("sends their words, the pictures in order and the mask", async () => {
		pool.query
			.mockResolvedValueOnce([[{ uuid: B, uri: "gs://b/x.png", mime: "image/png" }]])
			.mockResolvedValueOnce([[{ uuid: M, uri: "gs://b/m.png", mime: "image/png" }]])
			.mockResolvedValue([{ affectedRows: 1 }]);
		llm.studio.mockResolvedValue({ b64: png().toString("base64"), model: "m" });
		await studio.run(row({ brief: "make it green", said: "greener", inputs: [B], mask: M, shape: "auto" }));
		const opts = llm.studio.mock.calls[0][0];
		expect(opts.content.map((c) => c.type)).toEqual(["input_text", "input_image"]);
		expect(opts.content[0].text).toContain("greener");
		expect(opts).toMatchObject({ action: "edit", size: "auto" });
		expect(opts.mask).toMatch(/^data:image\/png;base64,/);
		expect(opts.safetyId).not.toContain("1:");
		expect(pool.query.mock.calls.some(([sql]) => /status = 'ready'/.test(sql))).toBe(true);
	});

	test("an edit whose image is gone fails; it never draws something else", async () => {
		pool.query.mockResolvedValueOnce([[]]).mockResolvedValue([{}]);
		await studio.run(row({ brief: "x", inputs: [B] }));
		expect(llm.studio).not.toHaveBeenCalled();
		expect(pool.query.mock.calls.at(-1)[1][0]).toMatch(/isn't available/);
	});

	test("a failure is recorded in plain words, not the provider's", async () => {
		llm.studio.mockRejectedValue(Object.assign(new Error("openai /responses secret detail"), { code: "moderation_blocked", refused: true }));
		await studio.run(row({ brief: "x", inputs: [] }));
		const [sql, params] = pool.query.mock.calls.at(-1);
		expect(sql).toMatch(/status = 'failed'/);
		expect(params[0]).toMatch(/safety filter/);
		expect(params[0]).not.toMatch(/secret/);
	});

	test("too many at once, or no provider, is refused before anything is promised", async () => {
		pool.query.mockResolvedValueOnce([[{ n: 8 }]]);
		await expect(studio.queue(1, [{ brief: "x" }])).rejects.toMatchObject({ status: 429 });
		llm.studioReady.mockReturnValue(false);
		await expect(studio.queue(1, [{ brief: "x" }])).rejects.toMatchObject({ status: 503 });
	});
});
