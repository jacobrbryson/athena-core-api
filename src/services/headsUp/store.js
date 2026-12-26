/** Heads-up persistence (migration 0146). Tests swap in an in-memory twin. */
const pool = require("../../helpers/db");

const date = (v) => (v ? new Date(v) : null);
const parse = (v) => {
	if (v == null || typeof v === "object") return v;
	try { return JSON.parse(v); } catch { return null; }
};
const shape = (r) =>
	r && {
		id: Number(r.id), uuid: r.uuid, profileId: Number(r.profile_id), level: r.level, revision: Number(r.revision), signals: parse(r.signals) || [], unchecked: parse(r.unchecked) || [],
		deadline: date(r.deadline), text: r.text, gotItAt: date(r.got_it_at), mutedAt: date(r.muted_at), feedback: r.feedback, openedAt: date(r.opened_at), updatedAt: date(r.updated_at), closedAt: date(r.closed_at),
	};

async function enabled(profileId) {
	const [[r]] = await pool.query("SELECT enabled FROM athena_heads_up_pref WHERE profile_id = ?", [profileId]);
	return !!r?.enabled;
}
async function setEnabled(profileId, on, actionUuid) {
	await pool.query(
		`INSERT INTO athena_heads_up_pref (profile_id, enabled, action_uuid) VALUES (?, ?, ?)
		 ON DUPLICATE KEY UPDATE enabled = VALUES(enabled), action_uuid = VALUES(action_uuid)`,
		[profileId, on ? 1 : 0, actionUuid]
	);
}
async function enabledProfiles() {
	const [rows] = await pool.query("SELECT profile_id FROM athena_heads_up_pref WHERE enabled = 1");
	return rows.map((r) => Number(r.profile_id));
}
async function open(profileId) {
	const [[r]] = await pool.query("SELECT * FROM athena_heads_up_situation WHERE profile_id = ? AND open_key = 'open'", [profileId]);
	return shape(r) || null;
}
/** False when one is already open (another pass got there first). */
async function insert({ uuid, profileId, level, signals, unchecked, deadline, text, now }) {
	const [r] = await pool.query(
		`INSERT IGNORE INTO athena_heads_up_situation (uuid, profile_id, open_key, level, signals, unchecked, deadline, text, opened_at, updated_at)
		 VALUES (?, ?, 'open', ?, ?, ?, ?, ?, ?, ?)`,
		[uuid, profileId, level, JSON.stringify(signals), JSON.stringify(unchecked), deadline, text, now, now]
	);
	return r.affectedRows === 1;
}
async function remove(uuid) {
	await pool.query("DELETE FROM athena_heads_up_situation WHERE uuid = ?", [uuid]);
}
async function update(id, { level, revision, signals, unchecked, deadline, text, now }) {
	await pool.query(
		`UPDATE athena_heads_up_situation SET level = ?, revision = ?, signals = ?, unchecked = ?, deadline = ?, text = ?, updated_at = ?, got_it_at = NULL WHERE id = ? AND open_key = 'open'`,
		[level, revision, JSON.stringify(signals), JSON.stringify(unchecked), deadline, text, now, id]
	);
}
async function close(id, now) {
	await pool.query("UPDATE athena_heads_up_situation SET open_key = NULL, closed_at = ? WHERE id = ?", [now, id]);
}
const REACT = { got_it: "got_it_at = COALESCE(got_it_at, UTC_TIMESTAMP())", mute: "muted_at = COALESCE(muted_at, UTC_TIMESTAMP())", not_useful: "feedback = 'not_useful'" };
async function react(profileId, uuid, reaction) {
	const [r] = await pool.query(`UPDATE athena_heads_up_situation SET ${REACT[reaction]}, updated_at = updated_at WHERE profile_id = ? AND uuid = ?`, [profileId, uuid]);
	if (r.affectedRows) return true;
	const [[row]] = await pool.query("SELECT id FROM athena_heads_up_situation WHERE profile_id = ? AND uuid = ?", [profileId, uuid]);
	return !!row;
}

module.exports = { enabled, setEnabled, enabledProfiles, open, insert, remove, update, close, react };
