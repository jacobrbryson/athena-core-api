/**
 * Two-way sync with a linked Windows PC (owner, 2026-12-27;
 * docs/architecture/athena-windows-sync.md, section 5).
 *
 * The PC sends what was said and noted while it was offline, and what was
 * deleted there. It gets back the person's own chats from other devices and what
 * Athena remembers about them. Every call is one step: the PC repeats it, with
 * the cursor it was given, until `more` is false. A step that is repeated because
 * the connection dropped changes nothing the second time.
 *
 * The rules that must hold:
 *   - only the token's own profile, whatever the body says;
 *   - a deletion wins over anything made before it;
 *   - uploaded chats are marked private to their person, because they may join a
 *     conversation another adult was let into;
 *   - they are learned from apart from the live conversation, and never replace
 *     something learned later than they were said;
 *   - a child whose long-term memory a parent turned off syncs chats only.
 */
const { createHash } = require("crypto");
const pool = require("../helpers/db");
const memory = require("./memory");
const sessions = require("./session");
const { gateMode } = require("./familyPermissions");
const { audienceForProfile, memoryEnabledForProfile } = require("./audience");
const { extractMessages } = require("./memoryStore/extract");
const events = require("./memoryStore/events");
const { copiesFor } = require("./pcCopies");

const MAX_TURNS = 20, MAX_NOTES = 50, MAX_DROPS = 100;
const ROWS = 400, FACTS = 200, UPLOADS = 100;
/** The PC keeps its newest 2,000 turns, so there is no use in sending more than this. */
const NEWEST = 1500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NOTE = "note: ";
const EPOCH = new Date("2025-01-01T00:00:00Z");
const MINUTE = 60_000;

const list = (value, max) => (Array.isArray(value) ? value.slice(0, max) : []);
const text = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const later = (a, b) => (a && b ? (a > b ? a : b) : a || b || null);
/** DATETIME has whole seconds. Rounding down everywhere keeps comparisons the same on both sides. */
const second = (date) => new Date(Math.floor(date.getTime() / 1000) * 1000);
const keyFor = (profileId, uuid, part) => `pc:${profileId}:${uuid}:${part}`;
const digest = (value) => createHash("sha256").update(value).digest("hex");
function replyUuid(uuid) {
	const h = digest(`pc-reply:${uuid}`);
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** A note's place among someone's memories. The same words always get the same one. */
function noteKey(note) {
	return NOTE + (note.length <= 100 ? note : `${note.slice(0, 90)} #${digest(note).slice(0, 8)}`);
}
/** One line for the PC to show. */
function factText(row) {
	const value = String(row.memory_value || "").trim();
	return (row.memory_key.startsWith(NOTE) ? value : `${row.memory_key}: ${value}`).slice(0, 500);
}

/**
 * When something happened, by this server's clock. A PC's clock can be wrong by
 * years, so its own idea of "now" comes with every request.
 */
function clockFor(body, now) {
	const theirs = new Date(body.now);
	const skew = Number.isNaN(theirs.getTime()) || Math.abs(now - theirs) < 5000 ? 0 : now - theirs;
	return {
		skew,
		read(value) {
			const at = new Date(new Date(value).getTime() + skew);
			if (Number.isNaN(at.getTime()) || at < EPOCH) return null;
			return second(at > now ? now : at);
		},
	};
}

async function forgotAt(profileId) {
	const [rows] = await pool.query("SELECT forgot_at FROM athena_pc_forget WHERE profile_id = ? LIMIT 1;", [profileId]);
	return rows[0] ? new Date(rows[0].forgot_at) : null;
}

/**
 * Forget everything, everywhere: this person's chats, and what Athena learned from
 * them. What somebody typed into Companion by hand (a pet's birthday, the family
 * list) and what a parent wrote stays, as do photos, trips and the action log.
 */
async function forgetEverything(profileId, at) {
	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		await conn.query(
			"INSERT INTO athena_pc_forget (profile_id, forgot_at) VALUES (?, ?) ON DUPLICATE KEY UPDATE forgot_at = GREATEST(forgot_at, VALUES(forgot_at));",
			[profileId, at],
		);
		const [own] = await conn.query("SELECT id FROM session WHERE profile_id = ?;", [profileId]);
		for (const { id } of own) {
			const [[others]] = await conn.query("SELECT COUNT(*) AS n FROM session_participant WHERE session_id = ? AND profile_id <> ?;", [id, profileId]);
			// Someone else was in this one. Their words, and what they were told, are theirs too.
			await conn.query(
				`DELETE FROM message WHERE session_id = ? AND created_at <= ?${Number(others.n) ? " AND ((is_human = 1 AND profile_id = ?) OR private_profile_id = ?)" : ""};`,
				Number(others.n) ? [id, at, profileId, profileId] : [id, at],
			);
		}
		await conn.query("DELETE FROM athena_pc_turn WHERE profile_id = ? AND said_at <= ?;", [profileId, at]);
		await conn.commit();
	} catch (err) {
		await conn.rollback().catch(() => {});
		throw err;
	} finally {
		conn.release();
	}
	const [facts] = await pool.query(
		"SELECT id FROM user_memory WHERE profile_id = ? AND deleted_at IS NULL AND updated_at <= ? AND (source = 'ai' OR memory_key LIKE 'note: %');",
		[profileId, at],
	);
	for (const { id } of facts) await memory.forgetFactById(profileId, id);
	const [moments] = await pool.query(
		"SELECT uuid FROM memory_event WHERE profile_id = ? AND deleted_at IS NULL AND created_at <= ? AND kind IN ('conversation', 'event', 'reflection');",
		[profileId, at],
	);
	for (const { uuid } of moments) await events.deleteEvent(profileId, uuid).catch((err) => { if (!/not found/i.test(err.message)) throw err; });
	console.log(`[pc-sync] profile ${profileId} forgot everything: ${facts.length} facts, ${moments.length} moments`);
}

