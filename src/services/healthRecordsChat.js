/**
 * Logging blood pressure and lab results from a conversation
 * (owner-authorized 2026-12-25). The same writes the app makes, to the
 * person's own rows only.
 *
 * resolve* turns untrusted params into vouched-for ones, and the card says
 * every number back, because "118" and "180" sound alike. Anything that could
 * mean two things is refused with the choices so she asks. Adult-only.
 */
const bloodPressure = require("./bloodPressure");
const pressureWeek = require("./pressureWeek");
const labResults = require("./labResults");
const labMarkers = require("./labMarkers");
const foodLog = require("./foodLog");

const BACK_DAYS = 366;
const LAB_BACK_DAYS = 366 * 30;
const invalid = (message) => Object.assign(new Error(message), { status: 400, code: "invalid_action_params" });
const gone = (what) => Object.assign(new Error(`That ${what} is no longer there`), { status: 404 });
const given = (v) => v !== undefined && v !== null && v !== "";
const words = (v, max) => (typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : null);

async function adultOnly(profileId) {
	if (!profileId || !(await foodLog.adult(profileId))) throw invalid("Blood pressure and labs are for adult accounts");
}
/** Service validation errors are the model's to fix; anything else is a real failure. */
function checked(fn) {
	try {
		return fn();
	} catch (err) {
		throw err.status === 400 ? invalid(err.message) : err;
	}
}
const dayOf = async (profileId, raw, now, back) => (await foodLog.dayOf(profileId, raw, { now, back })).day;

// --- Blood pressure ------------------------------------------------------------

/** [{ systolic, diastolic, pulse }], numbers only. */
function readingsOf(raw) {
	const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : [];
	return list.map((r) => ({ systolic: r?.systolic, diastolic: r?.diastolic, pulse: r?.pulse ?? null }));
}
const sittingSays = (s) => [
	s.readings.map((r) => bloodPressure.says(r)).join("; then "),
	`${s.taken_on}${s.taken_time ? ` ${s.taken_time}` : ""}`,
	s.arm ? `${s.arm} arm` : null, s.notes ? `"${s.notes}"` : null,
].filter(Boolean).join(", ");
/** The warning rides on the card itself: it can't wait for an approval. */
const withWarning = (says, readings) => {
	const warning = bloodPressure.warningFor(readings);
	// A summary holds 500 characters; a long note gives way, never the warning.
	return warning ? `${says.slice(0, 498 - warning.length)}. ${warning}` : says.slice(0, 500);
};

async function pressureFields(profileId, raw, now) {
	const out = {};
	if (given(raw.bp_readings)) out.readings = readingsOf(raw.bp_readings);
	if (given(raw.bp_day)) out.taken_on = await dayOf(profileId, raw.bp_day, now, BACK_DAYS);
	if (given(raw.bp_time)) out.taken_time = String(raw.bp_time).trim();
	if (given(raw.bp_arm)) out.arm = String(raw.bp_arm).trim().toLowerCase();
	const note = words(raw.bp_note, 500);
	if (note) out.notes = note;
	return out;
}

async function resolvePressure(profileId, raw = {}, now = new Date()) {
	await adultOnly(profileId);
	const today = await dayOf(profileId, null, now, 0);
	const fields = await pressureFields(profileId, raw, now);
	return checked(() => bloodPressure.valid({ taken_on: today, ...fields }));
}
const summarizePressure = (p) => withWarning(`Log blood pressure ${sittingSays(p)}`, p.readings);
async function applyPressure(profileId, p) {
	const { sitting, warning } = await bloodPressure.add(profileId, { ...p, source: "chat" });
	return { ref: sitting.uuid, detail: warning };
}

async function findPressure(profileId, raw, now) {
	await adultOnly(profileId);
	const today = await dayOf(profileId, null, now, 0);
	const { sittings } = await bloodPressure.list(profileId, { today });
	if (!sittings.length) throw invalid("No blood pressure is logged");
	let hits = sittings;
	if (given(raw.bp_entry_day)) {
		const day = await dayOf(profileId, raw.bp_entry_day, now, BACK_DAYS);
		hits = hits.filter((s) => s.taken_on === day);
	}
	const reading = /(\d{2,3})\s*(?:\/|over)\s*(\d{2,3})/i.exec(String(raw.bp_entry || ""));
	if (reading) hits = hits.filter((s) => [s, ...s.readings].some((r) => r.systolic === Number(reading[1]) && r.diastolic === Number(reading[2])));
	// "Fix that last one": with nothing to tell them apart by, the newest.
	else if (!given(raw.bp_entry_day)) hits = hits.slice(0, 1);
	const says = (list) => list.slice(0, 8).map((s) => `${s.systolic}/${s.diastolic} on ${s.taken_on}${s.taken_time ? ` ${s.taken_time}` : ""}`).join("; ");
	if (!hits.length) throw invalid(`No logged reading fits that. Logged: ${says(sittings)}`);
	if (hits.length > 1) throw invalid(`There are several: ${says(hits)}. Ask which one`);
	return hits[0];
}
const entrySays = (s) => `${s.systolic}/${s.diastolic} from ${s.taken_on}`;

