/**
 * Images in chat: the bytes (a private bucket, default `athena-chat-images`,
 * no lifecycle rule) and the rows that lead to them (migration 0131).
 *
 * Nothing is ever public: every read goes through the API, and an image is
 * readable by the person who owns it and by anyone who can see a message that
 * shows it — the transcript's own presence rule (services/message.js).
 */
const { randomUUID } = require("node:crypto");
const pool = require("../../helpers/db");
const { VISIBLE_TO_VIEWER_SQL } = require("../message");

const BUCKET = () => process.env.CHAT_IMAGE_BUCKET || "athena-chat-images";
const EXT = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const MAX_BYTES = 8 * 1024 * 1024;
/** Images one message can carry. */
const MAX_PER_MESSAGE = 8;
/** A 'working' row older than this belongs to a process that died. */
const STALE_MS = 8 * 60_000;
const STALE_ERROR = "It stopped partway through.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const refuse = (status, message) => Object.assign(new Error(message), { status });

let storageClient = null;
function storage() {
	if (!storageClient) {
		const { Storage } = require("@google-cloud/storage");
		storageClient = new Storage({ projectId: process.env.GCP_PROJECT_ID || undefined });
	}
	return storageClient;
}

/** What the bytes really are, whatever the sender called them. Null for anything else. */
function sniff(buf) {
	if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) {
		return { mime: "image/png", width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
	}
	if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: "image/jpeg" };
	if (buf.length > 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return { mime: "image/webp" };
	return null;
}

const size = (n) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Math.min(Math.round(Number(n)), 20000) : null);

/** The date first so the bucket lists in order. */
function objectName(profileId, uuid, ext, suffix = "") {
	return `${new Date().toISOString().slice(0, 10)}/${Number(profileId)}/${uuid}${suffix}.${ext}`;
}

async function put(name, buf, contentType) {
	await storage().bucket(BUCKET()).file(name).save(buf, {
		resumable: false,
		contentType,
		metadata: { cacheControl: "private, no-store" },
	});
	return `gs://${BUCKET()}/${name}`;
}

function fileOf(uri) {
	const m = /^gs:\/\/([^/]+)\/(.+)$/.exec(uri || "");
	if (!m) throw new Error("bad image uri");
	return storage().bucket(m[1]).file(m[2]);
}

const drop = (uri) => (uri ? fileOf(uri).delete({ ignoreNotFound: true }).catch((e) => console.warn("[chatImages] delete failed:", e.message)) : null);

const json = (v) => (typeof v === "string" ? JSON.parse(v) : v || null);

function isStale(row, now = Date.now()) {
	return row.status === "working" && now - new Date(row.started_at || row.created_at).getTime() > STALE_MS;
}

/** What a client may know about an image: never its bucket path. */
function shape(row) {
	const stale = isStale(row);
	const job = json(row.job);
	return {
		uuid: row.uuid,
		kind: row.kind,
		status: row.deleted_at ? "deleted" : stale ? "failed" : row.status,
		width: row.width ?? null,
		height: row.height ?? null,
		name: row.name ?? null,
		created_at: new Date(row.created_at).toISOString(),
		...(row.preview_uri && row.status === "working" && !row.deleted_at ? { preview: /-(\d+-\d+)\.png$/.exec(row.preview_uri)?.[1] || "1" } : {}),
		...(row.kind === "made" && job?.brief ? { brief: job.brief } : {}),
		...(stale ? { error: STALE_ERROR } : row.error ? { error: row.error } : {}),
	};
}

async function saveUpload({ profileId, buf, kind = "upload", width, height, name }) {
	const what = sniff(buf);
	if (!what) throw refuse(400, "Images must be PNG, JPEG or WebP.");
	if (buf.length > MAX_BYTES) throw refuse(413, "That image is too large.");
	if (kind === "mask" && what.mime !== "image/png") throw refuse(400, "A selection must be a PNG.");
	const uuid = randomUUID();
	const uri = await put(objectName(profileId, uuid, EXT[what.mime], kind === "mask" ? "-mask" : ""), buf, what.mime);
	const row = {
		uuid,
		profile_id: profileId,
		kind,
		status: "ready",
		mime: what.mime,
		width: size(what.width || width),
		height: size(what.height || height),
		bytes: buf.length,
		name: typeof name === "string" && name.trim() ? name.trim().slice(0, 160) : null,
		uri,
		created_at: new Date(),
	};
	try {
		await pool.query("INSERT INTO athena_chat_image SET ?", [row]);
	} catch (err) {
		await drop(uri);
		throw err;
	}
	return shape(row);
}

