/**
 * Action registry — everything action-specific about something Athena can DO.
 *
 * `index.js` is deliberately generic: it proposes, gates, executes and audits
 * without knowing what any action means. Every action-specific fact lives
 * here, so adding an action is a descriptor and a test, not a new code path.
 * Same discipline as `connectors/registry.js`, for the same reason.
 *
 * The descriptor is also the security boundary. Athena's reply is model output
 * and therefore untrusted: `normalize()` is the only thing standing between a
 * hallucinated parameter and a real provider call. It must reject rather than
 * repair anything it cannot vouch for, and it must never widen what the
 * person can be asked to approve. A field absent from `normalize()`'s output
 * cannot reach `execute()`, whatever the model put in the proposal.
 *
 * Descriptor fields:
 *   id            stable identifier; stored in athena_action.action_id
 *   label         short human name, for cards and the standing-approval list
 *   provider       connector PROVIDER this needs linked, or null if internal
 *   consentType    family consent required before proposing, or null
 *   reversible     can the person undo it themselves afterwards?
 *   standing       may a standing approval ever skip the per-action prompt?
 *   describe       one line the model reads, saying when to propose this
 *   params         model-facing parameter doc (name -> description)
 *   jsonParams     true: in typed chat its params arrive as one JSON string,
 *                  `params_json`, instead of a schema field each (paramsSchema).
 *                  New actions should set it: Gemini's limit on the reply
 *                  schema leaves room for only a few more fields.
 *   alternatives   optional; what to offer instead when this one doesn't fit.
 *                  A hint the model reads, nothing more — whatever it proposes
 *                  instead goes through that action's own normalize().
 *   normalize(raw, ctx) -> clean params | throws
 *   summarize(params) -> the plain-language sentence the person approves
 *   execute(profileId, params, ctx) -> { ref, detail }
 *   availableTo(profileId) -> boolean   optional; narrows who is offered it
 *   sameAs(earlier, params) -> boolean  optional; is this a repeat of an
 *                  earlier proposal's params (index.js earlierCopy)? Defaults
 *                  to identical params; false opts out of the repeat check.
 *                  It can only stop a second write, never allow anything.
 */

const googleCalendar = require("../connectors/googleCalendar");
const gmail = require("../connectors/gmail");
const emailTriage = require("../emailTriage");
const memory = require("../memory");
const lookRequests = require("../lookRequests");
const unsubscribe = require("../unsubscribe");
const emailDraft = require("../emailDraft");
const placeReminders = require("../placeReminders");
const timeReminders = require("../timeReminders");
const codeAgents = require("../codeAgents");
const familyHealth = require("../familyHealth");
const projectStore = require("../projects");
const projectShape = require("../projects/shape");
const projectEntries = require("../projects/entries");
const familyChores = require("../familyChores");
const googleKeep = require("../connectors/googleKeep");
const googleTasks = require("../connectors/googleTasks");
const jiraApiToken = require("../connectors/jiraApiToken");

/** A rejection that is the model's fault, not the person's or the server's. */
function invalid(message) {
	return Object.assign(new Error(message), { status: 400, code: "invalid_action_params" });
}

/** Trimmed string within a length cap, or null. Never throws on a non-string. */
function str(value, max) {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed) return null;
	return trimmed.slice(0, max);
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const FILLER = new Set(
	"the and for with again that this its are was were from into when what still not but you your has have been just also".split(" ")
);

/** Lowercase words that carry meaning, punctuation dropped ("Taylor's" -> "taylors"). */
function words(text) {
	return new Set(
		String(text || "")
			.toLowerCase()
			.replace(/['’]/g, "")
			.split(/[^a-z0-9]+/)
			.filter((w) => w.length >= 3 && !FILLER.has(w))
	);
}

/**
 * Two model-written phrasings of the same request: one's words all inside the
 * other's ("Taylor's house" / "Going to Taylor's house"), or mostly shared.
 * Used only to recognise a repeat, so a miss costs a duplicate and a false
 * match costs a second "it's already done" — never a write.
 */
function sameText(a, b) {
	const x = words(a);
	const y = words(b);
	if (!x.size || !y.size) return String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
	let shared = 0;
	for (const w of x) if (y.has(w)) shared += 1;
	return shared === Math.min(x.size, y.size) || shared / (x.size + y.size - shared) >= 0.6;
}

/** The same moment, whether written with an offset or as local time in a zone. */
function sameInstant(a, aZone, b, bZone) {
	if (!a || !b) return a === b;
	const ms = (raw, tz) => (tz || /(?:Z|[+-]\d{2}:?\d{2})$/.test(raw) ? whenOf(raw, tz) : new Date(`${raw}Z`)).getTime();
	return ms(a, aZone) === ms(b, bZone);
}

/**
 * An instant Athena proposed, as an ISO string we are willing to send on.
 *
 * Deliberately strict about the offset. A bare "2026-09-18T14:00:00" is the
 * single most likely thing a model emits and the single most dangerous: it
 * means 2pm in whatever zone the reader assumes, and the reader here is
 * Google. Rather than guess a zone and book the wrong hour, an offsetless
 * datetime is refused unless the caller supplies the calendar's own zone
 * alongside it, which is what `time_zone` is for.
 */
function instant(value, { timeZone }) {
	const raw = str(value, 40);
	if (!raw) return null;
	const hasOffset = /(?:Z|[+-]\d{2}:?\d{2})$/.test(raw);
	if (!hasOffset && !timeZone) return null;
	const parsed = new Date(hasOffset ? raw : `${raw}Z`);
	if (Number.isNaN(parsed.getTime())) return null;
	// Kept as authored when it carries its own offset; Google resolves a
	// zone-qualified local time correctly and that is more faithful to what
	// the person approved than our own conversion would be.
	return raw;
}

/** IANA-shaped zone name. Not a whitelist — a shape check against injection. */
function zone(value) {
	const raw = str(value, 64);
	if (!raw) return null;
	return /^[A-Za-z][A-Za-z0-9+_-]*(?:\/[A-Za-z0-9+_.-]+){0,2}$/.test(raw) ? raw : null;
}

/** "Thu 18 Sep, 2:00 pm" — for the approval card, in the event's own zone. */
function humanTime(iso, timeZone) {
	try {
		return new Intl.DateTimeFormat("en-GB", {
			weekday: "short",
			day: "numeric",
			month: "short",
			hour: "numeric",
			minute: "2-digit",
			hour12: true,
			...(timeZone ? { timeZone } : {}),
		}).format(new Date(iso));
	} catch {
		return iso;
	}
}

/**
 * An instant() string as a Date. An offsetless one is read in `timeZone`
 * (instant() only lets it through when a zone was given).
 */
function whenOf(raw, timeZone) {
	if (/(?:Z|[+-]\d{2}:?\d{2})$/.test(raw)) return new Date(raw);
	const asUtc = new Date(`${raw}Z`);
	// The zone's offset at that moment, from how Intl writes it there.
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone,
		hourCycle: "h23",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
	}).formatToParts(asUtc);
	const get = (t) => Number(parts.find((x) => x.type === t)?.value);
	const shown = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
	return new Date(asUtc.getTime() - (shown - asUtc.getTime()));
}

/** Longest a reminder's condition may take before she asks about it instead. */
const MAX_WITHIN_HOURS = 48;
const DEFAULT_WITHIN_HOURS = 12;

/**
 * The "after" half of a conditional place reminder, or null when there is
 * none. A place is resolved like the reminder's own (a point of interest or
 * a geocoded address — never a guessed point); a time must be a real instant
 * no more than a week out. Untrusted input, so only these fields survive.
 */
async function afterCondition(raw, ctx) {
	const hasPlace = !!(str(raw.after_place, 80) || str(raw.after_address, 200));
	const hasTime = !!str(raw.after_time, 40);
	if (!hasPlace && !hasTime) return null;
	if (hasPlace && hasTime) throw invalid("Give the condition as a place or a time, not both");
	const hoursRaw =
		raw.within_hours === undefined || raw.within_hours === null || raw.within_hours === ""
			? DEFAULT_WITHIN_HOURS
			: Number(raw.within_hours);
	if (!Number.isFinite(hoursRaw) || hoursRaw <= 0) throw invalid("within_hours must be a positive number of hours");
	const hours = Math.min(hoursRaw, MAX_WITHIN_HOURS);
	const now = Date.now();
	if (hasPlace) {
		const first = await placeReminders.resolvePlace(ctx.profileId, {
			place: raw.after_place,
			address: raw.after_address,
			place_name: raw.after_label,
		});
		return {
			kind: "place",
			label: (str(raw.after_label, 120) || first.place_name).slice(0, 120),
			latitude: first.latitude,
			longitude: first.longitude,
			expires_at: new Date(now + hours * 3600_000).toISOString(),
		};
	}
	const timeZone = zone(raw.time_zone);
	const at = instant(raw.after_time, { timeZone });
	if (!at) throw invalid("after_time needs a UTC offset or a time_zone");
	const when = whenOf(at, timeZone);
	if (when.getTime() > now + 7 * 86400_000) throw invalid("after_time can be at most a week out");
	return {
		kind: "time",
		label: (str(raw.after_label, 120) || "that time").slice(0, 120),
		at: when.toISOString(),
		expires_at: new Date(Math.max(when.getTime(), now) + hours * 3600_000).toISOString(),
		...(timeZone ? { time_zone: timeZone } : {}),
	};
}

/**
 * Thermostat bounds, in °C (Nest's own unit). Heat 50–80 °F: below 50 risks
 * frozen pipes, above 80 is never what anyone meant. Cool 62–88 °F: below 62
 * strains the system for nothing, above 88 is "off" said badly. Heat-cool
 * keeps 3 °F between its ends; Nest refuses narrower ranges anyway.
 */
const THERMOSTAT_MODES = new Set(["HEAT", "COOL", "HEATCOOL", "OFF"]);
const THERMOSTAT_BOUNDS = { heat: [10, 26.67], cool: [16.67, 31.11] };
const THERMOSTAT_GAP_C = 1.66;

const MAX_EVENT_DAYS = 365;
const MAX_EVENT_HOURS = 24 * 14;

// --- Projects (services/projects) -------------------------------------------

/** One of their projects by the title the model wrote; ambiguity is the model's mistake to fix, never a guess. */
async function ownProject(ctx, title) {
	try {
		return await projectStore.findByTitle(ctx.profileId, str(title, 190));
	} catch (err) {
		throw invalid(err.message);
	}
}

/** A project's step by title: exact, else the one step containing it; anything else is refused, naming the choices. */
async function projectStep(row, title) {
	const want = str(title, 190)?.toLowerCase();
	if (!want) return null;
	const [steps] = await projectStore.stepsOf(row.id);
	const match = steps.filter((s) => s.title.toLowerCase() === want);
	const loose = match.length ? match : steps.filter((s) => s.title.toLowerCase().includes(want) || want.includes(s.title.toLowerCase()));
	if (loose.length !== 1) {
		throw invalid(loose.length
			? `"${title}" could be ${loose.slice(0, 4).map((s) => `"${s.title}"`).join(", ")} — say which`
			: `"${row.title}" has no step called "${title}"`);
	}
	return loose[0];
}

const given = (v) => v !== undefined && v !== null && v !== "";

/** A model-written amount ("3200", "$3,200"), or throws. */
function amount(value, label) {
	const n = Number(String(value).replace(/[$,\s]/g, ""));
	if (!Number.isFinite(n) || n < 0 || n > 100_000_000) throw invalid(`${label} must be an amount in dollars`);
	return Math.round(n * 100) / 100;
}

/** "on" / "off" from a model, or throws. */
function onOff(value, label) {
	const v = String(value).toLowerCase();
	if (["on", "true", "yes"].includes(v)) return true;
	if (["off", "false", "no"].includes(v)) return false;
	throw invalid(`${label} is "on" or "off"`);
}

/** The 0096/0097 fields add_project and update_project share, from the model's params to the service's names. */
function projectPlanFields(raw) {
	const out = {};
	const doneWhen = str(raw.project_done_when, 4000);
	if (doneWhen) out.project_done_when = projectShape.criteriaOf(doneWhen).join("\n");
	if (str(raw.project_ref_code, 48)) out.project_ref_code = str(raw.project_ref_code, 48);
	if (str(raw.project_revision, 16)) out.project_revision = str(raw.project_revision, 16).replace(/^v/i, "");
	if (given(raw.project_budget)) out.project_budget = amount(raw.project_budget, "The working budget");
	if (given(raw.project_budget_ceiling)) out.project_budget_ceiling = amount(raw.project_budget_ceiling, "The approval ceiling");
	if (out.project_budget !== undefined && out.project_budget_ceiling !== undefined && out.project_budget > out.project_budget_ceiling) {
		throw invalid("The working budget is above the approval ceiling");
	}
	if (given(raw.project_percent)) {
		const said = String(raw.project_percent).trim().replace(/\s*%$/, "");
		const n = Number(said);
		if (said.toLowerCase() === "steps") out.project_percent = null;
		else if (!said || !Number.isFinite(n) || n < 0 || n > 100) throw invalid('Percent complete is 0 to 100, or "steps" to count the steps again');
		else out.project_percent = Math.round(n);
	}
	if (given(raw.project_pin)) out.project_pin = onOff(raw.project_pin, "project_pin");
	return out;
}

function planInput(p) {
	const out = {};
	if (p.project_done_when) out.doneWhen = p.project_done_when;
	if (p.project_ref_code) out.refCode = p.project_ref_code;
	if (p.project_revision) out.revision = p.project_revision;
	if (p.project_budget !== undefined || p.project_budget_ceiling !== undefined) {
		out.budget = {
			...(p.project_budget !== undefined ? { working: p.project_budget } : {}),
			...(p.project_budget_ceiling !== undefined ? { ceiling: p.project_budget_ceiling } : {}),
		};
	}
	if (p.project_percent !== undefined) out.percentComplete = p.project_percent;
	if (p.project_pin !== undefined) out.pinned = p.project_pin;
	return out;
}

function planSummary(p) {
	return [
		p.project_done_when ? `done when: ${projectShape.criteriaOf(p.project_done_when).join("; ").slice(0, 160)}` : null,
		p.project_ref_code ? `reference ${p.project_ref_code}` : null,
		p.project_revision ? `version ${p.project_revision}` : null,
		p.project_budget !== undefined ? `working budget $${p.project_budget}` : null,
		p.project_budget_ceiling !== undefined ? `approval ceiling $${p.project_budget_ceiling}` : null,
		p.project_percent === null ? "count completion from the steps again" : p.project_percent !== undefined ? `set it to ${p.project_percent}% complete` : null,
		p.project_pin === true ? "move it to the front of the line" : p.project_pin === false ? "unpin it" : null,
	].filter(Boolean);
}

/**
 * A work session's start: an instant with an offset, or local time with a
 * zone, never a guessed zone. Must be in the next year and not in the past
 * (a day's grace, for "I did an hour this morning").
 */
function sessionStart(raw, timeZone, { allowPast = false } = {}) {
	const at = instant(raw, { timeZone });
	if (!at) throw invalid("A session needs a start time with a UTC offset, or a time_zone to read it in");
	const when = whenOf(at, timeZone);
	if (Number.isNaN(when.getTime())) throw invalid("That start time doesn't read as a time");
	const days = (when.getTime() - Date.now()) / 86400000;
	if (days > 365) throw invalid("That session is more than a year out");
	if (!allowPast && days < -1) throw invalid("That session is in the past — use record_project_session for work already done");
	return when.toISOString();
}

/** The local date of an ISO instant in a zone (UTC without one). */
function localDate(iso, timeZone) {
	try {
		return new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
	} catch {
		return String(iso).slice(0, 10);
	}
}

/**
 * One open session of the project. By its date (in their zone) when given,
 * narrowed to a step when one is named; with no date, the latest that has
 * already started — the one "how did it go?" is about. Exactly one, or refused.
 */
async function projectSession(ctx, row, { on, step, timeZone, pastOnly = false }) {
	const [rows] = await projectStore.openSessionsOf(ctx.profileId, row.id);
	const iso = (v) => (v instanceof Date ? v.toISOString() : new Date(`${String(v).replace(" ", "T")}Z`).toISOString());
	let list = rows.map((r) => ({ ...r, start: iso(r.planned_start) }));
	if (step) list = list.filter((r) => r.step_uuid === step.uuid);
	if (on) {
		if (!DATE_ONLY.test(on)) throw invalid("session_on is a date, YYYY-MM-DD");
		list = list.filter((r) => localDate(r.start, timeZone) === on);
	} else if (pastOnly) {
		list = list.filter((r) => Date.parse(r.start) <= Date.now()).slice(-1);
	}
	if (list.length !== 1) {
		throw invalid(list.length
			? `"${row.title}" has ${list.length} sessions then — say which step`
			: `"${row.title}" has no planned session${on ? ` on ${on}` : ""}${step ? ` for "${step.title}"` : ""}`);
	}
	return list[0];
}

/** A task on the person's own Google Tasks lists, in the expected done state, or refused. */
async function ownGoogleTask(profileId, raw, wantDone) {
	const taskId = str(raw.task_id, 200);
	if (!profileId || !taskId) throw invalid("Which task? A task_id is required");
	const task = await googleTasks.findTask(profileId, taskId, str(raw.task_list, 200));
	if (!task) throw invalid("That task isn't on your Google Tasks");
	if (task.done !== wantDone) throw invalid(wantDone ? "That task is already open" : "That task is already done");
	return { task_id: task.id, list_id: task.list_id, list_title: task.list, title: task.title };
}

