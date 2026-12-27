/**
 * The map of what a person can do in the Companion app against what Athena can
 * do from chat and live conversation.
 *
 *   node scripts/actionMap.js          write docs/architecture/action-map.md
 *   node scripts/actionMap.js --check  exit 1 if a write route or an action isn't mapped
 *
 * The inventory (routes, actions, lookup sources) is read from the code. Which
 * action covers which route is written by hand in RULES below: first match
 * wins, and an unmatched write route is listed as unmapped rather than guessed.
 * It reads files only: no database, no network, and it grants nothing.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "docs/architecture/action-map.md");

const MOUNTS = {
	companion: "", index: "", profile: "/profile", parent: "/parent", catalog: "/catalog", family: "/family", consent: "/consent",
	actions: "/actions", initiative: "/initiative", location: "/location", placeReminders: "/place-reminders", heartRate: "/heart",
	minecraft: "/minecraft", sms: "/sms", memory: "/memory", attention: "/attention", workouts: "/workouts", finance: "/finance",
	trading: "/trading", projects: "/projects", workItems: "/work-items", guardianMissions: "/guardian-missions",
	relayMessages: "/relay-messages", integration: "/integrations", live: "/live",
};

/** Who a write belongs to when no action covers it. */
const GAP = "gap"; // a person does it in the app; Athena has no action
const PERSON = "person"; // consent, access, safety or money: stays with the person on purpose
const INTERNAL = "internal"; // plumbing, devices, workers, the kids' game: not something to ask her for