async function resolvePressureEdit(profileId, raw = {}, now = new Date()) {
	const s = await findPressure(profileId, raw, now);
	const changes = await pressureFields(profileId, raw, now);
	if (!Object.keys(changes).length) throw invalid("Say what to change about it");
	const { uuid, taken_on, taken_time, arm, notes, readings } = s;
	const after = checked(() => bloodPressure.valid({ taken_on, taken_time, arm, notes, readings, ...changes }));
	return { uuid, was: entrySays(s), changes, after };
}
const summarizePressureEdit = (p) => withWarning(`Change blood pressure ${p.was} to ${sittingSays(p.after)}`, p.after.readings);
async function applyPressureEdit(profileId, p) {
	const done = await bloodPressure.update(profileId, p.uuid, p.changes);
	if (!done) throw gone("reading");
	return { ref: p.uuid, detail: done.warning };
}
async function resolvePressureRemoval(profileId, raw = {}, now = new Date()) {
	const s = await findPressure(profileId, raw, now);
	return { uuid: s.uuid, was: entrySays(s) };
}
const summarizePressureRemoval = (p) => `Remove blood pressure ${p.was}`;
async function applyPressureRemoval(profileId, p) {
	if (!(await bloodPressure.remove(profileId, p.uuid))) throw gone("reading");
	return { ref: p.uuid, detail: null };
}

/** "Remind me to check my blood pressure for a week": their two times, said back on the card. */
async function resolveWeek(profileId, raw = {}, now = new Date()) {
	await adultOnly(profileId);
	const said = { morning: String(raw.bp_morning ?? "").trim(), evening: String(raw.bp_evening ?? "").trim() };
	checked(() => pressureWeek.times(said));
	const running = await pressureWeek.current(profileId, { now });
	return { ...said, changing: !!running && !running.finished };
}
const summarizeWeek = (p) => {
	const at = `${pressureWeek.clock12(p.morning)} and ${pressureWeek.clock12(p.evening)}`;
	return p.changing ? `Change your blood pressure week's reminders to ${at}` : `Start a week of measuring your blood pressure, with a reminder at ${at} each day for 7 days`;
};
async function applyWeek(profileId, p) {
	const week = await pressureWeek.start(profileId, { morning: p.morning, evening: p.evening });
	return { ref: week?.uuid ?? null, detail: week ? `It runs ${week.starts_on} to ${week.ends_on}.` : null };
}
async function resolveWeekEnd(profileId, _raw = {}, now = new Date()) {
	await adultOnly(profileId);
	if (!(await pressureWeek.current(profileId, { now }))) throw invalid("They aren't on a blood pressure week");
	return { end: true };
}
const summarizeWeekEnd = () => "End your blood pressure week and its reminders. The readings stay in your log";
async function applyWeekEnd(profileId) {
	if (!(await pressureWeek.end(profileId))) throw gone("blood pressure week");
	return { ref: null, detail: null };
}

// --- Lab results -----------------------------------------------------------------

const cautionOf = (problems) => problems.filter((x) => !x.must).map((x) => x.reason).join(" ") || null;
const mustOf = (problems) => {
	const must = problems.find((x) => x.must);
	if (must) throw invalid(must.reason);
};

async function resolveLab(profileId, raw = {}, now = new Date()) {
	await adultOnly(profileId);
	const name = words(raw.lab_test, 120);
	if (!name) throw invalid("Say which test (lab_test)");
	if (!given(raw.lab_day)) throw invalid("Ask what day the blood was drawn (lab_day)");
	const day = await dayOf(profileId, raw.lab_day, now, LAB_BACK_DAYS);
	const said = words(raw.lab_unit, 30);
	let unit = said;
	if (!unit) {
		// Lp(a) comes in two units that can't be converted, so it's never assumed.
		if (/^(?:lp a|lpa|lipoprotein(?: little)? a)$/.test(labMarkers.normName(name))) throw invalid("Ask whether the Lp(a) is in nmol/L or mg/dL (lab_unit)");
		unit = labMarkers.match(name, null)?.unit || null;
	}
	const row = { name, value: String(raw.lab_value ?? ""), unit, range: words(raw.lab_range, 60) };
	const { row: clean, problems } = labResults.read(row, await labResults.historyFor(profileId, day));
	mustOf(problems);
	return { ...row, collected_on: day, shown: `${labMarkers.get(clean.marker)?.name || name} ${row.value}${unit ? ` ${unit}` : ""}`, unit_assumed: !said && !!unit, caution: cautionOf(problems) };
}
const summarizeLab = (p) => [`Add to your lab results: ${p.shown}, drawn ${p.collected_on}${p.unit_assumed ? " (I assumed the unit)" : ""}`, p.caution].filter(Boolean).join(". ").slice(0, 500);
async function applyLab(profileId, p) {
	await labResults.addResult(profileId, p.collected_on, { name: p.name, value: p.value, unit: p.unit, range: p.range });
	return { ref: null, detail: null };
}