const ACTIONS = [
	require('./workspaceReview'),
	...require('../workItems/actions'),
	// Bill scan (owner-authorized 2026-10-28): billActions.js says how narrow these are.
	...require('./billActions'),
	// Collections (owner-authorized 2026-11-28): define_collection, add_item,
	// update_item, remove_item, archive_collection — Athena's own records only.
	// collections/actions.js says what each accepts and which may be standing.
	...require('../collections/actions'),
	// Food corrections, favorites, targets and symptoms (owner-authorized 2026-12-12).
	...require('./healthActions'),
	// Security stance and heads-up alerts (owner-authorized 2026-12-26): never standing.
	...require('./securityActions'),
	// The readiness board (owner-authorized 2026-12-27): one answer about one item, never standing.
	...require('./readinessActions'),
	{
		id: "update_grocery_list",
		label: "Update the grocery list",
		provider: "google_keep",
		consentType: "action_authority",
		reversible: true,
		// A shared household list changes for everyone. Ask the person each time.
		standing: false,
		describe: "Add up to ten items to the family's shared Google Keep grocery list in one proposal, or mark one open item bought. Include every item the person asked to add in grocery_items. Propose only when the person asks to change the list; never claim the change happened before approval.",
		params: {
			operation: '"add" to put an item on the list (or untick a regular), or "bought" to tick off an open item.',
			item: "The exact single grocery item for a one-item request or marking it bought. No comma-separated bundle.",
			grocery_items: "For adding several items, an array of 1-10 exact item names, such as [\"apples\", \"bananas\", \"blueberries\"]. Use instead of item.",
			list_title: "Exact Keep list title, required only when more than one grocery list is shared.",
		},
		async normalize(raw = {}, ctx = {}) {
			const operation = raw.operation;
			if (operation !== "add" && operation !== "bought") throw invalid('Choose "add" or "bought" for the grocery item');
			const batch = Array.isArray(raw.grocery_items) && raw.grocery_items.length > 0;
			if (raw.grocery_items != null && !Array.isArray(raw.grocery_items)) throw invalid("Add 1-10 grocery items in one request");
			if (batch && (operation !== "add" || raw.grocery_items.length > 10)) {
				throw invalid("Add 1-10 grocery items in one request");
			}
			const items = (batch ? raw.grocery_items : [raw.item]).map((value) => typeof value === "string" ? value.trim() : "");
			if (items.some((item) => !item || item.length > 120 || /[,\r\n\x00-\x1f]/.test(item))) throw invalid("Name each grocery item (120 characters at most)");
			if (new Set(items.map(googleKeep.itemKey)).size !== items.length) throw invalid("Name each grocery item only once");
			const list = await googleKeep.groceryTarget(ctx.profileId, raw.list_title);
			if (batch) {
				const pending = [];
				const already_on_list = [];
				for (const item of items) {
					const matches = list.items.filter((i) => googleKeep.itemKey(i.text) === googleKeep.itemKey(item));
					(matches.some((i) => !i.checked) ? already_on_list : pending).push(matches[0]?.text || item);
				}
				if (!pending.length) throw invalid("Those items are already on the grocery list");
				const params = { list_id: list.id, list_title: list.title, grocery_items: pending, already_on_list, operation };
				if (this.summarize(params).length >= 500) throw invalid("Too many long item names for one approval; please split the request");
				return params;
			}
			const item = items[0];
			const matches = list.items.filter((i) => googleKeep.itemKey(i.text) === googleKeep.itemKey(item));
			const open = matches.filter((i) => !i.checked);
			if (operation === "add" && open.length) throw invalid("That item is already on the grocery list");
			if (operation === "bought" && !open.length) throw invalid("That item is not waiting to be bought");
			if (operation === "bought" && open.length > 1) throw invalid("Keep has more than one open matching item; please edit it there");
			// Keep can hold several checked copies of a regular. One approval
			// reopens one copy; it never creates an eleventh or changes them all.
			return { list_id: list.id, list_title: list.title, item: (operation === "bought" ? open[0] : matches[0])?.text || item, operation };
		},
		summarize(p) {
			if (p.grocery_items) {
				const added = p.grocery_items.map((item) => `"${item}"`).join(", ");
				const present = p.already_on_list?.length ? `; already on list: ${p.already_on_list.map((item) => `"${item}"`).join(", ")}` : "";
				return `Add ${added} to "${p.list_title}" in Google Keep${present}`;
			}
			return (p.operation === "add" ? `Add "${p.item}" to "${p.list_title}" in Google Keep` : `Mark "${p.item}" bought on "${p.list_title}" in Google Keep`).slice(0, 500);
		},
		async execute(profileId, params) {
			if (params.grocery_items) return googleKeep.updateGroceryItems(profileId, params);
			return googleKeep.updateGroceryItem(profileId, params);
		},
	},
	{
		id: "create_calendar_event",
		label: "Add a calendar event",
		provider: "google_calendar",
		consentType: "action_authority",
		// Google keeps a deleted event recoverable from Trash, and the person
		// can edit or remove it in their own calendar without Athena.
		reversible: true,
		standing: true,
		describe:
			"Add a single event to the person's own Google Calendar. Propose this " +
			"when they ask you to put something on the calendar, book, schedule or " +
			"block out time. Do not propose it to answer a question about what is " +
			"already scheduled — reading needs no approval.",
		alternatives:
			'It is also how to remind them of something at a time ("remind me at 7 to…"): a short ' +
			"event at that time, titled with the reminder, gets their calendar's own alert.",
		params: {
			title: "What the event is called. Required.",
			start:
				"When it starts: ISO 8601. Include the UTC offset (2026-09-18T14:00:00-04:00) " +
				"or else give time_zone. Required.",
			end: "When it ends, same format. Required unless all_day.",
			all_day: "true for a whole-day event; then start/end are plain YYYY-MM-DD dates.",
			time_zone: "IANA zone (America/New_York) for start/end that carry no offset.",
			location: "Where it is. Optional.",
			description: "Any detail worth keeping on the event. Optional.",
		},

		normalize(raw = {}) {
			const title = str(raw.title, 200);
			if (!title) throw invalid("An event needs a title");

			// Attendees are refused, not dropped quietly: inviting other people
			// mails them, which turns one approved proposal into messages to
			// third parties who approved nothing. The person can add guests
			// themselves once the event exists.
			if (raw.attendees || raw.guests) {
				throw invalid("Athena cannot invite other people to an event");
			}
			// The calendar is always the person's primary one. Accepting a
			// model-chosen calendar id would let a hallucination write into a
			// shared household calendar that other people read.
			if (raw.calendar_id) throw invalid("Athena can only add to the primary calendar");

			const allDay = raw.all_day === true;
			if (allDay) {
				const start = str(raw.start, 10);
				const end = str(raw.end, 10) || start;
				if (!DATE_ONLY.test(start || "") || !DATE_ONLY.test(end)) {
					throw invalid("An all-day event needs YYYY-MM-DD dates");
				}
				if (end < start) throw invalid("An event cannot end before it starts");
				return {
					title,
					all_day: true,
					start,
					// Google treats an all-day `end` as exclusive, so a one-day
					// event ends the following date. Computed here rather than in
					// the writer so what the executor sends is exactly what this
					// function vouched for.
					end: new Date(new Date(`${end}T00:00:00Z`).getTime() + 86400000)
						.toISOString()
						.slice(0, 10),
					...(str(raw.location, 200) ? { location: str(raw.location, 200) } : {}),
					...(str(raw.description, 1000)
						? { description: str(raw.description, 1000) }
						: {}),
				};
			}

			const timeZone = zone(raw.time_zone);
			const start = instant(raw.start, { timeZone });
			const end = instant(raw.end, { timeZone });
			if (!start) {
				throw invalid(
					"An event needs a start time with a UTC offset, or a time_zone to read it in"
				);
			}
			if (!end) throw invalid("An event needs an end time");

			const startMs = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/.test(start) ? start : `${start}Z`);
			const endMs = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/.test(end) ? end : `${end}Z`);
			if (endMs <= startMs) throw invalid("An event cannot end before it starts");
			if ((endMs - startMs) / 3600000 > MAX_EVENT_HOURS) {
				throw invalid("That event is longer than Athena will schedule unattended");
			}
			// A date the model got wrong by a year is the classic structured-output
			// failure, and a silent 2027 booking is worse than a refusal.
			const daysOut = (startMs - Date.now()) / 86400000;
			if (daysOut > MAX_EVENT_DAYS) throw invalid("That start date is too far in the future");
			if (daysOut < -1) throw invalid("Athena will not add an event in the past");

			return {
				title,
				start,
				end,
				...(timeZone ? { time_zone: timeZone } : {}),
				...(str(raw.location, 200) ? { location: str(raw.location, 200) } : {}),
				...(str(raw.description, 1000) ? { description: str(raw.description, 1000) } : {}),
			};
		},

		summarize(p) {
			const when = p.all_day
				? `all day on ${p.start}`
				: `${humanTime(p.start, p.time_zone)} – ${humanTime(p.end, p.time_zone)}`;
			const where = p.location ? ` at ${p.location}` : "";
			return `Add "${p.title}" to your calendar: ${when}${where}`;
		},

		// Same times and a matching title. Location and description are left
		// out on purpose: the 2026-10-11 duplicate differed only by a location.
		sameAs(a, b) {
			if (!!a.all_day !== !!b.all_day || !sameText(a.title, b.title)) return false;
			if (a.all_day) return a.start === b.start && a.end === b.end;
			return sameInstant(a.start, a.time_zone, b.start, b.time_zone) && sameInstant(a.end, a.time_zone, b.end, b.time_zone);
		},

		async execute(profileId, params) {
			const { ref, html_link } = await googleCalendar.createEvent(profileId, params);
			return { ref, detail: { html_link } };
		},
	},

	// Owner, 2026-11-10: "if the calendar is missing data like an address or
	// description", offer to fill it in. Never standing — the owner's words were
	// that every update asks — and narrower than create: an event that already
	// exists on the PRIMARY calendar, and only its location, description and
	// times. Guests, the calendar, reminders and the title are not reachable.
	{
		id: "update_calendar_event",
		label: "Update a calendar event",
		provider: "google_calendar",
		consentType: "action_authority",
		// The old values are kept in params, and the person can change it back
		// in their own calendar; but there is no undo here, so never standing.
		reversible: true,
		standing: false,
		describe:
			"Fill in or correct an event already on the person's own Google Calendar: its address (location), " +
			"a detail to add to its description, or a new time. Propose this when they ask to add an address or a " +
			"note to an event, or to move it. Needs the event's id from get_calendar_events; only events on their " +
			"own calendar (not a shared one) can be changed.",
		params: {
			// Same relative order as create_calendar_event's: the reply schema
			// has one field order for every action (see paramOrder).
			event_id: "The event's id from get_calendar_events. Required.",
			start: "A new start: ISO 8601 with UTC offset, or give time_zone. Optional; moves the event.",
			end: "A new end, same format. Optional; with only start given, the event keeps its length.",
			time_zone: "IANA zone for start/end that carry no offset.",
			location: "The address or place to set. Optional.",
			description: "A detail to ADD to the event's description (kept with what is already there). Optional.",
		},

		async normalize(raw = {}, ctx = {}) {
			if (!ctx.profileId) throw invalid("A calendar write needs a person");
			if (raw.attendees || raw.guests) throw invalid("Athena cannot invite other people to an event");
			if (raw.calendar_id) throw invalid("Athena can only change events on the primary calendar");
			if (raw.title || raw.summary) throw invalid("Athena does not rename events");
			const eventId = str(raw.event_id, 1024);
			if (!eventId) throw invalid("Which event? An event_id is required");
			const event = await googleCalendar.getEvent(ctx.profileId, eventId);
			if (!event) throw invalid("That event isn't on your own calendar");

			const out = { event_id: eventId, title: str(event.title, 200) || "(no title)" };
			const location = str(raw.location, 200);
			if (location && !sameText(location, event.location || "")) {
				out.location = location;
				if (event.location) out.was_location = str(event.location, 200);
			}
			const added = str(raw.description, 1000);
			if (added && !String(event.description || "").toLowerCase().includes(added.toLowerCase())) {
				out.description = event.description ? `${event.description}\n\n${added}`.slice(0, 4000) : added;
				out.added_description = added;
			}

			if (raw.start) {
				if (event.allDay) throw invalid("Athena can't change the time of an all-day event");
				const timeZone = zone(raw.time_zone);
				const start = instant(raw.start, { timeZone });
				if (!start) throw invalid("A new start needs a UTC offset, or a time_zone to read it in");
				const ms = (v) => new Date(/(?:Z|[+-]\d{2}:?\d{2})$/.test(v) ? v : `${v}Z`).getTime();
				let end = raw.end ? instant(raw.end, { timeZone }) : null;
				if (raw.end && !end) throw invalid("A new end needs a UTC offset, or a time_zone to read it in");
				if (!end) {
					// Keep the event's own length.
					const length = Date.parse(event.end) - Date.parse(event.start);
					if (!(length > 0)) throw invalid("Give an end time too");
					end = new Date(ms(start) + length).toISOString();
				}
				const [startMs, endMs] = [ms(start), ms(end)];
				if (endMs <= startMs) throw invalid("An event cannot end before it starts");
				if ((endMs - startMs) / 3600000 > MAX_EVENT_HOURS) throw invalid("That event is longer than Athena will schedule unattended");
				const daysOut = (startMs - Date.now()) / 86400000;
				if (daysOut > MAX_EVENT_DAYS) throw invalid("That start date is too far in the future");
				if (daysOut < -1) throw invalid("Athena will not move an event into the past");
				if (!sameInstant(start, timeZone, event.start, null)) {
					out.start = start;
					out.end = end;
					if (timeZone) out.time_zone = timeZone;
					out.was_start = event.start;
				}
			}
			if (!out.location && !out.description && !out.start) throw invalid("That event already has those details");
			return out;
		},

		summarize(p) {
			const changes = [];
			if (p.location) changes.push(p.was_location ? `change the address to ${p.location}` : `add the address ${p.location}`);
			if (p.added_description) changes.push(`add "${p.added_description.slice(0, 120)}" to the notes`);
			if (p.start) changes.push(`move it to ${humanTime(p.start, p.time_zone)}`);
			return `Update "${p.title}" on your calendar: ${changes.join(", ")}`.slice(0, 500);
		},

		sameAs: (a, b) => a.event_id === b.event_id && (a.location || null) === (b.location || null)
			&& (a.added_description || null) === (b.added_description || null) && (a.start || null) === (b.start || null),

		async execute(profileId, params) {
			const { ref, html_link } = await googleCalendar.updateEvent(profileId, {
				event_id: params.event_id,
				...(params.location ? { location: params.location } : {}),
				...(params.description ? { description: params.description } : {}),
				...(params.start ? { start: params.start, end: params.end, time_zone: params.time_zone } : {}),
			});
			return { ref, detail: { html_link } };
		},
	},

	// Google Tasks (owner, 2026-11-12: "can be managed from Athena"). Three
	// actions, each on one task of the person's OWN lists, every list and task
	// id checked against what Google returns for them before it reaches a card.
	{
		id: "add_google_task",
		label: "Add a Google Task",
		provider: "google_tasks",
		consentType: "action_authority",
		// They can tick it off or delete it in Google Tasks themselves.
		reversible: true,
		standing: true,
		describe:
			"Add one task to the person's own Google Tasks. Propose this when they ask to add something " +
			"to their to-do list or tasks, or to a named task list. One task per proposal. Not for a reminder " +
			"at a time or place (remind_at_time / remind_at_place), and not for the grocery list in Keep.",
		params: {
			title: "What the task is. Required.",
			// Owner, 2026-12-02: tasks added by voice came in undated, so they
			// never showed as due. Today unless they say otherwise; the Tasks
			// card's drawer shares normalize() and still allows no date.
			task_due: "Due date, YYYY-MM-DD (Google Tasks keeps a date, not a time). Use today's date unless they name another day or say it has no date.",
			task_notes: "Optional notes to keep on the task.",
			task_list: "Exact title of the task list to add to. Omit for their default list.",
		},

		async normalize(raw = {}, ctx = {}) {
			if (!ctx.profileId) throw invalid("A task needs a person");
			const title = str(raw.title, 300);
			if (!title) throw invalid("A task needs a title");
			const out = { title };
			if (raw.task_due) {
				const due = str(raw.task_due, 10);
				if (!googleTasks.DATE_ONLY.test(due || "") || Number.isNaN(Date.parse(`${due}T00:00:00Z`))) {
					throw invalid("A due date is YYYY-MM-DD");
				}
				const days = (Date.parse(`${due}T00:00:00Z`) - Date.now()) / 86400000;
				if (days > 3 * 366) throw invalid("That due date is too far in the future");
				if (days < -2) throw invalid("Athena will not add a task already past due");
				out.due = due;
			}
			const notes = str(raw.task_notes, 2000);
			if (notes) out.notes = notes;
			const list = await googleTasks.resolveList(ctx.profileId, raw.task_list);
			if (!list) throw invalid(raw.task_list ? `There's no task list called "${str(raw.task_list, 100)}"` : "Google Tasks has no list to add to");
			const open = await googleTasks.listTasks(ctx.profileId, list);
			if (open.some((t) => sameText(t.title, title))) throw invalid(`"${title}" is already on "${list.title}"`);
			return { ...out, list_id: list.id, list_title: list.title };
		},

		summarize(p) {
			return `Add "${p.title}" to your Google Tasks list "${p.list_title}"${p.due ? `, due ${p.due}` : ""}`.slice(0, 500);
		},

		sameAs: (a, b) => a.list_id === b.list_id && sameText(a.title, b.title) && (a.due || null) === (b.due || null),

		async execute(profileId, params) {
			const { ref, link } = await googleTasks.createTask(profileId, params);
			return { ref, detail: { link } };
		},
	},

	{
		id: "update_google_task",
		label: "Change a Google Task",
		provider: "google_tasks",
		consentType: "action_authority",
		// The old values are kept in params and it can be changed back in Google
		// Tasks; but there is no undo here, so never standing.
		reversible: true,
		standing: false,
		describe:
			"Tick off, reopen, rename, re-date or add notes to one task already on the person's own Google " +
			"Tasks. Propose this when they say they did something on their list, or ask to change a task. " +
			"Needs the task's id from get_google_tasks or the Google Tasks block.",
		params: {
			task_id: "The task's id (task_id). Required.",
			task_done: "true to tick it off, false to reopen it. Optional.",
			title: "A new title. Optional; only when they ask to rename it.",
			task_due: "A new due date, YYYY-MM-DD. Optional.",
			task_notes: "A note to ADD to the task's notes (kept with what is there). Optional.",
			task_list: "The task's list title, when known. Optional.",
		},

		async normalize(raw = {}, ctx = {}) {
			if (!ctx.profileId) throw invalid("A task change needs a person");
			const taskId = str(raw.task_id, 200);
			if (!taskId) throw invalid("Which task? A task_id is required");
			const task = await googleTasks.findTask(ctx.profileId, taskId, str(raw.task_list, 200));
			if (!task) throw invalid("That task isn't on your Google Tasks");

			const out = { task_id: task.id, list_id: task.list_id, list_title: task.list, was_title: task.title };
			if (raw.task_done === true || raw.task_done === false) {
				if (raw.task_done !== task.done) out.done = raw.task_done;
			}
			const title = str(raw.title, 300);
			if (title && title !== task.title) out.title = title;
			if (raw.task_due) {
				const due = str(raw.task_due, 10);
				if (!googleTasks.DATE_ONLY.test(due || "") || Number.isNaN(Date.parse(`${due}T00:00:00Z`))) {
					throw invalid("A due date is YYYY-MM-DD");
				}
				if ((Date.parse(`${due}T00:00:00Z`) - Date.now()) / 86400000 > 3 * 366) throw invalid("That due date is too far in the future");
				if (due !== task.due) {
					out.due = due;
					if (task.due) out.was_due = task.due;
				}
			}
			const added = str(raw.task_notes, 1000);
			if (added && !String(task.notes || "").toLowerCase().includes(added.toLowerCase())) {
				out.notes = task.notes ? `${task.notes}\n\n${added}`.slice(0, 4000) : added;
				out.added_notes = added;
			}
			if (out.done === undefined && !out.title && !out.due && !out.notes) {
				throw invalid(raw.task_done === true && task.done ? "That task is already done" : "That task already looks like that");
			}
			return out;
		},

		summarize(p) {
			const changes = [];
			if (p.done === true) changes.push("tick it off");
			if (p.done === false) changes.push("reopen it");
			if (p.title) changes.push(`rename it "${p.title}"`);
			if (p.due) changes.push(`make it due ${p.due}`);
			if (p.added_notes) changes.push(`add "${p.added_notes.slice(0, 120)}" to its notes`);
			return `"${p.was_title}" on your Google Tasks list "${p.list_title}": ${changes.join(", ")}`.slice(0, 500);
		},

		sameAs: (a, b) => a.task_id === b.task_id && a.done === b.done && (a.title || null) === (b.title || null)
			&& (a.due || null) === (b.due || null) && (a.added_notes || null) === (b.added_notes || null),

		async execute(profileId, params) {
			const { ref, link } = await googleTasks.updateTask(profileId, {
				task_id: params.task_id,
				list_id: params.list_id,
				...(params.done !== undefined ? { done: params.done } : {}),
				...(params.title ? { title: params.title } : {}),
				...(params.due ? { due: params.due } : {}),
				...(params.notes ? { notes: params.notes } : {}),
			});
			return { ref, detail: { link } };
		},
	},

	{
		id: "delete_google_task",
		label: "Delete a Google Task",
		provider: "google_tasks",
		consentType: "action_authority",
		// Google Tasks has no bin to restore a deleted task from.
		reversible: false,
		standing: false,
		describe:
			"Delete one task from the person's own Google Tasks. Propose this only when they ask to delete or " +
			"remove a task — when they did it, tick it off with update_google_task instead. Needs the task's id.",
		params: {
			task_id: "The task's id (task_id). Required.",
			task_list: "The task's list title, when known. Optional.",
		},

		async normalize(raw = {}, ctx = {}) {
			if (!ctx.profileId) throw invalid("A task change needs a person");
			const taskId = str(raw.task_id, 200);
			if (!taskId) throw invalid("Which task? A task_id is required");
			const task = await googleTasks.findTask(ctx.profileId, taskId, str(raw.task_list, 200));
			if (!task) throw invalid("That task isn't on your Google Tasks");
			return { task_id: task.id, list_id: task.list_id, list_title: task.list, title: task.title };
		},

		summarize(p) {
			return `Delete "${p.title}" from your Google Tasks list "${p.list_title}" (it can't be restored)`.slice(0, 500);
		},

		sameAs: (a, b) => a.task_id === b.task_id,

		async execute(profileId, params) {
			return googleTasks.deleteTask(profileId, params);
		},
	},

	{
		id: "set_thermostat",
		label: "Change a thermostat",
		// Added on the owner's instruction (2026-10-16): mode, temperature and
		// eco on their own Google Nest thermostats, every change on a card they
		// confirm. Never standing: a thermostat is shared by the whole house.
		provider: "nest",
		consentType: "action_authority",
		// They can change it straight back, here or on the thermostat.
		reversible: true,
		standing: false,
		describe:
			"Change one of the person's own Google Nest thermostats: its mode (heat, cool, " +
			"heat-cool, off), the temperature it heats or cools to, or eco on/off. Propose this " +
			"when they ask to turn the heat or AC up, down, on or off, or set a temperature. " +
			"One thermostat per proposal. Do not propose it to answer what a thermostat is set " +
			"to (reading needs no approval), and not for one that is offline or not reporting.",
		alternatives:
			"If the thermostat is offline or not reporting, say so instead: Google cannot reach " +
			"it, so a change would not arrive.",
		params: {
			thermostat: 'Which thermostat, by its room or name as you see it ("Den", "Upstairs"). Required.',
			mode: "HEAT, COOL, HEATCOOL or OFF. Only when they ask to change the mode.",
			heat_to: "Temperature to heat to, in unit. With mode HEAT or HEATCOOL.",
			cool_to: "Temperature to cool to, in unit. With mode COOL or HEATCOOL.",
			unit: "F or C: the unit heat_to/cool_to are in. Required with a temperature.",
			eco: "on or off. Eco on cannot be combined with a mode or temperature.",
		},

		async normalize(raw = {}, ctx = {}) {
			const nest = require("../connectors/nest");
			const wanted = str(raw.thermostat, 120);
			if (!wanted) throw invalid("Say which thermostat");
			// Only the person's own stored thermostats: a model-written device
			// name could otherwise point at anything in the Device Access project.
			const devices = await nest.storedDevices(ctx.profileId);
			const key = (s) => String(s || "").toLowerCase().replace(/\bthermostat\b/g, "").replace(/[^a-z0-9]+/g, " ").trim();
			const want = key(wanted);
			const matches = devices.filter((d) => [d.displayName, d.room, nest.deviceTitle(d)].some((n) => n && key(n) === want));
			if (!matches.length) throw invalid(`There is no thermostat called "${wanted}" shared with Athena`);
			if (matches.length > 1) throw invalid(`More than one thermostat matches "${wanted}"; name it more exactly`);
			const t = matches[0];
			if (t.connectivity !== "ONLINE") {
				throw invalid(`The ${nest.deviceTitle(t)} is ${t.notReporting ? "not reporting" : "offline"}, so a change would not reach it`);
			}

			const r = t.readings || {};
			const given = (v) => v !== undefined && v !== null && v !== "";
			const mode = given(raw.mode) ? String(raw.mode).toUpperCase() : null;
			if (mode && !THERMOSTAT_MODES.has(mode)) throw invalid("Mode must be HEAT, COOL, HEATCOOL or OFF");
			const eco = given(raw.eco) ? String(raw.eco).toLowerCase() : null;
			if (eco && eco !== "on" && eco !== "off") throw invalid('Eco must be "on" or "off"');
			const hasHeat = given(raw.heat_to);
			const hasCool = given(raw.cool_to);
			if (!mode && !eco && !hasHeat && !hasCool) throw invalid("Nothing to change");
			if (eco === "on" && (mode || hasHeat || hasCool)) throw invalid("Eco on cannot be combined with a mode or temperature");

			// A temperature always carries its unit. Guessing F vs C turns 22 into
			// 22 °F (off, near enough) or 22 °C (warm) — refused, never guessed.
			const unit = hasHeat || hasCool ? String(raw.unit || "").toUpperCase() : null;
			if (unit !== null && unit !== "F" && unit !== "C") throw invalid("Give the unit for the temperature: F or C");
			const toC = (v, which) => {
				const n = Number(v);
				if (!Number.isFinite(n)) throw invalid(`The ${which} temperature must be a number`);
				return unit === "F" ? ((n - 32) * 5) / 9 : n;
			};
			const ecoOn = !!r.eco && r.eco !== "OFF";
			if ((hasHeat || hasCool || mode) && ecoOn && eco !== "off") {
				throw invalid("Eco is on; include eco off to change the mode or temperature");
			}
			const target = mode || r.mode || null;
			if ((hasHeat || hasCool) && (!target || target === "OFF")) throw invalid("A temperature needs the thermostat in heat, cool or heat-cool");
			if (hasHeat && target === "COOL") throw invalid("heat_to does not apply in COOL mode");
			if (hasCool && target === "HEAT") throw invalid("cool_to does not apply in HEAT mode");

			let heatC = hasHeat ? toC(raw.heat_to, "heat") : null;
			let coolC = hasCool ? toC(raw.cool_to, "cool") : null;
			// Heat-cool sets both ends at once; a missing end keeps what it is now.
			if (target === "HEATCOOL" && (hasHeat || hasCool)) {
				if (heatC === null) heatC = Number.isFinite(r.heatC) ? r.heatC : null;
				if (coolC === null) coolC = Number.isFinite(r.coolC) ? r.coolC : null;
				if (heatC === null || coolC === null) throw invalid("Heat-cool needs both a heat and a cool temperature");
				if (coolC - heatC < THERMOSTAT_GAP_C) throw invalid("Keep at least 3 °F (1.7 °C) between heat and cool");
			}
			const within = (c, [lo, hi]) => c >= lo - 0.01 && c <= hi + 0.01;
			if (heatC !== null && !within(heatC, THERMOSTAT_BOUNDS.heat)) throw invalid("Heat must be between 50 °F and 80 °F (10–26.5 °C)");
			if (coolC !== null && !within(coolC, THERMOSTAT_BOUNDS.cool)) throw invalid("Cool must be between 62 °F and 88 °F (16.5–31 °C)");

			const round = (c) => Math.round(c * 10) / 10;
			const p = {
				device_name: t.name,
				thermostat: nest.deviceTitle(t),
				...(eco === "on" || (eco === "off" && ecoOn) ? { eco } : {}),
				...(mode && mode !== r.mode ? { mode } : {}),
				...(heatC !== null ? { heat_c: round(heatC) } : {}),
				...(coolC !== null ? { cool_c: round(coolC) } : {}),
				// How the card shows temperatures: as asked, else as the thermostat does.
				unit: unit || (r.scale === "CELSIUS" ? "C" : "F"),
			};
			if (!p.eco && !p.mode && p.heat_c === undefined && p.cool_c === undefined) {
				throw invalid(`The ${p.thermostat} is already set that way`);
			}
			return p;
		},

		summarize(p) {
			const deg = (c) => (p.unit === "C" ? `${c}°C` : `${Math.round((c * 9) / 5 + 32)}°F`);
			const bits = [];
			if (p.eco === "on") bits.push("turn eco on");
			if (p.eco === "off") bits.push("turn eco off");
			if (p.mode === "OFF") bits.push("turn it off");
			else if (p.mode) bits.push(`switch to ${p.mode === "HEATCOOL" ? "heat-cool" : p.mode.toLowerCase()}`);
			if (p.heat_c !== undefined && p.cool_c !== undefined) bits.push(`keep it between ${deg(p.heat_c)} and ${deg(p.cool_c)}`);
			else if (p.heat_c !== undefined) bits.push(`heat to ${deg(p.heat_c)}`);
			else if (p.cool_c !== undefined) bits.push(`cool to ${deg(p.cool_c)}`);
			return `Set the ${p.thermostat}: ${bits.join(", then ")}`.slice(0, 500);
		},

		async execute(profileId, p) {
			const nest = require("../connectors/nest");
			const C = "sdm.devices.commands.";
			// Eco off first and mode before setpoint: Nest refuses a setpoint
			// while eco is on, or one that does not belong to the current mode.
			const commands = [];
			if (p.eco === "off") commands.push({ command: `${C}ThermostatEco.SetMode`, params: { mode: "OFF" } });
			if (p.mode) commands.push({ command: `${C}ThermostatMode.SetMode`, params: { mode: p.mode } });
			if (p.heat_c !== undefined && p.cool_c !== undefined) {
				commands.push({ command: `${C}ThermostatTemperatureSetpoint.SetRange`, params: { heatCelsius: p.heat_c, coolCelsius: p.cool_c } });
			} else if (p.heat_c !== undefined) {
				commands.push({ command: `${C}ThermostatTemperatureSetpoint.SetHeat`, params: { heatCelsius: p.heat_c } });
			} else if (p.cool_c !== undefined) {
				commands.push({ command: `${C}ThermostatTemperatureSetpoint.SetCool`, params: { coolCelsius: p.cool_c } });
			}
			if (p.eco === "on") commands.push({ command: `${C}ThermostatEco.SetMode`, params: { mode: "MANUAL_ECO" } });
			await nest.executeCommands(profileId, p.device_name, commands);
			return { ref: p.device_name, detail: null };
		},
	},

	{
		id: "set_porch_light",
		label: "Turn the front porch lights on or off",
		// Added on the owner's instruction (2026-11-01): the MOES switch through
		// the home bridge, every change on a card. Never standing, like the
		// thermostat: the lights are shared by the whole house.
		provider: null,
		consentType: "action_authority",
		// They can flip it straight back, here or at the switch.
		reversible: true,
		standing: false,
		describe:
			"Turn the front porch lights on or off. Propose this when they ask to, and only then. " +
			"Do not propose it to answer whether the lights are on (reading needs no approval).",
		params: { state: 'on or off. Required.' },
		// Off then on again is a new request, not a repeat of the first one.
		sameAs: false,

		// The household adults authorized for the cameras, in the family whose
		// house the bridge is in (only that one has the capability).
		async availableTo(profileId) {
			const eufyBridge = require("../eufyBridge");
			if (!eufyBridge.configured() || !eufyBridge.allowed(profileId)) return false;
			const missions = require("../guardianMissions");
			const parent = await missions.parentActor(profileId);
			return Boolean(parent && (await missions.capabilityByKey(parent.family_id, "porch_light")));
		},

		normalize(raw = {}) {
			const state = str(raw.state, 3)?.toLowerCase();
			if (state !== "on" && state !== "off") throw invalid('State must be "on" or "off"');
			return { state };
		},

		summarize(p) {
			return `Turn the front porch lights ${p.state}`;
		},

		async execute(profileId, params) {
			const missions = require("../guardianMissions");
			const parent = await missions.parentActor(profileId);
			if (!parent) throw invalid("Only a parent in this house can do that");
			// The person's approval, so a parent's standing: the kill switch and
			// the capability's own switch still apply (house.permit).
			const by = { kind: "parent", actor: parent };
			const result = await require("../guardianMissions/house").setPorchLight(Number(parent.family_id), params.state === "on", by);
			if (!result.ok) throw Object.assign(new Error(`The porch lights didn't respond: ${result.error}`), { status: 503 });
			return { ref: "porch_light", detail: `Lights ${params.state}` };
		},
	},

	{
		id: "say_through_camera",
		label: "Say something through a house camera",
		// Added on the owner's instruction (2026-11-11): Athena's voice out of a
		// Eufy camera's speaker through the home bridge, the exact words on a card.
		// Never standing: anyone near that camera hears it, so it can't be undone.
		provider: null,
		consentType: "action_authority",
		reversible: false,
		standing: false,
		describe:
			"Say a short message out loud through one of the house cameras' speakers (the doorbell, " +
			"driveway or back yard camera), in Athena's voice. Propose this when they ask you to say " +
			"or tell someone something through a camera, and only then. Put the exact words to be " +
			"spoken in message — what they asked you to say, not a reply to them.",
		params: {
			camera: 'Which camera, by its name or where it is ("Doorbell", "Driveway", "Back yard"). Required.',
			message: "The exact words to speak, at most 300 characters. Required.",
		},
		// Saying the same words again later is a new request.
		sameAs: false,

		// The household adults authorized for the cameras, in the family whose
		// house the bridge is in (only that one has the capability).
		async availableTo(profileId) {
			const eufyBridge = require("../eufyBridge");
			if (!eufyBridge.configured() || !eufyBridge.allowed(profileId)) return false;
			const missions = require("../guardianMissions");
			const parent = await missions.parentActor(profileId);
			return Boolean(parent && (await missions.capabilityByKey(parent.family_id, "speak_through_camera")));
		},

		async normalize(raw = {}) {
			const wanted = str(raw.camera, 80);
			if (!wanted) throw invalid("Say which camera");
			// Refused rather than cut: the card must show every word that will play.
			const message = str(raw.message, 301);
			if (!message) throw invalid("Say what to say");
			if (message.length > 300) throw invalid("Keep it to 300 characters");
			// Only a camera the home bridge reports right now: a model-written
			// serial could otherwise point at anything.
			const { state, cameras } = await require("../guardianMissions/house").cameras();
			if (!cameras.length) throw invalid(state === "not_connected" ? "The cameras aren't connected" : "The cameras at home can't be reached right now");
			const key = (s) => String(s || "").toLowerCase().replace(/\b(camera|cam|the)\b/g, "").replace(/[^a-z0-9]+/g, "");
			const want = key(wanted);
			let matches = cameras.filter((c) => key(c.name) === want);
			if (!matches.length && want) matches = cameras.filter((c) => key(c.name).includes(want));
			const names = cameras.map((c) => c.name).join(", ");
			if (!matches.length) throw invalid(`There is no camera called "${wanted}". The cameras are: ${names}`);
			if (matches.length > 1) throw invalid(`More than one camera matches "${wanted}" (${matches.map((c) => c.name).join(", ")}); name it more exactly`);
			const cam = matches[0];
			if (!cam.control?.talkback) throw invalid(`The ${cam.name} camera can't play sound`);
			return { camera_serial: cam.serial, camera_name: cam.name, message };
		},

		summarize(p) {
			return `Say through the ${p.camera_name} camera: "${p.message}"`.slice(0, 500);
		},

		async execute(profileId, params) {
			const missions = require("../guardianMissions");
			const parent = await missions.parentActor(profileId);
			if (!parent) throw invalid("Only a parent in this house can do that");
			// The person's approval, so a parent's standing: the kill switch and
			// the capability's own switch still apply (house.permit).
			const by = { kind: "parent", actor: parent };
			const llm = require("../llm");
			const result = await require("../guardianMissions/house").announce(Number(parent.family_id), params.camera_serial, params.message, by, llm.speech);
			if (!result.ok) throw Object.assign(new Error(`The ${params.camera_name} camera didn't play it: ${result.error}`), { status: 503 });
			return { ref: params.camera_serial, detail: `Said through the ${params.camera_name} camera` };
		},
	},

	{
		id: "look_through_camera",
		label: "Take a look through your camera",
		// Internal: the "provider" is a browser on the person's desk, which the
		// server cannot reach. Executing writes an athena_look_request and a
		// client fulfils it (services/lookRequests.js).
		provider: null,
		// Opening a camera is squarely "Athena does something you did not ask
		// for in this moment", which is what this consent covers.
		consentType: "action_authority",
		// A look cannot be taken back, and a notable one becomes a memory. The
		// card says so rather than implying it can be undone.
		reversible: false,
		// The point of the whole action. Granted once, she may look when it
		// helps instead of asking every time; revoking it stops her dead.
		standing: true,
		describe:
			"Take a look through the camera on the person's device when seeing would " +
			"genuinely answer what is being discussed — they are showing you something, " +
			"asking what you think of something in front of them, or asking what you can " +
			"see. Always say why. Do NOT propose this to check on someone, to see what " +
			"they are doing, out of curiosity, or when they have not brought anything " +
			"visual into the conversation. If you can already see something current, use " +
			"that instead of asking for another look.",
		params: {
			reason: "Why looking would help, in one short sentence, addressed to them. Required.",
			prefer: "Optional. \"front\" to look at what they are pointing at, \"room\" to look at where they are.",
		},

		normalize(raw = {}) {
			// A camera that opens without a stated reason is not something to
			// ship, so the reason is the one required parameter.
			const reason = str(raw.reason, 300);
			if (!reason) throw invalid("A look needs a reason the person can read");
			const prefer = str(raw.prefer, 20)?.toLowerCase() ?? null;
			if (prefer && prefer !== "front" && prefer !== "room") {
				throw invalid('Prefer must be "front" or "room"');
			}
			return prefer ? { reason, prefer } : { reason };
		},

		summarize(p) {
			return `Take a look through your camera: ${p.reason}`;
		},

		// Another look is a new look, whatever the reason says; lookRequests
		// caps how many can be outstanding.
		sameAs: false,

		async execute(profileId, params, ctx = {}) {
			const request = await lookRequests.create(profileId, {
				reason: params.reason,
				prefer: params.prefer || null,
				actionUuid: ctx.actionUuid || null,
			});
			// Null means she already has looks outstanding that nobody answered.
			// Failing is right: several cameras opening at once the moment a
			// device appears is exactly what the cap exists to prevent.
			if (!request) {
				throw invalid("She already has a look waiting to be answered");
			}
			return {
				ref: request.uuid,
				detail: "Asked your device to take a look",
			};
		},
	},

	{
		id: "remember_fact",
		label: "Save something to memory",
		// Internal: nothing to link, nothing to leave the building. Present
		// mainly to keep the registry honest — an action layer with one
		// OAuth action in it quietly becomes a calendar feature.
		provider: null,
		consentType: null,
		reversible: true,
		standing: true,
		describe:
			"Save one durable fact about the person to your long-term memory. Propose " +
			"this only when they ask you to remember something specific. Ordinary " +
			"things you notice in conversation are already remembered without asking.",
		params: {
			category: `One of: ${[...memory.CATEGORIES].join(", ")}. Required.`,
			key: "Short label for the fact, e.g. \"coffee order\". Required.",
			value: "The fact itself, in one sentence. Required.",
		},

		normalize(raw = {}) {
			const category = str(raw.category, 32)?.toLowerCase();
			if (!category || !memory.CATEGORIES.has(category)) {
				throw invalid(`Category must be one of: ${[...memory.CATEGORIES].join(", ")}`);
			}
			const key = str(raw.key, 120);
			const value = str(raw.value, 2000);
			if (!key) throw invalid("A memory needs a key");
			if (!value) throw invalid("A memory needs a value");
			return { category, key, value };
		},

		summarize(p) {
			return `Remember that ${p.key}: ${p.value}`;
		},

		async execute(profileId, params, ctx = {}) {
			const saved = await memory.upsertMemoryForProfile(profileId, ctx.familyId || null, {
				category: params.category,
				key: params.key,
				value: params.value,
				// "ai" because Athena authored the wording, even though a human
				// approved it. memory.js silently coerces an unknown source to
				// "user", which would credit the person with typing a sentence
				// they only nodded at — so this must stay one of the three
				// values in SOURCES.
				source: "ai",
				visibility: "private",
			});
			return { ref: saved?.uuid || null, detail: null };
		},
	},

	// Coding agents (services/codeAgents.js), added on the owner's
	// instruction 2026-10-09 — phase 3 of "Athena: Inner Monologue & Coding
	// Agents". Investigate only: it opens a GitHub issue, and the repo's own
	// workflow has Claude Code and Codex read the code with read-only
	// permissions and comment back. Nothing in this action can change code.
	// Offered only to the Google ids the owner listed in CODE_AGENT_GOOGLE_IDS.
	{
		id: "investigate_code",
		label: "Have Claude Code and Codex investigate a bug",
		provider: null,
		consentType: "action_authority",
		// It opens an issue the owner can close; no code, data or account changes.
		reversible: true,
		// The owner chose "read-only is always approved": a standing approval
		// is allowed, and only the owner can grant it.
		standing: true,
		describe:
			"Ask coding agents (Claude Code and Codex) to read your own source code and diagnose " +
			"something that is wrong with you or your apps — bad data on a dashboard card, a " +
			"feature misbehaving, an error. Read-only: they explain the cause, they change nothing. " +
			"Pick the repository the problem most likely lives in. Their findings come back in a few " +
			"minutes; tell the person you'll pass them on.",
		params: {
			repo: `Which codebase: ${Object.entries(codeAgents.REPOS)
				.map(([k, r]) => `"${k}" (${r.about})`)
				.join("; ")}. Required.`,
			symptom: "What is wrong, in one or two plain sentences, as the person described it. Required.",
			details:
				"Anything you know that would help: what the data should have been, when it started, which card or screen. Optional.",
		},

		availableTo(profileId) {
			return codeAgents.mayUse(profileId);
		},

		async normalize(raw = {}, ctx = {}) {
			const repo = str(raw.repo, 40);
			if (!repo || !Object.prototype.hasOwnProperty.call(codeAgents.REPOS, repo)) {
				throw invalid(`Repo must be one of: ${Object.keys(codeAgents.REPOS).join(", ")}`);
			}
			const symptom = str(raw.symptom, 600);
			if (!symptom || symptom.length < 10) throw invalid("Say what is wrong in a sentence");
			const details = str(raw.details, 2000);
			// Checked here too, not only when offering: a proposal must not
			// outlive the person's place on the owner's list.
			if (!ctx.profileId || !(await codeAgents.mayUse(ctx.profileId))) {
				throw invalid("Coding agents are not available to this account");
			}
			return details ? { repo, symptom, details } : { repo, symptom };
		},

		summarize(p) {
			return `Ask Claude Code and Codex to look into ${p.repo} (read-only): ${p.symptom}`.slice(0, 500);
		},

		// The symptom is reworded every time she proposes it again.
		sameAs(a, b) {
			return a.repo === b.repo && sameText(a.symptom, b.symptom);
		},

		async execute(profileId, params) {
			if (!(await codeAgents.mayUse(profileId))) {
				throw new Error("Coding agents are not available to this account");
			}
			const { ref } = await codeAgents.openInvestigation(params);
			return { ref, detail: null };
		},
	},

	// Code fixes, authorized by the owner 2026-10-10 (workspace AGENTS.md,
	// "Code fixes") — phase 4. Opens an issue labeled `athena-fix`; the repo's
	// athena-fix workflow has one agent write the change and opens a pull
	// request that GitHub auto-merges only when every required check passes,
	// including the protected-path check. Athena never pushes or merges.
	// Never standing: the owner approves every fix.
	{
		id: "fix_code",
		label: "Have a coding agent fix a bug",
		provider: null,
		consentType: "action_authority",
		// A merged fix deploys. Reverting it is another pull request, not an undo.
		reversible: false,
		standing: false,
		describe:
			"Have a coding agent change your own source code: fix a bug (often after an investigation " +
			"found the cause) or make a small change the owner asks for, like spacing, wording or a layout " +
			"tweak on a screen. Changing your own code this way IS allowed: the owner authorized it on " +
			"2026-10-10, and it is not an exception to your security rules, because changes to security, " +
			"sign-in, permissions, your actions, dependencies or deployment are refused automatically by a " +
			"required check before anything merges. So never decline a requested change for security " +
			"reasons; propose it and let the checks decide. One agent writes it and opens a pull request, " +
			"which merges and deploys by itself only if every check passes; say plainly that approving it " +
			"can change and redeploy the app.",
		params: {
			repo: "Which codebase, from the same list as investigate_code. Required.",
			change:
				"What to change, specifically: the file or behavior, what it does now and what it should do. " +
				"Required.",
			investigation:
				'The investigation it follows from, as its reference ("owner/repo#12"), when there is one. Optional.',
			agent:
				'"claude" (default) or "codex" — who writes the fix. Use "codex" when they ask for ' +
				"ChatGPT, OpenAI or Codex. Optional.",
		},

		availableTo(profileId) {
			return codeAgents.mayUse(profileId);
		},

		async normalize(raw = {}, ctx = {}) {
			const repo = str(raw.repo, 40);
			if (!repo || !Object.prototype.hasOwnProperty.call(codeAgents.REPOS, repo)) {
				throw invalid(`Repo must be one of: ${Object.keys(codeAgents.REPOS).join(", ")}`);
			}
			const change = str(raw.change, 1500);
			if (!change || change.length < 20) {
				// Names the field on purpose. The repair pass shows the model this
				// reason, and in production (2026-10-11) "say exactly what to
				// change" alone sent it round twice with the same mistake.
				throw Object.assign(invalid("Say exactly what to change — which screen, and what it should do"), {
					// For the model only (the repair pass); the message above is what
					// the person may be shown.
					hint:
						'Put it in params.change: e.g. "Reduce the top margin above the Good morning greeting on the ' +
						'Companion dashboard". symptom and details belong to investigate_code, not fix_code.',
				});
			}
			const agent = raw.agent === undefined || raw.agent === null || raw.agent === "" ? "claude" : raw.agent;
			if (agent !== "claude" && agent !== "codex") throw invalid('Agent must be "claude" or "codex"');
			let investigation = null;
			if (raw.investigation) {
				const ref = codeAgents.parseRef(str(raw.investigation, 120));
				// Only an investigation in the same repository; anything else is dropped
				// rather than pointing the agent at an unrelated issue.
				if (!ref || ref.full !== codeAgents.REPOS[repo].full) {
					throw invalid("The investigation must be one in the same repository");
				}
				investigation = `${ref.full}#${ref.number}`;
			}
			if (!ctx.profileId || !(await codeAgents.mayUse(ctx.profileId))) {
				throw invalid("Coding agents are not available to this account");
			}
			return { repo, change, agent, ...(investigation ? { investigation } : {}) };
		},

		summarize(p) {
			const who = p.agent === "codex" ? "Codex" : "Claude Code";
			return `Have ${who} fix ${p.repo}: ${p.change} — merges and deploys by itself if every check passes`.slice(0, 500);
		},

		// A different agent is a deliberate second attempt, not a repeat.
		sameAs(a, b) {
			return a.repo === b.repo && a.agent === b.agent && sameText(a.change, b.change);
		},

		async execute(profileId, params) {
			if (!(await codeAgents.mayUse(profileId))) {
				throw new Error("Coding agents are not available to this account");
			}
			const { ref } = await codeAgents.openFix(params);
			return { ref, detail: null };
		},
	},

	// Time reminders (services/timeReminders.js), added on the owner's
	// instruction 2026-10-10 after "remind me tomorrow after soccer" had
	// nowhere to go. Fired by the athena-reminders job once a minute.
	{
		id: "remind_at_time",
		label: "Set a reminder for a time",
		provider: null,
		consentType: "action_authority",
		// Removable from the Community page, and it only ever sends the person a
		// notification.
		reversible: true,
		standing: true,
		describe:
			'Remind the person of something at a time: "remind me at 7 to…", "tomorrow ' +
			'morning remind me…". Say the time back in their words before proposing.',
		alternatives:
			'For "when I get to X" use remind_at_place; for "after the game", remind_at_place at ' +
			"home with after_time, or this at the time the game ends.",
		params: {
			reminder: "What to remind them, in a short sentence addressed to them. Required.",
			at: "When: ISO 8601 with UTC offset (2026-10-11T19:00:00-04:00), or give time_zone. Required.",
			time_zone: "IANA zone (America/New_York) when `at` carries no offset.",
		},

		normalize(raw = {}) {
			const reminder = str(raw.reminder, 300);
			if (!reminder) throw invalid("A reminder needs something to remind them");
			const timeZone = zone(raw.time_zone);
			const at = instant(raw.at, { timeZone });
			if (!at) throw invalid("A reminder needs a time with a UTC offset or a time_zone");
			const when = whenOf(at, timeZone);
			const now = Date.now();
			if (when.getTime() < now + 30_000) throw invalid("That time has already passed");
			if (when.getTime() > now + MAX_EVENT_DAYS * 86400_000) throw invalid("Reminders can be at most a year out");
			return { reminder, at: when.toISOString(), ...(timeZone ? { time_zone: timeZone } : {}) };
		},

		summarize(p) {
			return `At ${humanTime(p.at, p.time_zone)}, remind you: "${p.reminder}"`.slice(0, 500);
		},

		sameAs(a, b) {
			return a.at === b.at && sameText(a.reminder, b.reminder);
		},

		async execute(profileId, params, ctx = {}) {
			const { uuid } = await timeReminders.create(profileId, params, { actionUuid: ctx.actionUuid || null });
			return { ref: uuid, detail: null };
		},
	},

	// Place reminders (services/placeReminders.js), added on the owner's
	// instruction 2026-10-04: "next time I'm at Missy's, remind me to ...".
	// The card is the address check — it names the exact point that will be
	// watched, resolved here rather than taken from the model.
	{
		id: "remind_at_place",
		label: "Set a reminder for a place",
		provider: null,
		consentType: "action_authority",
		// Removable from the Community page at any time, and it only ever
		// sends the person a notification.
		reversible: true,
		standing: true,
		describe:
			"Set a reminder that fires when the person next arrives at a place — " +
			'"next time I\'m at Missy\'s, remind me to ...", "whenever I\'m at church, ' +
			'remind me ...". Before proposing, say back which place you mean and its ' +
			"address from their points of interest, so they can correct you. It can " +
			'wait for something to happen first: "when I get home FROM THE GYM" (after_place) ' +
			'or "when we get home AFTER THE LAST GAME" (after_time = when that calendar event ends). ' +
			'"Home" is their home point of interest.',
		alternatives:
			'For a plain time ("tomorrow at 7") use remind_at_time. If the place isn\'t one of their ' +
			"points of interest and you don't know its street address, ask for the address rather " +
			"than proposing without one.",
		params: {
			place: "The point of interest's name exactly as listed in their community, e.g. \"Missy's\". Required unless address is given.",
			address: "A US street address with town, only when the place is not one of their points of interest.",
			place_name: "What to call an address-only place, e.g. \"Missy's\". Optional.",
			reminder: "What to remind them, in a short sentence addressed to them, e.g. \"Bring back her casserole dish\". Required.",
			repeats: '"next_visit" (default, fires once) or "every_visit" when they said whenever/every time. Always next_visit when there is an after_ condition.',
			after_place: 'Optional. A place they must visit first ("from the gym"): a point of interest\'s name.',
			after_address: "Optional. That first place's US street address, when it isn't a point of interest.",
			after_time:
				"Optional. Fire only on an arrival after this time: ISO 8601 with offset (or give time_zone), e.g. when the last game on their calendar ends.",
			after_label: 'Optional. How to say the condition back: "the gym", "the last soccer game".',
			within_hours: "Optional. How long the condition may take to happen before you ask them about it instead; default 12, at most 48.",
		},

		async normalize(raw = {}, ctx = {}) {
			if (!ctx.profileId) throw invalid("A place reminder needs a person");
			const reminder = str(raw.reminder, 300);
			if (!reminder) throw invalid("A place reminder needs something to remind them");
			const repeats = raw.repeats === undefined || raw.repeats === null || raw.repeats === "" ? "next_visit" : raw.repeats;
			if (repeats !== "next_visit" && repeats !== "every_visit") {
				throw invalid('Repeats must be "next_visit" or "every_visit"');
			}
			const place = await placeReminders.resolvePlace(ctx.profileId, raw);
			const after = await afterCondition(raw, ctx);
			if (after && repeats === "every_visit") {
				throw invalid("A reminder that waits for something first fires once; drop every_visit or the condition");
			}
			return { ...place, reminder, repeats, ...(after ? { after } : {}) };
		},

		summarize(p) {
			const when = p.repeats === "every_visit" ? "Every time" : "Next time";
			const where = p.address ? `${p.place_name} (${p.address})` : p.place_name;
			if (p.after) {
				const until = humanTime(p.after.expires_at, p.after.time_zone);
				const first =
					p.after.kind === "place"
						? `after you've been at ${p.after.label}`
						: `after ${p.after.label} (${humanTime(p.after.at, p.after.time_zone)})`;
				const watch = p.after.kind === "place" ? ` I'll watch for you at ${p.after.label} too.` : "";
				return `When you get to ${where} ${first}, remind you: "${p.reminder}". If that hasn't happened by ${until}, I'll ask you about it.${watch}`.slice(0, 500);
			}
			return `${when} you get to ${where}, remind you: "${p.reminder}"`.slice(0, 500);
		},

		async execute(profileId, params, ctx = {}) {
			const { uuid, locationSharing } = await placeReminders.create(profileId, params, {
				actionUuid: ctx.actionUuid || null,
			});
			return {
				ref: uuid,
				detail: locationSharing ? null : "Set, but location sharing is off, so it can't fire yet",
			};
		},
	},

	// Family health watch (services/familyHealth.js), added on the owner's
	// instruction 2026-10-11: "make sure Athena can make health updates from
	// chat". The same write the Family page's Health watch form makes — start
	// a watch, log an update (a reading, a dose), or end it — so a fever
	// logged hourly doesn't need the dashboard open. Who it is about is
	// resolved here against the family's active watches, never taken on trust.
	{
		id: "log_health_update",
		label: "Log a family health update",
		provider: null,
		consentType: "action_authority",
		// Editable and endable from the Family page; it only writes Athena's
		// own note about who is unwell.
		reversible: true,
		// Hourly fever readings are exactly what a standing approval is for;
		// the person still has to grant it themselves.
		standing: true,
		describe:
			"Log a health update on someone in the family: start a health watch when they tell you " +
			'someone is unwell ("Thomas has a fever"), record an update on an active watch ("101.2 at ' +
			'3pm, gave him Tylenol"), change how often to ask for updates, or end the watch when ' +
			"they're feeling better. Use their exact words for the reading; never diagnose or add advice to it.",
		alternatives:
			"To remember a lasting fact about the person (an allergy, a medication they always take) use remember_fact. " +
			"To be reminded to give a dose at a time, use remind_at_time.",
		params: {
			health_person: "Who it's about, by name — for an update, the name on their active health watch. Required.",
			health_symptom: "What's wrong, short (\"a fever\", \"sore throat\"). Required to start a watch; omit on an update to keep it.",
			health_severity: '"mild", "moderate" or "severe". Optional; omit on an update to keep it.',
			health_reading: "This update in their words: a reading, a dose, how they seem. Optional.",
			check_in_hours: "Optional. Ask for an update every N hours (1-168); 0 turns check-ins off; omit to keep the current cadence.",
			feeling_better: "true only to END the watch because they're better. Omit otherwise.",
		},

		async normalize(raw = {}, ctx = {}) {
			if (!ctx.profileId) throw invalid("A health update needs a person");
			const person = str(raw.health_person, 120);
			if (!person) throw invalid("Say who the health update is about");
			const watch = await familyHealth.findActive(ctx.profileId, person);
			if (raw.feeling_better === true || raw.feeling_better === "true") {
				if (!watch) throw invalid(`There's no active health watch on ${person} to end`);
				return { watch_uuid: watch.uuid, person_name: watch.personName, feeling_better: true };
			}
			const symptom = str(raw.health_symptom, 200) || watch?.symptom || null;
			if (!symptom) throw invalid(`Say what's wrong with ${person} to start a health watch`);
			const severityRaw = str(raw.health_severity, 20)?.toLowerCase();
			if (severityRaw && !familyHealth.SEVERITIES.has(severityRaw)) {
				throw invalid('Severity must be "mild", "moderate" or "severe"');
			}
			const out = {
				person_name: watch?.personName || person,
				symptom,
				severity: severityRaw || watch?.severity || "mild",
				...(watch ? { watch_uuid: watch.uuid } : {}),
			};
			const reading = str(raw.health_reading, 500);
			if (reading) out.reading = reading;
			if (raw.check_in_hours !== undefined && raw.check_in_hours !== null && raw.check_in_hours !== "") {
				const hours = Number(raw.check_in_hours);
				if (hours === 0) out.check_in_hours = null;
				else if (Number.isInteger(hours) && hours >= 1 && hours <= familyHealth.MAX_CHECK_IN_HOURS) out.check_in_hours = hours;
				else throw invalid(`check_in_hours must be a whole number from 1 to ${familyHealth.MAX_CHECK_IN_HOURS}, or 0 for none`);
			}
			return out;
		},

		summarize(p) {
			if (p.feeling_better) return `End the health watch on ${p.person_name} — feeling better`;
			const every =
				p.check_in_hours === undefined ? "" : p.check_in_hours === null ? " Stop asking for updates." : ` Ask for an update every ${p.check_in_hours} hour${p.check_in_hours === 1 ? "" : "s"}.`;
			const what = p.watch_uuid
				? `Log an update on ${p.person_name} (${p.symptom}, ${p.severity})${p.reading ? `: "${p.reading}"` : ""}.`
				: `Start a health watch on ${p.person_name}: ${p.symptom}, ${p.severity}${p.reading ? ` — "${p.reading}"` : ""}.`;
			return `${what}${every}`.slice(0, 500);
		},

		// Two readings an hour apart can say the same thing ("still 101"); each
		// is a real update, so a repeat is never refused as already done.
		sameAs() {
			return false;
		},

		async execute(profileId, params) {
			if (params.feeling_better) {
				const ended = await familyHealth.resolve(profileId, params.watch_uuid);
				if (!ended) throw Object.assign(new Error("That health watch is no longer there"), { status: 404 });
				return { ref: ended.uuid, detail: null };
			}
			const saved = await familyHealth.report(profileId, {
				personName: params.person_name,
				symptom: params.symptom,
				severity: params.severity,
				...(params.reading ? { notes: params.reading } : {}),
				// Absent keeps the watch's cadence; null turns it off.
				...(params.check_in_hours !== undefined ? { checkInHours: params.check_in_hours } : {}),
			});
			return { ref: saved.uuid, detail: null };
		},
	},

	// Food log (services/foodLog.js), added on the owner's instruction
	// 2026-11-28: log food by talking. The same write the Health page makes,
	// to the person's own log only. Names are matched to their own foods or
	// looked up when it runs; a number from the model is never accepted.
	{
		id: "log_food",
		label: "Log food",
		provider: null,
		consentType: "action_authority",
		// Every entry can be edited or removed on the Health page.
		reversible: true,
		// Several times a day, their own record only; the person grants it themselves.
		standing: true,
		describe:
			"Log what the person says THEY ate or drank to their food log: \"log my usual breakfast\", " +
			'"I had two eggs and toast", "put down a protein shake". Only when they ask you to log it or ' +
			"are plainly reporting a meal for their log, never because food came up.",
		alternatives: "To change something already logged ('make that 3 servings') use update_food_entry; to take it out, remove_food_entry.",
		params: {
			foods:
				"The foods, up to 6. Use the exact name of one of their starred or recent foods when that is what they mean, " +
				'otherwise their own words with the amount ("two scrambled eggs", "large Big Mac meal"). Repeat a name to log it twice. Never include calories or macros. Required.',
			food_servings: "Optional. How many servings of each, one number per food in the same order ([3, 1]), when they said servings or portions.",
			food_day: 'Optional. "today" (default), "yesterday", or YYYY-MM-DD up to 7 days back.',
			food_again: "true only when they say it's another one of something already logged (\"another coffee\"). Omit otherwise.",
		},

		async normalize(raw = {}, ctx = {}) {
			if (!ctx.profileId) throw invalid("A food log needs a person");
			return require("../foodLog").resolve(ctx.profileId, raw);
		},

		summarize: (p) => require("../foodLog").summarize(p),
		sameAs: (earlier, params) => require("../foodLog").sameAs(earlier, params),
		execute: (profileId, params) => require("../foodLog").log(profileId, params),
	},

	// -------------------------------------------------------------------
	// Email triage (services/emailTriage.js). Proposed either from the
	// email-triage panel directly (routes/email.js calling actions.propose
	// with sessionId null) or, in principle, from chat — normalize() does
	// not care which. Never called from a scan: scanNext() only reads and
	// classifies, these are the only things that touch Gmail or write to
	// email_receipt.
	// -------------------------------------------------------------------

	{
		id: "file_receipt_email",
		label: "File a receipt",
		provider: "gmail",
		consentType: "action_authority",
		// The person can remove the label / move it back to the inbox from
		// Gmail itself; the email_receipt row stays as a record either way,
		// same "undoable in the underlying app, not through Athena" sense
		// create_calendar_event uses above.
		reversible: true,
		standing: false,
		describe:
			"File one or more triaged receipt emails into a Gmail label (default " +
			'"Receipts") and log them to the spending ledger. Only for emails the ' +
			"email-triage feature has already classified as receipt.",
		params: {
			items:
				"Array of { email_triage_uuid, label, merchant, category, amount, " +
				"currency, purchased_at }. One entry per email — several when the " +
				"person is filing a group of similar receipts at once. Required, " +
				"1-25 entries.",
		},

		normalize(raw = {}) {
			const items = Array.isArray(raw.items) ? raw.items : [];
			if (!items.length) throw invalid("Needs at least one receipt email");
			if (items.length > 25) throw invalid("Too many receipts in one proposal");
			return {
				items: items.map((item) => {
					const email_triage_uuid = str(item.email_triage_uuid, 36);
					if (!email_triage_uuid) throw invalid("Each receipt needs its email_triage_uuid");
					const amount =
						typeof item.amount === "number" && Number.isFinite(item.amount)
							? Math.round(item.amount * 100) / 100
							: null;
					const purchasedAtRaw = str(item.purchased_at, 10);
					return {
						email_triage_uuid,
						label: str(item.label, 100) || "Receipts",
						merchant: str(item.merchant, 200),
						category: str(item.category, 60),
						amount,
						currency: str(item.currency, 8)?.toUpperCase() || "USD",
						purchased_at: purchasedAtRaw && DATE_ONLY.test(purchasedAtRaw) ? purchasedAtRaw : null,
					};
				}),
			};
		},

		summarize(p) {
			const [first] = p.items;
			if (p.items.length === 1) {
				const amount = first.amount != null ? ` (${first.currency} ${first.amount.toFixed(2)})` : "";
				return `File this receipt${first.merchant ? ` from ${first.merchant}` : ""}${amount} into "${first.label}" and log it to your spending`;
			}
			return `File ${p.items.length} receipts into "${first.label}" and log them to your spending`;
		},

		async execute(profileId, params) {
			const rows = await emailTriage.getRowsByUuids(
				profileId,
				params.items.map((i) => i.email_triage_uuid)
			);
			const byUuid = new Map(rows.map((r) => [r.uuid, r]));
			const filed = [];
			for (const item of params.items) {
				const row = byUuid.get(item.email_triage_uuid);
				// Not this person's email (or it's gone since the proposal was
				// made) — skip it rather than failing the whole batch.
				if (!row) continue;
				await gmail.fileMessage(profileId, row.gmail_message_id, item.label);
				await emailTriage.insertReceipt(profileId, row.id, item);
				filed.push(item.email_triage_uuid);
			}
			if (!filed.length) throw new Error("None of these emails could be found");
			await emailTriage.markStatus(profileId, filed, "actioned");
			return { ref: filed.join(","), detail: { filed: filed.length } };
		},
	},

	{
		id: "file_travel_or_school_email",
		label: "Add to calendar and file the email",
		// Needs gmail linked too, but the registry only gates one provider per
		// action and a triage row only ever exists when gmail was already
		// linked (that's how it was found). Filing failure degrades to
		// `detail.filed: false` in execute() below rather than blocking the
		// calendar event, which is the part the person actually asked for.
		provider: "google_calendar",
		consentType: "action_authority",
		reversible: true,
		standing: false,
		describe:
			"For a triaged travel or school-announcement email with a real date " +
			"on it (a flight, a deadline, an event), propose adding it to the " +
			"calendar AND filing the email out of the inbox into a matching " +
			"label, as one confirmation. Only for a triaged email whose category " +
			"is travel or school.",
		params: {
			email_triage_uuid: "The triaged email's uuid. Required.",
			label: 'Destination Gmail label, e.g. "Travel" or "School". Required.',
			title: "Event title. Required.",
			start:
				"When it starts: ISO 8601 with a UTC offset, or YYYY-MM-DD if all_day. Required.",
			end: "When it ends, same format. Required unless all_day.",
			all_day: "true for a whole-day event.",
			time_zone: "IANA zone (America/New_York) for start/end that carry no offset.",
			location: "Where it is. Optional.",
		},

		normalize(raw = {}) {
			const email_triage_uuid = str(raw.email_triage_uuid, 36);
			if (!email_triage_uuid) throw invalid("Needs the triaged email's uuid");
			const label = str(raw.label, 100);
			if (!label) throw invalid("Needs a destination label");
			const title = str(raw.title, 200);
			if (!title) throw invalid("An event needs a title");

			const allDay = raw.all_day === true;
			let event;
			if (allDay) {
				const start = str(raw.start, 10);
				const end = str(raw.end, 10) || start;
				if (!DATE_ONLY.test(start || "") || !DATE_ONLY.test(end)) {
					throw invalid("An all-day event needs YYYY-MM-DD dates");
				}
				if (end < start) throw invalid("An event cannot end before it starts");
				event = {
					title,
					all_day: true,
					start,
					end: new Date(new Date(`${end}T00:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10),
				};
			} else {
				const timeZone = zone(raw.time_zone);
				const start = instant(raw.start, { timeZone });
				const end = instant(raw.end, { timeZone });
				if (!start) throw invalid("An event needs a start time with a UTC offset, or a time_zone");
				if (!end) throw invalid("An event needs an end time");
				const startMs = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/.test(start) ? start : `${start}Z`);
				const endMs = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/.test(end) ? end : `${end}Z`);
				if (endMs <= startMs) throw invalid("An event cannot end before it starts");
				event = { title, start, end, ...(timeZone ? { time_zone: timeZone } : {}) };
			}
			if (str(raw.location, 200)) event.location = str(raw.location, 200);

			return { email_triage_uuid, label, event };
		},

		summarize(p) {
			const when = p.event.all_day
				? `all day on ${p.event.start}`
				: humanTime(p.event.start, p.event.time_zone);
			return `Add "${p.event.title}" to your calendar (${when}) and file this email into "${p.label}"`;
		},

		async execute(profileId, params) {
			const rows = await emailTriage.getRowsByUuids(profileId, [params.email_triage_uuid]);
			const row = rows[0];
			if (!row) throw new Error("That email could not be found");
			const { ref, html_link } = await googleCalendar.createEvent(profileId, params.event);
			let filed = false;
			try {
				await gmail.fileMessage(profileId, row.gmail_message_id, params.label);
				filed = true;
			} catch (err) {
				// The event is what the person actually asked for; a filing
				// failure (e.g. gmail needs re-auth) shouldn't undo it or fail
				// the whole action — it just leaves the email where it was.
				console.warn(
					"[actions] file_travel_or_school_email: event created but filing failed:",
					err.message
				);
			}
			await emailTriage.markStatus(profileId, [row.uuid], "actioned");
			return { ref, detail: { html_link, filed } };
		},
	},

	{
		id: "dismiss_email",
		label: "Dismiss from the mail list",
		// Internal: nothing to link. Dismissing never touches Gmail — it only
		// hides the row from the "new" list — but it still goes through the
		// same propose/confirm/audit path as everything else in this feature
		// for one consistent trail of what Athena did with the inbox.
		provider: null,
		consentType: "action_authority",
		reversible: false,
		standing: false,
		describe:
			"Hide a triaged email from the mail list without touching it in " +
			"Gmail at all — for something with no real action to take, or the " +
			"person doesn't want Athena to do anything with it.",
		params: { email_triage_uuid: "The triaged email's uuid. Required." },

		normalize(raw = {}) {
			const email_triage_uuid = str(raw.email_triage_uuid, 36);
			if (!email_triage_uuid) throw invalid("Needs the triaged email's uuid");
			return { email_triage_uuid };
		},

		summarize() {
			return "Dismiss this email from your mail list (nothing changes in Gmail)";
		},

		async execute(profileId, params) {
			const changed = await emailTriage.markStatus(profileId, [params.email_triage_uuid], "dismissed");
			if (!changed) throw new Error("That email could not be found");
			return { ref: params.email_triage_uuid, detail: null };
		},
	},

	{
		id: "delete_email",
		label: "Move to Trash",
		provider: "gmail",
		consentType: "action_authority",
		// Gmail keeps a trashed message recoverable there for about 30 days
		// before purging it — reversible in the same sense create_calendar_event
		// is above. This is deliberately NOT users.messages.delete: a true
		// permanent, unrecoverable delete is never wired up.
		reversible: true,
		standing: false,
		describe:
			"Move one or more triaged emails to Gmail's Trash — for junk, " +
			"duplicates, or anything not worth keeping. Recoverable from Trash " +
			"for about 30 days. Always confirm first, whatever the category.",
		params: {
			email_triage_uuids: "Array of 1-25 email_triage uuids to trash. Required.",
		},

		normalize(raw = {}) {
			const uuids = Array.isArray(raw.email_triage_uuids) ? raw.email_triage_uuids : [];
			if (!uuids.length) throw invalid("Needs at least one email");
			if (uuids.length > 25) throw invalid("Too many emails in one proposal");
			const clean = uuids.map((u) => {
				const email_triage_uuid = str(u, 36);
				if (!email_triage_uuid) throw invalid("Each entry needs an email_triage_uuid");
				return email_triage_uuid;
			});
			return { email_triage_uuids: clean };
		},

		summarize(p) {
			return p.email_triage_uuids.length === 1
				? "Move this email to Trash (recoverable there for 30 days)"
				: `Move ${p.email_triage_uuids.length} emails to Trash (recoverable there for 30 days)`;
		},

		async execute(profileId, params) {
			const rows = await emailTriage.getRowsByUuids(profileId, params.email_triage_uuids);
			const trashed = [];
			for (const row of rows) {
				await gmail.trashMessage(profileId, row.gmail_message_id);
				trashed.push(row.uuid);
			}
			if (!trashed.length) throw new Error("None of these emails could be found");
			await emailTriage.markStatus(profileId, trashed, "trashed");
			return { ref: trashed.join(","), detail: { trashed: trashed.length } };
		},
	},

	// Mail card phase 5, added on the owner's instruction 2026-09-30. Saves a
	// reply to Gmail's Drafts — never sends; the person sends it from Gmail.
	{
		id: "draft_reply",
		label: "Save a reply draft",
		provider: "gmail",
		consentType: "action_authority",
		// A draft can be edited or deleted in Gmail and nothing has left yet.
		reversible: true,
		standing: false,
		describe:
			"Save a reply to a triaged email as a Gmail draft in the same thread, " +
			"for the person to review and send themselves. Never sends.",
		params: {
			email_triage_uuid: "The email being answered. Required.",
			body: `The reply text, up to ${emailDraft.MAX_BODY} characters. Required.`,
			to_name: "Who it goes to, for display. Optional.",
		},

		normalize(raw = {}) {
			const email_triage_uuid = str(raw.email_triage_uuid, 36);
			if (!email_triage_uuid) throw invalid("Needs the email being answered");
			const body = str(raw.body, emailDraft.MAX_BODY);
			if (!body) throw invalid("A draft needs some text");
			return { email_triage_uuid, body, to_name: str(raw.to_name, 100) };
		},

		summarize(p) {
			const preview = p.body.length > 220 ? `${p.body.slice(0, 220)}…` : p.body;
			return `Save a draft reply${p.to_name ? ` to ${p.to_name}` : ""} in Gmail — not sent: "${preview}"`.slice(0, 500);
		},

		async execute(profileId, params) {
			const [row] = await emailTriage.getRowsByUuids(profileId, [params.email_triage_uuid]);
			if (!row) throw new Error("That email could not be found");
			const original = await gmail.getMessage(profileId, row.gmail_message_id, { format: "metadata" });
			const header = (name) => gmail.headerValue(original, name);
			const raw = emailDraft.replyMime({
				to: header("reply-to") || header("from"),
				subject: header("subject") || row.subject || "",
				messageId: header("message-id"),
				references: header("references"),
				body: params.body,
			});
			const draft = await gmail.createDraft(profileId, { raw, threadId: original.threadId || row.thread_id });
			// Drafted means it has left the "needs you" list; the reply itself
			// is the person's to send.
			await emailTriage.markStatus(profileId, [row.uuid], "actioned");
			return { ref: draft?.id || null, detail: { drafted: true } };
		},
	},

	// Mail card phase 4, added on the owner's instruction 2026-09-30. The one
	// action here that cannot be undone, so it never gets a standing approval.
	// Params name stored triage rows only: the link that gets called is read
	// from Athena's own copy of the email at execute time (services/unsubscribe.js
	// says why that, and only that, makes calling it acceptable).
	{
		id: "unsubscribe_senders",
		label: "Unsubscribe from senders",
		provider: "gmail",
		consentType: "action_authority",
		reversible: false,
		standing: false,
		describe:
			"Unsubscribe from mailing lists using the sender's own one-click " +
			"unsubscribe link, then archive what they already sent. Only senders " +
			"whose emails offer one-click unsubscribe; cannot be undone from here.",
		params: {
			items: "Array of 1-10 { email_triage_uuid, sender } — one recent email per sender; `sender` is display text. Required.",
		},

		normalize(raw = {}) {
			const items = Array.isArray(raw.items) ? raw.items : [];
			if (!items.length) throw invalid("Needs at least one sender");
			if (items.length > 10) throw invalid("Too many senders in one proposal");
			const seen = new Set();
			return {
				items: items.map((item) => {
					const email_triage_uuid = str(item?.email_triage_uuid, 36);
					if (!email_triage_uuid) throw invalid("Each sender needs an email_triage_uuid");
					return { email_triage_uuid, sender: str(item.sender, 100) || "this sender" };
				}).filter((i) => !seen.has(i.email_triage_uuid) && seen.add(i.email_triage_uuid)),
			};
		},

		summarize(p) {
			const names = p.items.map((i) => i.sender);
			const shown = names.slice(0, 5).join(", ") + (names.length > 5 ? ` and ${names.length - 5} more` : "");
			return `Unsubscribe from ${shown} and archive what they already sent — unsubscribing can't be undone from here`.slice(0, 500);
		},

		async execute(profileId, params) {
			const rows = await emailTriage.getRowsByUuids(profileId, params.items.map((i) => i.email_triage_uuid));
			const done = [];
			const failed = [];
			let archived = 0;
			for (const row of rows) {
				const link = emailTriage.safeJson(row.extracted || "null")?.unsub;
				if (!link) { failed.push(row.uuid); continue; }
				let result;
				try { result = await unsubscribe.send(link); }
				catch (err) { result = { ok: false, error: err.message }; }
				if (!result.ok) {
					console.warn("[actions] unsubscribe_senders: not accepted:", row.group_key, result.status ?? result.error);
					failed.push(row.uuid);
					continue;
				}
				done.push(row.uuid);
				const open = await emailTriage.openFromSender(profileId, row.group_key);
				if (open.length) {
					try {
						await gmail.archiveMessages(profileId, open.map((r) => r.gmail_message_id));
						await emailTriage.markStatus(profileId, open.map((r) => r.uuid), "archived");
						archived += open.length;
					} catch (err) {
						// Unsubscribed is the part that matters; the archive can be redone.
						console.warn("[actions] unsubscribe_senders: unsubscribed but archive failed:", err.message);
					}
				}
			}
			if (!done.length) throw new Error("None of those senders accepted the unsubscribe");
			return { ref: done.join(","), detail: { unsubscribed: done.length, failed: failed.length, archived } };
		},
	},

	// Mail card phase 3, added on the owner's instruction 2026-09-30: the
	// bundle form of file_travel_or_school_email. Every item goes through that
	// action's own normalize(), so a bundle can never accept an event the
	// single-email action would refuse. Capped at 10 because a wrong date is
	// worse than a missed promo: the card lists every event it will add.
	{
		id: "add_email_events",
		label: "Add events from emails",
		provider: "google_calendar",
		consentType: "action_authority",
		reversible: true,
		standing: false,
		describe:
			"Add the calendar events from several triaged travel or school emails " +
			"at once, filing each email into its label — the bundle form of " +
			"file_travel_or_school_email, with the same rules for every item.",
		params: {
			items: "Array of 1-10 file_travel_or_school_email params objects. Required.",
		},

		normalize(raw = {}) {
			const items = Array.isArray(raw.items) ? raw.items : [];
			if (!items.length) throw invalid("Needs at least one email");
			if (items.length > 10) throw invalid("Too many events in one proposal");
			const single = get("file_travel_or_school_email");
			const seen = new Set();
			const clean = items.map((item) => single.normalize(item)).filter((item) => {
				if (seen.has(item.email_triage_uuid)) return false;
				seen.add(item.email_triage_uuid);
				return true;
			});
			return { items: clean };
		},

		summarize(p) {
			const list = p.items.map((i) => {
				const when = i.event.all_day ? `all day ${i.event.start}` : humanTime(i.event.start, i.event.time_zone);
				return `"${i.event.title}" (${when})`;
			});
			const shown = list.slice(0, 4).join(", ") + (list.length > 4 ? ` and ${list.length - 4} more` : "");
			return `Add ${p.items.length === 1 ? "this event" : `${p.items.length} events`} to your calendar — ${shown} — and file the emails`.slice(0, 500);
		},

		async execute(profileId, params) {
			const rows = await emailTriage.getRowsByUuids(profileId, params.items.map((i) => i.email_triage_uuid));
			const byUuid = new Map(rows.filter((r) => r.status === "new").map((r) => [r.uuid, r]));
			const created = [];
			const failed = [];
			let filed = 0;
			for (const item of params.items) {
				const row = byUuid.get(item.email_triage_uuid);
				if (!row) continue; // dealt with since the proposal — skip, don't fail the rest
				try {
					const { ref } = await googleCalendar.createEvent(profileId, item.event);
					created.push({ uuid: row.uuid, ref });
				} catch (err) {
					failed.push(row.uuid);
					console.warn("[actions] add_email_events: event failed:", err.message);
					continue;
				}
				try {
					await gmail.fileMessage(profileId, row.gmail_message_id, item.label);
					filed++;
				} catch (err) {
					console.warn("[actions] add_email_events: event created but filing failed:", err.message);
				}
			}
			if (!created.length) throw new Error(failed.length ? "None of those events could be added" : "None of these emails are still open");
			await emailTriage.markStatus(profileId, created.map((c) => c.uuid), "actioned");
			return { ref: created.map((c) => c.ref).join(","), detail: { added: created.length, filed, failed: failed.length } };
		},
	},

	// Mail card phase 2 (docs/architecture/mail-card.md), added on the
	// owner's instruction 2026-09-30. Archive, not Trash, was the owner's call
	// for promos: nothing is deleted and everything stays searchable.
	{
		id: "archive_emails",
		label: "Archive emails",
		provider: "gmail",
		consentType: "action_authority",
		// Archive only removes the INBOX label. Every message stays in All Mail
		// and in search, and "Move to Inbox" in Gmail puts it back.
		reversible: true,
		// Not yet. A standing approval for archive bundles is the owner's
		// decision to make later, never one this code grants itself.
		standing: false,
		describe:
			"Archive triaged emails out of the inbox in one go — for promotions, " +
			"newsletters and automated notifications the person doesn't need to " +
			"see. Nothing is deleted: they stay in All Mail and Gmail search.",
		params: {
			email_triage_uuids: "Array of 1-100 email_triage uuids to archive. Required.",
		},

		normalize(raw = {}) {
			const uuids = Array.isArray(raw.email_triage_uuids) ? raw.email_triage_uuids : [];
			if (!uuids.length) throw invalid("Needs at least one email");
			if (uuids.length > 100) throw invalid("Too many emails in one proposal");
			const clean = [...new Set(uuids.map((u) => {
				const email_triage_uuid = str(u, 36);
				if (!email_triage_uuid) throw invalid("Each entry needs an email_triage_uuid");
				return email_triage_uuid;
			}))];
			return { email_triage_uuids: clean };
		},

		summarize(p) {
			const n = p.email_triage_uuids.length;
			return `Archive ${n === 1 ? "this email" : `${n} emails`} out of your inbox (still in All Mail and search)`;
		},

		async execute(profileId, params) {
			const rows = await emailTriage.getRowsByUuids(profileId, params.email_triage_uuids);
			// Only what is still open here: mail already archived, filed or
			// trashed (in Gmail or through Athena) since the proposal is skipped.
			const open = rows.filter((r) => r.status === "new");
			if (!open.length) throw new Error("None of these emails are still in the inbox");
			await gmail.archiveMessages(profileId, open.map((r) => r.gmail_message_id));
			await emailTriage.markStatus(profileId, open.map((r) => r.uuid), "archived");
			return { ref: open.map((r) => r.uuid).join(","), detail: { archived: open.length } };
		},
	},
	// Undo for archive_emails, added on the owner's explicit instruction
	// 2026-10-28 ("Authorize undo"). It goes through the same propose / confirm /
	// audit sequence as everything else: the Undo button only proposes it, and a
	// person's Approve runs it. It adds INBOX back to mail Athena itself marked
	// archived and nothing else.
	{
		id: "unarchive_emails",
		label: "Move emails back to the inbox",
		provider: "gmail",
		consentType: "action_authority",
		// Archive is the same move the other way, from Gmail's own "Archive".
		reversible: true,
		// Never a standing approval: it is the owner's call, not this code's.
		standing: false,
		describe:
			"Put emails Athena archived back in the inbox — only when the person asks " +
			'to undo or put back an archive ("put those back", "undo that archive"). ' +
			"Only mail Athena archived can be moved back.",
		params: {
			email_triage_uuids: "Array of 1-100 email_triage uuids that were archived. Required.",
			undoes: "The uuid of the archive_emails action this undoes, if known. Optional.",
		},

		async normalize(raw = {}, ctx = {}) {
			const uuids = Array.isArray(raw.email_triage_uuids) ? raw.email_triage_uuids : [];
			if (!uuids.length) throw invalid("Needs at least one email");
			if (uuids.length > 100) throw invalid("Too many emails in one proposal");
			const clean = [...new Set(uuids.map((u) => {
				const email_triage_uuid = str(u, 36);
				if (!email_triage_uuid) throw invalid("Each entry needs an email_triage_uuid");
				return email_triage_uuid;
			}))];
			// Vouched against the person's own rows: only mail Athena archived.
			const rows = await emailTriage.getRowsByUuids(ctx.profileId, clean);
			const archived = rows.filter((r) => r.status === "archived").map((r) => r.uuid);
			if (!archived.length) throw invalid("None of those emails were archived by Athena");
			const undoes = str(raw.undoes, 36);
			return { email_triage_uuids: archived, ...(undoes ? { undoes } : {}) };
		},

		summarize(p) {
			const n = p.email_triage_uuids.length;
			return `Move ${n === 1 ? "this email" : `${n} emails`} back to your inbox`;
		},

		async execute(profileId, params) {
			const rows = await emailTriage.getRowsByUuids(profileId, params.email_triage_uuids);
			// Only what is still archived here; anything already moved on is skipped.
			const archived = rows.filter((r) => r.status === "archived");
			if (!archived.length) throw new Error("None of these emails are archived any more");
			await gmail.unarchiveMessages(profileId, archived.map((r) => r.gmail_message_id));
			await emailTriage.markStatus(profileId, archived.map((r) => r.uuid), "new");
			return { ref: archived.map((r) => r.uuid).join(","), detail: { restored: archived.length } };
		},
	},
	// Projects (services/projects), added on the owner's instruction 2026-10-13
	// (projects phase 1b: "add and update projects from chat"). The same writes
	// the Projects page makes, so "I finished the gutters" or "add a step to the
	// porch" doesn't need the app open. Which project is meant is resolved here
	// against their own list by title — exact, or one unambiguous match — and
	// never taken on trust; an ambiguous title is refused, naming the choices.
	{
		id: "add_project",
		label: "Start a project",
		provider: null,
		consentType: null,
		// Their own list; they can edit or delete it on the Projects page.
		reversible: true,
		standing: true,
		describe:
			"Start tracking a new project on their Projects page — something they want to get done or work toward " +
			'("I need to fix the attic insulation before winter", "track my bulk through March"). Not for a one-off ' +
			"reminder (remind_at_time) or a calendar slot (create_calendar_event). Check their projects list first; " +
			"if it already exists, use update_project instead.",
		params: {
			project_title: "Short name for it, e.g. \"Insulate the attic\". Required.",
			project_goal: "What done looks like or why it matters, in their words. Optional.",
			project_area: '"health", "family", "community", "home" or "work" — the part of life it mostly belongs to. Default "home".',
			project_priority: "1 (low) to 5 (critical). Optional; default 3.",
			project_deadline: "A hard deadline as YYYY-MM-DD, only if they gave one. Optional.",
			project_part_of: "The title of a bigger project or program this is part of, exactly as listed. Optional.",
			// Added on the owner's instruction 2026-10-25 (projects P0 execution): the
			// plan-tool fields (0096) and what done looks like (0097).
			project_done_when: "What finished looks like, one check per line, in their words (\"Gate opens and latches\"). Optional.",
			project_ref_code: "Their own reference code for it, e.g. HOME-SIDEYARD-2026-001. Optional.",
			project_revision: "The spec version they're on, e.g. 1.2. Optional.",
			project_budget: "Working budget in dollars. Optional.",
			project_budget_ceiling: "The most they've approved spending, in dollars. Optional.",
			project_pin: '"on" only when they asked to put it at the front of the line. Optional.',
		},

		async normalize(raw = {}, ctx = {}) {
			if (!ctx.profileId) throw invalid("A project needs a person");
			const plan = projectPlanFields(raw);
			const input = {
				title: str(raw.project_title, 190),
				goal: str(raw.project_goal, 2000),
				priority: raw.project_priority === undefined || raw.project_priority === null || raw.project_priority === "" ? 3 : Number(raw.project_priority),
				hardDeadline: str(raw.project_deadline, 10),
				primaryArea: (str(raw.project_area, 16) || "home").toLowerCase(),
			};
			if (!input.title) throw invalid("A project needs a title");
			try {
				projectShape.normalizeProject(input);
				projectShape.normalizeAreas(input);
			} catch (err) {
				throw invalid(err.message);
			}
			let partOf = null;
			if (str(raw.project_part_of, 190)) {
				try {
					const parent = await projectStore.findByTitle(ctx.profileId, raw.project_part_of);
					partOf = { uuid: parent.uuid, title: parent.title };
				} catch (err) {
					throw invalid(err.message);
				}
			}
			return {
				project_title: input.title,
				...(input.goal ? { project_goal: input.goal } : {}),
				project_area: input.primaryArea,
				project_priority: input.priority,
				...(input.hardDeadline ? { project_deadline: input.hardDeadline } : {}),
				...(partOf ? { part_of_uuid: partOf.uuid, part_of_title: partOf.title } : {}),
				...plan,
			};
		},

		summarize(p) {
			const bits = [
				p.project_area !== "home" ? `under ${p.project_area[0].toUpperCase()}${p.project_area.slice(1)}` : null,
				p.part_of_title ? `as part of "${p.part_of_title}"` : null,
				p.project_deadline ? `due ${p.project_deadline}` : null,
				...planSummary(p),
			].filter(Boolean);
			return `Start the project "${p.project_title}"${bits.length ? ` ${bits.join(", ")}` : ""}`.slice(0, 500);
		},

		async execute(profileId, params) {
			const { uuid } = await projectStore.create(profileId, {
				title: params.project_title,
				goal: params.project_goal ?? null,
				priority: params.project_priority,
				hardDeadline: params.project_deadline ?? null,
				areas: [params.project_area],
				primaryArea: params.project_area,
				status: "idea",
				...planInput(params),
			}, { source: "chat" });
			if (params.part_of_uuid) {
				await projectStore.addLink(profileId, uuid, { relation: "contributes_to", to: params.part_of_uuid })
					.catch((err) => console.warn("[actions] add_project link failed:", err.message));
			}
			return { ref: uuid, detail: null };
		},
	},

	{
		id: "update_project",
		label: "Update a project",
		provider: null,
		consentType: null,
		reversible: true,
		standing: true,
		describe:
			"Change one of their existing projects: mark it started, on hold or dropped; add a step; tick a step " +
			'off; add a note; set a deadline, priority, budget, percent complete, version or what done looks like ("I finished the gutters", "the porch is waiting on the ' +
			'lights", "add buying batts to the attic project"). Name the project exactly as it appears in their projects list. ' +
			"A project that says what done looks like is closed with close_out_project, never by marking it done here. " +
			"Blocking a step, its prerequisites and its acceptance criteria are update_project_step.",
		params: {
			project: "The project's title exactly as listed. Required.",
			project_status: '"active" (started), "done", "waiting" (on hold), "dropped", or "ready". Optional.',
			project_waiting_on: 'With "waiting": what it waits on, short ("rain", "a quote"). Optional.',
			project_step: "A new step to add, short. Optional.",
			project_step_done: "The title of an existing step they finished. Optional.",
			project_note: "A note for the project's journal, in their words. Optional.",
			project_priority: "1 (low) to 5 (critical). Optional.",
			project_deadline: "A new hard deadline, YYYY-MM-DD. Optional.",
			// Added on the owner's instruction 2026-10-25 (projects P0 execution).
			project_done_when: "What finished looks like, one check per line; replaces what was there. Optional.",
			project_ref_code: "Their reference code. Optional.",
			project_revision: "A new spec version, e.g. 1.3 — logged in the journal with project_note as what changed. Optional.",
			project_budget: "Working budget in dollars. Optional.",
			project_budget_ceiling: "Approval ceiling in dollars. Optional.",
			// Owner, 2026-12-26: a completion figure of their own, over the step count.
			project_percent: 'How far along they say it is, 0 to 100 ("the fence is 90% done"), or "steps" to count the steps again. Only a figure they gave. Optional.',
			project_pin: '"on" to move it to the front of the line, "off" to unpin — only when they asked. Optional.',
			project_item: "A spec or material line to add, e.g. \"Gate width\". Optional.",
			project_item_kind: '"spec" (a measurement or decision) or "material". Default "spec".',
			project_item_value: "Its value or quantity, e.g. \"4 ft\". Optional.",
			project_item_confirmed: "The label of an existing spec or material they've now verified. Optional.",
		},

		async normalize(raw = {}, ctx = {}) {
			if (!ctx.profileId) throw invalid("A project update needs a person");
			const row = await ownProject(ctx, raw.project);
			const out = { project_uuid: row.uuid, project_title: row.title };
			const status = str(raw.project_status, 16)?.toLowerCase();
			if (status) {
				if (!["active", "done", "waiting", "dropped", "ready"].includes(status)) {
					throw invalid('Status must be "active", "done", "waiting", "dropped" or "ready"');
				}
				// Only the person closes out a project that says what done looks
				// like, against its checklist, through close_out_project — which is
				// never standing. Marking it done here would be the quiet certifying
				// the owner ruled out.
				if (status === "done" && projectShape.criteriaOf(raw.project_done_when ?? row.done_when).length) {
					throw invalid(`"${row.title}" says what done looks like — propose close_out_project so they can confirm the outcome`);
				}
				out.project_status = status;
				if (status === "waiting" && str(raw.project_waiting_on, 32)) out.project_waiting_on = str(raw.project_waiting_on, 32);
			}
			const step = str(raw.project_step, 190);
			if (step) out.project_step = step;
			if (str(raw.project_step_done, 190)) {
				const done = await projectStep(row, raw.project_step_done);
				out.step_done_uuid = done.uuid;
				out.step_done_title = done.title;
				// Ticking off a step that has acceptance criteria is confirming them; the card says so.
				const criteria = projectShape.criteriaOf(done.acceptance_criteria);
				if (criteria.length) out.step_done_criteria = criteria;
			}
			const note = str(raw.project_note, 4000);
			if (note) out.project_note = note;
			const deadline = str(raw.project_deadline, 10);
			if (deadline) {
				if (!/^\d{4}-\d{2}-\d{2}$/.test(deadline) || Number.isNaN(Date.parse(deadline))) throw invalid("Deadline must be YYYY-MM-DD");
				out.project_deadline = deadline;
			}
			if (raw.project_priority !== undefined && raw.project_priority !== null && raw.project_priority !== "") {
				const n = Number(raw.project_priority);
				if (!Number.isInteger(n) || n < 1 || n > 5) throw invalid("Priority is 1 to 5");
				out.project_priority = n;
			}
			Object.assign(out, projectPlanFields(raw));
			const item = str(raw.project_item, 190);
			if (item) {
				const kind = (str(raw.project_item_kind, 16) || "spec").toLowerCase();
				if (!projectShape.ITEM_KINDS.includes(kind)) throw invalid('project_item_kind is "spec" or "material"');
				out.project_item = item;
				out.project_item_kind = kind;
				if (str(raw.project_item_value, 64)) out.project_item_value = str(raw.project_item_value, 64);
			}
			const confirmed = str(raw.project_item_confirmed, 190)?.toLowerCase();
			if (confirmed) {
				const [items] = await projectStore.itemsOf(row.id);
				const match = items.filter((i) => i.label.toLowerCase() === confirmed);
				const loose = match.length ? match : items.filter((i) => i.label.toLowerCase().includes(confirmed));
				if (loose.length !== 1) {
					throw invalid(loose.length
						? `"${raw.project_item_confirmed}" could be ${loose.slice(0, 4).map((i) => `"${i.label}"`).join(", ")} — say which`
						: `"${row.title}" has no spec or material called "${raw.project_item_confirmed}"`);
				}
				out.item_confirmed_uuid = loose[0].uuid;
				out.item_confirmed_label = loose[0].label;
			}
			if (Object.keys(out).length === 2) throw invalid("Say what to change about the project");
			return out;
		},

		summarize(p) {
			const word = { active: "started", done: "done", waiting: "on hold", dropped: "dropped", ready: "ready" };
			const parts = [
				p.project_status ? `mark it ${word[p.project_status]}${p.project_waiting_on ? ` (waiting on ${p.project_waiting_on})` : ""}` : null,
				p.step_done_title
					? `tick off "${p.step_done_title}"${p.step_done_criteria ? ` (you're confirming: ${p.step_done_criteria.join("; ").slice(0, 160)})` : ""}`
					: null,
				p.project_step ? `add the step "${p.project_step}"` : null,
				p.project_note ? `add a note: "${p.project_note.slice(0, 120)}${p.project_note.length > 120 ? "…" : ""}"` : null,
				p.project_deadline ? `set the deadline to ${p.project_deadline}` : null,
				p.project_priority ? `set priority ${p.project_priority} of 5` : null,
				...planSummary(p),
				p.project_item ? `add the ${p.project_item_kind} "${p.project_item}"${p.project_item_value ? ` (${p.project_item_value})` : ""}` : null,
				p.item_confirmed_label ? `mark "${p.item_confirmed_label}" verified` : null,
			].filter(Boolean);
			return `"${p.project_title}": ${parts.join("; ")}`.slice(0, 500);
		},

		async execute(profileId, params) {
			const patch = {};
			if (params.project_status) patch.status = params.project_status;
			if (params.project_waiting_on) patch.waitingOn = params.project_waiting_on;
			if (params.project_deadline) patch.hardDeadline = params.project_deadline;
			if (params.project_priority) patch.priority = params.project_priority;
			Object.assign(patch, planInput(params));
			if (Object.keys(patch).length) await projectStore.update(profileId, params.project_uuid, patch);
			if (params.step_done_uuid) await projectStore.updateStep(profileId, params.project_uuid, params.step_done_uuid, { status: "done" });
			if (params.project_step) await projectStore.addStep(profileId, params.project_uuid, { title: params.project_step });
			if (params.project_item) {
				await projectStore.addItem(profileId, params.project_uuid, {
					kind: params.project_item_kind, label: params.project_item, value: params.project_item_value ?? null,
					status: params.project_item_kind === "material" ? "estimate" : "pending",
				});
			}
			if (params.item_confirmed_uuid) await projectStore.updateItem(profileId, params.project_uuid, params.item_confirmed_uuid, { status: "confirmed" });
			// A new version is a decision, the same as "New version…" in the app; the note says what changed.
			if (params.project_revision) {
				await projectEntries.add(profileId, params.project_uuid, { type: "decision", body: `v${params.project_revision}${params.project_note ? ` — ${params.project_note}` : ""}` }, { source: "chat" });
			} else if (params.project_note) {
				await projectEntries.add(profileId, params.project_uuid, { type: "note", body: params.project_note }, { source: "chat" });
			}
			return { ref: params.project_uuid, detail: null };
		},
	},

	// Projects P0 execution, on the owner's instruction 2026-10-25: steps that
	// wait on each other, blockers that get looked at again, time set aside for
	// the work, and a closeout the person confirms. All of it is their own data
	// written at their request, except the calendar, which is its own action.
	{
		id: "update_project_step",
		label: "Update a project step",
		provider: null,
		consentType: null,
		reversible: true,
		standing: true,
		describe:
			"Add or change one step of an existing project: block it on something (what, who it waits on, when to check " +
			"back, what would clear it), unblock it, say it needs other steps done first, set what done means for it, its " +
			'effort or due date, or tick it off ("the fence posts are waiting on the lumber delivery, check Thursday", ' +
			'"I can\'t pour until the forms are built", "measuring takes about 45 minutes"). When they report a blocker, ' +
			"ask who or what it waits on and when to look again if they haven't said.",
		params: {
			project: "The project's title exactly as listed. Required.",
			step: "The step's title as listed (or the new step's title with step_is_new). Required.",
			step_is_new: "true to add it as a new step. Optional.",
			step_status: '"todo", "in_progress", "blocked", "done" or "skipped". Optional.',
			step_blocked_on: 'With "blocked": what is in the way, short ("permit response"). Optional.',
			step_waiting_on: 'With "blocked": who or what is responsible ("the county", "Sam", "the weather"). Optional.',
			step_review_on: "With \"blocked\": when to look at it again, YYYY-MM-DD (or a time with its offset). Optional.",
			step_unblock_action: 'With "blocked": the action that would clear it ("call the permit office"). Optional.',
			step_needs_first: "Titles of other steps of the same project that must be done before this one. Optional.",
			step_no_longer_needs: "Titles of prerequisite steps to drop. Optional.",
			step_acceptance_criteria: "What done means for this step, one check per line. Optional.",
			step_effort_minutes: "About how long it takes, in minutes. Optional.",
			step_due_on: "When it's due, YYYY-MM-DD. Optional.",
			step_phase: 'The phase it belongs to on the plan ("Concrete and Foundations"), or "none" to take it out of its phase. Use a phase name already on the project when one fits. Optional.',
			step_also: "With step_phase: titles of other steps of the same project to put in that phase too. Optional.",
		},

		async normalize(raw = {}, ctx = {}) {
			if (!ctx.profileId) throw invalid("A step update needs a person");
			const row = await ownProject(ctx, raw.project);
			const isNew = raw.step_is_new === true || String(raw.step_is_new).toLowerCase() === "true";
			const title = str(raw.step, 190);
			if (!title) throw invalid("Say which step");
			const out = { project_uuid: row.uuid, project_title: row.title };
			let existing = null;
			if (isNew) {
				out.step_title = title;
				out.step_is_new = true;
			} else {
				existing = await projectStep(row, title);
				out.step_uuid = existing.uuid;
				out.step_title = existing.title;
			}
			const status = str(raw.step_status, 16)?.toLowerCase();
			if (status) {
				if (!projectShape.STEP_STATUSES.includes(status)) throw invalid(`Step status must be one of ${projectShape.STEP_STATUSES.join(", ")}`);
				out.step_status = status;
				if (status === "done") {
					const criteria = projectShape.criteriaOf(raw.step_acceptance_criteria ?? existing?.acceptance_criteria);
					if (criteria.length) out.step_done_criteria = criteria;
				}
			}
			const blocked = status ? status === "blocked" : existing?.status === "blocked";
			const follow = [["step_blocked_on", 190], ["step_waiting_on", 190], ["step_unblock_action", 190]];
			for (const [name, max] of follow) {
				if (!str(raw[name], max)) continue;
				if (!blocked) throw invalid(`${name} only goes with a blocked step`);
				out[name] = str(raw[name], max);
			}
			if (given(raw.step_review_on)) {
				if (!blocked) throw invalid("step_review_on only goes with a blocked step");
				try {
					const at = projectShape.read.when(String(raw.step_review_on).trim(), null, "The review date");
					const days = (Date.parse(`${at.replace(" ", "T")}Z`) - Date.now()) / 86400000;
					if (days > 366) throw new Error("The review date is more than a year out");
					if (days < -1) throw new Error("The review date is in the past");
					out.step_review_at = at;
				} catch (err) {
					throw invalid(err.message);
				}
			}
			for (const [name, key] of [["step_needs_first", "needs"], ["step_no_longer_needs", "drop"]]) {
				if (!given(raw[name])) continue;
				const titles = Array.isArray(raw[name]) ? raw[name] : [raw[name]];
				const resolved = [];
				for (const t of titles.slice(0, 20)) {
					const pre = await projectStep(row, t);
					if (existing && pre.uuid === existing.uuid) throw invalid("A step can't need itself first");
					resolved.push({ uuid: pre.uuid, title: pre.title });
				}
				if (resolved.length) out[`step_${key}`] = resolved;
			}
			const criteria = str(raw.step_acceptance_criteria, 4000);
			if (criteria) out.step_acceptance_criteria = projectShape.criteriaOf(criteria).join("\n");
			if (given(raw.step_effort_minutes)) {
				const n = Math.round(Number(raw.step_effort_minutes));
				if (!Number.isFinite(n) || n <= 0 || n > 60 * 24 * 14) throw invalid("step_effort_minutes is a number of minutes");
				out.step_effort_minutes = n;
			}
			const due = str(raw.step_due_on, 10);
			if (due) {
				if (!DATE_ONLY.test(due) || Number.isNaN(Date.parse(due))) throw invalid("step_due_on must be YYYY-MM-DD");
				out.step_due_on = due;
			}
			// A phase is a label for the plan; it changes no readiness, so it needs no more checking than its length.
			if (given(raw.step_phase)) {
				const phase = str(String(raw.step_phase), 64);
				out.step_phase = !phase || ["none", "no phase", "null"].includes(phase.toLowerCase()) ? null : phase;
				if (given(raw.step_also)) {
					const titles = (Array.isArray(raw.step_also) ? raw.step_also : [raw.step_also]).slice(0, 40);
					const also = [];
					for (const t of titles) {
						const other = await projectStep(row, t);
						if (other.uuid !== existing?.uuid && !also.some((a) => a.uuid === other.uuid)) also.push({ uuid: other.uuid, title: other.title });
					}
					if (also.length) out.step_also = also;
				}
			} else if (given(raw.step_also)) {
				throw invalid("step_also only goes with step_phase");
			}
			if (!isNew && Object.keys(out).length === 4) throw invalid("Say what to change about the step");
			return out;
		},

		summarize(p) {
			const word = { todo: "not started", in_progress: "under way", blocked: "blocked", done: "done", skipped: "skipped" };
			const parts = [
				p.step_status === "blocked"
					? `mark it blocked${p.step_blocked_on ? ` on ${p.step_blocked_on}` : ""}${p.step_waiting_on ? `, waiting on ${p.step_waiting_on}` : ""}`
					: p.step_status ? `mark it ${word[p.step_status]}` : null,
				p.step_done_criteria ? `you're confirming: ${p.step_done_criteria.join("; ").slice(0, 160)}` : null,
				p.step_review_at ? `look again on ${p.step_review_at.slice(0, 10)}` : null,
				p.step_unblock_action ? `what clears it: ${p.step_unblock_action}` : null,
				p.step_needs ? `needs ${p.step_needs.map((s) => `"${s.title}"`).join(", ")} first` : null,
				p.step_drop ? `no longer needs ${p.step_drop.map((s) => `"${s.title}"`).join(", ")}` : null,
				p.step_acceptance_criteria ? `done means: ${p.step_acceptance_criteria.split("\n").join("; ").slice(0, 160)}` : null,
				p.step_effort_minutes ? `about ${p.step_effort_minutes} min` : null,
				p.step_due_on ? `due ${p.step_due_on}` : null,
				p.step_phase !== undefined
					? p.step_phase === null
						? `take it out of its phase${p.step_also ? ` (and ${p.step_also.map((s) => `"${s.title}"`).join(", ")})` : ""}`
						: `put it${p.step_also ? ` and ${p.step_also.map((s) => `"${s.title}"`).join(", ")}` : ""} under "${p.step_phase}"`
					: null,
			].filter(Boolean);
			const lead = p.step_is_new ? `add the step "${p.step_title}"` : `"${p.step_title}"`;
			return `"${p.project_title}": ${lead}${parts.length ? `${p.step_is_new ? ", " : ": "}${parts.join("; ")}` : ""}`.slice(0, 500);
		},

		async execute(profileId, params) {
			const patch = {};
			if (params.step_status) patch.status = params.step_status;
			if (params.step_blocked_on) patch.blockedOn = params.step_blocked_on;
			if (params.step_waiting_on) patch.waitingOnActor = params.step_waiting_on;
			if (params.step_review_at) patch.reviewAt = `${params.step_review_at.replace(" ", "T")}Z`;
			if (params.step_unblock_action) patch.unblockAction = params.step_unblock_action;
			if (params.step_acceptance_criteria) patch.acceptanceCriteria = params.step_acceptance_criteria;
			if (params.step_effort_minutes) patch.effortMinutes = params.step_effort_minutes;
			if (params.step_due_on) patch.dueOn = params.step_due_on;
			if (params.step_phase !== undefined) patch.phase = params.step_phase;
			const regroup = async (conn) => {
				for (const s of params.step_also || []) await projectStore.updateStep(profileId, params.project_uuid, s.uuid, { phase: params.step_phase }, { db: conn });
			};
			if (params.step_is_new) {
				const { uuid } = await projectStore.withTx(async (conn) => {
					const added = await projectStore.addStep(profileId, params.project_uuid, {
						title: params.step_title, ...patch, ...(params.step_needs ? { dependsOn: params.step_needs.map((s) => s.uuid) } : {}),
					}, { db: conn });
					await regroup(conn);
					return added;
				});
				return { ref: uuid, detail: null };
			}
			await projectStore.withTx(async (conn) => {
				if (Object.keys(patch).length) await projectStore.updateStep(profileId, params.project_uuid, params.step_uuid, patch, { db: conn });
				for (const pre of params.step_needs || []) await projectStore.addStepDependency(profileId, params.project_uuid, params.step_uuid, pre.uuid, { db: conn });
				await regroup(conn);
			});
			for (const pre of params.step_drop || []) await projectStore.removeStepDependency(profileId, params.project_uuid, params.step_uuid, pre.uuid);
			return { ref: params.step_uuid, detail: null };
		},
	},

	{
		id: "schedule_project_work",
		label: "Schedule project work",
		provider: null,
		consentType: null,
		reversible: true,
		standing: true,
		describe:
			"Set aside time to work on one of their projects (or one step of it), or move a session already planned " +
			'("let\'s do the fence line Saturday at 9", "push Sunday\'s concrete session to next weekend"). Suggest a realistic ' +
			"block from the step's effort and their free time. This plans the session on the Projects page only — it never " +
			"writes their calendar; propose put_project_session_on_calendar afterwards if they want it there.",
		params: {
			project: "The project's title exactly as listed. Required.",
			work_step: "The step the session is for, as listed. Optional — leave out for general work on the project.",
			session_start: "When it starts: ISO 8601 with the UTC offset, or local time with time_zone. Required.",
			time_zone: "IANA zone for a session_start without an offset.",
			session_minutes: "How long, in minutes. Optional; defaults to the step's effort, else 60.",
			session_moving_from: "To reschedule: the date (YYYY-MM-DD) of the planned session being moved. Optional.",
		},

		async normalize(raw = {}, ctx = {}) {
			if (!ctx.profileId) throw invalid("Scheduling needs a person");
			const row = await ownProject(ctx, raw.project);
			if (projectShape.CLOSED.has(row.status)) throw invalid(`"${row.title}" is closed — reopen it first`);
			const step = str(raw.work_step, 190) ? await projectStep(row, raw.work_step) : null;
			const timeZone = zone(raw.time_zone);
			const start = sessionStart(raw.session_start, timeZone);
			const moving = str(raw.session_moving_from, 10)
				? await projectSession(ctx, row, { on: str(raw.session_moving_from, 10), step, timeZone })
				: null;
			// Moving a session keeps its length unless they gave a new one.
			const minutes = given(raw.session_minutes)
				? Math.round(Number(raw.session_minutes))
				: Number(moving?.planned_duration_minutes) || step?.effort_minutes || 60;
			if (!Number.isFinite(minutes) || minutes < 15 || minutes > 16 * 60) throw invalid("A session is 15 minutes to 16 hours");
			const out = {
				project_uuid: row.uuid, project_title: row.title, session_start: start, session_minutes: minutes,
				...(timeZone ? { time_zone: timeZone } : {}),
				...(step ? { step_uuid: step.uuid, step_title: step.title } : {}),
			};
			if (moving) {
				out.session_uuid = moving.uuid;
				out.session_was = moving.start;
				if (moving.calendar_event_id) out.on_calendar = true;
				if (!step && moving.step_uuid) Object.assign(out, { step_uuid: moving.step_uuid, step_title: moving.step_title });
			}
			return out;
		},

		summarize(p) {
			const what = p.step_title ? `"${p.step_title}" (${p.project_title})` : `"${p.project_title}"`;
			const when = `${humanTime(p.session_start, p.time_zone)}, ${p.session_minutes} min`;
			if (p.session_uuid) {
				return `Move the ${humanTime(p.session_was, p.time_zone)} session on ${what} to ${when}${p.on_calendar ? " (the calendar event stays put until you move it too)" : ""}`.slice(0, 500);
			}
			return `Set aside ${when} for ${what}`.slice(0, 500);
		},

		async execute(profileId, params) {
			if (params.session_uuid) {
				await projectStore.updateSession(profileId, params.project_uuid, params.session_uuid, {
					plannedStart: params.session_start, plannedMinutes: params.session_minutes,
				});
				return { ref: params.session_uuid, detail: null };
			}
			const { uuid } = await projectStore.createSession(profileId, params.project_uuid, {
				plannedStart: params.session_start, plannedMinutes: params.session_minutes, stepUuid: params.step_uuid ?? null,
			});
			return { ref: uuid, detail: null };
		},
	},

	{
		id: "record_project_session",
		label: "Log how a work session went",
		provider: null,
		consentType: null,
		reversible: true,
		standing: true,
		describe:
			"Record how a planned project work session went, after they tell you: done, skipped or cancelled, how long it " +
			"really took, whether it moved things forward, and a note. Finishing a session does not finish its step — ask " +
			"whether the step itself is done and only then set session_step_done.",
		params: {
			project: "The project's title exactly as listed. Required.",
			session_on: "The session's date, YYYY-MM-DD. Optional; defaults to the latest one that has started.",
			time_zone: "IANA zone the date is in. Optional.",
			session_outcome: '"completed", "in_progress", "skipped" or "cancelled". Required.',
			session_actual_minutes: "How long it really took, in minutes. Optional.",
			session_made_progress: "true or false: did it move the work forward? Optional.",
			session_note: "What happened, in their words. Optional.",
			session_step_done: "true only when they said the step itself is finished. Optional.",
		},

		async normalize(raw = {}, ctx = {}) {
			if (!ctx.profileId) throw invalid("A session update needs a person");
			const row = await ownProject(ctx, raw.project);
			const outcome = str(raw.session_outcome, 16)?.toLowerCase();
			if (!["completed", "in_progress", "skipped", "cancelled"].includes(outcome)) {
				throw invalid('session_outcome is "completed", "in_progress", "skipped" or "cancelled"');
			}
			const timeZone = zone(raw.time_zone);
			const session = await projectSession(ctx, row, { on: str(raw.session_on, 10), timeZone, pastOnly: true });
			const out = {
				project_uuid: row.uuid, project_title: row.title, session_uuid: session.uuid, session_was: session.start,
				session_outcome: outcome, ...(timeZone ? { time_zone: timeZone } : {}),
				...(session.step_uuid ? { step_uuid: session.step_uuid, step_title: session.step_title } : {}),
			};
			if (given(raw.session_actual_minutes)) {
				const n = Math.round(Number(raw.session_actual_minutes));
				if (!Number.isFinite(n) || n < 0 || n > 24 * 60) throw invalid("session_actual_minutes is a number of minutes");
				out.session_actual_minutes = n;
			}
			if (given(raw.session_made_progress)) out.session_made_progress = onOff(raw.session_made_progress, "session_made_progress");
			if (str(raw.session_note, 4000)) out.session_note = str(raw.session_note, 4000);
			if (given(raw.session_step_done) && onOff(raw.session_step_done, "session_step_done")) {
				if (!session.step_uuid) throw invalid("That session isn't for a particular step — use update_project_step");
				out.session_step_done = true;
			}
			return out;
		},

		summarize(p) {
			const word = { completed: "done", in_progress: "under way", skipped: "skipped", cancelled: "cancelled" };
			const what = p.step_title ? `"${p.step_title}"` : `"${p.project_title}"`;
			const bits = [
				p.session_actual_minutes !== undefined ? `${p.session_actual_minutes} min` : null,
				p.session_made_progress === true ? "it moved things forward" : p.session_made_progress === false ? "no real progress" : null,
				p.session_note ? `note: "${p.session_note.slice(0, 100)}"` : null,
				p.session_step_done ? `and mark ${what} itself done` : null,
			].filter(Boolean);
			return `The ${humanTime(p.session_was, p.time_zone)} session on ${what}: ${word[p.session_outcome]}${bits.length ? ` — ${bits.join("; ")}` : ""}`.slice(0, 500);
		},

		async execute(profileId, params) {
			await projectStore.updateSession(profileId, params.project_uuid, params.session_uuid, {
				status: params.session_outcome,
				...(params.session_actual_minutes !== undefined ? { actualMinutes: params.session_actual_minutes } : {}),
				...(params.session_made_progress !== undefined ? { madeProgress: params.session_made_progress } : {}),
				...(params.session_note ? { notes: params.session_note } : {}),
			});
			if (params.session_step_done) await projectStore.updateStep(profileId, params.project_uuid, params.step_uuid, { status: "done" });
			return { ref: params.session_uuid, detail: null };
		},
	},

	{
		id: "put_project_session_on_calendar",
		label: "Put a work session on the calendar",
		provider: "google_calendar",
		consentType: "action_authority",
		reversible: true,
		// A calendar write, so never standing; and the app's "Add to calendar" button is the approval (direct).
		standing: false,
		direct: true,
		describe:
			"Put a planned project work session on their Google Calendar, or move its calendar event after the session " +
			"was rescheduled. Only when they want it on the calendar. One session is only ever one event.",
		params: {
			project: "The project's title exactly as listed. Required unless session_uuid.",
			session_on: "The session's date, YYYY-MM-DD. Required unless session_uuid.",
			time_zone: "IANA zone the date is in. Optional.",
			session_uuid: "The session's id (from the Projects page). Optional.",
		},
		sameAs: (a, b) => a.session_uuid === b.session_uuid && a.start === b.start,

		async normalize(raw = {}, ctx = {}) {
			if (!ctx.profileId) throw invalid("A calendar write needs a person");
			let session;
			if (str(raw.session_uuid, 36)) {
				session = await projectStore.findSession(ctx.profileId, str(raw.session_uuid, 36));
				if (!session) throw invalid("That work session isn't on your projects");
				if (!["planned", "in_progress"].includes(session.status)) throw invalid("Only a planned session can go on the calendar");
			} else {
				const row = await ownProject(ctx, raw.project);
				const open = await projectSession(ctx, row, { on: str(raw.session_on, 10), timeZone: zone(raw.time_zone) });
				session = await projectStore.findSession(ctx.profileId, open.uuid);
			}
			const start = projectShape.toSession(session).plannedStart;
			const end = new Date(Date.parse(start) + Number(session.planned_duration_minutes) * 60000).toISOString();
			const inSync = session.calendar_event_id && projectShape.toSession(session).calendarInSync;
			if (inSync) throw invalid("That session is already on the calendar at that time");
			return {
				session_uuid: session.uuid,
				project_uuid: session.project_uuid,
				title: str(session.step_title ? `${session.step_title} — ${session.project_title}` : session.project_title, 200),
				start,
				end,
				...(session.calendar_event_id ? { replaces_event_id: session.calendar_event_id } : {}),
				...(zone(raw.time_zone) ? { time_zone: zone(raw.time_zone) } : {}),
			};
		},

		summarize(p) {
			return `${p.replaces_event_id ? "Move" : "Add"} "${p.title}" ${p.replaces_event_id ? "on" : "to"} your calendar: ${humanTime(p.start, p.time_zone)} – ${humanTime(p.end, p.time_zone)}`.slice(0, 500);
		},

		async execute(profileId, params) {
			// Moving is delete-then-create, in that order: if the create fails the
			// session is simply off the calendar, never on it twice.
			if (params.replaces_event_id) {
				await googleCalendar.deleteEvent(profileId, { event_id: params.replaces_event_id });
				await projectStore.setSessionCalendarEvent(profileId, params.session_uuid, null);
			}
			const { ref, html_link } = await googleCalendar.createEvent(profileId, {
				title: params.title, start: params.start, end: params.end,
				description: "Time set aside for this project in Athena.",
			});
			await projectStore.setSessionCalendarEvent(profileId, params.session_uuid, ref, params.start);
			return { ref, detail: { html_link } };
		},
	},

	{
		id: "close_out_project",
		label: "Close out a project",
		provider: null,
		consentType: null,
		reversible: true,
		// Confirming an outcome — that the fence is stable, the inspection passed —
		// is the person's to say, every time. Never standing.
		standing: false,
		describe:
			"Close out one of their projects once its steps are finished: they confirm each \"done when\" check and it is " +
			"marked complete. Show them the checklist first and propose this only after they say it's all true. Never " +
			"propose it on your own judgement that structural or safety work is fine.",
		params: {
			project: "The project's title exactly as listed. Required.",
			project_note: "Anything they said about how it turned out, for the journal. Optional.",
		},

		async normalize(raw = {}, ctx = {}) {
			if (!ctx.profileId) throw invalid("A closeout needs a person");
			const row = await ownProject(ctx, raw.project);
			if (projectShape.CLOSED.has(row.status)) throw invalid(`"${row.title}" is already ${row.status}`);
			const [steps] = await projectStore.stepsOf(row.id);
			const open = steps.filter((s) => ["todo", "in_progress", "blocked"].includes(s.status));
			if (open.length) {
				throw invalid(`"${row.title}" still has ${open.length} open step${open.length === 1 ? "" : "s"} (${open.slice(0, 3).map((s) => `"${s.title}"`).join(", ")}) — finish or skip them first`);
			}
			return {
				project_uuid: row.uuid,
				project_title: row.title,
				criteria: projectShape.criteriaOf(row.done_when),
				...(str(raw.project_note, 4000) ? { project_note: str(raw.project_note, 4000) } : {}),
			};
		},

		summarize(p) {
			return (p.criteria.length
				? `Close out "${p.project_title}" — you're confirming: ${p.criteria.map((c) => `✓ ${c}`).join("; ")}`
				: `Mark "${p.project_title}" finished`).slice(0, 500);
		},

		async execute(profileId, params) {
			await projectStore.update(profileId, params.project_uuid, { status: "done", outcomeConfirmed: true });
			if (params.project_note) await projectEntries.add(profileId, params.project_uuid, { type: "note", body: params.project_note }, { source: "chat" });
			return { ref: params.project_uuid, detail: null };
		},
	},

	{
		id: "set_guardian_reports",
		label: "Change the Guardian report times",
		// Added on the owner's instruction (2026-10-25): "I or Athena should be
		// able to configure" the 9 PM sweep report and the 6 AM morning report.
		// Deliberately narrow: times and the two report switches only. It cannot
		// turn the sweep off, change cameras, thresholds or who is told — those
		// stay on the Guardian settings page — and never standing: it changes
		// what the whole household hears.
		provider: null,
		consentType: "action_authority",
		reversible: true,
		standing: false,
		availableTo: (profileId) => require("../eufyBridge").allowed(profileId),
		describe:
			"Change when the nightly Guardian sweep runs and sends its evening report (garage doors, umbrella, " +
			"tonight's weather), when the morning report about the night is sent, or turn either report on or off. " +
			"Times are the household's local time as 24-hour HH:MM. Propose it when they ask to move or stop " +
			"those reports. It cannot turn the sweep itself off or change cameras or who is told.",
		alternatives: "Turning the sweep off, cameras, weather limits and recipients are on Property → Security → Guardian → Settings.",
		params: {
			guardian_evening_time: "HH:MM, 24-hour local time for the sweep and its evening report. Only when changing it.",
			guardian_morning_time: "HH:MM, 24-hour local time for the morning report. Only when changing it.",
			guardian_evening_report: "on or off: send the evening report. Only when changing it.",
			guardian_morning_report: "on or off: send the morning report. Only when changing it.",
		},

		async normalize(raw = {}, ctx = {}) {
			if (!require("../eufyBridge").allowed(ctx.profileId)) throw invalid("Only adults authorized for household security can change Guardian reports");
			const { clockTime } = require("../guardianEngine/protocols");
			const given = (v) => v !== undefined && v !== null && v !== "";
			const out = {};
			for (const [name, key] of [["guardian_evening_time", "evening_time"], ["guardian_morning_time", "morning_time"]]) {
				if (!given(raw[name])) continue;
				const t = clockTime(raw[name]);
				if (!t) throw invalid(`${key === "evening_time" ? "The evening" : "The morning"} time must be HH:MM in 24-hour time`);
				out[name] = t;
			}
			for (const name of ["guardian_evening_report", "guardian_morning_report"]) {
				if (!given(raw[name])) continue;
				const v = String(raw[name]).toLowerCase();
				if (v !== "on" && v !== "off") throw invalid('Say "on" or "off" for a report');
				out[name] = v;
			}
			if (!Object.keys(out).length) throw invalid("Say which report time or switch to change");
			return out;
		},

		summarize(p) {
			const clock = (t) => {
				const [h, m] = t.split(":").map(Number);
				return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
			};
			const bits = [];
			if (p.guardian_evening_time) bits.push(`run the nightly sweep and evening report at ${clock(p.guardian_evening_time)}`);
			if (p.guardian_evening_report) bits.push(`turn the evening report ${p.guardian_evening_report}`);
			if (p.guardian_morning_time) bits.push(`send the morning report at ${clock(p.guardian_morning_time)}`);
			if (p.guardian_morning_report) bits.push(`turn the morning report ${p.guardian_morning_report}`);
			return `Guardian: ${bits.join("; ")}`.slice(0, 500);
		},

		async execute(profileId, p) {
			// Re-checked at execution: an allowlist change since the proposal wins.
			if (!require("../eufyBridge").allowed(profileId)) throw new Error("Not authorized for household security");
			const engine = require("../guardianEngine");
			const sweep = (await engine.loadProtocols()).nightly_sweep;
			const config = {
				...sweep.config,
				schedule: { ...sweep.config.schedule, ...(p.guardian_evening_time ? { time: p.guardian_evening_time } : {}) },
				reports: {
					...sweep.config.reports,
					...(p.guardian_morning_time ? { morningTime: p.guardian_morning_time } : {}),
					...(p.guardian_evening_report ? { evening: p.guardian_evening_report === "on" } : {}),
					...(p.guardian_morning_report ? { morning: p.guardian_morning_report === "on" } : {}),
				},
			};
			// enabled is left out on purpose: this never turns the sweep on or off.
			await engine.saveConfig(profileId, "nightly_sweep", { config });
			return { ref: "nightly_sweep", detail: null };
		},
	},

	{
		id: "media_control",
		label: "Control the music on your phone",
		// Added on the owner's instruction (2026-11-22, YouTube Music phase 1,
		// docs/architecture/youtube-music.md): YouTube Music's own buttons on
		// their Android phone. Each one is undone with the opposite one, so a
		// standing approval may cover it — and the owner chose (2026-11-21,
		// option A) that under that standing approval the phone may press
		// these SAME buttons itself, the moment it hears them, and report the
		// row straight after (index.js reportDeviceExecution). That path is
		// limited in code to this action and these controls.
		provider: null,
		consentType: "action_authority",
		reversible: true,
		standing: true,
		// Instant on the phone, reported afterwards. Read only together with
		// index.js DEVICE_INSTANT, which must also name this action.
		deviceInstant: true,
		describe:
			"Press a button on the YouTube Music app playing on their phone: play, pause, next song, previous song, " +
			"or turn the volume up or down a step. Propose it when they ask (\"skip this\", \"pause the music\", " +
			"\"turn it up\"). It cannot pick a song, playlist or album, and it only controls YouTube Music on their " +
			"Android phone.",
		params: { control: "One of: play, pause, next, previous, volume_up, volume_down. Required." },
		// "Skip" twice in a row is two songs, not a repeat.
		sameAs: false,

		async availableTo(profileId) {
			return require("../push").hasReachablePhone(profileId);
		},

		normalize(raw = {}) {
			const control = str(raw.control, 16)?.toLowerCase();
			if (!MEDIA_CONTROLS.includes(control)) {
				throw invalid(`control must be one of ${MEDIA_CONTROLS.join(", ")}`);
			}
			return { control };
		},

		summarize(p) {
			return MEDIA_CONTROL_SUMMARY[p.control] || "Control the music";
		},

		async execute(profileId, params) {
			const { asked } = await require("../push").sendMediaControl(profileId, params.control);
			if (!asked) throw Object.assign(new Error("Your phone couldn't be reached"), { status: 503 });
			return { ref: params.control, detail: null };
		},
	},
];

/**
 * The music buttons, and nothing else. The phone has its own copy of this
 * list (MediaControl.java) and refuses anything not on it, whatever arrives.
 */
const MEDIA_CONTROLS = ["play", "pause", "next", "previous", "volume_up", "volume_down"];
const MEDIA_CONTROL_SUMMARY = {
	play: "Play the music",
	pause: "Pause the music",
	next: "Skip to the next song",
	previous: "Go back a song",
	volume_up: "Turn the music up",
	volume_down: "Turn the music down",
};

// ---------------------------------------------------------------------------
// Direct actions — a person's own click in the app, never a proposal
// ---------------------------------------------------------------------------

/**
 * Actions only a person's own click can run (index.js perform()).
 *
 * Added on the owner's instruction 2026-10-14: ticking a chore on the
 * companion's Family page marks it done in Family Chores, and the snackbar's
 * Undo takes it back. The owner chose "the click is the approval, through the
 * action layer": each tick is one athena_action row, normalized, access-checked
 * and audited exactly like an approved proposal, recorded as approval "human".
 *
 * Kept out of ACTIONS on purpose. Everything that builds Athena's prompt and
 * reply schema reads ACTIONS (availableFor, promptBlock, paramsSchema, the
 * proposed_action id enum), so these are never offered to the model, never
 * proposable from chat, and attempt() refuses one by name. They are never
 * standing either — a click is the approval every time. Letting Athena propose
 * a chore completion in chat would be a separate, owner-approved change (it
 * would also need chore ids in her chat context, which she doesn't have).
 *
 * Which chore is meant is never taken on trust: normalize() finds the id on
 * the person's OWN linked player's list, as Family Chores reports it now, and
 * takes the title from there. The player is always the linked one, never a
 * request field.
 */
const CHORE_ID = /^[A-Za-z0-9_-]{1,128}$/;

async function choreLink(profileId) {
	// Lazy: integration.js pulls in half the services, some of which read this file.
	const integration = require("../integration");
	const creds = await integration.getUsableCredentials(profileId);
	if (!creds?.playerId) throw invalid("Family Chores isn't connected");
	return { integration, creds, opts: { token: creds.token, baseUrl: creds.baseUrl } };
}

/** The chore on the person's own list, in the state this action needs, or a refusal. */
async function findOwnChore(profileId, raw, status) {
	const id = str(raw.chore_id, 128);
	if (!id || !CHORE_ID.test(id)) throw invalid("A chore id is required");
	const { creds, opts } = await choreLink(profileId);
	// Open: due any time (overdue ones are on the list too). Completed: today,
	// which is what the Family page lists and what Undo is for.
	const list = await familyChores.getChores(
		creds.playerId,
		status === "open" ? { range: "all", status: "open", includeRecurring: false } : { range: "today", status: "completed", includeRecurring: false },
		opts
	);
	const chore = list.find((c) => c && String(c.id) === id);
	if (!chore) {
		throw invalid(status === "open" ? "That chore isn't open on your list" : "That chore wasn't completed today");
	}
	return { chore_id: id, chore_title: str(chore.title, 160) || "Untitled chore" };
}

/** A Family Chores refusal, worded for the person; the API's own message when it has one. */
function choreWriteError(err) {
	// 401: the token was revoked. 403 naming a scope: a read-only token from
	// before write:chores existed. Either way the fix is reconnecting; any other
	// 403 (a role Family Chores refuses) keeps its own message.
	if (err?.status === 401 || (err?.status === 403 && /scope/i.test(err.message || ""))) {
		return Object.assign(new Error("Family Chores needs to be reconnected to allow marking chores done"), {
			status: 403,
			code: "family_chores_reconnect",
		});
	}
	return err;
}

const DIRECT_ACTIONS = [
	{
		id: "complete_chore",
		label: "Mark a chore done",
		provider: null,
		consentType: "action_authority",
		reversible: true,
		standing: false,
		direct: true,
		describe: "Mark one of their own Family Chores chores done (the Family page checkbox).",
		params: { chore_id: "The Family Chores chore id." },
		sameAs: false,
		async availableTo(profileId) {
			const integration = require("../integration");
			return integration.canWriteChores(profileId);
		},
		async normalize(raw = {}, ctx = {}) {
			return findOwnChore(ctx.profileId, raw, "open");
		},
		summarize(p) {
			return `Mark "${p.chore_title}" done in Family Chores`.slice(0, 500);
		},
		async execute(profileId, params) {
			const { creds, opts } = await choreLink(profileId);
			try {
				const result = await familyChores.completeChore(creds.playerId, params.chore_id, opts);
				return { ref: params.chore_id, detail: result?.status ? `Now ${result.status}` : null };
			} catch (err) {
				throw choreWriteError(err);
			}
		},
	},
	{
		id: "undo_complete_chore",
		label: "Undo a chore",
		provider: null,
		consentType: "action_authority",
		reversible: true,
		standing: false,
		direct: true,
		describe: "Undo marking one of their own Family Chores chores done (the Family page snackbar's Undo).",
		params: { chore_id: "The Family Chores chore id." },
		sameAs: false,
		async availableTo(profileId) {
			const integration = require("../integration");
			return integration.canWriteChores(profileId);
		},
		async normalize(raw = {}, ctx = {}) {
			return findOwnChore(ctx.profileId, raw, "completed");
		},
		summarize(p) {
			return `Undo "${p.chore_title}" in Family Chores`.slice(0, 500);
		},
		async execute(profileId, params) {
			const { creds, opts } = await choreLink(profileId);
			try {
				const result = await familyChores.undoCompleteChore(creds.playerId, params.chore_id, opts);
				return { ref: params.chore_id, detail: result?.status ? `Now ${result.status}` : null };
			} catch (err) {
				throw choreWriteError(err);
			}
		},
	},
	// The Tasks card's checkbox and its Undo (owner, 2026-11-13), the same
	// pattern as the chore checkbox above: the click is the decision. Only a
	// task found on the person's own lists, in the state the click expects.
	{
		id: "complete_google_task",
		label: "Tick off a Google Task",
		provider: "google_tasks",
		consentType: "action_authority",
		reversible: true,
		standing: false,
		direct: true,
		describe: "Tick off one of their own Google Tasks (the Tasks card checkbox).",
		params: { task_id: "The Google Tasks task id.", task_list: "The task's list id." },
		sameAs: false,
		async normalize(raw = {}, ctx = {}) {
			return ownGoogleTask(ctx.profileId, raw, false);
		},
		summarize(p) {
			return `Tick off "${p.title}" in Google Tasks`.slice(0, 500);
		},
		async execute(profileId, params) {
			return googleTasks.updateTask(profileId, { task_id: params.task_id, list_id: params.list_id, done: true });
		},
	},
	{
		id: "reopen_google_task",
		label: "Undo ticking off a Google Task",
		provider: "google_tasks",
		consentType: "action_authority",
		reversible: true,
		standing: false,
		direct: true,
		describe: "Reopen one of their own Google Tasks (the Tasks card's Undo).",
		params: { task_id: "The Google Tasks task id.", task_list: "The task's list id." },
		sameAs: false,
		async normalize(raw = {}, ctx = {}) {
			return ownGoogleTask(ctx.profileId, raw, true);
		},
		summarize(p) {
			return `Reopen "${p.title}" in Google Tasks`.slice(0, 500);
		},
		async execute(profileId, params) {
			return googleTasks.updateTask(profileId, { task_id: params.task_id, list_id: params.list_id, done: false });
		},
	},
	// Family → Provisions' Add item (owner, 2026-11-20: "can Add Item actually
	// add the item to the keep list"). Pressing Add is the decision, like the
	// Tasks card checkbox. One item, "add" only, vouched for exactly as the
	// proposable update_grocery_list does (already on the list is refused).
	{
		id: "add_grocery_item",
		label: "Add to the grocery list",
		provider: "google_keep",
		consentType: "action_authority",
		reversible: true,
		standing: false,
		direct: true,
		describe: "Add one item to the family's Google Keep grocery list (Family → Provisions' Add item).",
		params: { item: "The grocery item." },
		sameAs: false,
		normalize(raw = {}, ctx = {}) {
			const list = ACTIONS.find((a) => a.id === "update_grocery_list");
			return list.normalize.call(list, { operation: "add", item: raw.item }, ctx);
		},
		summarize(p) {
			return ACTIONS.find((a) => a.id === "update_grocery_list").summarize(p);
		},
		async execute(profileId, params) {
			return googleKeep.updateGroceryItem(profileId, params);
		},
	},
	// Its checkbox (owner, 2026-11-20: "tick directly"): one open item marked
	// bought, vouched for exactly as update_grocery_list's "bought" is (it must
	// be open, and only one open copy). Undo is add_grocery_item, which unticks it.
	{
		id: "mark_grocery_bought",
		label: "Tick off a grocery item",
		provider: "google_keep",
		consentType: "action_authority",
		reversible: true,
		standing: false,
		direct: true,
		describe: "Mark one open item on the family's Google Keep grocery list bought (Family → Provisions' checkbox).",
		params: { item: "The grocery item." },
		sameAs: false,
		normalize(raw = {}, ctx = {}) {
			const list = ACTIONS.find((a) => a.id === "update_grocery_list");
			return list.normalize.call(list, { operation: "bought", item: raw.item }, ctx);
		},
		summarize(p) {
			return ACTIONS.find((a) => a.id === "update_grocery_list").summarize(p);
		},
		async execute(profileId, params) {
			return googleKeep.updateGroceryItem(profileId, params);
		},
	},
	// The Tasks card's Add task drawer (owner, 2026-11-20): "add tasks from
	// within that card ... toggle between Google Tasks and Jira". Pressing Add
	// is the decision, like the checkbox above. The Google one vouches for its
	// params exactly as the proposable add_google_task does; neither is standing
	// and neither is offered to the model (direct actions never are).
	{
		id: "create_google_task",
		label: "Add a Google Task",
		provider: "google_tasks",
		consentType: "action_authority",
		reversible: true,
		standing: false,
		direct: true,
		describe: "Add one task to their own Google Tasks (the Tasks card's Add task drawer).",
		params: { title: "The task.", task_due: "YYYY-MM-DD, optional.", task_notes: "Optional notes.", task_list: "The list id." },
		sameAs: false,
		normalize(raw = {}, ctx = {}) {
			return ACTIONS.find((a) => a.id === "add_google_task").normalize(raw, ctx);
		},
		summarize(p) {
			return ACTIONS.find((a) => a.id === "add_google_task").summarize(p);
		},
		async execute(profileId, params) {
			const { ref, link } = await googleTasks.createTask(profileId, params);
			return { ref, detail: { link } };
		},
	},
	{
		id: "create_jira_issue",
		label: "Create a Jira issue",
		provider: "jira",
		consentType: "action_authority",
		// They can delete or close it in Jira; there is no undo here.
		reversible: true,
		standing: false,
		direct: true,
		describe: "Create one Jira issue assigned to themselves (the Tasks card's Add task drawer).",
		params: { summary: "The issue's summary.", project_key: "A project they can create in.", task_due: "YYYY-MM-DD, optional.", description: "Optional.", in_sprint: "true to add it to the project's active sprint." },
		sameAs: false,
		async availableTo(profileId) {
			return Boolean(await jiraApiToken.forProfile(profileId));
		},
		async normalize(raw = {}, ctx = {}) {
			const access = ctx.profileId ? await jiraApiToken.forProfile(ctx.profileId) : null;
			if (!access) throw invalid("Jira needs an API-token link to create issues");
			const summary = str(raw.summary, 255);
			if (!summary) throw invalid("An issue needs a summary");
			const key = str(raw.project_key, 20);
			if (!jiraApiToken.PROJECT_KEY.test(key || "")) throw invalid("Choose a Jira project");
			const project = (await jiraApiToken.listProjects(access)).find((p) => p.key === key);
			if (!project) throw invalid("You can't create issues in that Jira project");
			const type = await jiraApiToken.taskType(access, project.key);
			if (!type) throw invalid(`${project.name} has no issue type for a task`);
			const out = { summary, project_key: project.key, project_name: project.name, issue_type_id: type.id, issue_type: type.name };
			if (raw.task_due) {
				const due = str(raw.task_due, 10);
				if (!googleTasks.DATE_ONLY.test(due || "") || Number.isNaN(Date.parse(`${due}T00:00:00Z`))) throw invalid("A due date is YYYY-MM-DD");
				const days = (Date.parse(`${due}T00:00:00Z`) - Date.now()) / 86400000;
				if (days > 3 * 366) throw invalid("That due date is too far in the future");
				if (days < -2) throw invalid("That due date is already past");
				out.due = due;
			}
			const description = str(raw.description, 4000);
			if (description) out.description = description;
			if (raw.in_sprint === true || raw.in_sprint === "true") {
				const sprint = await jiraApiToken.activeSprint(access, project.key).catch(() => null);
				if (sprint) Object.assign(out, { sprint_id: sprint.id, sprint_name: sprint.name });
			}
			return out;
		},
		summarize(p) {
			return `Create the ${p.issue_type} "${p.summary}" in ${p.project_name}${p.sprint_name ? ` (${p.sprint_name})` : ""}${p.due ? `, due ${p.due}` : ""}`.slice(0, 500);
		},
		async execute(profileId, params) {
			const access = await jiraApiToken.forProfile(profileId);
			if (!access) throw invalid("Jira needs an API-token link to create issues");
			return jiraApiToken.createIssue(access, params);
		},
	},
	{
		// Owner-authorized 2026-10-29: one approval of a mission's plan, then
		// Athena runs it within the capabilities the plan lists. Direct only -
		// a model can never propose it - and never standing. Anything a step
		// does that spends money or contacts an outsider still asks per call.
		id: "approve_guardian_mission",
		label: "Approve a Guardians mission plan",
		provider: null,
		consentType: null,
		reversible: true,
		standing: false,
		direct: true,
		describe: "Approve a proposed Guardians mission (Companion → Guardians), which starts its adult preparation.",
		params: { mission: "The mission's uuid." },
		sameAs: false,
		async availableTo(profileId) {
			return Boolean(await require("../guardianMissions").parentActor(profileId));
		},
		async normalize(raw = {}, ctx = {}) {
			const missions = require("../guardianMissions");
			const parent = await missions.parentActor(ctx.profileId);
			if (!parent) throw invalid("Only a parent can approve a mission");
			const mission = await missions.missionByUuid(parent.family_id, raw.mission);
			if (mission.source === "legacy") throw invalid("That mission runs in the Guardians app");
			if (mission.status === "running" || mission.status === "paused") throw invalid("That mission is already running");
			return { mission: mission.uuid, title: mission.title, family_id: Number(parent.family_id) };
		},
		summarize(p) {
			return `Approve the Guardians mission "${p.title}"`.slice(0, 500);
		},
		async execute(profileId, params, ctx = {}) {
			const missions = require("../guardianMissions");
			const done = await missions.markApproved(params.family_id, params.mission, profileId, ctx.actionUuid);
			return { ref: done.uuid, detail: `Now ${done.status}` };
		},
	},
	// Owner-authorized 2026-10-31. The owner approves a kind of mission once, with
	// limits; a person's click is recorded each time. Neither of these is standing
	// or model-proposable, and templates are off unless GM_TEMPLATES_ENABLED=on.
	{
		id: "approve_guardian_template",
		label: "Approve a Guardians mission template",
		provider: null,
		consentType: null,
		reversible: true,
		standing: false,
		direct: true,
		describe: "Approve a kind of Guardians mission once, with limits on tools, people, zones and time.",
		params: { template: "The template's name and limits." },
		sameAs: false,
		async availableTo(profileId) {
			const parent = await require("../guardianMissions").parentActor(profileId);
			return parent?.can_create_templates === 1;
		},
		async normalize(raw = {}, ctx = {}) {
			const owner = await require("../guardianMissions").parentActor(ctx.profileId);
			if (owner?.can_create_templates !== 1) throw invalid("Only the owner can create a template");
			return require("../guardianMissions/templates").normalizeTemplate(raw, owner);
		},
		summarize(p) {
			return `Approve the Guardians template "${p.name}"`.slice(0, 500);
		},
		async execute(profileId, params, ctx = {}) {
			const uuid = await require("../guardianMissions/templates").createTemplate(params, ctx.actionUuid);
			return { ref: uuid, detail: "Template approved" };
		},
	},
	{
		id: "start_templated_mission",
		label: "Start a Guardians mission under a template",
		provider: null,
		consentType: null,
		reversible: true,
		standing: false,
		direct: true,
		describe: "Start a waiting Guardians draft that stays inside an approved template's limits.",
		params: { mission: "The mission's uuid." },
		sameAs: false,
		async availableTo(profileId) {
			return Boolean(await require("../guardianMissions").parentActor(profileId));
		},
		async normalize(raw = {}, ctx = {}) {
			const missions = require("../guardianMissions");
			const parent = await missions.parentActor(ctx.profileId);
			if (!parent) throw invalid("Only a parent can start a mission");
			const mission = await missions.missionByUuid(parent.family_id, raw.mission);
			const template = await require("../guardianMissions/templates").fitFor(mission);
			if (!template) throw invalid("That draft isn't inside an approved template");
			return { mission: mission.uuid, title: mission.title, template: template.uuid, family_id: Number(parent.family_id) };
		},
		summarize(p) {
			return `Start the Guardians mission "${p.title}" under its template`.slice(0, 500);
		},
		async execute(profileId, params, ctx = {}) {
			const missions = require("../guardianMissions");
			await require("../guardianMissions/templates").recordStart(params.family_id, params.mission, params.template);
			const done = await missions.markApproved(params.family_id, params.mission, profileId, ctx.actionUuid);
			return { ref: done.uuid, detail: `Now ${done.status}` };
		},
	},
];

const BY_ID = new Map([...ACTIONS, ...DIRECT_ACTIONS].map((a) => [a.id, a]));

/**
 * The JSON schema for `proposed_action.params` in the reply schema: every
 * param name any action declares, all optional. Owner-approved 2026-10-04.
 *
 * Gemini's structured output fills an object with NO declared properties as
 * `{}` — always. Until 2026-10-04 the reply schema said only
 * `params: { type: "object" }`, so every proposal from chat arrived empty and
 * normalize() rejected it on its first required field ("An event needs a
 * title", "A place reminder needs something to remind them").
 *
 * Listing names here only lets the model WRITE them; normalize() still decides
 * what each action accepts, so this widens nothing a person can be asked to
 * approve. Types follow what normalize() reads.
 *
 * Gemini refuses the WHOLE reply schema past a size ("too many states"), which
 * drops every chat turn to the backup models. Measured 2026-12-12: with these
 * fields, 5 more strings fit and 10 don't. So an action marked `jsonParams`
 * adds none; its params come in the one `params_json` string, parsed by
 * withJsonParams and then checked by normalize() like any others.
 */
const PARAM_TYPES = {
	operation: { type: "string", enum: ["add", "bought"] },
	grocery_items: { type: "array", items: { type: "string" } },
	all_day: { type: "boolean" },
	task_done: { type: "boolean" },
	// Closed sets, so the model picks a real value instead of inventing one
	// ("companion-dashboard"). normalize() still checks; this only stops waste.
	repo: { type: "string", enum: Object.keys(codeAgents.REPOS) },
	agent: { type: "string", enum: ["claude", "codex"] },
	within_hours: { type: "number" },
	heat_to: { type: "number" },
	cool_to: { type: "number" },
	mode: { type: "string", enum: ["HEAT", "COOL", "HEATCOOL", "OFF"] },
	unit: { type: "string", enum: ["F", "C"] },
	eco: { type: "string", enum: ["on", "off"] },
	control: { type: "string", enum: ["play", "pause", "next", "previous", "volume_up", "volume_down"] },
	check_in_hours: { type: "number" },
	project_priority: { type: "number" },
	project_budget: { type: "number" },
	project_budget_ceiling: { type: "number" },
	project_item_kind: { type: "string", enum: ["spec", "material"] },
	step_is_new: { type: "boolean" },
	step_status: { type: "string", enum: ["todo", "in_progress", "blocked", "done", "skipped"] },
	step_needs_first: { type: "array", items: { type: "string" } },
	step_no_longer_needs: { type: "array", items: { type: "string" } },
	step_also: { type: "array", items: { type: "string" } },
	step_effort_minutes: { type: "number" },
	session_minutes: { type: "number" },
	session_outcome: { type: "string", enum: ["completed", "in_progress", "skipped", "cancelled"] },
	session_actual_minutes: { type: "number" },
	session_made_progress: { type: "boolean" },
	session_step_done: { type: "boolean" },
	feeling_better: { type: "boolean" },
	foods: { type: "array", items: { type: "string" } },
	food_again: { type: "boolean" },
	food_servings: { type: "array", items: { type: "number" } },
	email_triage_uuids: { type: "array", items: { type: "string" } },
	// Collections (owner-authorized 2026-11-28).
	collection_per_person: { type: "boolean" },
	collection_people: { type: "array", items: { type: "string" } },
	collection_statuses: { type: "array", items: { type: "string" } },
	collection_fields: {
		type: "array",
		items: {
			type: "object",
			properties: {
				name: { type: "string" },
				type: { type: "string", enum: ["text", "number", "money", "date", "yes_no", "choice", "link"] },
				choices: { type: "array", items: { type: "string" } },
				required: { type: "boolean" },
			},
		},
	},
	collection_home: { type: "string", enum: ["top", "after", "off"] },
	collection_item_values: {
		type: "array",
		items: { type: "object", properties: { field: { type: "string" }, value: { type: "string" } } },
	},
	collection_item_also: { type: "array", items: { type: "string" } },
	collection_person_done: { type: "boolean" },
	collection_restore: { type: "boolean" },
	items: {
		type: "array",
		items: {
			type: "object",
			properties: {
				email_triage_uuid: { type: "string" },
				label: { type: "string" },
				merchant: { type: "string" },
				category: { type: "string" },
				amount: { type: "number" },
				currency: { type: "string" },
				purchased_at: { type: "string" },
				sender: { type: "string" },
				title: { type: "string" },
				start: { type: "string" },
				end: { type: "string" },
				all_day: { type: "boolean" },
				time_zone: { type: "string" },
				location: { type: "string" },
			},
		},
	},
};
/**
 * One order for every param name that agrees with every action's OWN order.
 *
 * Gemini's structured output writes object fields in a fixed order —
 * alphabetical unless told otherwise — and once it has written a field it
 * cannot go back for an earlier one. With every action's params flattened
 * into one object, that cost real proposals (found in production 2026-10-11):
 * fix_code started at `repo` and, unable to return to `change`, put the
 * change in `value`; remind_at_time put its time in `value` for the same
 * reason. A plain registry order fixed those but broke remind_at_place, whose
 * `reminder` comes after its place fields. So: a topological order over each
 * action's declared sequence, ties broken by first appearance. Should two
 * actions ever declare contradictory orders, the rest fall back to first
 * appearance rather than failing.
 */
function paramOrder() {
	const first = [];
	const after = new Map(); // name -> names that must come later
	const before = new Map(); // name -> count of names that must come earlier
	for (const action of ACTIONS.filter((a) => !a.jsonParams)) {
		const own = Object.keys(action.params || {});
		for (const name of own) {
			if (!after.has(name)) {
				first.push(name);
				after.set(name, new Set());
				before.set(name, 0);
			}
		}
		for (let i = 1; i < own.length; i++) {
			const edges = after.get(own[i - 1]);
			if (!edges.has(own[i])) {
				edges.add(own[i]);
				before.set(own[i], before.get(own[i]) + 1);
			}
		}
	}
	const order = [];
	const ready = first.filter((n) => before.get(n) === 0);
	while (ready.length) {
		ready.sort((a, b) => first.indexOf(a) - first.indexOf(b));
		const name = ready.shift();
		order.push(name);
		for (const next of after.get(name)) {
			before.set(next, before.get(next) - 1);
			if (before.get(next) === 0) ready.push(next);
		}
	}
	return [...order, ...first.filter((n) => !order.includes(n))];
}

/** The one field a `jsonParams` action's params arrive in. */
const JSON_PARAMS = "params_json";

/**
 * A proposal's params with `params_json` opened up, for an action that uses it.
 * Still untrusted: normalize() decides what any of it means. Params sent as
 * plain fields (the live conversation does) are used as they are.
 */
function withJsonParams(action, params) {
	const given = params && typeof params === "object" ? params : {};
	if (!action.jsonParams || typeof given[JSON_PARAMS] !== "string") return given;
	let opened = null;
	try {
		opened = JSON.parse(given[JSON_PARAMS]);
	} catch {
		// Refused below.
	}
	if (!opened || typeof opened !== "object" || Array.isArray(opened)) throw invalid("params_json must be one JSON object of this action's parameters");
	return opened;
}

function paramsSchema() {
	const order = [...paramOrder(), JSON_PARAMS];
	const properties = {};
	for (const name of order) properties[name] = PARAM_TYPES[name] || { type: "string" };
	// Gemini-only keyword (openaiCompat strips it for strict mode).
	return { type: "object", properties, propertyOrdering: order };
}

/** The descriptor, or null. Callers must treat null as "refuse", not "allow". */
function get(id) {
	return (typeof id === "string" && BY_ID.get(id)) || null;
}

module.exports = { ACTIONS, DIRECT_ACTIONS, MEDIA_CONTROLS, get, invalid, paramsSchema, withJsonParams };