/** Notes the person asked for on the PC. Returns what each one is called here, or null when it was deleted since. */
async function keepNotes(profileId, familyId, notes) {
	const kept = [];
	for (const note of notes) {
		const slot = await memory.getFactSlot(profileId, "other", noteKey(note.text));
		if (slot?.deleted_at && new Date(slot.deleted_at) >= note.at) {
			kept.push({ id: note.id, uuid: null });
			continue;
		}
		const uuid = slot && !slot.deleted_at
			? slot.uuid
			: (await memory.upsertMemoryForProfile(profileId, familyId, { category: "other", key: noteKey(note.text), value: note.text, source: "user" })).uuid;
		kept.push({ id: note.id, uuid });
	}
	return kept;
}

/** The person's conversation, the same one GET /session opens for the PC. */
async function conversationFor(profileId, familyId, mode) {
	const found = await sessions.latestForProfile(profileId, mode);
	if (found) return found;
	await sessions.addSession("pc", { mode, profileId, familyId });
	return sessions.latestForProfile(profileId, mode);
}

/** The message a PC sent just before its connection dropped, if it did arrive. */
async function alreadyHere(profileId, turn) {
	const [rows] = await pool.query(
		`SELECT m.uuid FROM message m JOIN session s ON s.id = m.session_id
     WHERE s.profile_id = ? AND m.is_human = 1 AND m.event_key IS NULL AND (m.profile_id IS NULL OR m.profile_id = ?)
       AND m.text = ? AND m.created_at BETWEEN ? AND ? ORDER BY m.created_at ASC LIMIT 1;`,
		[profileId, profileId, turn.user, new Date(turn.at.getTime() - MINUTE), new Date(turn.at.getTime() + 3 * MINUTE)],
	);
	return rows[0]?.uuid || null;
}

