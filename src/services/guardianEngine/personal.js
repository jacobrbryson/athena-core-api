/**
 * The personal half of the morning and evening reports (owner, 2026-11-10).
 *
 * The house half of a report is the household's; this half belongs to the one
 * adult it is sent to, read from their own links and rows only. Nobody sees
 * another adult's sleep, meetings or food log through the report.
 *
 * Every reader here is read-only and fails quiet: a source that can't be read
 * leaves its line out instead of failing the report, because the report's
 * first job is still the house.
 */
const pool = require("../../helpers/db");

const quiet = (p) => Promise.resolve(p).catch(() => null);

/** YYYY-MM-DD of `now` in the household's zone. */
function dayIn(now, timeZone) {
	const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now).map((p) => [p.type, p.value]));
	return `${parts.year}-${parts.month}-${parts.day}`;
}

async function linked(profileId, provider) {
	const links = await require("../credentials").list(profileId);
	return links.some((l) => l.provider === provider && l.status === "active");
}

/** Last night's sleep and this morning's recovery — WHOOP, behind the person's health consent. */
async function sleepOf(profileId, now) {
	if (!(await linked(profileId, "whoop"))) return null;
	if (!(await require("../consent").hasConsentForProfile(profileId, "health_data"))) return null;
	const whoop = require("../connectors/whoop");
	const [recoveries, sleeps] = await Promise.all([quiet(whoop.listRecovery(profileId, { days: 2, limit: 3 })), quiet(whoop.listSleep(profileId, { days: 2, limit: 5 }))]);
	const recent = (iso) => iso && now - new Date(iso) < 18 * 3_600_000;
	const sleep = (sleeps || []).find((s) => !s.nap && recent(s.end));
	// A recovery belongs to the sleep it scored; fall back to the newest one dated today or yesterday.
	const recovery = (recoveries || []).find((r) => sleep && r.sleep_id != null && String(r.sleep_id) === String(sleep.id)) || (sleep ? (recoveries || [])[0] : null);
	const out = {
		asleepHours: sleep && Number.isFinite(sleep.hours_asleep) && sleep.hours_asleep > 0 ? sleep.hours_asleep : null,
		hrv: Number.isFinite(recovery?.hrv_ms) ? Math.round(recovery.hrv_ms) : null,
		rhr: Number.isFinite(recovery?.resting_heart_rate) ? Math.round(recovery.resting_heart_rate) : null,
	};
	return out.asleepHours || out.hrv || out.rhr ? out : null;
}

/** The first timed event still ahead today. Working-location blocks are already set aside by the reader. */
async function firstMeetingOf(profileId, now, timeZone) {
	if (!(await linked(profileId, "google_calendar"))) return null;
	const { events } = await require("../connectors/googleCalendar").collectEvents(profileId, { days: 1, maxResults: 25 });
	const today = dayIn(now, timeZone);
	const next = (events || [])
		.filter((e) => !e.allDay && e.start && new Date(e.start) >= now && dayIn(new Date(e.start), timeZone) === today && e.status !== "cancelled")
		.sort((a, b) => new Date(a.start) - new Date(b.start))[0];
	return next ? { at: new Date(next.start), title: next.title } : null;
}

const VEHICLE_DATES = { registration_due: "registration", inspection_due: "inspection", insurance_due: "insurance", service_due: "service" };

const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const weekday = (day) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short" }).format(new Date(`${day}T12:00:00Z`));

/**
 * Everything due from `from` to `to` (YYYY-MM-DD, inclusive), across the
 * person's own sources, as { day, label, kind }. Each source is optional and
 * one that can't be read leaves its items out. `kind` is "deadline" for what
 * is worth several days' notice (a vehicle date, a tax payment, a project
 * step, a birthday) and "task" for to-dos that only matter on the day.
 */
