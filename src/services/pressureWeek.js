/**
 * "Measure for a week" (owner, 2026-12-25): seven days of blood pressure,
 * morning and evening, with a phone reminder at the two times the person
 * picked, and an average to show a doctor at the end.
 *
 * The plan is one row (blood_pressure_week, migration 0142). What's done is
 * never stored: a session is done when a sitting is logged in it, so readings
 * from the guide, the form and chat all count, and removing one un-ticks it.
 * A missed session stays missed; the week carries on and still ends on time.
 *
 * ## The push
 *
 * Like a recurring health check (familyHealthSchedules.js), it's a reminder
 * the person set up, not Athena speaking first: it isn't initiative and it
 * arrives at the minute they chose. It goes only to them, once per session,
 * not at all when they've already measured, and it stops after the seventh
 * evening. Push's own consent (push_enabled) still applies. Each reminder
 * books its own wake-up (reminderWakeups); the hourly incidents run is the
 * backstop. The text never holds a number: it shows on a locked phone.
 */
const { randomUUID } = require("node:crypto");
const pool = require("../helpers/db");
const wakeups = require("./reminderWakeups");
const bloodPressure = require("./bloodPressure");
const { zonedInstant, localDateOf } = require("./guardianEngine/protocols");

const { badRequest, addDays, ymd } = bloodPressure.util;
const TRIGGER_ID = "blood_pressure_due";
const URL = "/health/blood-pressure?measure=1";
const DAYS = 7;
const PARTS = ["morning", "evening"];
/** Morning and evening have to be real opposites for comparing them to mean anything. */
const MIN_GAP_MINUTES = 4 * 60;
const MAX_ATTEMPTS = 5;
const RETRY_MS = 2 * 60_000;
const STALE_CLAIM_MS = 5 * 60_000;
const NUDGE_TTL_MS = 4 * 3_600_000;

const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const isTime = (v) => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const middle = (row) => (minutes(row.morning_time) + minutes(row.evening_time)) / 2;
const partOf = (row, hhmm) => (minutes(hhmm) < middle(row) ? "morning" : "evening");
const clockIn = (date, timeZone) => new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
const lastDay = (row) => addDays(ymd(row.starts_on), DAYS - 1);

function zone(value) {
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: value });
		return typeof value === "string" && value.length <= 64 ? value : null;
	} catch {
		return null;
	}
}

/** The two times, or the reason they won't do. */
function times(body = {}) {
	if (!isTime(body.morning) || !isTime(body.evening)) throw badRequest("Pick a morning time and an evening time, like 07:30 and 20:30.");
	if (minutes(body.evening) - minutes(body.morning) < MIN_GAP_MINUTES) throw badRequest("The evening time needs to be at least 4 hours after the morning one.");
	return { morning_time: body.morning, evening_time: body.evening };
}

/** All 14 sessions: { date, part, at }. */
function slotsOf(row) {
	const from = ymd(row.starts_on);
	return Array.from({ length: DAYS }, (_, d) => addDays(from, d)).flatMap((date) =>
		PARTS.map((part) => ({ date, part, at: zonedInstant(date, row[`${part}_time`], row.time_zone) }))
	);
}
const nextAfter = (row, now) => slotsOf(row).find((s) => s.at > now)?.at || null;

/** The session each sitting belongs to. One logged without a time belongs to neither half. */
const sittingsIn = (row, sittings, date, part) => sittings.filter((s) => s.taken_on === date && s.taken_time && partOf(row, s.taken_time) === part);

function average(sittings) {
	const mean = (key) => {
		const each = sittings.flatMap((s) => {
			const known = s.readings.map((r) => r[key]).filter((v) => v != null);
			return known.length ? [known.reduce((a, b) => a + b, 0) / known.length] : [];
		});
		return each.length ? Math.round(each.reduce((a, b) => a + b, 0) / each.length) : null;
	};
	return sittings.length ? { systolic: mean("systolic"), diastolic: mean("diastolic"), pulse: mean("pulse"), sittings: sittings.length } : null;
}

