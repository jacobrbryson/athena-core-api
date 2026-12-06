/**
 * The sightings yardstick (migration 0135, docs/architecture/sightings-v2.md
 * phase 0, owner-approved 2026-12-06).
 *
 * The owner labels camera frames by hand: which gallery subjects were really
 * there, how many people weren't in the gallery, how many nobody could make
 * out. Each labelled frame freezes what production logged for it
 * (`baseline`), and `score()` says how right that was. The local engine of
 * phase 1 will be scored by the same `scoreItems()` against the same truth,
 * so "better" is a number, not an impression.
 *
 * Nothing here changes a sighting, a rule or an alert. Frames are copied to
 * sightings-eval/ so the 30-day prune doesn't take them; they stay until the
 * owner deletes them, or removes a gallery subject they mention.
 */
const { randomUUID } = require("node:crypto");
const pool = require("../helpers/db");
const sightings = require("./sightings");

/** About how many frames make a fair yardstick; the UI shows progress toward it. */
const TARGET = 300;
const MAX_COUNT = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUBJECT_KINDS = ["person", "animal", "vehicle"];

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const json = (v) => (typeof v === "string" ? JSON.parse(v) : v);

/**
 * Which frames to ask about, and how often. Frames with an unknown person are
 * where today's errors are; named-only frames catch wrong names; frames with
 * no person row at all catch people the model never reported.
 */
const STRATA = [
	{ name: "unknown", weight: 0.45, having: "SUM(s.kind = 'person' AND s.label IN ('stranger', 'unsure')) > 0" },
	{ name: "named", weight: 0.45, having: "SUM(s.kind = 'person') > 0 AND SUM(s.kind = 'person' AND s.label IN ('stranger', 'unsure')) = 0" },
	{ name: "no-person", weight: 0.1, having: "SUM(s.kind = 'person') = 0" },
];

function pickStrata(random = Math.random) {
	let r = random();
	const first = STRATA.find((s) => (r -= s.weight) < 0) || STRATA[0];
	return [first, ...STRATA.filter((s) => s !== first)];
}

const shapeRow = (r) => ({
	label: r.label,
	kind: r.kind,
	subjectId: r.subject_uuid || null,
	confidence: r.confidence == null ? null : Number(r.confidence),
	where: r.where_text || null,
});

async function progress() {
	const [[{ n }]] = await pool.query("SELECT COUNT(*) n FROM athena_sighting_eval");
	return { labelled: Number(n), target: TARGET };
}

/**
 * The next frame to label: a random unlabelled frame from the log, from a
 * stratum picked by weight (falling back to the others when it's empty).
 * `skip` holds sighting ids the owner passed over this visit.
 */
async function next({ skip = [] } = {}, { random = Math.random } = {}) {
	const skipped = [...new Set(skip.map(String).filter((id) => UUID.test(id)))].slice(0, 200);
	for (const stratum of pickStrata(random)) {
		const [frames] = await pool.query(
			`SELECT s.frame_uri, MIN(s.uuid) AS id FROM athena_sighting s
			 WHERE s.frame_uri IS NOT NULL
			   AND NOT EXISTS (SELECT 1 FROM athena_sighting_eval e WHERE e.source_frame_uri = s.frame_uri)
			   AND s.frame_uri NOT IN (SELECT k.frame_uri FROM athena_sighting k WHERE k.uuid IN (?) AND k.frame_uri IS NOT NULL)
			 GROUP BY s.frame_uri HAVING ${stratum.having}
			 ORDER BY RAND() LIMIT 1`,
			[skipped.length ? skipped : ["-"]],
		);
		if (!frames[0]) continue;
		const [rows] = await pool.query(
			`SELECT s.*, j.uuid AS subject_uuid FROM athena_sighting s LEFT JOIN athena_sighting_subject j ON j.id = s.subject_id
			 WHERE s.frame_uri = ? ORDER BY s.id`,
			[frames[0].frame_uri],
		);
		const first = rows[0];
		return {
			frame: { id: frames[0].id, camera: first.device_name, seenAt: new Date(first.seen_at).toISOString(), stratum: stratum.name, rows: rows.map(shapeRow) },
			progress: await progress(),
		};
	}
	return { frame: null, progress: await progress() };
}

