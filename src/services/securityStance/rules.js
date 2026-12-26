/**
 * What each security stance means, as plain code: what it watches, who may
 * change it, and the words people read. No database, no model.
 * docs/architecture/security-stances.md, "Version 1".
 */
const { UNKNOWN_PEOPLE } = require("../sightings");

const STANCES = ["home", "elevated", "locked_up", "lock_down"];
const NAMES = { home: "Home", elevated: "Elevated", locked_up: "Locked Up", lock_down: "LOCK DOWN" };
const rank = (stance) => STANCES.indexOf(stance);

/** How recently someone must have signed in to lower LOCK DOWN. */
const FRESH_SIGN_IN_MS = 10 * 60_000;
const NOT_OFFLINE = "This does not disconnect the internet. Alerts still depend on it.";

/** What the approval and the picker say each one does. */
const EFFECTS = {
	home: ["Alerts and checks go back to how they normally are"],
	elevated: [
		"Tell you about every unknown person or vehicle on camera",
		"Tell you if a camera, a thermostat or the camera connection goes offline",
		"Check the garage once now",
	],
	locked_up: [
		"Tell you about every person, vehicle and motion on camera",
		"Tell you if a camera, a thermostat or the camera connection goes offline",
		"Tell you about every thermostat change I see",
		"Check the garage now and recheck anything open",
		"Record a short clip by itself of each unknown person",
	],
	lock_down: [
		"Everything Locked Up does",
		"Record a short clip by itself of each person",
		"Ask everyone in the household to tap I'm safe or I need help",
	],
};

/**
 * May this person make this change? { ok } or { ok: false, message }.
 * Raising, or picking the same stance with a new end, takes any authorized
 * adult. Leaving Locked Up takes the owner; leaving LOCK DOWN, the owner with
 * a fresh sign-in.
 */
function mayChange({ from, to, authorized, owner, signedInAt = null, now = new Date() }) {
	if (!authorized) return { ok: false, message: "Only adults authorized for household security can change the stance" };
	if (rank(to) >= rank(from)) return { ok: true };
	if (from === "elevated") return { ok: true };
	if (!owner) return { ok: false, message: `Only the owner can lower the house from ${NAMES[from]}` };
	if (from === "lock_down") {
		const age = signedInAt ? now.getTime() - new Date(signedInAt).getTime() : NaN;
		if (!(age >= -60_000 && age <= FRESH_SIGN_IN_MS)) {
			return {
				ok: false,
				code: "fresh_sign_in",
				message: "Leaving LOCK DOWN needs a fresh sign-in: sign out of Athena and back in, then lower it on Property → Security within 10 minutes",
			};
		}
	}
	return { ok: true };
}

const isUnknownPerson = (s) => s.kind === "person" && !s.subject_id && UNKNOWN_PEOPLE.includes(s.label);
const isUnknownVehicle = (s) => s.kind === "vehicle" && !s.subject_id;
const placeOf = (event, s) => s?.device_name || event?.deviceName || "a camera";

/**
 * What to say about one camera event, or null. `written` is what the
 * recognizer logged; `unread` is true when it couldn't look at the picture.
 */
function cameraAlert({ stance, event, written = [], unread = false }) {
	if (rank(stance) < rank("elevated")) return null;
	const everything = rank(stance) >= rank("locked_up");
	const people = written.filter((s) => s.kind === "person" && (everything || isUnknownPerson(s)));
	const vehicles = written.filter((s) => s.kind === "vehicle" && (everything || isUnknownVehicle(s)));
	const who = [
		...people.map((s) => (s.label === "stranger" ? "someone I don't know" : isUnknownPerson(s) ? "someone I couldn't make out" : s.label)),
		...vehicles.map((s) => (isUnknownVehicle(s) ? `a vehicle I don't know${s.label && s.label !== "vehicle" ? ` (${s.label})` : ""}` : s.label)),
	];
	const place = placeOf(event, written[0]);
	if (who.length) return { what: "seen", text: `${cap(list([...new Set(who)]))} at ${place}`, unknown: people.some(isUnknownPerson) || vehicles.some(isUnknownVehicle) };
	if (!everything) {
		// Elevated only promises unknown people and vehicles. The camera itself
		// says it saw a person, and nobody could look: that is an unknown person.
		return unread && event?.kind === "person" ? { what: "unread", text: `The camera at ${place} saw a person, and I couldn't look at the picture`, unknown: true } : null;
	}
	const other = [...new Set(written.map((s) => s.label).filter(Boolean))];
	const word = event?.kind === "doorbell" ? "The doorbell was pressed" : event?.kind === "person" ? "The camera reported a person" : "Motion";
	return {
		what: event?.kind || "motion",
		text: `${word} at ${place}${other.length ? ` (${list(other)})` : ""}${unread ? ". I couldn't look at the picture" : ""}`,
		unknown: false,
	};
}

/** Does this event earn an automatic clip? */
function wantsClip({ stance, written = [] }) {
	if (stance === "lock_down") return written.some((s) => s.kind === "person");
	if (stance === "locked_up") return written.some(isUnknownPerson);
	return false;
}

/** The settings of a thermostat a person (or schedule) can change; readings like the room temperature are not a change. */
const WATCHED = { mode: "mode", eco: "eco", heatC: "heat", coolC: "cool" };
function thermostatChanges(before = {}, after = {}) {
	const f = (c) => `${Math.round((c * 9) / 5 + 32)}°F`;
	const out = [];
	for (const [key, name] of Object.entries(WATCHED)) {
		const a = before?.[key];
		const b = after?.[key];
		if (b === undefined || a === undefined || a === b) continue;
		out.push(typeof b === "number" ? `${name} set to ${f(b)} (was ${f(a)})` : `${name} ${String(b).toLowerCase().replace(/_/g, " ")} (was ${String(a).toLowerCase().replace(/_/g, " ")})`);
	}
	return out;
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const list = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

module.exports = { STANCES, NAMES, EFFECTS, NOT_OFFLINE, FRESH_SIGN_IN_MS, rank, mayChange, cameraAlert, wantsClip, thermostatChanges, isUnknownPerson, list };
