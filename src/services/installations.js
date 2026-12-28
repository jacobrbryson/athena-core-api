/**
 * Everywhere Athena is installed: the read behind System → Installations.
 *
 * An installation is a program running somewhere: the app on a phone or car,
 * the bridge on the home computer, the server itself. Browsers that only
 * receive notifications and phone numbers she can text share the
 * `paired_device` table but are not installs, so they are left out.
 *
 * What it may say is limited on purpose. This page is for looking after the
 * software, not the people using it. Everyone sees their own installs, and
 * a parent sees the PCs linked for their children, which they can unlink. The
 * owner also sees the rest of their own family's, with the last check-in
 * rounded to whole days: a time would say when someone was on their phone.
 * No message, location or usage is read here.
 *
 * Read-only. Turning an install off or asking it to update would change who can
 * reach Athena, which is the owner's decision (docs/architecture/kids-offline-windows.md §11).
 */
const pool = require("../helpers/db");
const { isOwner } = require("./systemHealth");
const androidRelease = require("./androidRelease");
const windowsRelease = require("./windowsRelease");
const { CHILDS_PC_SQL } = require("./devices");
const outageStore = require("./outage/store");

const DAY = 86_400_000;
const QUIET_DAYS = 7;
const BRIDGE_QUIET_MS = DAY;
const KIND = { android: "phone", car: "car", windows: "pc" };

function parse(value) {
	if (!value) return {};
	if (typeof value !== "string") return value;
	try { return JSON.parse(value) || {}; } catch { return {}; }
}

const daysSince = (at, now) => (at ? Math.max(0, Math.floor((now - at) / DAY)) : null);

/** 'current' | 'behind' | 'unknown', against the published release for that kind. */
function versionStatus(app, release) {
	if (!Number.isInteger(app?.versionCode) || !release) return "unknown";
	return app.versionCode >= release.versionCode ? "current" : "behind";
}

/**
 * Silence is judged first: anything else an install said is as old as its last
 * check-in. Quiet isn't called broken, because a phone in a drawer isn't.
 */
function deviceHealth(row, app, days) {
	if (days === null) return { status: "quiet", detail: "Hasn't checked in yet" };
	if (days >= QUIET_DAYS) return { status: "quiet", detail: `Not heard from in ${days} days` };
	// A PC gets no notifications, so there is nothing more to check.
	if (row.platform === "windows") return { status: "ok", detail: "Checking in normally" };
	if (Number(row.push_failures) > 0) return { status: "attention", detail: "The last notification didn't go through" };
	if (app?.notificationsOn === false) return { status: "attention", detail: "Notifications are turned off on the device" };
	if (!row.push_provider) return { status: "attention", detail: "Notifications aren't set up" };
	return { status: "ok", detail: "Checking in normally" };
}

function describeDevice(row, { profileId, releases, now }) {
	const app = parse(row.capabilities).app || null;
	const mine = Number(row.profile_id) === Number(profileId);
	const seen = row.last_seen_at ? new Date(row.last_seen_at) : null;
	const days = daysSince(seen, now);
	return {
		id: row.uuid,
		kind: KIND[row.platform],
		name: row.name,
		mine,
		person: mine ? null : row.person || "Family member",
		version: app?.versionName || null,
		versionStatus: versionStatus(app, releases[row.platform === "windows" ? "windows" : "android"]),
		// Unlinking only stops cloud access. It changes nothing on the PC itself.
		canUnlink: row.platform === "windows" && (mine || !!Number(row.childs_pc)),
		health: deviceHealth(row, app, days),
		lastCheckInAt: mine && seen ? seen.toISOString() : null,
		lastCheckInDays: days,
	};
}

async function deviceRows(profileId, owner) {
	const platforms = Object.keys(KIND);
	// Family membership is resolved in the query, so an id can never be asked for.
	const [rows] = await pool.query(
		`SELECT d.uuid, d.profile_id, d.name, d.platform, d.capabilities, d.push_provider, d.push_failures, d.last_seen_at,
		        ${CHILDS_PC_SQL} AS childs_pc,
		        (SELECT MAX(m.display_name) FROM family_members m WHERE m.profile_id = d.profile_id AND m.deleted_at IS NULL) AS person
		 FROM paired_device d
		 WHERE d.token_hash IS NOT NULL AND d.revoked_at IS NULL AND d.platform IN (?)
		   AND (d.profile_id = ? OR ${CHILDS_PC_SQL}${owner ? ` OR d.profile_id IN (
		     SELECT other.profile_id FROM family_members me
		     JOIN family_members other ON other.family_id = me.family_id AND other.deleted_at IS NULL
		     WHERE me.profile_id = ? AND me.deleted_at IS NULL AND me.role IN ('owner', 'parent', 'guardian'))` : ""})
		 ORDER BY d.last_seen_at DESC`,
		[profileId, platforms, profileId, profileId, ...(owner ? [profileId] : [])]
	);
	return rows;
}

function serverInstall(env, now) {
	return {
		id: "server", kind: "server", name: "Athena's server", mine: false, person: null,
		version: env.K_REVISION || null, versionStatus: "unknown",
		health: { status: "ok", detail: "Answered this page" },
		lastCheckInAt: now.toISOString(), lastCheckInDays: 0,
	};
}

/** The bridge doesn't call in; the outage watch asks it and keeps the answer. */
function bridgeInstall(bridge, now) {
	if (!bridge || (bridge.state === "unknown" && !bridge.lastOkAt)) return null;
	const stale = !bridge.lastOkAt || now - bridge.lastOkAt > BRIDGE_QUIET_MS;
	const health = bridge.state !== "ready"
		? { status: "attention", detail: bridge.state === "unreachable" ? "Can't be reached" : "Running, but needs attention" }
		: stale ? { status: "quiet", detail: "Hasn't been checked in the last day" }
			: { status: "ok", detail: "Answered its last check" };
	return {
		id: "home-bridge", kind: "home", name: "Home camera bridge", mine: false, person: null,
		version: null, versionStatus: "unknown", health,
		lastCheckInAt: bridge.lastOkAt ? bridge.lastOkAt.toISOString() : null,
		lastCheckInDays: daysSince(bridge.lastOkAt, now),
	};
}

async function list(profileId, { now = new Date(), env = process.env } = {}) {
	const owner = await isOwner(profileId);
	// A source that can't be read is named, never shown as "nothing installed".
	const unavailable = [];
	const [rows, release, pcRelease, bridge] = await Promise.all([
		deviceRows(profileId, owner),
		androidRelease.latest().catch(() => { unavailable.push("latest Android version"); return null; }),
		windowsRelease.latest().catch(() => { unavailable.push("latest Windows version"); return null; }),
		owner ? outageStore.bridgeHealth().catch(() => { unavailable.push("home camera bridge"); return null; }) : null,
	]);
	const installs = rows.map((row) => describeDevice(row, { profileId, releases: { android: release, windows: pcRelease }, now }));
	const home = bridgeInstall(bridge, now);
	if (home) installs.push(home);
	installs.push(serverInstall(env, now));
	return {
		owner,
		latestAndroid: release ? { versionName: release.versionName, builtAt: release.builtAt } : null,
		installs,
		unavailable,
		checkedAt: now.toISOString(),
	};
}

module.exports = { list, versionStatus };
