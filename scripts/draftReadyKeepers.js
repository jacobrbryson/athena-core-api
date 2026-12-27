#!/usr/bin/env node
/**
 * The owner's readiness mission, The Ready Keepers (2026-12-27): Thomas and
 * Skylar each count three kinds of kid-safe supplies on their tablets, and the
 * family's readiness board updates as they go
 * (docs/architecture/readiness-board.md). It opens when an adult presses Go.
 *
 * Needs migration 0148_readiness. With --write it adds two capability rows if
 * they're missing and saves the mission as an ordinary draft, which still needs
 * an adult to approve it and press Go. Writes nothing without --write.
 *   node scripts/draftReadyKeepers.js [--write]
 */
require("dotenv").config({ quiet: true });
const { randomUUID } = require("node:crypto");
const pool = require("../src/helpers/db");
const planning = require("../src/services/guardianMissions/planning");

const FAMILY = 1;

const CAPS = [
	{ key: "readiness", kind: "system", name: "Knows what the family has on hand", badge: "🔦", ability: "investigation",
		description: "Keeps the family readiness list, with counts the kids help take." },
	{ key: "ready_keeper", kind: "skill", name: "Ready Keeper", badge: "🔦", ability: null,
		description: "Counted the family's supplies carefully and reported the real numbers." },
];

const STORY = {
	title: "The Ready Keepers",
	premise: "If the lights went out tonight, would your family be ready? Athena keeps the list, but she can't open a cupboard or click on a flashlight. She needs two careful counters to find out what's really on the shelves.",
	reveal: "You helped Athena learn what your family has on hand. Every number you counted went straight onto your family's list. Now everyone knows what you have, and what to get more of.",
};

const kidStep = (key, actor, things) => ({
	key, phase: "live", actor, proof: "game", capability: "readiness", dueMinutes: 2 * 24 * 60, predictMinutes: 25,
	place: "Inside the house",
	instruction: `${actor === "thomas" ? "Thomas" : "Skylar"} counts the ${things} on their tablet: Base → Your move → Start counting. The step finishes itself when all three are counted.`,
	quest: `Find and count the ${things}. Tell Athena the real number, even if it's zero. That's the helpful part! Add a photo if you like.`,
});

const PLAN = {
	title: "The Ready Keepers",
	goal: "Thomas and Skylar count the family's water, shelf food, first aid kits, flashlights, batteries and blankets, so the readiness board shows what is really in the house.",
	reason: "The readiness board only knows what someone tells it, and none of these supplies have been counted.",
	purpose: "add",
	capabilities: ["readiness"],
	game: { kind: "readiness", players: ["thomas", "skylar"] },
	// Matches shareOf() in services/guardianMissions/readiness.js.
	steps: [kidStep("thomas_counts", "thomas", "drinking water, shelf food and first aid kits"), kidStep("skylar_counts", "skylar", "flashlights, batteries and blankets")],
	story: STORY,
	passCriteria: [
		{ key: "counted", kind: "all_steps_done", text: "Both kids counted their supplies", capability: "readiness" },
		{ key: "thomas_badge", kind: "person_steps_done", text: "Thomas is a Ready Keeper", actor: "thomas", skill: "ready_keeper" },
		{ key: "skylar_badge", kind: "person_steps_done", text: "Skylar is a Ready Keeper", actor: "skylar", skill: "ready_keeper" },
	],
	safety: { where: "Inside the house", supervision: "A grown-up is home and nearby", offLimits: "Medicine and cleaning cupboards, climbing, lifting heavy jugs, opening battery packs, the garage" },
};

async function ensureCapabilities() {
	for (const c of CAPS) {
		await pool.query(
			`INSERT IGNORE INTO athena_gm_capability (uuid, family_id, cap_key, kind, name, description, badge, permission, enabled, audience)
			 VALUES (?, ?, ?, ?, ?, ?, ?, 'free', 1, 'kids_too')`,
			[randomUUID(), FAMILY, c.key, c.kind, c.name, c.description, c.badge],
		);
		if (c.ability) {
			const [[ability]] = await pool.query("SELECT id FROM athena_gm_ability WHERE ability_key = ?", [c.ability]);
			if (ability) await pool.query("INSERT IGNORE INTO athena_gm_capability_ability (cap_key, ability_id, weight) VALUES (?, ?, 1)", [c.key, ability.id]);
		}
	}
}

(async () => {
	const write = process.argv.includes("--write");
	const [[already]] = await pool.query("SELECT uuid, status FROM athena_gm_mission WHERE family_id = ? AND title = ? AND status IN ('proposed','running','paused')", [FAMILY, PLAN.title]);
	if (already) throw new Error(`There's already a "${PLAN.title}" (${already.uuid}, ${already.status}).`);
	if (write) await ensureCapabilities();
	const ctx = await planning.gather(FAMILY);
	const review = planning.contextForReview(ctx);
	const keys = write ? review.capabilityKeys : [...new Set([...review.capabilityKeys, "readiness"])];
	const draft = planning.normalize(PLAN, keys);
	const problems = planning.reviewDraft(draft, { ...review, capabilityKeys: keys, skillKeys: [...new Set([...(review.skillKeys || []), "ready_keeper"])] });
	console.log(draft.title, problems.length ? problems : "ok");
	if (!write) console.log("  (dry run: capabilities assumed; nothing saved)");
	if (write && !problems.length) {
		const uuid = await planning.saveDraft(FAMILY, draft, []);
		console.log("  saved", uuid);
	}
	process.exit(problems.length ? 1 : 0);
})().catch((err) => {
	console.error(err.message);
	process.exit(1);
});
