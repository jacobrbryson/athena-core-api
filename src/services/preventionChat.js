/**
 * Keeping the prevention checklist by talking (owner's rule, 2026-12-12: what
 * the app can do, she can do by request). The person's own rows only, always
 * asked, and only what they said they had.
 */
const prevention = require("./prevention");
const catalog = require("./preventionCatalog");
const foodLog = require("./foodLog");

const BACK_DAYS = 366 * 90;
const invalid = (message) => Object.assign(new Error(message), { status: 400, code: "invalid_action_params" });
const IDS = catalog.ITEMS.map((i) => i.id);

async function resolve(profileId, raw = {}, now = new Date()) {
	if (!profileId || !(await foodLog.adult(profileId))) throw invalid("The prevention checklist is for adult accounts");
	const item = catalog.get(String(raw.prevention_item || "").trim().toLowerCase());
	if (!item) throw invalid(`prevention_item is one of ${IDS.join(", ")}`);
	const status = String(raw.prevention_status || "done").trim().toLowerCase();
	if (!["done", "not_for_me", "clear"].includes(status)) throw invalid("prevention_status is done, not_for_me or clear");
	if (status === "clear") return { item: item.id, name: item.name, status };
	const { today } = await foodLog.dayOf(profileId, null, { now });
	const has = (v) => v !== undefined && v !== null && v !== "";
	const body = {
		status, today,
		done_on: status === "done" && has(raw.prevention_day) ? (await foodLog.dayOf(profileId, raw.prevention_day, { now, back: BACK_DAYS })).day : null,
		choice: has(raw.prevention_test) ? String(raw.prevention_test).trim().toLowerCase() : null,
	};
	try {
		const r = prevention.valid(item, body, today);
		return { item: item.id, name: item.name, status, done_on: r.done_on, next_on: r.next_on };
	} catch (err) {
		if (err.status !== 400) throw err;
		throw invalid(item.choices && body.done_on ? `Ask which test it was (prevention_test: ${item.choices.map((c) => `${c.id} = ${c.name}`).join(", ")})` : err.message);
	}
}

function summarize(p) {
	if (p.status === "clear") return `Clear what's recorded for "${p.name}" on your prevention checklist`;
	if (p.status === "not_for_me") return `Mark "${p.name}" as not for you on your prevention checklist`;
	return `Record on your prevention checklist: ${p.name}, ${p.done_on ? `had on ${p.done_on}` : "had it, date unknown"}${p.next_on ? `, next due ${p.next_on}` : ""}`;
}

async function apply(profileId, p) {
	if (p.status === "clear") await prevention.clear(profileId, p.item);
	else await prevention.save(profileId, p.item, { status: p.status, done_on: p.done_on, next_on: p.next_on, source: "chat" });
	return { ref: null, detail: null };
}

module.exports = { resolve, summarize, apply, IDS };