/** Rows this person may use: their own, or on a message they can see. In the order asked for. */
async function readable(uuids, viewer) {
	const ids = [...new Set((Array.isArray(uuids) ? uuids : []).filter((u) => typeof u === "string" && UUID.test(u)))];
	if (!ids.length || !Number.isFinite(Number(viewer))) return [];
	const [rows] = await pool.query(
		`SELECT i.* FROM athena_chat_image i
		  WHERE i.uuid IN (?)
		    AND (i.profile_id = ? OR (i.kind <> 'mask' AND EXISTS (
		      SELECT 1 FROM athena_chat_image_message l
		        JOIN message m ON m.uuid = l.message_uuid
		       WHERE l.image_uuid = i.uuid
		         AND (m.private_profile_id IS NULL OR m.private_profile_id = ?)
		         AND ${VISIBLE_TO_VIEWER_SQL})))`,
		[ids, viewer, viewer, viewer],
	);
	return ids.map((id) => rows.find((r) => r.uuid === id)).filter(Boolean);
}

async function find(uuid, viewer) {
	return (await readable([uuid], viewer))[0] || null;
}

/** Show these images on a message. */
async function link(messageUuid, uuids) {
	if (!uuids.length) return;
	await pool.query("INSERT IGNORE INTO athena_chat_image_message (message_uuid, image_uuid, position) VALUES ?", [
		uuids.map((u, i) => [messageUuid, u, i]),
	]);
}

/**
 * Add `images` to the messages that show some. The caller has already decided
 * these messages may be seen. Never throws: a transcript without its pictures
 * beats no transcript (and before migration 0131 that is the only kind).
 */
async function attach(messages) {
	const ids = (messages || []).map((m) => m.uuid).filter(Boolean);
	if (!ids.length) return messages;
	try {
		const [rows] = await pool.query(
			`SELECT l.message_uuid, i.* FROM athena_chat_image_message l
			   JOIN athena_chat_image i ON i.uuid = l.image_uuid
			  WHERE l.message_uuid IN (?) AND i.kind <> 'mask'
			  ORDER BY l.message_uuid, l.position`,
			[ids],
		);
		if (!rows.length) return messages;
		const byMessage = new Map();
		for (const row of rows) {
			if (!byMessage.has(row.message_uuid)) byMessage.set(row.message_uuid, []);
			byMessage.get(row.message_uuid).push(shape(row));
		}
		return messages.map((m) => (byMessage.has(m.uuid) ? { ...m, images: byMessage.get(m.uuid) } : m));
	} catch (err) {
		if (err?.code !== "ER_NO_SUCH_TABLE") console.warn("[chatImages] attach failed:", err.message);
		return messages;
	}
}

async function bytes(row) {
	const [buf] = await fileOf(row.uri).download();
	return buf;
}

/** The stored file to stream: the finished image, or the latest preview while it is being made. */
function openFile(row, { preview = false } = {}) {
	if (row.deleted_at) return null;
	if (preview ? !row.preview_uri : !row.uri) return null;
	return { file: fileOf(preview ? row.preview_uri : row.uri), contentType: preview ? "image/png" : row.mime };
}

/** Rows for images about to be made. They exist before the reply that promises them is saved. */
async function queue({ profileId, jobs }) {
	const now = new Date();
	const rows = jobs.map((job) => ({
		uuid: randomUUID(),
		profile_id: profileId,
		kind: "made",
		status: "working",
		job: JSON.stringify(job),
		created_at: now,
		started_at: now,
	}));
	await pool.query("INSERT INTO athena_chat_image (uuid, profile_id, kind, status, job, created_at, started_at) VALUES ?", [
		rows.map((r) => [r.uuid, r.profile_id, r.kind, r.status, r.job, r.created_at, r.started_at]),
	]);
	return rows;
}

async function workingCount(profileId) {
	const [rows] = await pool.query(
		"SELECT COUNT(*) AS n FROM athena_chat_image WHERE profile_id = ? AND status = 'working' AND deleted_at IS NULL AND started_at > ?",
		[profileId, new Date(Date.now() - STALE_MS)],
	);
	return Number(rows[0]?.n) || 0;
}

/**
 * Take a failed (or stalled) image for another attempt. Null when someone
 * already did. `started_at` is the attempt's token: only the attempt that
 * holds it may write a result.
 */
