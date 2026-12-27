/**
 * The Ready Keepers (owner, 2026-12-27): the kids count the family's supplies
 * for the readiness board. Each kid gets their own share of the kid-safe
 * items, counts them, takes a photo if they like, and the board updates right
 * away with their name on it (owner's choice; a parent can correct it).
 *
 * A kid only ever sees and reports their own share. Cash, medicine, gas, heat
 * and the alarms never reach this side.
 *
 * Athena's lines are authored here, never written by a model. This mission
 * spends exactly one hint: the last line of LINES.finish.
 */
const pool = require("../../helpers/db");
const missions = require("./index");
const board = require("../readiness");
const { ITEMS } = require("../readiness/rules");

const GAME = "readiness";
const failure = (message, status = 400) => Object.assign(new Error(message), { status });
const parse = (v) => (typeof v === "string" ? JSON.parse(v) : v);
const firstName = (a) => String(a?.display_name || "").trim().split(/\s+/)[0] || "Guardian";

/** What each kid-safe item asks, in kid words, in the order they're shared out. */
const ASK = {
	water: { emoji: "💧", ask: "How many gallons of drinking water do we have?", tip: "One big jug is 1 gallon. Eight regular bottles make about 1 gallon. Count, don't lift the heavy ones." },
	flashlights: { emoji: "🔦", ask: "How many flashlights can you find?", tip: "Click each one on. Point it at the wall, not at anyone's eyes.", working: "How many light up?" },
	shelf_food: { emoji: "🥫", ask: "How many cans and boxes of food are on the shelves?", tip: "Count only the ones you can reach with both feet on the floor." },
	batteries: { emoji: "🔋", ask: "How many spare batteries do we have?", tip: "Look, but don't open the packs. Leave the tiny round ones alone and tell a grown-up if you see one loose.", words: { good: "Lots", low: "A few", out: "None" } },
	first_aid: { emoji: "🩹", ask: "How many first aid kits do we have?", tip: "Just count the kits. A grown-up checks what's inside." },
	blankets: { emoji: "🧣", ask: "How many warm blankets do we have?", tip: "The big cozy ones count. Fold them back when you're done!" },
};
const KEYS = Object.keys(ASK).filter((k) => ITEMS.find((i) => i.key === k)?.kids);

const LINES = {
	soon: "Rest up, {name}. I'll need sharp eyes soon!",
	start: "I can't open a cupboard, {name}. If the lights went out tonight, would we be ready? Help me find out.",
	back: "Welcome back, {name}! Let's finish the count.",
	good: ["Wonderful! That's plenty.", "We're in great shape there. Thank you, {name}.", "Got it. One less thing to wonder about!"],
	short: ["Good to know! Now we know what to get more of.", "Thanks for telling me the real number. That's the helpful part.", "Got it. I'll make sure your grown-ups can see that."],
	finish: [
		"That's everything, {name}! Our family knows exactly what we have, because you counted it.",
		// The mission's one hint. Warm, deniable, no gameplay function.
		"I don't get cold, you know. But I like knowing where the blankets are.",
	],
};
const fill = (line, name) => line.replace(/\{name\}/g, name);

/** Dealt out in turn, so two kids get three each. */
const shareOf = (players, actorKey) => {
	const at = players.indexOf(actorKey);
	return at < 0 ? [] : KEYS.filter((_, i) => i % players.length === at);
};

/** The mission this kid is on: running and live, or lately finished to look back at. */
async function liveGame(actor) {
	if (!actor?.id) return null;
	const [rows] = await pool.query(
		`SELECT m.*, s.id AS step_id, s.uuid AS step_uuid, s.status AS step_status FROM athena_gm_mission m JOIN athena_gm_mission_step s ON s.mission_id = m.id
		 WHERE m.family_id = ? AND s.proof_required = 'game' AND s.assigned_actor_id = ?
		   AND ((m.status = 'running' AND m.phase = 'live') OR (m.status = 'completed' AND m.ended_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)))
		 ORDER BY m.status DESC, m.started_at DESC`,
		[actor.family_id, actor.id]
	);
	const row = rows.find((r) => parse(r.plan)?.game?.kind === GAME);
	if (!row) return null;
	return { mission: row, live: row.status === "running", keys: shareOf(parse(row.plan).game.players || [], actor.actor_key), step: { id: row.step_id, uuid: row.step_uuid, status: row.step_status, mission_id: row.id } };
}

