#!/usr/bin/env node
/**
 * The owner's food-rating mission, The Great Taste Quest (2026-12-17, to open Friday 12-18 at 9 AM
 * Eastern): Thomas and Skylar each rate the 100 foods in src/config/tasteFoods.js
 * on their tablets, 1-5 stars, "I want to try it!" or "never had it". Each
 * kid's 100th answer finishes their step; both earn the Taste Tester badge.
 *
 * Needs migration 0140_taste_test. With --write it adds two capability rows if
 * they're missing (Athena's "Knows what the kids like to eat", linked to
 * Communication, and the kids' "Taste Tester" skill), saves the mission as an
 * ordinary draft, and sets its start time for the kids' countdown. It still
 * needs an adult to approve it and press Go; the game stays locked until the
 * start time even after Go. Writes nothing without --write.
 *   node scripts/draftTasteTest.js [--write]
 */
require("dotenv").config({ quiet: true });
const { randomUUID } = require("node:crypto");
const pool = require("../src/helpers/db");
const planning = require("../src/services/guardianMissions/planning");
const missions = require("../src/services/guardianMissions");

const FAMILY = 1;
// 9:00 AM Eastern (EST, UTC-5) on Friday 2026-12-18.
const OPENS = "2026-12-18T14:00:00Z";

const CAPS = [
	{ key: "taste", kind: "system", name: "Knows what the kids like to eat", badge: "🍓", ability: "communication",
		description: "Asks the kids how they like 100 foods and uses their answers for meal ideas and their food log." },
	{ key: "taste_tester", kind: "skill", name: "Taste Tester", badge: "🍓", ability: null,
		description: "Rated 100 foods for Athena and picked which new ones to try." },
];

const QUEST = "Athena can't taste anything, so she needs a real expert. Go through 100 foods on your tablet: give each one 1 to 5 stars, or tell her you want to try it. Finish all 100 to earn the Taste Tester badge!";
const STORY = {
	title: "The Great Taste Quest",
	premise: "Athena plans meals and keeps the pantry list, but she has never tasted a single thing. She needs your help to learn which foods you love, which ones you don't, and which ones you're brave enough to try. Rate 100 foods on your tablet to earn the Taste Tester badge.",
	reveal: "You helped Athena learn what you like to eat. Every star you gave went into her notes. Now when she suggests a meal, she thinks about what you like, and the foods on your try list are waiting for a grown-up to say yes.",
};

const kidStep = (key, actor) => ({
	key, phase: "live", actor, proof: "game", capability: "taste", dueMinutes: 14 * 24 * 60, predictMinutes: 60,
	place: "Anywhere, on your tablet",
	instruction: `${actor === "thomas" ? "Thomas" : "Skylar"} rates the 100 foods on their tablet: Base → Your move → Taste Quest. Each answer is 1-5 stars, want to try, or never had it; the step finishes itself at the 100th.`,
	quest: QUEST,
});

const PLAN = {
	title: "The Great Taste Quest",
	goal: "Thomas and Skylar each rate 100 foods 1-5 on their tablets, or mark them as foods they want to try, so Athena learns what they like to eat.",
	reason: "Gives Athena each kid's own food preferences, in their words, for meal ideas, their food logs and the try list a parent sees.",
	purpose: "add",
	capabilities: ["taste"],
	game: { kind: "taste", rounds: 100, players: ["thomas", "skylar"] },
	steps: [kidStep("thomas_tastes", "thomas"), kidStep("skylar_tastes", "skylar")],
	story: STORY,
	passCriteria: [
		{ key: "foods", kind: "all_steps_done", text: "Both kids rated all 100 foods", capability: "taste" },
		{ key: "thomas_badge", kind: "person_steps_done", text: "Thomas is a Taste Tester", actor: "thomas", skill: "taste_tester" },
		{ key: "skylar_badge", kind: "person_steps_done", text: "Skylar is a Taste Tester", actor: "skylar", skill: "taste_tester" },
	],
	safety: { where: "Anywhere, on their own tablet", supervision: "None needed; it's only answering questions", offLimits: "Eating anything to rate it; the try list waits for a grown-up" },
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
	const keys = write ? review.capabilityKeys : [...new Set([...review.capabilityKeys, "taste"])];
	const draft = planning.normalize(PLAN, keys);
	const problems = planning.reviewDraft(draft, { ...review, capabilityKeys: keys, skillKeys: [...new Set([...(review.skillKeys || []), "taste_tester"])] });
	console.log(draft.title, problems.length ? problems : "ok");
	if (!write) console.log("  (dry run: capabilities assumed; nothing saved)");
	if (write && !problems.length) {
		const uuid = await planning.saveDraft(FAMILY, draft, []);
		console.log("  saved", uuid);
		const ref = typeof uuid === "string" ? uuid : uuid?.uuid;
		if (ref) {
			await missions.setPlannedFor(FAMILY, ref, OPENS);
			console.log("  opens", OPENS);
		}
	}
	process.exit(problems.length ? 1 : 0);
})().catch((err) => {
	console.error(err.message);
	process.exit(1);
});
