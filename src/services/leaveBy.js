/**
 * When to leave for the next thing on the calendar (initiative's leave_by
 * trigger; owner, 2026-11-28).
 *
 *   due(profileId)   the events it is time to leave for, measured now
 *   wakes(profileId) the moments worth looking again, for initiative/schedule.js
 *
 * An event counts when it has a start time and a place a person drives to; a
 * video link isn't one. The drive is Google's, with traffic, from where their
 * phone is. The phone is asked only once an event is within ASK_MS of the
 * time they'd leave home for it, and only with location sharing on
 * (push.requestLocation refuses otherwise); without an answer the drive is
 * from home and says so. Already there means nothing is said.
 *
 * Nothing is stored. Places and drives live in process memory for a short
 * while so a second look costs less.
 */
const { createHash } = require("node:crypto");
const pool = require("../helpers/db");
const googleCalendar = require("./connectors/googleCalendar");
const travel = require("./travel");
const geo = require("./pulsepoint/geo");

const MINUTE = 60_000;
const HORIZON_MS = 4 * 60 * MINUTE;
/** Parking and shoes. */
const BUFFER_MIN = 5;
/** How long before leaving they're told. */
const NOTICE_MS = 12 * MINUTE;
/** A wake can land a little early; that still counts as time. */
const SLACK_MS = MINUTE;
/** First look, phone included: this long before they'd leave home. */
const ASK_MS = 40 * MINUTE;
/** With no home saved there is nothing to time the first look from, so it's this long before the start. */
const NO_HOME_MS = 90 * MINUTE;
/** A longer drive than this is a trip, not "time to leave". */
const MAX_DRIVE_MIN = 180;
const THERE_MILES = 0.5;
const PLACE_MS = 6 * 60 * MINUTE;
const DRIVE_MS = 30 * MINUTE;
const CACHE_MAX = 300;

const VIRTUAL = /https?:\/\/|\b(?:zoom|microsoft teams|teams meeting|google meet|webex|hangouts?|virtual|online|remote|phone call|call in|dial[- ]in)\b/i;
const TRIP = /\b(?:flight|fly|airline|airport)\b/i;

const places = new Map(); // `${profileId}|${location}` -> { at, place }
const homeDrives = new Map(); // `${profileId}|${placeId}` -> { at, minutes }
const measured = new Map(); // event key -> leaveAt ms, from the last real look

function keep(map, key, value) {
	map.delete(key);
	map.set(key, value);
	if (map.size > CACHE_MAX) map.delete(map.keys().next().value);
	return value;
}

const keyOf = (e) => createHash("sha1").update(`${e.id || e.title}|${e.start}`).digest("hex").slice(0, 12);

/** Timed events with somewhere to drive to, starting inside the horizon. */
async function upcoming(profileId, now) {
	const { events, calendars } = await googleCalendar.collectEvents(profileId, { days: 2, maxResults: 100, cap: 100 });
	const timed = (events || []).filter((e) => {
		const at = new Date(e?.start).getTime();
		return !e.allDay && at > now.getTime() && at - now.getTime() <= HORIZON_MS;
	});
	const driven = timed.filter(
		(e) => typeof e.location === "string" && e.location.trim() && !VIRTUAL.test(e.location) &&
			// Someone else's flight says nothing about who is driving (see calendar_next_up).
			!(e.shared && TRIP.test(`${e.title} ${e.location}`))
	);
	return { timed, driven, zone: googleCalendar.displayTimeZone(calendars) };
}

async function placeFor(profileId, location) {
	const key = `${profileId}|${location}`;
	const hit = places.get(key);
	if (hit && Date.now() - hit.at < PLACE_MS) return hit.place;
	const place = await travel.locate(profileId, location);
	// A miss isn't remembered: it may be the lookup that failed, not the place.
	return place ? keep(places, key, { at: Date.now(), place }).place : null;
}

async function homeMinutes(profileId, home, place) {
	if (!home) return null;
	const key = `${profileId}|${place.id}`;
	const hit = homeDrives.get(key);
	if (hit && Date.now() - hit.at < DRIVE_MS) return hit.minutes;
	const minutes = (await travel.driveBetween(home, place))?.minutes ?? null;
	return minutes === null ? null : keep(homeDrives, key, { at: Date.now(), minutes }).minutes;
}

