jest.mock("../helpers/db", () => ({ query: jest.fn() }));
jest.mock("./llm", () => ({ generateJson: jest.fn() }));
jest.mock("./securityMedia", () => ({ open: jest.fn() }));
const pool = require("../helpers/db");
const sightings = require("./sightings");
const evalSet = require("./sightingsEval");

const ROSS = "11111111-1111-4111-8111-111111111111";
const KID = "22222222-2222-4222-8222-222222222222";
const DOG = "33333333-3333-4333-8333-333333333333";
const SIGHTING = "44444444-4444-4444-8444-444444444444";
const kindOf = new Map([[ROSS, "person"], [KID, "person"], [DOG, "animal"]]);

let ops;
beforeEach(() => {
	ops = [];
	pool.query.mockReset();
	const file = (b, n) => ({
		copy: jest.fn(async (dest) => ops.push(["copy", `${b}/${n}`, dest.name])),
		delete: jest.fn(async () => ops.push(["delete", `${b}/${n}`])),
		name: n,
	});
	sightings._setStorage({ bucket: (b) => ({ file: (n) => file(b, n) }) });
});

describe("scoreItems", () => {
	test("household called a stranger, wrong names and outsiders are counted per frame", () => {
		const out = evalSet.scoreItems([
			// Ross and a kid; the model named the kid, called Ross a stranger.
			{ truth: { subjects: [ROSS, KID], outsiders: 0, unclear: 0 }, predicted: [{ kind: "person", subjectId: KID, label: "Kid" }, { kind: "person", subjectId: null, label: "stranger" }] },
			// A real visitor, flagged as stranger: correct.
			{ truth: { subjects: [], outsiders: 1, unclear: 0 }, predicted: [{ kind: "person", subjectId: null, label: "stranger" }] },
			// A visitor named Ross: the worst mistake.
			{ truth: { subjects: [], outsiders: 1, unclear: 0 }, predicted: [{ kind: "person", subjectId: ROSS, label: "Ross" }] },
			// The dog, named; a person nobody can make out, called unsure.
			{ truth: { subjects: [DOG], outsiders: 0, unclear: 1 }, predicted: [{ kind: "animal", subjectId: DOG, label: "Wynter" }, { kind: "person", subjectId: null, label: "unsure" }] },
			// Nothing reported, but Ross was there.
			{ truth: { subjects: [ROSS], outsiders: 0, unclear: 0 }, predicted: [] },
		], kindOf);
		expect(out.frames).toBe(5);
		expect(out.byKind.person).toEqual(expect.objectContaining({ present: 3, named: 2, correct: 1, wrong: 1, recall: 0.333, wrongNameRate: 0.5 }));
		expect(out.byKind.animal).toEqual(expect.objectContaining({ present: 1, correct: 1, recall: 1, wrongNameRate: 0 }));
		expect(out.people).toEqual(expect.objectContaining({ strangers: 2, falseStrangers: 1, falseStrangerRate: 0.5, unsure: 1, outsiders: 2, outsidersFlagged: 1, outsiderFlagRate: 0.5, missedPeople: 1, phantomPeople: 0 }));
	});
	test("no labels yet scores nothing rather than zero", () => {
		const out = evalSet.scoreItems([], kindOf);
		expect(out.byKind.person.recall).toBeNull();
		expect(out.people.falseStrangerRate).toBeNull();
	});
});

describe("next", () => {
	test("asks for a random unlabelled frame from the chosen stratum, skipping what was passed over", async () => {
		pool.query
			.mockResolvedValueOnce([[{ frame_uri: "gs://b/sightings/a.jpg", id: SIGHTING }]])
			.mockResolvedValueOnce([[{ device_name: "Driveway", seen_at: new Date("2026-12-06T15:00:00Z"), label: "stranger", kind: "person", subject_uuid: null, confidence: "0.50", where_text: "far up" }]])
			.mockResolvedValueOnce([[{ n: 3 }]]);
		const out = await evalSet.next({ skip: [SIGHTING, "not-a-uuid"] }, { random: () => 0.1 });
		expect(pool.query.mock.calls[0][0]).toMatch(/label IN \('stranger', 'unsure'\)\) > 0/);
		expect(pool.query.mock.calls[0][1]).toEqual([[SIGHTING]]);
		expect(out).toEqual({ frame: { id: SIGHTING, camera: "Driveway", seenAt: "2026-12-06T15:00:00.000Z", stratum: "unknown", rows: [{ label: "stranger", kind: "person", subjectId: null, confidence: 0.5, where: "far up" }] }, progress: { labelled: 3, target: evalSet.TARGET } });
	});
	test("an empty stratum falls through to the others, and nothing left is said plainly", async () => {
		pool.query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[]]).mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{ n: 300 }]]);
		expect(await evalSet.next({}, { random: () => 0.99 })).toEqual({ frame: null, progress: { labelled: 300, target: evalSet.TARGET } });
		expect(pool.query.mock.calls[0][0]).toMatch(/SUM\(s.kind = 'person'\) = 0/);
		expect(pool.query.mock.calls[0][1]).toEqual([["-"]]);
	});
});