/** [path pattern, area, kind or action ids]. Order matters. */
const RULES = [
	[/^\/(session|message|speech|image|auth|modes|live|minecraft|sms\/inbound|mission)/, "Conversation and kids' game", INTERNAL],
	[/^\/handsfree/, "Conversation and kids' game", INTERNAL],
	[/^\/actions\/(authority|direct|device)/, "Approvals", PERSON],
	[/^\/actions/, "Approvals", PERSON],
	[/^\/consent/, "Consent and sharing", PERSON],
	[/^\/initiative\/(web-push|:uuid\/react)/, "Notifications", INTERNAL],
	[/^\/initiative/, "Notifications", PERSON],
	[/^\/(devices|android|llm|vision)/, "Devices and models", INTERNAL],
	[/^\/location\/sample/, "Location and heart rate", INTERNAL],
	[/^\/(location|heart)\/pref/, "Location and heart rate", PERSON],
	[/^\/heart/, "Location and heart rate", INTERNAL],
	[/^\/integrations/, "Connected apps", PERSON],
	[/^\/(profile|parent|family)/, "Accounts and family access", PERSON],
	[/^\/place-reminders\/(arrived|phone-status)/, "Reminders", INTERNAL],
	[/^\/place-reminders/, "Reminders", GAP],
	[/^\/memory\/(photos|events)/, "Memory", GAP],
	[/^\/memory\/:memoryUuid/, "Memory", GAP],
	[/^\/memory$/, "Memory", ["remember_fact"]],
	[/^\/attention/, "WHOOP activity reviews", GAP],
	[/^\/trading\/(watchlist|positions|signals|alerts|notifications)/, "Trading", GAP],
	[/^\/trading/, "Trading", PERSON],
	[/^\/guardian-missions\/(kid|my-|ispy-demo|voice)/, "Guardians", INTERNAL],
	[/^\/guardian-missions\/(consent|switches|control|stop-everything|capabilities|recipients|zones|missions\/:uuid\/approve|steps)/, "Guardians", PERSON],
	[/^\/guardian-missions/, "Guardians", GAP],
	[/^\/relay-messages/, "Guardians", INTERNAL],
	[/^\/work-items\/runs\/:uuid\/propose/, "Work", ["plan_work_item", "implement_work_item"]],
	[/^\/work-items\/runs$/, "Work", ["plan_work_item"]],
	[/^\/work-items\/(environments|keys)/, "Work", PERSON],
	[/^\/work-items/, "Work", INTERNAL],
	[/pull-request\/(draft|propose)/, "Work", ["submit_workspace_review"]],
	[/^\/dashboard\/workplaces/, "Work", GAP],
	[/^\/dashboard\/websites/, "Websites", GAP],
	[/^\/dashboard\/email\/(delete)$/, "Mail", ["delete_email"]],
	[/^\/dashboard\/email\/unsubscribe/, "Mail", ["unsubscribe_senders"]],
	[/^\/dashboard\/email\/events/, "Mail", ["add_email_events"]],
	[/^\/dashboard\/email\/archive/, "Mail", ["archive_emails"]],
	[/^\/dashboard\/email\/undo-archive/, "Mail", ["unarchive_emails"]],
	[/^\/dashboard\/email\/:uuid\/reply/, "Mail", ["draft_reply"]],
	[/^\/dashboard\/email\/:uuid\/dismiss/, "Mail", ["dismiss_email"]],
	[/propose$/, "Mail", ["file_receipt_email", "file_travel_or_school_email"]],
	[/^\/dashboard\/email\/scan/, "Mail", GAP],
	[/^\/dashboard\/health\/family\/:uuid\/checks\/:check\/mark/, "Family health", GAP],
	[/^\/dashboard\/health\/family\/:uuid\/checks/, "Family health", GAP],
	[/^\/dashboard\/health\/family\/:uuid\/entries\/:entry/, "Family health", GAP],
	[/^\/dashboard\/health\/family/, "Family health", ["log_health_update"]],
	[/^\/dashboard\/health\/(favorites\/:uuid\/log|nutrition)$/, "Nutrition", ["log_food"]],
	[/^\/dashboard\/health\/nutrition\/:uuid$/, "Nutrition", ["update_food_entry", "remove_food_entry"]],
	[/^\/dashboard\/health\/favorites/, "Nutrition", ["change_favorite_food"]],
	[/^\/dashboard\/health\/targets$/, "Nutrition", ["set_nutrition_targets"]],
	[/^\/dashboard\/health\/symptoms$/, "Symptoms", ["log_symptom"]],
	[/^\/dashboard\/health\/symptoms\/:uuid$/, "Symptoms", ["update_symptom", "remove_symptom"]],
	[/^\/dashboard\/health\/blood-pressure$/, "Blood pressure", ["log_blood_pressure"]],
	[/^\/dashboard\/health\/blood-pressure\/week$/, "Blood pressure", ["start_blood_pressure_week", "end_blood_pressure_week"]],
	[/^\/dashboard\/health\/blood-pressure\/:uuid$/, "Blood pressure", ["update_blood_pressure", "remove_blood_pressure"]],
	[/^\/dashboard\/health\/labs\/scan$/, "Labs", PERSON],
	[/^\/dashboard\/health\/labs$/, "Labs", ["add_lab_result"]],
	[/^\/dashboard\/health\/labs\/recheck$/, "Labs", ["set_lab_recheck"]],
	[/^\/dashboard\/health\/labs\/:uuid(?:\/restore)?$/, "Labs", ["update_lab_result", "remove_lab_result"]],
	[/^\/dashboard\/health\/prevention\/setup$/, "Prevention", PERSON],
	[/^\/dashboard\/health\/prevention\/items\/:item$/, "Prevention", ["update_prevention_item"]],
	[/^\/dashboard\/health\/nutrition\/describe/, "Nutrition", ["log_food"]],
	[/^\/dashboard\/health\/nutrition\/scan/, "Nutrition", INTERNAL],
	[/^\/dashboard\/health\/(nutrition|favorites|targets)/, "Nutrition", GAP],
	[/^\/dashboard\/health/, "Training", GAP],
	[/^\/dashboard\/provisions|^\/provisions/, "Groceries and meals", GAP],
	[/^\/dashboard\/news/, "News", GAP],
	[/^\/dashboard\/readiness\/items\/:key\/check$/, "Readiness", ["update_readiness"]],
	[/^\/dashboard\/readiness/, "Readiness", GAP],
	[/^\/dashboard\/safety-checkins/, "Home security", PERSON],
	[/^\/dashboard\/heads-up\/propose/, "Notifications", ["set_heads_up_alerts"]],
	[/^\/dashboard\/heads-up/, "Notifications", INTERNAL],
	[/^\/dashboard\/(incidents\/(test|phone-alert)|texts\/incoming|alert|notifications|inbox)/, "Notifications", INTERNAL],
	[/^\/dashboard\/incidents|^\/dashboard\/places/, "Places", GAP],
	[/^\/dashboard\/texts/, "Texts", GAP],
	[/^\/dashboard\/weather/, "Weather alerts", GAP],
	[/^\/dashboard\/community/, "Community", GAP],
	[/^\/dashboard\/family\/people\/:factUuid\/portrait/, "People", INTERNAL],
	[/^\/dashboard\/family/, "People", GAP],
	[/^\/dashboard\/collections\/items\/:uuid$/, "Lists and trackers", ["update_item", "remove_item"]],
	[/^\/dashboard\/collections/, "Lists and trackers", ["update_item"]],
	[/^\/dreams/, "Dreams", GAP],
	[/^\/projects\/property\/bills/, "Vehicles and taxes", ["record_vehicle_bill", "record_vehicle_notice", "record_property_tax_bill"]],
	[/^\/projects\/property\/(vehicles|taxes)/, "Vehicles and taxes", GAP],
	[/^\/projects\/property\/issues/, "Property issues", GAP],
	[/^\/projects\/property\/security\/stance\/propose/, "Home security", ["set_security_stance"]],
	[/^\/projects\/property\/security\/stance/, "Home security", INTERNAL],
	[/^\/projects\/property\/security\/(zones|rules|subjects|guardian\/protocols)/, "Home security", PERSON],
	[/^\/projects\/property\/security/, "Home security", GAP],
	[/^\/projects\/property\/thermostats|^\/projects\/property$/, "Property", GAP],
	[/^\/projects$/, "Projects", ["add_project"]],
	[/^\/projects\/:uuid$/, "Projects", ["update_project", "close_out_project"]],
	[/^\/projects\/:uuid\/steps\/:stepUuid$/, "Projects", ["update_project_step"]],
	[/^\/projects\/:uuid\/steps$/, "Projects", ["update_project"]],
	[/^\/projects\/:uuid\/sessions/, "Projects", ["schedule_project_work", "record_project_session"]],
	[/^\/projects/, "Projects", GAP],
];

