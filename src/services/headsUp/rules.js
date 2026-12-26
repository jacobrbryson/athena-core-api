/**
 * When separate warnings count as "adding up", and the words for it. Code
 * only: no model decides whether to send one (docs/architecture/heads-up-alerts.md).
 *
 * A signal: { group, id, text, outside, severe, startsAt, at }
 *   outside   weather, nearby, official, an outage or security. Supplies and a
 *             struggling heater are not: they never trigger one by themselves
 *   severe    a severe event already under way
 *   startsAt  when it is expected to begin, if that's still ahead
 */
const GROUPS = {
	weather: "Weather",
	home: "Home",
	nearby: "Nearby",
	official: "Official notices",
	supplies: "Supplies",
	security: "Security",
};
const ORDER = Object.keys(GROUPS);
const WINDOW_MS = 48 * 3600_000;
/** A start time has to move this much earlier to be worth an update. */
const EARLIER_MS = 30 * 60_000;
const MAX_TEXT = 500;

/** Official warnings that arrive on the weather service's own feed. They are civil notices, not weather. */
const CIVIL = /civil (emergency|danger)|evacuation|shelter in place|law enforcement warning|911 telephone|hazardous materials|nuclear power|radiological|local area emergency|child abduction|fire warning/i;
/** What makes a headline from an official page a notice worth counting. */
const NOTICE = /\bcurfew|state of emergency|emergency declar|evacuat|shelter[- ]in[- ]place|warming (center|shelter|station)|cooling (center|station)|emergency shelter|boil[- ]water|travel (ban|advisory)|\b(road|street|bridge|highway)s?\b.{0,40}\b(clos|impassable|flood)|\b(school|office|facilit(y|ies)|government)s?\b.{0,40}\b(clos|delay|dismiss)|\bclos(ed|ing|ure).{0,40}\b(road|street|bridge|highway|school|office)s?\b/i;
/** A page that speaks for a town, county, state or school district. */
const OFFICIAL = /\.gov$|\.gov\.|\.us$|(^|\.)ci\.|(^|\.)co\./i;
const OFFICIAL_NAME = /\b(county|city of|town of|sheriff|police|emergency management|public schools|school district)\b/i;
const isOfficial = ({ host, label }) => OFFICIAL.test(String(host || "")) || OFFICIAL_NAME.test(String(label || ""));

/**
 * { active, level, groups, signals, deadline }.
 * Several signals in a group are one group: one cause never stacks with itself.
 */
function judge(signals, now = new Date()) {
	const near = signals.filter((s) => !s.startsAt || new Date(s.startsAt).getTime() - now.getTime() <= WINDOW_MS);
	const groups = ORDER.filter((g) => near.some((s) => s.group === g));
	const active = groups.length >= 2 && near.some((s) => s.outside);
	const level = !active ? null : groups.length >= 3 || near.some((s) => s.severe) ? "orange" : "yellow";
	const ahead = near.map((s) => (s.startsAt ? new Date(s.startsAt).getTime() : NaN)).filter((t) => t > now.getTime());
	return { active, level, groups, signals: near, deadline: ahead.length ? new Date(Math.min(...ahead)) : null };
}

/** What moved enough since `row` was last told: [] means nothing to say. */
function changes(row, verdict) {
	const out = [];
	const told = new Set((row.signals || []).map((s) => s.group));
	const joined = verdict.groups.filter((g) => !told.has(g));
	if (joined.length) out.push({ kind: "joined", groups: joined });
	if (verdict.level === "orange" && row.level === "yellow") out.push({ kind: "raised" });
	const was = row.deadline ? new Date(row.deadline).getTime() : null;
	if (verdict.deadline && was && was - verdict.deadline.getTime() >= EARLIER_MS) out.push({ kind: "earlier" });
	return out;
}

/** The fixed list. Each opens a screen; nothing here does anything by itself. */
const STEPS = [
	{ id: "fuel", label: "Fill up the car", url: "/properties", when: (v) => v.signals.some((s) => s.id.startsWith("fuel:")) },
	{ id: "security", label: "Look at the cameras and the security stance", url: "/properties/security", when: (v) => v.groups.includes("security") },
	{ id: "nearby", label: "See what's nearby", url: "/community", when: (v) => v.groups.includes("nearby") || v.groups.includes("official") },
	{ id: "grocery", label: "Check the pantry and grocery list", url: "/family/provisions", when: (v) => v.groups.includes("weather") || v.groups.includes("home") },
];
const stepsFor = (verdict) => STEPS.filter((s) => s.when(verdict)).slice(0, 3).map(({ id, label, url }) => ({ id, label, url }));

/** One line per group: the most serious signal, and how many more. */
function reasons(verdict) {
	return verdict.groups.map((g) => {
		const mine = verdict.signals.filter((s) => s.group === g).sort((a, b) => Number(b.severe) - Number(a.severe));
		return `${mine[0].text}${mine.length > 1 ? ` (and ${mine.length - 1} more)` : ""}`;
	});
}

const sentence = (s) => (/[.!?]$/.test(s) ? s : `${s}.`);

/** Fit the message: the reasons are never cut for the sake of the suggestions. */
function fit(parts) {
	const kept = parts.filter(Boolean);
	while (kept.length > 2 && kept.join(" ").length > MAX_TEXT) kept.pop();
	return kept.join(" ").slice(0, MAX_TEXT);
}

function openingText(verdict, unchecked, clock) {
	const steps = stepsFor(verdict);
	return fit([
		verdict.level === "orange" ? "Urgent heads-up: several warnings are adding up." : "Heads-up: separate warnings are adding up.",
		`Why: ${reasons(verdict).map(sentence).join(" ")}`,
		steps.length ? `Worth doing${verdict.deadline ? ` before ${clock(verdict.deadline)}` : " now"}: ${steps.map((s) => s.label.charAt(0).toLowerCase() + s.label.slice(1)).join("; ")}.` : null,
		unchecked.length ? `Couldn't check: ${unchecked.join(", ")}.` : null,
	]);
}

function updateText(verdict, changed, unchecked, clock) {
	const what = [];
	for (const c of changed) {
		if (c.kind === "joined") {
			const mine = reasons({ ...verdict, groups: c.groups });
			what.push(...mine.map((r) => `New: ${sentence(r)}`));
		}
		if (c.kind === "raised") what.push("This is now urgent.");
		if (c.kind === "earlier") what.push(`It's now expected sooner, from ${clock(verdict.deadline)}.`);
	}
	return fit(["Heads-up update.", what.join(" "), unchecked.length ? `Couldn't check: ${unchecked.join(", ")}.` : null]);
}

function clearText(row, verdict) {
	const left = verdict.groups.length ? reasons(verdict).map(sentence).join(" ") : "";
	return fit(["Heads-up over: the warnings are no longer adding up.", left ? `Still open: ${left}` : "Nothing is still open."]);
}

module.exports = { GROUPS, WINDOW_MS, CIVIL, NOTICE, isOfficial, judge, changes, stepsFor, reasons, openingText, updateText, clearText };