const firstLook = (r) => (r.homeLeaveAt === null ? new Date(r.event.start).getTime() - NO_HOME_MS : r.homeLeaveAt - ASK_MS);
const leaveAtFor = (start, minutes) => new Date(start).getTime() - (minutes + BUFFER_MIN) * MINUTE;

/** Each event with its place and, when home is known, when they'd leave home. */
async function located(profileId, now) {
	const { timed, driven, zone } = await upcoming(profileId, now);
	const home = driven.length ? await travel.homeOf(profileId) : null;
	const rows = [];
	for (const event of driven) {
		const place = await placeFor(profileId, event.location);
		if (!place) continue;
		const minutes = await homeMinutes(profileId, home, place);
		if (minutes !== null && minutes > MAX_DRIVE_MIN) continue;
		rows.push({ key: keyOf(event), event, place, homeMinutes: minutes, homeLeaveAt: minutes === null ? null : leaveAtFor(event.start, minutes) });
	}
	return { rows, timed, home, zone };
}

/** Event keys already said, read from the nudges themselves. */
async function said(profileId) {
	const [rows] = await pool.query(
		"SELECT dedupe_key FROM athena_nudge WHERE profile_id = ? AND trigger_id = 'leave_by' AND created_at > NOW() - INTERVAL 1 DAY",
		[profileId]
	);
	return new Set(rows.flatMap((r) => String(r.dedupe_key).replace(/^leave:/, "").split(",")));
}

/**
 * What it is time to leave for, or null. Several at once are one answer, so
 * neither is lost behind the other. `ask: false` (the settings panel's preview)
 * measures from home and never asks the phone.
 */
async function due(profileId, { now = new Date(), ask = true, fix = travel.currentFix } = {}) {
	const { rows, home, zone } = await located(profileId, now);
	const done = rows.length ? await said(profileId) : new Set();
	const near = rows.filter((r) => !done.has(r.key) && now.getTime() >= firstLook(r) - SLACK_MS);
	if (!near.length) return null;
	const here = ask ? await fix(profileId).catch(() => null) : null;
	const hits = [];
	for (const r of near) {
		if (here && geo.milesBetween(here, r.place) <= THERE_MILES) continue;
		const minutes = here ? (await travel.driveBetween(here, r.place))?.minutes ?? null : r.homeMinutes;
		const from = here && minutes !== null ? (home && geo.milesBetween(here, home) <= THERE_MILES ? "home" : "here") : "home";
		const drive = minutes ?? r.homeMinutes;
		if (drive === null || drive > MAX_DRIVE_MIN) continue;
		const leaveAt = leaveAtFor(r.event.start, drive);
		if (ask) keep(measured, r.key, leaveAt);
		if (now.getTime() < leaveAt - NOTICE_MS - SLACK_MS) continue;
		hits.push({ key: r.key, event: r.event, place: r.place, minutes: drive, from, located: !!here, leaveAt });
	}
	return hits.length ? { hits: hits.sort((a, b) => a.leaveAt - b.leaveAt), zone } : null;
}

/**
 * When to look again before `until`: the first look and the telling for each
 * drive, so nothing has to poll. Reads only; the phone is never asked here.
 */
async function wakes(profileId, { now = new Date(), until }) {
	const { rows } = await located(profileId, now);
	const times = [];
	for (const r of rows) {
		const last = measured.get(r.key);
		if (last !== undefined) times.push(last - NOTICE_MS);
		else times.push(firstLook(r), ...(r.homeLeaveAt === null ? [] : [r.homeLeaveAt - NOTICE_MS]));
	}
	return times.filter((t) => t > now.getTime() && t <= until.getTime()).map((t) => new Date(t));
}

/** Start times of every timed event up to `until` (for "starting soon"). */
async function starts(profileId, { now = new Date(), until }) {
	const { timed } = await upcoming(profileId, now);
	return timed.map((e) => new Date(e.start)).filter((d) => d <= until);
}

function reset() {
	places.clear();
	homeDrives.clear();
	measured.clear();
}

module.exports = { due, wakes, starts, reset, _test: { VIRTUAL, keyOf } };
