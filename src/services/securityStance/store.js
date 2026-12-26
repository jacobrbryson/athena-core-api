/** Security stance and safety check-in persistence (migration 0146). Tests swap in an in-memory twin. */
const pool = require("../../helpers/db");

const HOME = { stance: "home", version: 0, setBy: null, setAt: null, reason: null, plannedEnd: null, plannedEndAskedAt: null, entryCheckPending: false, lastCheckedAt: null };
const date = (v) => (v ? new Date(v) : null);

async function current() {
	const [[r]] = await pool.query("SELECT * FROM athena_security_stance WHERE id = 1");
	return r
		? { stance: r.stance, version: Number(r.version), setBy: r.set_by === null ? null : Number(r.set_by), setAt: date(r.set_at), reason: r.reason, plannedEnd: date(r.planned_end), plannedEndAskedAt: date(r.planned_end_asked_at), entryCheckPending: !!r.entry_check_pending, lastCheckedAt: date(r.last_checked_at) }
		: { ...HOME };
}

/** Apply a change only if nobody else changed it first. The history row, audit row and the change commit together. */
async function change({ fromVersion, from, to, profileId, reason, plannedEnd, entryCheck, actionUuid, now }) {
	// Outside the transaction: inside it, its shared lock deadlocks two approvals made at once.
	await pool.query("INSERT IGNORE INTO athena_security_stance (id) VALUES (1)");
	const conn = await pool.getConnection();
	try {
		await conn.beginTransaction();
		const [res] = await conn.query(
			`UPDATE athena_security_stance SET stance = ?, version = version + 1, set_by = ?, set_at = ?, reason = ?, planned_end = ?,
			   planned_end_asked_at = NULL, entry_check_pending = ?, last_checked_at = NULL
			 WHERE id = 1 AND version = ?`,
			[to, profileId, now, reason, plannedEnd, entryCheck ? 1 : 0, fromVersion]
		);
		if (!res.affectedRows) {
			await conn.rollback();
			return false;
		}
		await conn.query(
			"INSERT INTO athena_security_stance_change (version, from_stance, to_stance, changed_by, reason, planned_end, action_uuid, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
			[fromVersion + 1, from, to, profileId, reason, plannedEnd, actionUuid, now]
		);
		await conn.query("INSERT INTO athena_access_audit (subject, action, actor) VALUES (?, 'security_stance', ?)", [String(profileId), `${from}->${to}`]);
		await conn.query("DELETE FROM athena_security_device_state");
		await conn.query("DELETE FROM athena_security_stance_proof");
		await conn.commit();
		return true;
	} catch (err) {
		await conn.rollback().catch(() => undefined);
		throw err;
	} finally {
		conn.release();
	}
}

async function history(limit = 10) {
	const [rows] = await pool.query(
		`SELECT c.from_stance, c.to_stance, c.reason, c.changed_at, p.full_name FROM athena_security_stance_change c
		 LEFT JOIN profile p ON p.id = c.changed_by ORDER BY c.id DESC LIMIT ?`,
		[limit]
	);
	return rows.map((r) => ({ from: r.from_stance, to: r.to_stance, reason: r.reason, at: date(r.changed_at), by: r.full_name || null }));
}

async function nameOf(profileId) {
	if (!profileId) return null;
	const [[r]] = await pool.query("SELECT full_name FROM profile WHERE id = ?", [profileId]);
	return r?.full_name || null;
}

async function saveProof(profileId, signedInAt) {
	await pool.query("INSERT INTO athena_security_stance_proof (profile_id, signed_in_at) VALUES (?, ?) ON DUPLICATE KEY UPDATE signed_in_at = VALUES(signed_in_at)", [profileId, signedInAt]);
}
async function proof(profileId) {
	const [[r]] = await pool.query("SELECT signed_in_at FROM athena_security_stance_proof WHERE profile_id = ?", [profileId]);
	return date(r?.signed_in_at);
}

/** One caller gets the entry check; a second pass at the same moment gets false. */
async function claimEntryCheck(version) {
	const [r] = await pool.query("UPDATE athena_security_stance SET entry_check_pending = 0 WHERE id = 1 AND version = ? AND entry_check_pending = 1", [version]);
	return r.affectedRows === 1;
}
async function owedEntryCheck(version) {
	await pool.query("UPDATE athena_security_stance SET entry_check_pending = 1 WHERE id = 1 AND version = ?", [version]);
}
async function markAsked(version, now) {
	await pool.query("UPDATE athena_security_stance SET planned_end_asked_at = ? WHERE id = 1 AND version = ?", [now, version]);
}
async function markChecked(version, now) {
	await pool.query("UPDATE athena_security_stance SET last_checked_at = ? WHERE id = 1 AND version = ?", [now, version]);
}