/** The week as the app draws it. `sittings` are the ones inside it. */
function view(row, sittings, now = new Date()) {
	const today = localDateOf(now, row.time_zone);
	const half = partOf(row, clockIn(now, row.time_zone));
	const slots = slotsOf(row).map(({ date, part, at }) => {
		const done = sittingsIn(row, sittings, date, part);
		const passed = date < today || (date === today && part === "morning" && half === "evening");
		const numbers = done.length ? average(done) : null;
		return {
			date, part, at: at.toISOString(),
			status: numbers ? "done" : passed ? "missed" : at <= now ? "due" : "upcoming",
			systolic: numbers?.systolic ?? null, diastolic: numbers?.diastolic ?? null,
		};
	});
	const finished = today > lastDay(row) || slots[slots.length - 1].status === "done";
	const by = (part) => average(sittings.filter((s) => s.taken_time && partOf(row, s.taken_time) === part));
	return {
		uuid: row.uuid, starts_on: ymd(row.starts_on), ends_on: lastDay(row), morning: row.morning_time, evening: row.evening_time,
		today, day: Math.round((Date.parse(today) - Date.parse(ymd(row.starts_on))) / 86_400_000) + 1,
		slots, done: slots.filter((s) => s.status === "done").length, finished,
		next: finished ? null : slots.find((s) => s.status === "due" || s.status === "upcoming") || null,
		// The category comes only from bloodPressure's own rule: enough different days, or none.
		report: finished ? { week: bloodPressure.weekEnding(sittings, lastDay(row)), overall: average(sittings), morning: by("morning"), evening: by("evening") } : null,
	};
}

async function activeRow(profileId) {
	const [rows] = await pool.query("SELECT * FROM blood_pressure_week WHERE active_key = ? LIMIT 1", [profileId]);
	return rows[0] || null;
}
const sittingsOf = async (row) => (await bloodPressure.list(row.profile_id, { today: lastDay(row), days: DAYS })).sittings;

/** Their current week (finished ones stay until ended or replaced), or null. */
async function current(profileId, { now = new Date() } = {}) {
	const row = await activeRow(profileId);
	return row ? view(row, await sittingsOf(row), now) : null;
}

/** Whether a reminder can reach them at all, so the app can say when it can't. */
async function reachable(profileId) {
	const push = require("./push");
	try {
		return (await push.pushEnabledFor(profileId)) && (await push.reachableDevices(profileId)).length > 0;
	} catch {
		return false;
	}
}

/**
 * Start a week, or change the times of the one that's running. It starts
 * today while there's still a morning to measure, otherwise tomorrow, so it's
 * always seven whole days.
 */