async function claimRetry(uuid, profileId) {
	const now = new Date();
	const [r] = await pool.query(
		`UPDATE athena_chat_image SET status = 'working', error = NULL, preview_uri = NULL, started_at = ?
		  WHERE uuid = ? AND profile_id = ? AND kind = 'made' AND deleted_at IS NULL
		    AND (status = 'failed' OR (status = 'working' AND started_at < ?))`,
		[now, uuid, profileId, new Date(now.getTime() - STALE_MS)],
	);
	if (!r.affectedRows) return null;
	const [rows] = await pool.query("SELECT * FROM athena_chat_image WHERE uuid = ?", [uuid]);
	return rows[0] || null;
}

const MINE = "uuid = ? AND status = 'working' AND started_at = ? AND deleted_at IS NULL";

async function savePreview(row, buf, n) {
	const uri = await put(objectName(row.profile_id, row.uuid, "png", `-preview-${new Date(row.started_at).getTime()}-${n}`), buf, "image/png");
	const [prior] = await pool.query("SELECT preview_uri FROM athena_chat_image WHERE uuid = ?", [row.uuid]);
	const [r] = await pool.query(`UPDATE athena_chat_image SET preview_uri = ? WHERE ${MINE}`, [uri, row.uuid, row.started_at]);
	await drop(r.affectedRows ? prior[0]?.preview_uri : uri);
}

async function finish(row, { buf, revisedPrompt, model, usage }) {
	const what = sniff(buf);
	if (!what) throw new Error("the model returned something that isn't an image");
	// Named by attempt, so a late first attempt can never overwrite or delete a retry's picture.
	const uri = await put(objectName(row.profile_id, row.uuid, EXT[what.mime], `-${new Date(row.started_at).getTime()}`), buf, what.mime);
	const [r] = await pool.query(
		`UPDATE athena_chat_image SET status = 'ready', mime = ?, width = ?, height = ?, bytes = ?, uri = ?,
		   revised_prompt = ?, model = ?, token_usage = ?, error = NULL, finished_at = ? WHERE ${MINE}`,
		[what.mime, size(what.width), size(what.height), buf.length, uri, revisedPrompt || null, String(model || "").slice(0, 80),
			usage ? JSON.stringify(usage) : null, new Date(), row.uuid, row.started_at],
	);
	// Deleted or taken over while it was being made: don't leave bytes behind.
	if (!r.affectedRows) await drop(uri);
	const [rows] = await pool.query("SELECT preview_uri FROM athena_chat_image WHERE uuid = ?", [row.uuid]);
	if (r.affectedRows && rows[0]?.preview_uri) {
		await drop(rows[0].preview_uri);
		await pool.query("UPDATE athena_chat_image SET preview_uri = NULL WHERE uuid = ?", [row.uuid]);
	}
	return !!r.affectedRows;
}

async function fail(row, message) {
	await pool.query(`UPDATE athena_chat_image SET status = 'failed', error = ?, finished_at = ? WHERE ${MINE}`, [
		String(message).slice(0, 400), new Date(), row.uuid, row.started_at,
	]);
}

/** Everything this person has made, newest first. */
async function library(profileId, { before = null, limit = 40 } = {}) {
	const at = before ? new Date(before) : null;
	const [rows] = await pool.query(
		`SELECT * FROM athena_chat_image WHERE profile_id = ? AND kind = 'made' AND status = 'ready' AND deleted_at IS NULL
		  ${at && Number.isFinite(at.getTime()) ? "AND created_at < ?" : ""} ORDER BY created_at DESC, id DESC LIMIT ?`,
		[profileId, ...(at && Number.isFinite(at.getTime()) ? [at] : []), Math.min(Math.max(Number(limit) || 40, 1), 100)],
	);
	return rows.map(shape);
}

/** Delete one of your own: the bytes go, a tombstone stays so the transcript still makes sense. */
async function remove(uuid, profileId) {
	const [rows] = await pool.query("SELECT * FROM athena_chat_image WHERE uuid = ? AND profile_id = ? AND deleted_at IS NULL", [uuid, profileId]);
	const row = rows[0];
	if (!row) return false;
	// Bytes first. If the bucket refuses, the row stays and the person can try again.
	for (const uri of [row.uri, row.preview_uri]) if (uri) await fileOf(uri).delete({ ignoreNotFound: true });
	await pool.query(
		"UPDATE athena_chat_image SET deleted_at = ?, uri = NULL, preview_uri = NULL, job = NULL, revised_prompt = NULL, name = NULL, error = NULL WHERE uuid = ?",
		[new Date(), uuid],
	);
	return true;
}

module.exports = {
	MAX_PER_MESSAGE, MAX_BYTES, STALE_MS, UUID,
	saveUpload, readable, find, link, attach, bytes, openFile, queue, workingCount, claimRetry,
	savePreview, finish, fail, library, remove, shape, sniff, isStale,
	_setStorage: (s) => (storageClient = s),
};