async function keepTurns(profileId, familyId, deviceId, mode, turns, remembers) {
	const same = [], fresh = [];
	for (const turn of turns) {
		const uuid = turn.maybe ? await alreadyHere(profileId, turn) : null;
		if (uuid) same.push({ id: turn.id, uuid });
		else fresh.push(turn);
	}
	if (!fresh.length) return same;
	const session = await conversationFor(profileId, familyId, mode);
	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		for (const turn of fresh) {
			const [row] = await conn.query(
				"INSERT IGNORE INTO athena_pc_turn (profile_id, uuid, device_id, said_at, learned_at) VALUES (?, ?, ?, ?, ?);",
				// Memory is off for this child: said now, so never learned from later either.
				[profileId, turn.id, deviceId, turn.at, remembers ? null : new Date()],
			);
			if (!row.affectedRows) continue; // sent before
			await conn.query(
				`INSERT IGNORE INTO message (session_id, uuid, is_human, profile_id, text, mode, created_at, private_profile_id, event_key)
         VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?), (?, ?, 0, NULL, ?, ?, ?, ?, ?);`,
				[session.id, turn.id, profileId, turn.user, session.mode, turn.at, profileId, keyFor(profileId, turn.id, "h"),
					// A second later, because the transcript is in order of whole seconds.
					session.id, replyUuid(turn.id), turn.athena, session.mode, new Date(turn.at.getTime() + 1000), profileId, keyFor(profileId, turn.id, "a")],
			);
		}
		// They were there for all of it. Without this the transcript would hide it from them.
		await conn.query(
			"UPDATE session_participant SET joined_at = LEAST(joined_at, ?) WHERE session_id = ? AND profile_id = ? ORDER BY joined_at LIMIT 1;",
			[new Date(Math.min(...fresh.map((t) => t.at.getTime()))), session.id, profileId],
		);
		await conn.commit();
	} catch (err) {
		await conn.rollback().catch(() => {});
		throw err;
	} finally {
		conn.release();
	}
	return same;
}

const learning = new Set();
/** profile id -> what recent uploads taught her (fact id -> when), so the next batch may correct it. */
const taught = new Map();
function taughtTo(profileId) {
	const kept = taught.get(profileId);
	if (kept && Date.now() - kept.at < 60 * MINUTE) return kept.facts;
	if (taught.size > 200) taught.clear();
	const facts = new Map();
	taught.set(profileId, { at: Date.now(), facts });
	return facts;
}
/** Learn from uploaded chats, oldest first. Runs after the PC has its answer; what is left waits for the next sync. */
async function learn(profileId) {
	if (learning.has(profileId)) return;
	learning.add(profileId);
	try {
		if (!(await memoryEnabledForProfile(profileId))) return;
		const audience = await audienceForProfile(profileId);
		const own = taughtTo(profileId);
		for (let round = 0; round < 10; round++) {
			const [rows] = await pool.query(
				`SELECT t.uuid, t.said_at, h.session_id, h.text AS user, a.text AS athena, s.family_id FROM athena_pc_turn t
         JOIN message h ON h.event_key = CONCAT('pc:', t.profile_id, ':', t.uuid, ':h')
         JOIN session s ON s.id = h.session_id
         LEFT JOIN message a ON a.event_key = CONCAT('pc:', t.profile_id, ':', t.uuid, ':a')
         WHERE t.profile_id = ? AND t.learned_at IS NULL AND t.tries < 3 ORDER BY t.said_at, t.uuid LIMIT ?;`,
				[profileId, MAX_TURNS],
			);
			if (!rows.length) return;
			const ids = rows.map((r) => r.uuid);
			const [claimed] = await pool.query("UPDATE athena_pc_turn SET tries = tries + 1 WHERE profile_id = ? AND learned_at IS NULL AND uuid IN (?);", [profileId, ids]);
			if (!claimed.affectedRows) return;
			await extractMessages(
				{ id: rows[0].session_id, profile_id: profileId, family_id: rows[0].family_id },
				rows.flatMap((r) => [
					{ is_human: 1, text: r.user, created_at: r.said_at },
					...(r.athena ? [{ is_human: 0, text: r.athena, created_at: r.said_at }] : []),
				]),
				{ audience, source: "pc", own, asOf: new Date(rows[rows.length - 1].said_at) },
			);
			await pool.query("UPDATE athena_pc_turn SET learned_at = NOW() WHERE profile_id = ? AND uuid IN (?);", [profileId, ids]);
		}
	} finally {
		learning.delete(profileId);
	}
}

// ---------------------------------------------------------------------------
// Down to the PC
// ---------------------------------------------------------------------------

/** Each stream's place is [time, id]. Anything unreadable starts again, which repeats work but loses nothing. */
function readCursor(value) {
	try {
		const c = JSON.parse(value);
		const place = (p) => (Array.isArray(p) && !Number.isNaN(new Date(p[0]).getTime()) ? [new Date(p[0]), String(p[1]).slice(0, 45)] : null);
		return { chats: place(c.c), sent: place(c.s), facts: place(c.f) };
	} catch {
		return { chats: null, sent: null, facts: null };
	}
}
const writeCursor = (c) => JSON.stringify({ c: c.chats, s: c.sent, f: c.facts });

