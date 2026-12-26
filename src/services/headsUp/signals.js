/**
 * Reading each source for one person. Every reader answers
 *   { signals: [...] }                     read, whatever it found
 *   { signals: [...], unchecked: "what" }  couldn't be read, or too old to trust
 * A failure is never "nothing wrong": it is named to the person, and it can't
 * close a situation that group was part of.
 *
 * Only what the person already has: no new source, account or poller.
 */
const pool = require("../../helpers/db");
const rules = require("./rules");

const HOUR = 3600_000;
const NEARBY_MS = 3 * HOUR;
const NOTICE_MS = 24 * HOUR;
const SECURITY_MS = 6 * HOUR;
const FUEL_LOW = 25;
const FUEL_STALE_MS = 48 * HOUR;
const NEWS_STALE_MS = 24 * HOUR;
const cut = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };

/** Weather warnings for home, and civil warnings carried by the same feed (counted as official notices). */
async function weather(profileId, { now, clock, place, alerts = (p) => require("../pulsepoint/nws").alertsForPlace(p) }) {
	if (!place) return { signals: [], unchecked: "weather warnings (no home address)" };
	const signals = (await alerts(place)).map((a) => {
		const starts = a.onset ? new Date(a.onset) : null;
		const ahead = !!starts && starts.getTime() > now.getTime();
		const civil = rules.CIVIL.test(a.event);
		return {
			group: civil ? "official" : "weather",
			id: `nws:${a.id}`,
			text: `${a.event}${ahead ? ` from ${clock(starts)}` : " now"}`,
			outside: true,
			severe: !ahead && ["Extreme", "Severe"].includes(a.severity),
			startsAt: ahead ? starts.toISOString() : null,
			at: now.toISOString(),
		};
	});
	return { signals };
}

/** A suspected outage (the household's own watch), and heating or cooling that isn't keeping up. */
async function home(profileId, {
	now, household,
	episode = () => require("../outage/store").openEpisode(),
	hvac = (id, o) => require("../hvacHealth").assess(id, o),
}) {
	const signals = [];
	const open = household ? await episode() : null;
	if (open && open.state === "reported") signals.push({ group: "home", id: `outage:${open.uuid}`, text: "The power or internet looks out at home", outside: true, severe: true, startsAt: null, at: now.toISOString() });
	for (const i of await hvac(profileId, { now })) {
		// "Slower than usual" over two days is a maintenance hint, not a warning for tonight.
		if (i.kind === "not_keeping_up") signals.push({ group: "home", id: `hvac:${i.device}`.slice(0, 190), text: `${i.title} isn't keeping up`, outside: false, severe: false, startsAt: null, at: now.toISOString() });
	}
	return { signals };
}

/** Serious 911 calls near home in the last few hours. Calls near work or wherever they are don't count toward this place. */
async function nearby(profileId, { now, place, situation = (id) => require("../pulsepoint/watch").getSituation(id) }) {
	const { incidents = [] } = await situation(profileId);
	const name = place?.name || null;
	return {
		signals: incidents
			.filter((i) => i.serious && i.receivedAt && now.getTime() - new Date(i.receivedAt).getTime() <= NEARBY_MS && (!name || !i.place || String(i.place).toLowerCase() === String(name).toLowerCase() || (place.kind === "home" && /home/i.test(i.place))))
			.map((i) => ({ group: "nearby", id: `911:${i.id}`, text: `${cut(i.what, 60)}${Number.isFinite(i.miles) ? ` ${i.miles} miles from home` : " near home"}`, outside: true, severe: false, startsAt: null, at: new Date(i.receivedAt).toISOString() })),
	};
}

