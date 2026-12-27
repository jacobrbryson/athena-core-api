/**
 * update_readiness — owner-authorized 2026-12-27 ("Yes, always ask"). Exactly
 * this one, and never standing.
 *
 * It records one answer about one item already on the family's readiness
 * board, by an adult of that family. It can't add, hide or remove an item,
 * change a goal, touch medicine, or carry a note, so a cash amount or hiding
 * place has nowhere to go.
 */
const readiness = () => require("../readiness");
const rules = require("../readiness/rules");
const invalid = (message) => Object.assign(new Error(message), { status: 400, code: "invalid_action_params" });
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const ALSO = { "co alarms": "co", "co alarm": "co", "co detectors": "co", "smoke and co alarms": "co", fuel: "gas", cash: "cash", heater: "heat", water: "water", "first aid": "first_aid", "first aid kit": "first_aid", food: "shelf_food", blankets: "blankets" };

async function familyOf(profileId) {
	const { familyId } = await require("../memory").resolveProfileId({ profileId });
	if (!familyId) throw invalid("Set up your family first");
	return familyId;
}

async function findItem(familyId, said) {
	const rows = await readiness().rowsOf(familyId);
	const defs = [...rules.ITEMS, ...[...rows.values()].filter((r) => rules.isOwn(r.key)).map((r) => rules.defOf(r.key, r.label))];
	const q = norm(said);
	const def = q && (defs.find((d) => norm(d.key) === q || norm(d.name) === q) || defs.find((d) => d.key === ALSO[q]));
	if (!def) throw invalid(`Which item? The board has ${defs.map((d) => d.name).join(", ")}`.slice(0, 400));
	return { def, row: rows.get(def.key) };
}

const wording = (def, a) => (a.level ? def.words[a.level] : `${a.amount} ${def.unit[a.amount === 1 ? 0 : 1]}${a.working == null ? "" : `, ${a.working} working`}`);

module.exports = [
	{
		id: "update_readiness",
		label: "Update the readiness board",
		provider: null,
		consentType: "action_authority",
		reversible: true,
		standing: false,
		jsonParams: true,
		availableTo: async (profileId) => (await require("../audience").audienceForProfile(profileId)) === "adult",
		describe:
			"Record one answer on the family's readiness board (gas, cash at home, batteries, backup heat, carbon monoxide alarms, water, flashlights, first aid kits, shelf food, blankets, or an item they added). " +
			'Propose it when they tell you they checked, tested, restocked or ran out of one ("I tested the CO alarms", "we have 10 gallons of water"). One item per proposal. ' +
			"Never put an amount of cash or where it's kept in anything.",
		alternatives: "They can tap it on Home → House → Readiness. Medicine dates, goals and new items are changed there.",
		params: {
			readiness_item: "The item's name or [key] from the board. Required.",
			state: "good, low or out, for items that aren't counted.",
			amount: "How many, a whole number, for counted supplies.",
			working: "Flashlights only: how many of them work.",
		},
		async normalize(raw = {}, ctx = {}) {
			const { def, row } = await findItem(await familyOf(ctx.profileId), raw.readiness_item);
			let a;
			try {
				a = readiness().answerFor(def, { level: norm(raw.state) || undefined, amount: raw.amount, working: raw.working }, row);
			} catch (err) {
				throw invalid(err.message);
			}
			return { item: def.key, name: def.name, says: wording(def, a), ...Object.fromEntries(Object.entries(a).filter(([, v]) => v != null)) };
		},
		summarize: (p) => `Readiness board: ${p.name}, checked today. ${p.says}.`.slice(0, 500),
		// Checking the same thing again later is the point of the board.
		sameAs: false,
		async execute(profileId, p) {
			const out = await readiness().check(await familyOf(profileId), p.item, { level: p.level, amount: p.amount, working: p.working }, { profileId, via: "chat" });
			return { ref: `readiness:${out.key}`, detail: out };
		},
	},
];