/** Pairs what the person said with what Athena answered. Someone else's words in the same conversation end a turn and are left out. */
function pairTurns(rows, profileId) {
	const turns = [], open = new Map();
	for (const row of rows) {
		if (row.is_human) {
			const mine = row.voice_id == null && (row.profile_id == null || Number(row.profile_id) === profileId);
			const turn = mine ? { id: row.uuid, at: new Date(row.created_at), user: row.text || "", athena: "" } : null;
			open.set(row.session_id, turn);
			if (turn) turns.push(turn);
			continue;
		}
		const turn = open.get(row.session_id);
		if (!turn || row.voice_id != null || !row.text || new Date(row.created_at) - turn.at > 10 * MINUTE) continue;
		turn.athena += (turn.athena ? "\n\n" : "") + row.text;
	}
	return turns.filter((t) => t.user && t.athena);
}

async function chatsAfter(profileId, mode, place, from, now) {
	if (!place) {
		const [oldest] = await pool.query(
			`SELECT m.created_at FROM message m JOIN session s ON s.id = m.session_id
       WHERE s.profile_id = ? AND s.mode = ? AND m.is_human = 1 ORDER BY m.created_at DESC LIMIT 1 OFFSET ?;`,
			[profileId, mode, NEWEST - 1],
		);
		place = [later(from, oldest[0] && new Date(oldest[0].created_at)) || EPOCH, ""];
	}
	const [rows] = await pool.query(
		`SELECT m.session_id, m.uuid, m.is_human, m.profile_id, m.voice_id, m.text, m.created_at
     FROM message m JOIN session s ON s.id = m.session_id
     WHERE s.profile_id = ? AND s.mode = ? AND (m.private_profile_id IS NULL OR m.private_profile_id = ?)
       AND (m.created_at > ? OR (m.created_at = ? AND m.uuid > ?))
     ORDER BY m.created_at, m.uuid LIMIT ?;`,
		[profileId, mode, profileId, place[0], place[0], place[1], ROWS],
	);
	// Replies can still be on their way, so the last ten minutes are looked at again next time.
	if (rows.length < ROWS) return { turns: pairTurns(rows, profileId), next: [new Date(now - 10 * MINUTE), ""], more: false };
	// The last turn on a full page may be cut in two: leave it for the next page.
	let end = rows.length - 1;
	while (end > 0 && !rows[end].is_human) end -= 1;
	const whole = end > 0 ? rows.slice(0, end) : rows;
	const last = whole[whole.length - 1];
	return { turns: pairTurns(whole, profileId), next: [new Date(last.created_at), last.uuid], more: true };
}

/** Chats another PC sent since. They carry the time they were said, so the search above would miss them. */
async function sentAfter(profileId, deviceId, place, from, now) {
	const since = place || [now, ""]; // the first sync finds them with the rest
	const [rows] = await pool.query(
		`SELECT t.uuid, t.said_at, t.received_at, h.text AS user, a.text AS athena FROM athena_pc_turn t
     JOIN message h ON h.event_key = CONCAT('pc:', t.profile_id, ':', t.uuid, ':h')
     JOIN message a ON a.event_key = CONCAT('pc:', t.profile_id, ':', t.uuid, ':a')
     WHERE t.profile_id = ? AND t.device_id <> ? AND (t.received_at > ? OR (t.received_at = ? AND t.uuid > ?))
     ORDER BY t.received_at, t.uuid LIMIT ?;`,
		[profileId, deviceId, since[0], since[0], since[1], UPLOADS],
	);
	const last = rows[rows.length - 1], more = rows.length === UPLOADS;
	return {
		turns: rows.filter((r) => !from || new Date(r.said_at) > from).map((r) => ({ id: r.uuid, at: new Date(r.said_at), user: r.user, athena: r.athena })),
		next: more ? [new Date(last.received_at), last.uuid] : [new Date(now - 2 * MINUTE), ""],
		more,
	};
}

async function factsAfter(profileId, place, from, now) {
	const since = place || [from || EPOCH, "0"];
	const [rows] = await pool.query(
		`SELECT id, uuid, memory_key, memory_value, updated_at, deleted_at FROM user_memory
     WHERE profile_id = ? AND (updated_at > ? OR (updated_at = ? AND id > ?)) ORDER BY updated_at, id LIMIT ?;`,
		[profileId, since[0], since[0], Number(since[1]) || 0, FACTS],
	);
	const last = rows[rows.length - 1], more = rows.length === FACTS;
	return {
		facts: rows.map((r) => (r.deleted_at ? { id: r.uuid, deleted: true } : { id: r.uuid, text: factText(r), at: new Date(r.updated_at) })),
		next: more ? [new Date(last.updated_at), String(last.id)] : [new Date(now - 2 * MINUTE), "0"],
		more,
	};
}