/** New closures, curfews and the like on a county or town page this person (or the house) watches under News. */
async function official(profileId, { now, clock }) {
	const [sources] = await pool.query("SELECT id, host, label, last_checked_at, consecutive_failures FROM news_source WHERE enabled = 1 AND profile_id IN (0, ?)", [profileId]);
	const mine = sources.filter(rules.isOfficial);
	if (!mine.length) return { signals: [] };
	const stale = mine.filter((s) => Number(s.consecutive_failures) > 0 || !s.last_checked_at || now.getTime() - new Date(s.last_checked_at).getTime() > NEWS_STALE_MS);
	const [items] = await pool.query(
		`SELECT id, source_id, title, summary, url, first_seen_at, published_at FROM news_item
		 WHERE source_id IN (?) AND first_seen_at >= ? ORDER BY first_seen_at DESC LIMIT 100`,
		[mine.map((s) => s.id), new Date(now.getTime() - NOTICE_MS)]
	);
	const signals = items
		// A page's back catalogue shows up as "new" the first time it's read; its own date says otherwise.
		.filter((i) => !i.published_at || now.getTime() - new Date(i.published_at).getTime() <= 2 * NOTICE_MS)
		.filter((i) => rules.NOTICE.test(`${i.title} ${i.summary || ""}`))
		.map((i) => {
			const s = mine.find((x) => Number(x.id) === Number(i.source_id));
			return { group: "official", id: `news:${i.id}`, text: `${cut(s.label || s.host, 40)} posted "${cut(i.title, 90)}" (${clock(i.published_at || i.first_seen_at)})`, outside: true, severe: false, startsAt: null, at: new Date(i.first_seen_at).toISOString(), link: /^https:\/\//.test(i.url || "") ? i.url : null };
		});
	return { signals, ...(stale.length ? { unchecked: stale.map((s) => cut(s.label || s.host, 40)).join(", ") } : {}) };
}

/** Low gas, from a connected car. */
async function supplies(profileId, { now, cars = (id) => require("../connectors/smartcar").stored(id) }) {
	const signals = [];
	const stale = [];
	for (const c of await cars(profileId)) {
		const percent = Number(c.fuel?.percent);
		if (!c.fuel || !Number.isFinite(percent)) continue;
		const name = c.vehicleName || [c.make, c.model].filter(Boolean).join(" ") || "The car";
		if (!c.syncedAt || now.getTime() - new Date(c.syncedAt).getTime() > FUEL_STALE_MS) stale.push(`${name}'s gas`);
		else if (percent <= FUEL_LOW) signals.push({ group: "supplies", id: `fuel:${c.id}`, text: `${name} is at ${Math.round(percent)}% gas`, outside: false, severe: false, startsAt: null, at: c.syncedAt });
	}
	return { signals, ...(stale.length ? { unchecked: stale.join(", ") } : {}) };
}

/** Someone or something unknown on camera while the house is Locked Up or higher. */
async function security(profileId, { now, household, stance = () => require("../securityStance/store").current() }) {
	if (!household) return { signals: [] };
	const cur = await stance();
	if (!["locked_up", "lock_down"].includes(cur.stance)) return { signals: [] };
	const [rows] = await pool.query(
		`SELECT uuid, facts, created_at FROM athena_nudge WHERE profile_id = ? AND trigger_id = 'security_stance' AND created_at >= ?
		   AND JSON_EXTRACT(facts, '$.unknown') = CAST('true' AS JSON) ORDER BY id DESC LIMIT 20`,
		[profileId, new Date(Math.max(now.getTime() - SECURITY_MS, cur.setAt ? cur.setAt.getTime() : 0))]
	);
	return {
		signals: rows.map((r) => {
			let facts = r.facts;
			if (typeof facts === "string") { try { facts = JSON.parse(facts); } catch { facts = {}; } }
			return { group: "security", id: `seen:${r.uuid}`, text: `Someone or something unknown was seen${facts?.camera ? ` at ${cut(facts.camera, 40)}` : ""} while the house is locked up`, outside: true, severe: false, startsAt: null, at: new Date(r.created_at).toISOString() };
		}),
	};
}

/** name: what the person is told when it can't be read. */
const READERS = [
	{ group: "weather", name: "weather warnings", read: weather },
	{ group: "home", name: "the house", read: home },
	{ group: "nearby", name: "911 calls", read: nearby },
	{ group: "official", name: "official notices", read: official },
	{ group: "supplies", name: "the car's gas", read: supplies },
	{ group: "security", name: "the cameras", read: security },
];

async function readAll(profileId, ctx, readers = READERS) {
	const signals = [];
	const unchecked = [];
	const failedGroups = [];
	await Promise.all(
		readers.map(async (r) => {
			try {
				const out = await r.read(profileId, ctx);
				signals.push(...out.signals);
				if (out.unchecked) {
					unchecked.push(out.unchecked);
					failedGroups.push(r.group);
				}
			} catch (err) {
				console.warn(`[heads-up] ${r.group} unreadable`, err?.message);
				unchecked.push(r.name);
				failedGroups.push(r.group);
				// Civil warnings ride the weather feed, so losing it loses both.
				if (r.group === "weather") failedGroups.push("official");
			}
		})
	);
	return { signals, unchecked, failedGroups };
}

module.exports = { readAll, READERS, weather, home, nearby, official, supplies, security };
