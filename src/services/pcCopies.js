/**
 * Read-only copies for an adult's own linked Windows PC, so she can still answer
 * "what's on tomorrow?" with no internet (owner, 2026-12-27;
 * docs/architecture/athena-windows-sync.md, milestone 4).
 *
 * Only what those questions need: an event's title, time and place, an open task's
 * title and date, and who is in the family. Never notes, guests, links, email,
 * health, money or cameras: a copy on a laptop can be stolen with the laptop.
 *
 * Adults only, and decided here from the token's profile, not by the PC. Nothing in
 * this file writes anything, and one source failing never fails the sync:
 *   ok      this is all of it; replace the copy
 *   failed  couldn't be read just now; keep the older copy
 *   off     not linked any more; delete the copy
 */
const pool = require("../helpers/db");
const calendar = require("./connectors/googleCalendar");
const tasks = require("./connectors/googleTasks");
const { isNotConnected } = require("./connectors/http");
const { audienceForProfile } = require("./audience");
const { isoDay } = require("./familyPeople");

const DAYS = 14, MAX_ITEMS = 200, PATIENCE_MS = 20_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const line = (value, max) => String(value || "").replace(/\s+/g, " ").trim().slice(0, max);

/** An all-day event ends, for Google, on the day after its last one. */
function lastDay(start, end) {
	if (!DAY.test(end || "")) return start;
	const day = new Date(Date.parse(`${end}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
	return day < start ? start : day;
}

function eventLine(event) {
	if (!event.start) return null;
	const place = line(event.location, 120), whose = event.shared ? line(event.calendar, 60) : "";
	return {
		text: line(event.title, 200) + (place ? `, at ${place}` : "") + (whose ? ` (${whose} calendar)` : ""),
		from: event.start,
		to: event.allDay ? lastDay(event.start, event.end) : event.end || event.start,
		all_day: !!event.allDay,
	};
}

async function calendarCopy(profileId) {
	const read = await calendar.collectEvents(profileId, { days: DAYS, maxResults: MAX_ITEMS, cap: MAX_ITEMS });
	const items = read.events.map(eventLine).filter(Boolean);
	// Cut short: it can only speak for the time up to the last event it holds.
	return { until: read.truncated ? items[items.length - 1].from : read.timeMax, items };
}

async function taskCopy(profileId) {
	const read = await tasks.collectTasks(profileId);
	// A list that couldn't be read would look finished. The older copy is more honest.
	if (read.failed.length) throw new Error(`${read.failed.length} task lists could not be read`);
	const several = read.lists.length > 1;
	return {
		items: read.tasks.filter((t) => !t.done).sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999")).slice(0, MAX_ITEMS)
			.map((t) => ({ text: line(t.title, 200) + (several ? ` (${line(t.list, 60)})` : ""), from: t.due || null, to: null, all_day: true })),
	};
}

// Whole phrases: with "parent" in it, the PC's small model made Alex the person's own parent.
const ROLES = { owner: "a grown-up in this family", parent: "a grown-up in this family", guardian: "a grown-up in this family", child: "a child in this family" };
/** Who is in the family, for someone who looks after it. No grades: these have no school year, so an old copy would be wrong. */
async function familyCopy(profileId) {
	const [rows] = await pool.query(
		`SELECT fm.role, COALESCE(fm.display_name, cp.display_name, p.full_name) AS name, cp.birthday
     FROM family_members me
     JOIN family_members fm ON fm.family_id = me.family_id AND fm.deleted_at IS NULL
     JOIN profile p ON p.id = fm.profile_id
     LEFT JOIN child_profiles cp ON cp.profile_id = fm.profile_id AND cp.family_id = fm.family_id AND cp.deleted_at IS NULL
     WHERE me.profile_id = ? AND me.deleted_at IS NULL AND me.role IN ('owner', 'parent', 'guardian') AND fm.profile_id <> me.profile_id
     ORDER BY FIELD(fm.role, 'owner', 'parent', 'guardian', 'child'), fm.id LIMIT 40;`,
		[profileId],
	);
	return {
		items: rows.filter((r) => r.name).map((r) => {
			const born = isoDay(r.birthday);
			return { text: [line(r.name, 80), ROLES[r.role], born && `born ${born}`].filter(Boolean).join(", "), from: null, to: null, all_day: true };
		}),
	};
}

/** Slow is the same as failed: chats and notes shouldn't wait for Google. */
function inTime(work, ms) {
	let timer;
	const late = new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error("took too long")), ms); });
	return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** Null for a child. */
async function copiesFor(profileId, { patience = PATIENCE_MS } = {}) {
	if ((await audienceForProfile(profileId)) !== "adult") return null;
	const sources = { calendar: calendarCopy, tasks: taskCopy, family: familyCopy };
	const read = await Promise.all(Object.entries(sources).map(async ([name, copy]) => {
		try {
			return [name, { state: "ok", ...(await inTime(copy(profileId), patience)) }];
		} catch (err) {
			if (isNotConnected(err)) return [name, { state: "off", items: [] }];
			console.warn(`[pc-sync] no copy of ${name}:`, err.message);
			return [name, { state: "failed", items: [] }];
		}
	}));
	return Object.fromEntries(read);
}

module.exports = { copiesFor, eventLine, lastDay };