async function start(profileId, body = {}, { now = new Date() } = {}) {
	const t = times(body);
	const running = await activeRow(profileId);
	if (running && !view(running, await sittingsOf(running), now).finished) {
		const row = { ...running, ...t, time_zone: zone(body.time_zone) || running.time_zone };
		const next = nextAfter(row, now);
		await pool.query(
			`UPDATE blood_pressure_week SET morning_time = ?, evening_time = ?, time_zone = ?, next_due_at = ?,
			        push_claimed_at = NULL, push_retry_at = NULL, push_attempts = 0 WHERE id = ?`,
			[row.morning_time, row.evening_time, row.time_zone, next, row.id]
		);
		if (next) await wakeups.wakeAt(next);
		return current(profileId, { now });
	}
	if (running) await close(running);
	const time_zone = zone(body.time_zone) || (await require("./foodLog").zoneOf(profileId));
	const today = localDateOf(now, time_zone);
	const row = { ...t, time_zone, starts_on: partOf(t, clockIn(now, time_zone)) === "morning" ? today : addDays(today, 1) };
	const next = nextAfter(row, now);
	try {
		await pool.query(
			`INSERT INTO blood_pressure_week (uuid, profile_id, active_key, starts_on, morning_time, evening_time, time_zone, next_due_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			[randomUUID(), profileId, profileId, row.starts_on, row.morning_time, row.evening_time, time_zone, next]
		);
	} catch (err) {
		// A double tap: the first one started it.
		if (err.code !== "ER_DUP_ENTRY") throw err;
	}
	if (next) await wakeups.wakeAt(next);
	return current(profileId, { now });
}

const close = (row) => pool.query("UPDATE blood_pressure_week SET active_key = NULL, next_due_at = NULL, ended_at = CURRENT_TIMESTAMP(3) WHERE id = ?", [row.id]);

/** Stop the reminders and put the week away. The readings stay in the log. */
async function end(profileId) {
	const row = await activeRow(profileId);
	if (!row) return false;
	await close(row);
	return true;
}

const pushText = (part) => `Time for your ${part} blood pressure. Tap to start: 5 minutes of rest, then two readings.`;

/** Push the reminders that have come due. Safe to run alongside itself; run by jobs/reminders.js and jobs/incidents.js. */
async function fireDue({ now = new Date(), limit = 100 } = {}) {
	const out = { fired: 0, retried: 0 };
	let rows;
	try {
		[rows] = await pool.query(
			`SELECT * FROM blood_pressure_week
			  WHERE active_key IS NOT NULL AND next_due_at <= ?
			    AND (push_claimed_at IS NULL OR push_claimed_at < ?)
			    AND (push_retry_at IS NULL OR push_retry_at <= ?)
			  ORDER BY next_due_at LIMIT ?`,
			[now, new Date(now.getTime() - STALE_CLAIM_MS), now, limit]
		);
	} catch (err) {
		// The other reminders in the same run mustn't wait on migration 0142.
		if (err.code === "ER_NO_SUCH_TABLE") return out;
		throw err;
	}
	for (const row of rows) {
		const due = new Date(row.next_due_at);
		const [claim] = await pool.query(
			`UPDATE blood_pressure_week SET push_claimed_at = ?
			  WHERE id = ? AND active_key IS NOT NULL AND next_due_at = ? AND (push_claimed_at IS NULL OR push_claimed_at < ?)`,
			[now, row.id, row.next_due_at, new Date(now.getTime() - STALE_CLAIM_MS)]
		);
		if (!claim.affectedRows) continue;
		const { slots } = view(row, await sittingsOf(row), now);
		const slot = slots.find((s) => s.at === due.toISOString());
		// Already measured, or so late that the session is over: nothing to remind about.
		let sent = slot?.status !== "due";
		if (!sent) {
			sent = await send(row, slot, now);
			if (sent) out.fired += 1;
		}
		const attempts = Number(row.push_attempts || 0) + 1;
		// `next_due_at = ?`: new times chosen meanwhile win over this row.
		if (sent || attempts >= MAX_ATTEMPTS) {
			// After an outage that can be a session that's already open.
			const open = slots.find((s) => new Date(s.at) > due && (s.status === "due" || s.status === "upcoming"));
			const next = open ? new Date(open.at) : null;
			await pool.query(
				"UPDATE blood_pressure_week SET next_due_at = ?, push_claimed_at = NULL, push_retry_at = NULL, push_attempts = 0 WHERE id = ? AND active_key IS NOT NULL AND next_due_at = ?",
				[next, row.id, row.next_due_at]
			);
			if (next) await wakeups.wakeAt(next);
		} else {
			const retryAt = new Date(now.getTime() + RETRY_MS);
			await pool.query("UPDATE blood_pressure_week SET push_claimed_at = NULL, push_retry_at = ?, push_attempts = ? WHERE id = ? AND next_due_at = ?", [retryAt, attempts, row.id, row.next_due_at]);
			await wakeups.wakeAt(retryAt);
			out.retried += 1;
		}
	}
	return out;
}

/** The in-app card, written once, and the push. True when a device took it. */
async function send(row, slot, now) {
	const key = `${row.uuid}@${slot.date}:${slot.part}`;
	const text = pushText(slot.part);
	await pool.query(
		`INSERT IGNORE INTO athena_nudge (uuid, profile_id, trigger_id, dedupe_key, urgency, text, facts, expires_at)
		 VALUES (?, ?, ?, ?, 'normal', ?, ?, ?)`,
		[randomUUID(), row.profile_id, TRIGGER_ID, key, text, JSON.stringify({ weekUuid: row.uuid, date: slot.date, part: slot.part }), new Date(now.getTime() + NUDGE_TTL_MS)]
	);
	const [[nudge]] = await pool.query("SELECT uuid FROM athena_nudge WHERE profile_id = ? AND trigger_id = ? AND dedupe_key = ? LIMIT 1", [row.profile_id, TRIGGER_ID, key]);
	const pushed = await require("./push")
		.deliverNudge(row.profile_id, { uuid: nudge?.uuid, text, trigger_id: TRIGGER_ID, url: URL })
		.catch(() => ({ sent: 0 }));
	return Number(pushed?.sent || 0) > 0;
}

const clock12 = (hhmm) => `${Number(hhmm.slice(0, 2)) % 12 || 12}:${hhmm.slice(3, 5)} ${Number(hhmm.slice(0, 2)) < 12 ? "AM" : "PM"}`;

/** One line about it for the prompt, or null. */
async function says(profileId, { now = new Date() } = {}) {
	const w = await current(profileId, { now });
	if (!w) return null;
	if (w.finished) {
		const at = (a) => (a ? `${a.systolic}/${a.diastolic}` : "none");
		return `Their "Measure for a week" (${w.starts_on} to ${w.ends_on}) is finished: ${w.done} of 14 sessions, mornings ${at(w.report.morning)}, evenings ${at(w.report.evening)}. The summary for a doctor is on Health > Blood Pressure.`;
	}
	return `They're on a "Measure for a week" plan, ${w.starts_on} to ${w.ends_on}: ${w.done} of 14 sessions done, reminders at ${clock12(w.morning)} and ${clock12(w.evening)}. A missed session doesn't restart it.`;
}

module.exports = { start, end, current, reachable, fireDue, says, times, view, clock12, TRIGGER_ID, URL, DAYS };