/** Actions with no write route of their own, and the area they belong to. */
const ACTION_AREA = {
	create_calendar_event: "Calendar", update_calendar_event: "Calendar",
	add_google_task: "Tasks", update_google_task: "Tasks", delete_google_task: "Tasks",
	update_grocery_list: "Groceries and meals", set_thermostat: "Property", set_porch_light: "Property",
	say_through_camera: "Home security", look_through_camera: "Home security",
	investigate_code: "Athena herself", fix_code: "Athena herself",
	remind_at_time: "Reminders", remind_at_place: "Reminders",
	define_collection: "Lists and trackers", add_item: "Lists and trackers", archive_collection: "Lists and trackers",
	put_project_session_on_calendar: "Projects", set_guardian_reports: "Home security", set_security_stance: "Home security", set_heads_up_alerts: "Weather alerts", log_kid_food: "Nutrition", media_control: "Music",
};

/**
 * What she can READ per area. chat: "block" = always in the prompt, "sometimes"
 * = when the message is about it, "lookup" = she asks for it. live: "lookup" or
 * "memory" or null. Kept by hand from controllers/gemini.js and services/live.
 */
const READS = {
	Calendar: ["lookup", "lookup"], Mail: ["lookup", "lookup"], "Groceries and meals": ["lookup", "lookup"],
	"Home security": ["lookup (sightings)", "lookup (sightings)"], Memory: ["block + search", "summary only"],
	"Location and heart rate": ["sometimes", "lookup"], "Lists and trackers": ["block", null], Projects: ["block", null],
	"Family health": ["block", null], Community: ["block", null], Work: ["block (workplace names)", null],
	Websites: ["sometimes", null], Reminders: ["block", null], "Weather alerts": ["block (alerts), lookup (forecast)", "lookup (forecast only)"],
	Places: ["block (with Community)", null], Dreams: ["sometimes", null], Property: ["lookup (porch light only)", "lookup (porch light only)"],
	Training: ["lookup (WHOOP)", "lookup (WHOOP)"], Nutrition: ["sometimes", "lookup"], Symptoms: ["sometimes", "lookup"], "Blood pressure": ["sometimes", "lookup"], Labs: ["sometimes", "lookup"],
};