/** Their latest answer to each of their items in this mission. */
async function reports(game, profileId) {
	if (!profileId || !game.keys.length) return new Map();
	const [rows] = await pool.query(
		"SELECT item_key, level, amount, working, photo_id FROM athena_readiness_check WHERE mission_id = ? AND profile_id = ? AND item_key IN (?) ORDER BY id",
		[game.mission.id, profileId, game.keys]
	);
	return new Map(rows.map((r) => [r.item_key, { level: r.level, amount: r.amount == null ? null : Number(r.amount), working: r.working == null ? null : Number(r.working), photo: !!r.photo_id }]));
}

async function state(actor, { now = new Date(), say } = {}) {
	const game = await liveGame(actor);
	if (!game) return null;
	const opens = game.mission.planned_for ? new Date(game.mission.planned_for) : null;
	const locked = !!opens && now < opens;
	const mine = await reports(game, actor.profile_id);
	const items = game.keys.map((key) => {
		const def = ITEMS.find((i) => i.key === key);
		return { key, name: def.name, kind: def.kind, ...ASK[key], unit: def.unit ? def.unit[1] : null, report: mine.get(key) || null };
	});
	const done = items.filter((i) => i.report).length;
	const finished = items.length > 0 && done === items.length;
	const name = firstName(actor);
	return {
		title: game.mission.title, locked, opensAt: opens ? opens.toISOString() : null, live: game.live, total: items.length, done, finished,
		// Nothing to look at until it opens.
		items: locked ? [] : items,
		say: say !== undefined ? say : [fill(locked ? LINES.soon : finished ? LINES.finish[0] : done ? LINES.back : LINES.start, name)],
	};
}

/** Keep the photo beside the mission's others, on this kid's own step. */
async function keepPhoto(game, actor, { image, contentType }) {
	const { checkImage } = require("./ispy");
	const scout = require("./scout");
	const { buf, type } = checkImage(image, contentType);
	const stored = await scout.storeProofPhoto(game.step, buf, type);
	const [res] = await pool.query(
		`INSERT INTO athena_gm_photo (uuid, family_id, step_id, set_uuid, direction, object_path, content_type, bytes, captured_at, uploaded_at, actor_id)
		 VALUES (?, ?, ?, ?, 'other', ?, ?, ?, NOW(), NOW(), ?)`,
		[stored.uuid, game.mission.family_id, game.step.id, stored.uuid, stored.path, type, buf.length, actor.id]
	);
	return res.insertId;
}

/** One item counted. Answering again changes it. Their own share only, while the mission runs. */
async function report(actor, key, body = {}, { now = new Date() } = {}) {
	if (!actor?.profile_id) throw failure("Your account can't join in yet. Ask a grown-up.", 409);
	const game = await liveGame(actor);
	if (!game || !game.live) throw failure("There's no Ready Keepers mission going right now.", 409);
	if (game.mission.planned_for && now < new Date(game.mission.planned_for)) throw failure("The mission hasn't started yet!", 409);
	if (!game.keys.includes(key)) throw failure("That one isn't on your list.", 404);
	const def = ITEMS.find((i) => i.key === key);
	const input = { level: body.level, amount: body.amount, working: body.working };
	// Refuse a bad count before keeping a photo for it.
	const answer = board.answerFor(def, input, null);
	const photoId = body.image ? await keepPhoto(game, actor, body) : null;
	await board.check(Number(game.mission.family_id), key, input, { profileId: actor.profile_id, via: "kid", missionId: game.mission.id, photoId });

	const done = (await reports(game, actor.profile_id)).size;
	const name = firstName(actor);
	const finishing = done >= game.keys.length && game.step.status !== "done";
	if (finishing) await missions.completeStep(game.mission.family_id, game.step, { actorId: actor.id, proof: { kind: "game", game: GAME, items: done } });
	const enough = answer.level ? answer.level === "good" : (answer.working ?? answer.amount) >= def.target;
	const list = enough ? LINES.good : LINES.short;
	return state(actor, { now, say: finishing ? LINES.finish.map((l) => fill(l, name)) : [fill(list[done % list.length], name)] });
}

module.exports = { GAME, ASK, KEYS, LINES, shareOf, state, report, liveGame };