async function dueBetween(profileId, from, to) {
	const within = (day) => typeof day === "string" && day >= from && day <= to;
	const days = [];
	for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
	const sources = [
		// Jira issues that aren't done.
		async () => {
			const { issues } = await require("../connectors/work").jira(profileId);
			return issues.filter((i) => within(i.due) && i.statusCategory !== "done").map((i) => ({ day: i.due, kind: "task", label: `${i.key} ${i.title}` }));
		},
		// Open Google Tasks with a due date.
		async () => {
			if (!(await linked(profileId, "google_tasks"))) return [];
			const { tasks } = await require("../connectors/googleTasks").collectTasks(profileId);
			return tasks.filter((t) => !t.done && within(t.due)).map((t) => ({ day: t.due, kind: "task", label: t.title }));
		},
		// Vehicle registration, inspection, insurance and service dates.
		async () => {
			const cols = Object.keys(VEHICLE_DATES);
			const [rows] = await pool.query(
				`SELECT name, ${cols.map((c) => `DATE_FORMAT(${c}, '%Y-%m-%d') AS ${c}`).join(", ")} FROM athena_property_vehicle WHERE profile_id = ?`,
				[profileId]
			);
			return rows.flatMap((r) => cols.filter((c) => within(r[c])).map((c) => ({ day: r[c], kind: "deadline", label: `${r.name || "Vehicle"} ${VEHICLE_DATES[c]}` })));
		},
		// Unpaid tax installments.
		async () => {
			const taxes = await require("../billRecords").listTaxes(profileId);
			return taxes.flatMap((t) => t.installments.filter((i) => within(i.dueOn) && !i.paidOn).map((i) => ({ day: i.dueOn, kind: "deadline", label: `${t.vehicleName ? `${t.vehicleName} ` : ""}${t.kind === "vehicle" ? "vehicle" : "property"} tax payment` })));
		},
		// Project steps that aren't finished.
		async () => {
			const [rows] = await pool.query(
				`SELECT s.title, DATE_FORMAT(s.due_on, '%Y-%m-%d') AS day FROM athena_project_step s JOIN athena_project p ON p.id = s.project_id
				 WHERE p.profile_id = ? AND s.due_on BETWEEN ? AND ? AND s.status NOT IN ('done', 'skipped') ORDER BY s.due_on, s.id`,
				[profileId, from, to]
			);
			return rows.map((r) => ({ day: r.day, kind: "deadline", label: r.title }));
		},
		// Birthdays: the family's children and the people linked to a Google Contact.
		async () => {
			const { children = [], links = [] } = await require("../familyPeople").overview(profileId);
			const people = [...children.map((c) => ({ name: c.name, birthday: c.birthday })), ...links.filter((l) => l.card).map((l) => ({ name: l.name, birthday: l.card.birthday }))];
			const seen = new Set();
			return people
				.map((p) => ({ name: p.name, day: typeof p.birthday === "string" ? days.find((d) => d.slice(5) === p.birthday.slice(-5)) : null }))
				.filter((p) => p.name && p.day && !seen.has(p.name) && seen.add(p.name))
				.map((p) => ({ day: p.day, kind: "deadline", label: `${p.name}'s birthday` }));
		},
	];
	const lists = await Promise.all(sources.map((fn) => quiet(fn())));
	return lists.flatMap((l) => l || []);
}

const MAX_DUE = 6;
const MAX_SOON = 4;
/** How many days ahead a deadline is worth mentioning. */
const NOTICE_DAYS = 3;

/** The first `max` of a list, saying how many more there were. */
const capped = (items, max) => (items.length > max ? [...items.slice(0, max), `${items.length - max} more`] : items);

/** What's due today, and the deadlines in the few days after. */
async function dueOf(profileId, now, timeZone) {
	const today = dayIn(now, timeZone);
	const all = await dueBetween(profileId, today, addDays(today, NOTICE_DAYS));
	const soon = all.filter((d) => d.day > today && d.kind === "deadline").sort((a, b) => a.day.localeCompare(b.day));
	return {
		due: capped(all.filter((d) => d.day === today).map((d) => d.label), MAX_DUE),
		soon: capped(soon.map((d) => `${d.label} ${weekday(d.day)}`), MAX_SOON),
	};
}

/** The personal lines of the morning report for one adult. */
async function morning(profileId, { now = new Date(), timeZone }) {
	const [sleep, meeting, due] = await Promise.all([quiet(sleepOf(profileId, now)), quiet(firstMeetingOf(profileId, now, timeZone)), quiet(dueOf(profileId, now, timeZone))]);
	return { sleep, meeting, due: due?.due || [], soon: due?.soon || [] };
}

/** Tomorrow in one look: the first timed event, how many follow it, and what's due. */
async function tomorrowOf(profileId, now, timeZone) {
	const day = addDays(dayIn(now, timeZone), 1);
	const timed = async () => {
		if (!(await linked(profileId, "google_calendar"))) return [];
		const { events } = await require("../connectors/googleCalendar").collectEvents(profileId, { days: 2, maxResults: 50, cap: 50 });
		return (events || [])
			.filter((e) => !e.allDay && e.start && dayIn(new Date(e.start), timeZone) === day && e.status !== "cancelled")
			.sort((a, b) => new Date(a.start) - new Date(b.start));
	};
	const [events, due] = await Promise.all([quiet(timed()), quiet(dueBetween(profileId, day, day))]);
	const first = events?.[0] ? { at: new Date(events[0].start), title: events[0].title } : null;
	const items = capped((due || []).map((d) => d.label), MAX_DUE);
	return first || items.length ? { first, more: Math.max(0, (events?.length || 0) - 1), due: items } : null;
}

/** Today's food log against the person's targets. Null when no targets are set. */
async function foodOf(profileId, now, timeZone) {
	const healthPlan = require("../healthPlan");
	const targets = await healthPlan.targets(profileId);
	if (!targets) return null;
	const food = await healthPlan.nutrition(profileId, { today: dayIn(now, timeZone) });
	return { targets, totals: food.totals, logged: food.entries.length > 0 };
}

/** The personal half of the evening report: the food log, and tomorrow. */
async function evening(profileId, { now = new Date(), timeZone }) {
	const [food, tomorrow] = await Promise.all([quiet(foodOf(profileId, now, timeZone)), quiet(tomorrowOf(profileId, now, timeZone))]);
	return { food, tomorrow };
}

module.exports = { morning, evening, dayIn, _test: { sleepOf, firstMeetingOf, dueBetween, dueOf, tomorrowOf, capped } };