async function findLab(profileId, raw, now) {
	await adultOnly(profileId);
	const name = words(raw.lab_entry, 120);
	if (!name) throw invalid("Say which saved result (lab_entry)");
	const wanted = labMarkers.normName(name);
	const ids = new Set(labMarkers.MARKERS.filter((m) => [m.name, ...m.aliases].some((n) => labMarkers.normName(n) === wanted)).map((m) => m.id));
	const all = (await labResults.reports(profileId)).flatMap((p) => p.results.map((r) => ({ ...r, on: p.collected_on })));
	let hits = all.filter((r) => ids.has(r.marker) || [r.name, r.printed_name].some((n) => labMarkers.normName(n) === wanted));
	if (!hits.length) throw invalid(`No saved result is called "${name}". Saved: ${[...new Set(all.map((r) => r.name))].slice(0, 40).join(", ") || "none"}`);
	if (given(raw.lab_entry_day)) {
		const day = await dayOf(profileId, raw.lab_entry_day, now, LAB_BACK_DAYS);
		hits = hits.filter((r) => r.on === day);
		if (!hits.length) throw invalid(`No ${name} is saved for ${day}`);
	}
	if (hits.length > 1) throw invalid(`There are several: ${hits.slice(0, 8).map((r) => `${labResults.shown(r)} on ${r.on}`).join("; ")}. Ask which day`);
	return hits[0];
}
const labSays = (r) => `${r.name} ${r.printed_value}${r.printed_unit ? ` ${r.printed_unit}` : ""} from ${r.on}`;

async function resolveLabEdit(profileId, raw = {}, now = new Date()) {
	const r = await findLab(profileId, raw, now);
	const value = given(raw.lab_value) ? String(raw.lab_value) : null;
	const unit = words(raw.lab_unit, 30);
	if (value === null && !unit) throw invalid("Say the right value or unit");
	const row = { marker: r.marker, name: r.printed_name, value: value ?? r.printed_value, unit: unit ?? r.printed_unit, range: null };
	const { problems } = labResults.read(row);
	mustOf(problems);
	return { uuid: r.uuid, was: labSays(r), value, unit, to: `${row.value}${row.unit ? ` ${row.unit}` : ""}`, caution: cautionOf(problems) };
}
const summarizeLabEdit = (p) => [`Change your saved ${p.was} to ${p.to}`, p.caution].filter(Boolean).join(". ").slice(0, 500);
async function applyLabEdit(profileId, p) {
	if (!(await labResults.updateResult(profileId, p.uuid, { value: p.value, unit: p.unit }))) throw gone("result");
	return { ref: p.uuid, detail: null };
}
async function resolveLabRemoval(profileId, raw = {}, now = new Date()) {
	const r = await findLab(profileId, raw, now);
	return { uuid: r.uuid, was: labSays(r) };
}
const summarizeLabRemoval = (p) => `Remove your saved ${p.was}`;
async function applyLabRemoval(profileId, p) {
	if (!(await labResults.removeResult(profileId, p.uuid))) throw gone("result");
	return { ref: p.uuid, detail: null };
}

/** "Remind me on the Labs card to retest in March": a day they chose, or their doctor did. */
async function resolveRecheck(profileId, raw = {}, now = new Date()) {
	await adultOnly(profileId);
	if (raw.lab_recheck_clear === true || raw.lab_recheck_clear === "true") return { on: null };
	if (!given(raw.lab_recheck_day)) throw invalid("Ask what day they want to test again by (lab_recheck_day)");
	return { on: checked(() => labResults.recheckDay(String(raw.lab_recheck_day).trim(), now)) };
}
const summarizeRecheck = (p) => (p.on ? `Show "recheck by ${p.on}" on your Labs card (no reminder is sent)` : "Take the recheck date off your Labs card");
async function applyRecheck(profileId, p) {
	await labResults.setRecheck(profileId, p.on);
	return { ref: null, detail: null };
}

module.exports = {
	resolveRecheck, summarizeRecheck, applyRecheck,
	resolvePressure, summarizePressure, applyPressure, resolvePressureEdit, summarizePressureEdit, applyPressureEdit,
	resolvePressureRemoval, summarizePressureRemoval, applyPressureRemoval,
	resolveWeek, summarizeWeek, applyWeek, resolveWeekEnd, summarizeWeekEnd, applyWeekEnd,
	resolveLab, summarizeLab, applyLab, resolveLabEdit, summarizeLabEdit, applyLabEdit, resolveLabRemoval, summarizeLabRemoval, applyLabRemoval,
};