function cleanTruth(body, subjectIds) {
	const count = (v, what) => {
		const n = Number(v ?? 0);
		if (!Number.isInteger(n) || n < 0 || n > MAX_COUNT) throw bad(`${what} must be a whole number from 0 to ${MAX_COUNT}.`);
		return n;
	};
	if (body.subjects !== undefined && !Array.isArray(body.subjects)) throw bad("Pick who was in the frame.");
	const subjects = [...new Set((body.subjects || []).map(String))];
	if (subjects.length > MAX_COUNT) throw bad("That's more subjects than one frame can hold.");
	for (const id of subjects) if (!subjectIds.has(id)) throw bad("One of those names isn't in the gallery.", 404);
	return { subjects, outsiders: count(body.outsiders, "People not in the gallery"), unclear: count(body.unclear, "People you can't make out") };
}

/** Freeze one frame with the owner's answer. Returns the new item's id, for undo. */
async function label(profileId, body = {}) {
	const sightingId = String(body.sightingId || "");
	if (!UUID.test(sightingId)) throw bad("Invalid sighting id.");
	const [subjects] = await pool.query("SELECT uuid FROM athena_sighting_subject");
	const truth = cleanTruth(body, new Set(subjects.map((s) => s.uuid)));
	const [found] = await pool.query("SELECT frame_uri FROM athena_sighting WHERE uuid = ?", [sightingId]);
	const source = found[0]?.frame_uri;
	if (!source) throw bad("That frame is gone.", 404);
	const [dupe] = await pool.query("SELECT uuid FROM athena_sighting_eval WHERE source_frame_uri = ?", [source]);
	if (dupe.length) throw bad("That frame is already labelled.", 409);
	const [rows] = await pool.query(
		`SELECT s.*, j.uuid AS subject_uuid FROM athena_sighting s LEFT JOIN athena_sighting_subject j ON j.id = s.subject_id
		 WHERE s.frame_uri = ? ORDER BY s.id`,
		[source],
	);
	const uuid = randomUUID();
	const m = /^gs:\/\/([^/]+)\/(.+)$/.exec(source);
	if (!m) throw bad("That frame is gone.", 404);
	const dest = `sightings-eval/${uuid}.jpg`;
	await sightings.storage().bucket(m[1]).file(m[2]).copy(sightings.storage().bucket(m[1]).file(dest));
	const frameUri = `gs://${m[1]}/${dest}`;
	try {
		await pool.query("INSERT INTO athena_sighting_eval SET ?", [{
			uuid,
			source_frame_uri: source,
			frame_uri: frameUri,
			device_serial: rows[0].device_serial,
			device_name: rows[0].device_name,
			seen_at: rows[0].seen_at,
			// Rows a person added by hand ("Add another…") carry no confidence; they aren't the model's answer.
			baseline: JSON.stringify(rows.filter((r) => r.confidence != null).map(shapeRow)),
			truth: JSON.stringify(truth),
			labelled_by: profileId,
			labelled_at: new Date(),
		}]);
	} catch (err) {
		await sightings.storage().bucket(m[1]).file(dest).delete({ ignoreNotFound: true }).catch(() => {});
		if (err.code === "ER_DUP_ENTRY") throw bad("That frame is already labelled.", 409);
		throw err;
	}
	return { id: uuid, progress: await progress() };
}

async function deleteRows(rows) {
	for (const r of rows) {
		const m = /^gs:\/\/([^/]+)\/(.+)$/.exec(r.frame_uri || "");
		if (m) await sightings.storage().bucket(m[1]).file(m[2]).delete({ ignoreNotFound: true });
		await pool.query("DELETE FROM athena_sighting_eval WHERE uuid = ?", [r.uuid]);
	}
	return rows.length;
}

/** Undo one label (and delete its kept frame). */
async function remove(uuid) {
	if (!UUID.test(String(uuid))) throw bad("Invalid label id.");
	const [rows] = await pool.query("SELECT uuid, frame_uri FROM athena_sighting_eval WHERE uuid = ?", [uuid]);
	if (!rows.length) throw bad("That label is gone.", 404);
	await deleteRows(rows);
	return progress();
}

