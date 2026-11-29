/**
 * "When is Thomas's birthday?" — for chat and live conversation (a `needs`
 * source). Until 2026-11-28 nothing she could reach held a birthday: they sit
 * on the family's profiles and in Google Contacts, not in her memories, so she
 * said she had none recorded.
 *
 * Reads only what the person already has: their own profile, their family's
 * children, and their own Google Contacts when those are linked. Adults only
 * (needs.fetch checks). Nothing is stored.
 */
const pool = require("../helpers/db");
const familyPeople = require("./familyPeople");
const community = require("./community");
const { describeNow } = require("./clock");

const MAX_CONTACTS = 30;
/** Contacts listed when nobody in particular was asked about: birthdays this soon. */
const SOON_DAYS = 60;

const DAY = /^(\d{4}|-)-(\d{2})-(\d{2})$/;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** { text, inDays } for "2016-03-09" or "--03-09" seen from `todayIso`; null when it isn't a date. */
function describe(birthday, todayIso) {
	const m = DAY.exec(String(birthday || ""));
	if (!m) return null;
	const month = Number(m[2]);
	const day = Number(m[3]);
	if (month < 1 || month > 12 || day < 1 || day > 31) return null;
	const year = m[1] === "-" ? null : Number(m[1]);
	const today = Date.parse(`${todayIso}T00:00:00Z`);
	const thisYear = Number(todayIso.slice(0, 4));
	// Feb 29 rolls to Mar 1 in other years.
	let nextYear = thisYear;
	if (Date.UTC(nextYear, month - 1, day) < today) nextYear += 1;
	const inDays = Math.round((Date.UTC(nextYear, month - 1, day) - today) / 86_400_000);
	const when = inDays === 0 ? "today" : inDays === 1 ? "tomorrow" : `in ${inDays} days`;
	const turning = year && nextYear > year ? `, turning ${nextYear - year}` : "";
	return { text: `${MONTHS[month - 1]} ${day}${year ? `, ${year}` : ""} (next: ${when}${turning})`, inDays };
}

const words = (text) => String(text || "").toLowerCase().replace(/['’]s\b/g, "").match(/[\p{L}\p{N}]+/gu) || [];

/** The grounding block. `query`: a name, or "" for family plus birthdays coming up. */
async function buildContext(profileId, { query = "", timeZone, now = new Date() } = {}) {
	const today = describeNow(now, timeZone).iso;
	const [own, overview, contacts] = await Promise.all([
		pool
			.query("SELECT DATE_FORMAT(birthday, '%Y-%m-%d') AS birthday FROM profile WHERE id = ? LIMIT 1", [profileId])
			.then(([rows]) => rows[0]?.birthday || null)
			.catch(() => null),
		familyPeople.overview(profileId).catch(() => null),
		// Null: not linked. Undefined: couldn't be read.
		community.contactsFor(profileId).catch(() => undefined),
	]);

	const lines = [];
	const add = (who, birthday) => {
		const d = describe(birthday, today);
		lines.push(`- ${who}: ${d ? d.text : "no birthday saved"}`);
	};
	add("Them (the person you're talking with)", own);
	for (const c of overview?.children || []) add(`${c.name} (their family's child)`, c.birthday);

	// The people they linked to a contact on the Family page, under the name they know them by.
	const links = (overview?.links || []).filter((l) => l.card);
	const keys = new Map();
	if (links.length) {
		const [rows] = await pool
			.query("SELECT uuid, memory_key FROM user_memory WHERE profile_id = ? AND deleted_at IS NULL AND uuid IN (?)", [profileId, links.map((l) => l.factUuid)])
			.catch(() => [[]]);
		for (const r of rows || []) keys.set(r.uuid, r.memory_key);
	}
	const shown = new Set();
	const children = new Set((overview?.children || []).filter((c) => describe(c.birthday, today)).map((c) => String(c.name).toLowerCase()));
	for (const l of links) {
		shown.add(l.contactId);
		// A child is already listed from their profile, under the same name.
		if (l.name && children.has(l.name.toLowerCase())) continue;
		const known = keys.get(l.factUuid);
		add(`${l.name || known}${known && known !== l.name ? ` (known as ${known})` : ""}`, l.card.birthday);
	}

	const asked = words(query).filter((w) => w.length > 1);
	const others = (contacts || [])
		.filter((c) => c.name && !shown.has(c.contactId))
		.map((c) => ({ ...c, d: describe(c.birthday, today) }))
		.filter((c) => {
			if (!c.d) return false;
			if (!asked.length) return c.d.inDays <= SOON_DAYS;
			const have = words([c.name, ...(c.nicknames || [])].join(" "));
			return asked.some((w) => have.includes(w));
		})
		.sort((a, b) => a.d.inDays - b.d.inDays)
		.slice(0, MAX_CONTACTS);
	for (const c of others) lines.push(`- ${c.name} (Google Contacts): ${c.d.text}`);

	const note =
		contacts === null
			? "Google Contacts isn't linked, so only the family's own birthdays are here."
			: contacts === undefined
				? "Google Contacts couldn't be read just now, so only the family's own birthdays are here."
				: "Someone not listed has no birthday in Google Contacts or on the family's profiles.";
	return [
		`# Birthdays (read just now; today is ${today})`,
		...lines,
		"",
		`${note} Answer about who they asked; don't read out the list or guess a date that isn't here.`,
	].join("\n");
}

module.exports = { buildContext, describe };