describe("label", () => {
	const subjects = [[{ uuid: ROSS }, { uuid: DOG }]];
	test("copies the frame out of the pruned folder and freezes the model's rows with the owner's truth", async () => {
		pool.query
			.mockResolvedValueOnce(subjects)
			.mockResolvedValueOnce([[{ frame_uri: "gs://media/sightings/2026-12-06/T1/a.jpg" }]])
			.mockResolvedValueOnce([[]])
			.mockResolvedValueOnce([[
				{ device_serial: "T1", device_name: "Driveway", seen_at: new Date("2026-12-06T15:00:00Z"), label: "stranger", kind: "person", subject_uuid: null, confidence: "0.50", where_text: "far" },
				{ device_serial: "T1", device_name: "Driveway", seen_at: new Date("2026-12-06T15:00:00Z"), label: "Wynter", kind: "animal", subject_uuid: DOG, confidence: null, where_text: null },
			]])
			.mockResolvedValueOnce([{}])
			.mockResolvedValueOnce([[{ n: 1 }]]);
		const out = await evalSet.label(9, { sightingId: SIGHTING, subjects: [ROSS], outsiders: 0, unclear: 0 });
		expect(out.progress).toEqual({ labelled: 1, target: evalSet.TARGET });
		expect(ops).toEqual([["copy", "media/sightings/2026-12-06/T1/a.jpg", `sightings-eval/${out.id}.jpg`]]);
		const row = pool.query.mock.calls[4][1][0];
		expect(row).toEqual(expect.objectContaining({ source_frame_uri: "gs://media/sightings/2026-12-06/T1/a.jpg", frame_uri: `gs://media/sightings-eval/${out.id}.jpg`, labelled_by: 9 }));
		expect(JSON.parse(row.truth)).toEqual({ subjects: [ROSS], outsiders: 0, unclear: 0 });
		// The hand-added Wynter row (no confidence) isn't the model's answer.
		expect(JSON.parse(row.baseline)).toEqual([{ label: "stranger", kind: "person", subjectId: null, confidence: 0.5, where: "far" }]);
	});
	test("refuses names outside the gallery, silly counts and a frame labelled twice", async () => {
		pool.query.mockResolvedValueOnce(subjects);
		await expect(evalSet.label(9, { sightingId: SIGHTING, subjects: [KID] })).rejects.toMatchObject({ status: 404 });
		pool.query.mockResolvedValueOnce(subjects);
		await expect(evalSet.label(9, { sightingId: SIGHTING, outsiders: 2.5 })).rejects.toMatchObject({ status: 400 });
		pool.query.mockResolvedValueOnce(subjects).mockResolvedValueOnce([[{ frame_uri: "gs://media/sightings/a.jpg" }]]).mockResolvedValueOnce([[{ uuid: "x" }]]);
		await expect(evalSet.label(9, { sightingId: SIGHTING })).rejects.toMatchObject({ status: 409 });
		expect(ops).toEqual([]);
	});
});

test("removing a gallery subject deletes every labelled frame that mentions them, and its copy", async () => {
	pool.query
		.mockResolvedValueOnce([[
			{ uuid: "e1", frame_uri: "gs://media/sightings-eval/e1.jpg", truth: { subjects: [ROSS] }, baseline: [] },
			{ uuid: "e2", frame_uri: "gs://media/sightings-eval/e2.jpg", truth: JSON.stringify({ subjects: [] }), baseline: JSON.stringify([{ subjectId: ROSS }]) },
			{ uuid: "e3", frame_uri: "gs://media/sightings-eval/e3.jpg", truth: { subjects: [DOG] }, baseline: [] },
		]])
		.mockResolvedValue([{}]);
	expect(await evalSet.forgetSubject(ROSS)).toBe(2);
	expect(ops).toEqual([["delete", "media/sightings-eval/e1.jpg"], ["delete", "media/sightings-eval/e2.jpg"]]);
});

test("before migration 0135 is applied, removing a subject still works", async () => {
	pool.query.mockRejectedValueOnce(Object.assign(new Error("no table"), { code: "ER_NO_SUCH_TABLE" }));
	expect(await evalSet.forgetSubject(ROSS)).toBe(0);
});