/** Delete the whole yardstick and every kept frame. */
async function clear() {
	const [rows] = await pool.query("SELECT uuid, frame_uri FROM athena_sighting_eval");
	return { deleted: await deleteRows(rows) };
}

/** Removing someone from the gallery removes every labelled frame that names them. */
async function forgetSubject(subjectUuid) {
	let rows;
	try {
		[rows] = await pool.query("SELECT uuid, frame_uri, truth, baseline FROM athena_sighting_eval");
	} catch (err) {
		if (err.code === "ER_NO_SUCH_TABLE") return 0; // migration 0135 not applied yet: nothing to forget
		throw err;
	}
	if (!Array.isArray(rows)) return 0;
	const mentions = rows.filter((r) => json(r.truth)?.subjects?.includes(subjectUuid) || (json(r.baseline) || []).some((b) => b.subjectId === subjectUuid));
	return deleteRows(mentions);
}

/**
 * Score predictions against the owner's truth. Pure, so the phase 1 engine
 * is scored by exactly the same arithmetic as today's model.
 *   items:  [{ truth: {subjects, outsiders, unclear}, predicted: [{label, kind, subjectId}] }]
 *   kindOf: subject uuid -> "person" | "animal" | "vehicle"
 * People have no boxes, so per-frame counts stand in: a "stranger" beyond the
 * frame's real outsiders and unclear people is someone known called a stranger.
 */
function scoreItems(items, kindOf) {
	const k = Object.fromEntries(SUBJECT_KINDS.map((x) => [x, { present: 0, named: 0, correct: 0, wrong: 0 }]));
	const p = { frames: 0, strangers: 0, falseStrangers: 0, unsure: 0, outsiders: 0, outsidersFlagged: 0, unclear: 0, missedPeople: 0, phantomPeople: 0 };
	for (const { truth, predicted } of items) {
		p.frames += 1;
		const preds = predicted || [];
		for (const kind of SUBJECT_KINDS) {
			const there = new Set((truth.subjects || []).filter((id) => kindOf.get(id) === kind));
			const said = new Set(preds.filter((r) => r.kind === kind && r.subjectId).map((r) => r.subjectId));
			k[kind].present += there.size;
			k[kind].named += said.size;
			for (const id of said) there.has(id) ? (k[kind].correct += 1) : (k[kind].wrong += 1);
		}
		const people = preds.filter((r) => r.kind === "person");
		const strangers = people.filter((r) => r.label === "stranger").length;
		const unsure = people.filter((r) => r.label === "unsure").length;
		const outsiders = truth.outsiders || 0;
		const unclear = truth.unclear || 0;
		const truePeople = (truth.subjects || []).filter((id) => kindOf.get(id) === "person").length + outsiders + unclear;
		p.strangers += strangers;
		p.unsure += unsure;
		p.falseStrangers += Math.max(0, strangers - outsiders - unclear);
		p.outsiders += outsiders;
		p.outsidersFlagged += Math.min(outsiders, strangers + unsure);
		p.unclear += unclear;
		p.missedPeople += Math.max(0, truePeople - people.length);
		p.phantomPeople += Math.max(0, people.length - truePeople);
	}
	const rate = (a, b) => (b ? Math.round((a / b) * 1000) / 1000 : null);
	const byKind = Object.fromEntries(SUBJECT_KINDS.map((x) => [x, { ...k[x], recall: rate(k[x].correct, k[x].present), wrongNameRate: rate(k[x].wrong, k[x].named) }]));
	return {
		frames: p.frames,
		byKind,
		people: {
			...p,
			falseStrangerRate: rate(p.falseStrangers, p.strangers),
			outsiderFlagRate: rate(p.outsidersFlagged, p.outsiders),
		},
	};
}

/** Today's model (the frozen baseline) against the owner's labels. */
async function score() {
	const [rows] = await pool.query("SELECT truth, baseline FROM athena_sighting_eval");
	const [subjects] = await pool.query("SELECT uuid, kind FROM athena_sighting_subject");
	const kindOf = new Map(subjects.map((s) => [s.uuid, s.kind]));
	return { baseline: scoreItems(rows.map((r) => ({ truth: json(r.truth), predicted: json(r.baseline) })), kindOf), progress: await progress() };
}

module.exports = { next, label, remove, clear, forgetSubject, score, scoreItems, pickStrata, TARGET };