async function offlineDevices() {
	const [rows] = await pool.query("SELECT device_key, label, since FROM athena_security_device_state");
	return new Map(rows.map((r) => [r.device_key, { label: r.label, since: date(r.since) }]));
}
async function addOffline(key, label, since) {
	await pool.query("INSERT IGNORE INTO athena_security_device_state (device_key, label, since) VALUES (?, ?, ?)", [key.slice(0, 190), label.slice(0, 160), since]);
}
async function removeOffline(key) {
	await pool.query("DELETE FROM athena_security_device_state WHERE device_key = ?", [key.slice(0, 190)]);
}

// -- the safety check-in ---------------------------------------------------------

async function familyIdOf(profileId) {
	const [[r]] = await pool.query("SELECT family_id FROM family_members WHERE profile_id = ? AND deleted_at IS NULL ORDER BY (role = 'owner') DESC, created_at LIMIT 1", [profileId]);
	return r ? Number(r.family_id) : null;
}
async function members(familyId) {
	const [rows] = await pool.query(
		`SELECT fm.profile_id, fm.role, COALESCE(fm.display_name, p.full_name) AS name FROM family_members fm JOIN profile p ON p.id = fm.profile_id
		 WHERE fm.family_id = ? AND fm.deleted_at IS NULL ORDER BY FIELD(fm.role, 'owner', 'parent', 'guardian', 'child'), fm.created_at`,
		[familyId]
	);
	return rows.map((r) => ({ profileId: Number(r.profile_id), role: r.role, name: String(r.name || "Someone").split(" ")[0] }));
}
async function openCheckin({ uuid, familyId, kind, profileId, now }) {
	await pool.query("INSERT IGNORE INTO athena_safety_checkin (uuid, family_id, kind, open_key, opened_by, opened_at) VALUES (?, ?, ?, ?, ?, ?)", [uuid, familyId, kind, String(familyId), profileId, now]);
	return liveCheckin(familyId);
}
async function liveCheckin(familyId) {
	const [[r]] = await pool.query("SELECT id, uuid, family_id, kind, opened_by, opened_at FROM athena_safety_checkin WHERE open_key = ?", [String(familyId)]);
	return r ? { id: Number(r.id), uuid: r.uuid, familyId: Number(r.family_id), kind: r.kind, openedBy: Number(r.opened_by), openedAt: date(r.opened_at) } : null;
}
async function closeCheckins(kind, now) {
	await pool.query("UPDATE athena_safety_checkin SET open_key = NULL, closed_at = ? WHERE kind = ? AND open_key IS NOT NULL", [now, kind]);
}
async function addReply(checkinId, profileId, status, now) {
	const [r] = await pool.query("INSERT INTO athena_safety_checkin_reply (checkin_id, profile_id, status, replied_at) VALUES (?, ?, ?, ?)", [checkinId, profileId, status, now]);
	return Number(r.insertId);
}
/** Each person's latest answer. */
async function replies(checkinId) {
	const [rows] = await pool.query(
		`SELECT r.profile_id, r.status, r.replied_at FROM athena_safety_checkin_reply r
		 WHERE r.checkin_id = ? AND r.id = (SELECT MAX(id) FROM athena_safety_checkin_reply WHERE checkin_id = r.checkin_id AND profile_id = r.profile_id)`,
		[checkinId]
	);
	return new Map(rows.map((r) => [Number(r.profile_id), { status: r.status, at: date(r.replied_at) }]));
}

// -- offers ("Not now") ------------------------------------------------------------

async function declinedAt(profileId, topic, key) {
	const [[r]] = await pool.query("SELECT declined_at FROM athena_feature_offer WHERE profile_id = ? AND topic = ? AND offer_key = ?", [profileId, topic, key]);
	return date(r?.declined_at);
}
async function decline(profileId, topic, key) {
	await pool.query("INSERT INTO athena_feature_offer (profile_id, topic, offer_key) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE declined_at = CURRENT_TIMESTAMP", [profileId, topic, key.slice(0, 120)]);
}

module.exports = {
	current, change, history, nameOf, saveProof, proof, claimEntryCheck, owedEntryCheck, markAsked, markChecked,
	offlineDevices, addOffline, removeOffline, familyIdOf, members, openCheckin, liveCheckin, closeCheckins, addReply, replies, declinedAt, decline,
};