function routes() {
	const out = [];
	for (const [file, mount] of Object.entries(MOUNTS)) {
		const src = fs.readFileSync(path.join(ROOT, "src/routes", `${file}.js`), "utf8");
		for (const m of src.matchAll(/router\.(get|post|put|patch|delete)\(\s*["'`]([^"'`]+)["'`]/g)) {
			out.push({ method: m[1].toUpperCase(), path: `${mount}${m[2] === "/" ? "" : m[2]}` || "/" });
		}
	}
	return out;
}

function build() {
	const registry = require("../src/services/actions/registry");
	const { SOURCE_IDS } = require("../src/services/needsSchema");
	const ids = new Set(registry.ACTIONS.map((a) => a.id));
	const all = routes();
	const writes = all.filter((r) => r.method !== "GET");
	const areas = new Map();
	const area = (name) => areas.get(name) || areas.set(name, { name, covered: [], gap: [], person: [], internal: 0, actions: new Set() }).get(name);
	const unmapped = [];
	const unknownActions = new Set();
	for (const r of writes) {
		const rule = RULES.find(([re]) => re.test(r.path));
		if (!rule) { unmapped.push(r); continue; }
		const a = area(rule[1]);
		const label = `${r.method} ${r.path}`;
		if (rule[2] === GAP) a.gap.push(label);
		else if (rule[2] === PERSON) a.person.push(label);
		else if (rule[2] === INTERNAL) a.internal++;
		else {
			a.covered.push(label);
			for (const id of rule[2]) { if (!ids.has(id)) unknownActions.add(id); a.actions.add(id); }
		}
	}
	for (const [id, name] of Object.entries(ACTION_AREA)) { if (!ids.has(id)) unknownActions.add(id); area(name).actions.add(id); }
	const placed = new Set([...areas.values()].flatMap((a) => [...a.actions]));
	const homeless = [...ids].filter((id) => !placed.has(id));
	return { registry, SOURCE_IDS, all, writes, areas, unmapped, unknownActions: [...unknownActions], homeless };
}

function render(m) {
	const byId = new Map(m.registry.ACTIONS.map((a) => [a.id, a]));
	const list = [...m.areas.values()].sort((a, b) => a.name.localeCompare(b.name));
	const total = (k) => list.reduce((n, a) => n + a[k].length, 0);
	const tell = (id) => `\`${id}\`${byId.get(id).standing === false ? "" : " ✓"}`;
	const read = (a) => READS[a.name] || [null, null];
	const L = [];
	L.push("# What the app can do, and what Athena can do", "");
	L.push("Generated by `node scripts/actionMap.js`; edit RULES there, not this file. ✓ = can be set to run without asking in typed chat.", "");
	L.push(`- **${m.registry.ACTIONS.length} actions** she can take and **${m.SOURCE_IDS.length} lookups** (plus location in live conversation).`);
	L.push(`- **${m.writes.length} ways to change something** through the API: ${total("covered")} have a matching action, **${total("gap")} don't**, ${total("person")} stay with the person (consent, access, safety, money), ${list.reduce((n, a) => n + a.internal, 0)} are plumbing or the kids' game.`);
	L.push("- Chat and live conversation offer the same actions: both use `actions.availableFor`. They do NOT read the same things: typed chat gets background blocks that live conversation never sees.", "");
	L.push("A matching action means she can make the ordinary version of that change, not every field the screen has. Actions also depend on what the person has connected and consented to.", "");
	L.push("## By area", "", "| Area | She can do | Reads in chat | Reads in live | App changes: covered / missing |", "|---|---|---|---|---|");
	for (const a of list) {
		if (!a.actions.size && !a.gap.length) continue;
		const [c, l] = read(a);
		L.push(`| ${a.name} | ${[...a.actions].map(tell).join(", ") || "—"} | ${c || "—"} | ${l || "—"} | ${a.covered.length} / ${a.gap.length} |`);
	}
	L.push("", "## Read in typed chat but not in live", "");
	for (const [name, [c, l]] of Object.entries(READS)) if (c && !l) L.push(`- ${name}`);
	L.push("", "## Missing: in the app, no action", "");
	for (const a of list) if (a.gap.length) L.push(`### ${a.name}`, "", ...a.gap.map((g) => `- \`${g}\``), "");
	L.push("## Stays with the person", "", "Consent, access, approvals, safety switches and money. Giving her any of these is an owner decision.", "");
	for (const a of list) if (a.person.length) L.push(`### ${a.name}`, "", ...a.person.map((g) => `- \`${g}\``), "");
	L.push("## Every action", "", "| Action | What it does | Needs connected | Approval in typed chat |", "|---|---|---|---|");
	for (const x of m.registry.ACTIONS) L.push(`| \`${x.id}\` | ${x.label} | ${x.provider || "—"} | ${x.standing === false ? "every time" : "can be standing"} |`);
	L.push("", "In live conversation, asking out loud is the approval for any of them.", "");
	L.push("## Buttons that run an action directly", "", "One tap in the app is the approval; she can't propose these herself.", "");
	for (const x of m.registry.DIRECT_ACTIONS) L.push(`- \`${x.id}\`: ${x.label}`);
	L.push("");
	L.push("## Every lookup", "", m.SOURCE_IDS.map((s) => `\`${s}\``).join(", ") + ", and `location` (live only)", "");
	if (m.unmapped.length) L.push("## Unmapped", "", ...m.unmapped.map((r) => `- \`${r.method} ${r.path}\``), "");
	return L.join("\n");
}

if (require.main === module) {
	const m = build();
	const problems = [
		...m.unmapped.map((r) => `unmapped route: ${r.method} ${r.path}`),
		...m.homeless.map((id) => `action in no area: ${id}`),
		...m.unknownActions.map((id) => `no such action: ${id}`),
	];
	for (const p of problems) console.error(p);
	if (!process.argv.includes("--check")) { fs.writeFileSync(OUT, render(m)); console.log(`wrote ${path.relative(ROOT, OUT)}`); }
	process.exit(problems.length ? 1 : 0);
}

module.exports = { build };