/** What the family calls them, or their own first name. */
async function firstNameOf(profileId) {
	const [rows] = await pool.query(
		`SELECT COALESCE(
       (SELECT fm.display_name FROM family_members fm WHERE fm.profile_id = p.id AND fm.deleted_at IS NULL AND fm.display_name IS NOT NULL LIMIT 1),
       (SELECT cp.display_name FROM child_profiles cp WHERE cp.profile_id = p.id AND cp.deleted_at IS NULL LIMIT 1),
       p.full_name) AS name FROM profile p WHERE p.id = ? LIMIT 1;`,
		[profileId],
	);
	return String(rows[0]?.name || "").trim().split(/\s+/)[0].slice(0, 40) || null;
}

/** One step of a sync for the PC `deviceId`, whose token belongs to `profileId`. */
async function sync({ profileId, deviceId }, body = {}) {
	const now = new Date();
	const clock = clockFor(body, now);
	const { familyId } = await memory.resolveProfileId({ profileId });
	const remembers = await memoryEnabledForProfile(profileId);

	// The kind of conversation this person may have, as GET /session decides it for the PC.
	const mode = await gateMode("companion", profileId);

	const forget = body.forget ? clock.read(body.forget) : null;
	if (forget) await forgetEverything(profileId, forget);
	const forgot = await forgotAt(profileId);
	const live = (item) => item && item.at && (!forgot || item.at > forgot);

	const drops = list(body.drops, MAX_DROPS).filter((id) => UUID.test(id));
	for (const id of drops) await memory.deleteMemory({ profileId }, id).catch((err) => { if (!/not found/i.test(err.message)) throw err; });

	const read = (item) => (item && UUID.test(item.id) ? { ...item, at: clock.read(item.at) } : null);
	const notes = list(body.notes, MAX_NOTES).map(read).filter(Boolean).map((n) => ({ ...n, text: text(n.text, 500) }));
	const turns = list(body.turns, MAX_TURNS).map(read).filter(Boolean)
		.map((t) => ({ id: t.id, at: t.at, maybe: t.maybe === true, user: text(t.user, 6000), athena: text(t.athena, 12000) }));
	const good = notes.filter((n) => live(n) && n.text);
	const kept = remembers ? [...(await keepNotes(profileId, familyId, good)), ...notes.filter((n) => !good.includes(n)).map((n) => ({ id: n.id, uuid: null }))] : [];
	const same = await keepTurns(profileId, familyId, deviceId, mode, turns.filter((t) => live(t) && t.user && t.athena), remembers);

	const place = readCursor(body.cursor), from = body.from ? later(clock.read(body.from), forgot) : forgot;
	const chats = await chatsAfter(profileId, mode, place.chats, from, now);
	const sent = await sentAfter(profileId, deviceId, place.sent, from, now);
	const facts = remembers ? await factsAfter(profileId, place.facts, body.from ? clock.read(body.from) : null, now) : { facts: [], next: null, more: false };

	if (turns.length || !chats.more) learn(profileId).catch((err) => console.warn("[pc-sync] learning failed:", err.message));
	const more = chats.more || sent.more || facts.more;
	// Read-only copies for an adult, once, with the last step.
	const copies = body.copies === true && !more ? await copiesFor(profileId) : null;
	const byId = new Map([...chats.turns, ...sent.turns].map((t) => [t.id, t]));
	return {
		skew: clock.skew,
		name: await firstNameOf(profileId),
		memory: remembers,
		forgot_at: forgot,
		// Everything the PC sent that is settled, so it needn't be sent again.
		done: turns.map((t) => t.id),
		same,
		notes: kept,
		turns: [...byId.values()].map((t) => ({ ...t, user: t.user.slice(0, 6000), athena: t.athena.slice(0, 6000) })),
		facts: facts.facts,
		cursor: writeCursor({ chats: chats.next, sent: sent.next, facts: facts.next }),
		more,
		...(copies ? { copies } : {}),
	};
}

module.exports = { sync, learn, pairTurns, noteKey, factText, clockFor };
