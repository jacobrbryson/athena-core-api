/**
 * Food log, starred food, target and symptom log actions (owner-authorized
 * 2026-12-12: "Make sure athena can use the new features. Any activity the
 * user can do in the companion app" she does by request). What they accept is
 * decided in services/healthChat.js; each writes only the person's own rows.
 * Corrections and targets always ask; only the symptom log, kept as things
 * happen, may be given a standing approval, and the person grants that.
 */
const { KINDS } = require("../symptomLog");

// Loaded when used: healthChat reaches foodScan, which reaches back here through the model layer.
const chat = () => require("../healthChat");
const records = () => require("../healthRecordsChat");
const base = { provider: null, consentType: "action_authority", reversible: true, standing: false, jsonParams: true };
const NUMBERS =
	"Array of { nutrient, amount }, for ONE serving, only numbers the person said themselves. nutrient is calories, protein_g, carbs_g, fat_g, water_oz, " +
	"fiber_g, sugar_g, sat_fat_g, sodium_mg, potassium_mg, caffeine_mg, alcohol_g, or a vitamin or mineral such as iron_mg.";
const ENTRY = "The logged food, by the name it has in their log. Required.";
const DAY = 'Optional. The day it was logged for: "today" (default), "yesterday", or YYYY-MM-DD.';
const SYMPTOM = `one of ${Object.values(KINDS).filter((n) => n !== "Other").join(", ").toLowerCase()}, or their own few words.`;
const FIELDS = {
	symptom_severity: "Optional. 1 (barely there) to 5 (the worst): their number, or the nearest to how they put it. Omit when they didn't say how bad.",
	symptom_day: 'Optional. The day it started: "today" (default), "yesterday", or YYYY-MM-DD.',
	symptom_time: "Optional. When it started, 24-hour HH:MM, only if they said.",
	symptom_ongoing: "Optional. true when they still have it.",
	symptom_ended_day: "Optional. The day it ended, written like symptom_day. Omit when it's still going.",
	symptom_ended_time: "Optional. When it ended, 24-hour HH:MM, only if they said.",
	symptom_note: "Optional. Anything else in their words (what they took, what set it off). Never your own guess at a cause.",
};
const BP_READINGS = "Array of { systolic, diastolic, pulse }, whole numbers, one per reading taken in that sitting (up to 5); omit pulse if they didn't give it.";
const BP_FIELDS = {
	bp_day: 'Optional. "today" (default), "yesterday", or YYYY-MM-DD.',
	bp_time: "Optional. When it was taken, 24-hour HH:MM, only if they said.",
	bp_arm: 'Optional. "left" or "right", only if they said.',
	bp_note: 'Optional. Anything else in their words ("after coffee", "at the doctor\'s").',
};
const BP_ENTRY = {
	bp_entry: 'Optional. The logged reading they mean, like "118/76". Omit for the latest.',
	bp_entry_day: 'Optional. The day it was logged for: "today", "yesterday" or YYYY-MM-DD.',
};
const LAB_ENTRY = { lab_entry: "The saved test's name. Required.", lab_entry_day: "Optional. The day the blood was drawn, YYYY-MM-DD, to tell it from others." };
const ENTRY_DAY = "Optional. A day they had it, to tell it from others of the same name.";

module.exports = [
	// A parent logging their child's food (owner, 2026-12-17: "Yes, parents
	// only", with the approve card). The child must be one of the parent's own
	// children, checked when proposed and again when it runs; numbers come from
	// the child's own foods or the lookup, never the model. Never standing: it
	// writes to someone else's record.
	{
		...base,
		id: "log_kid_food",
		label: "Log a child's food",
		describe:
			'Log what one of the person\'s OWN children ate or drank to that child\'s food log: "Thomas had a PB&J for lunch", "put down a juice box for Skylar". ' +
			"Only when the parent asks you to log it or is plainly reporting the child's meal for the log.",
		alternatives: "For the person's own food use log_food. A child changes or removes their foods on their own food page, or a parent does on the child's.",
		params: {
			kid: "The child's first name. Required.",
			foods:
				"The foods, up to 6: the exact name of one the child had before when that is what they mean, otherwise the parent's words with the amount (\"half a turkey sandwich\"). Never include calories or macros. Required.",
			food_servings: "Optional. How many servings of each, one number per food in the same order.",
			food_day: 'Optional. "today" (default), "yesterday", or YYYY-MM-DD up to 7 days back.',
			food_again: "true only when they say it's another one of something already logged. Omit otherwise.",
		},
		normalize: async (raw = {}, ctx = {}) => {
			if (!ctx.profileId) throw Object.assign(new Error("A food log needs a person"), { status: 400, code: "invalid_action_params" });
			return require("../foodLog").resolveKid(ctx.profileId, raw);
		},
		summarize: (p) => require("../foodLog").summarize(p),
		sameAs: (earlier, params) => require("../foodLog").sameAs(earlier, params),
		execute: (profileId, p) => require("../foodLog").logKid(profileId, p),
	},
	{
		...base,
		id: "update_food_entry",
		label: "Change a logged food",
		describe: 'Correct a food already in their log: how many servings ("make that lasagna 3 servings"), its name, or a number they give you.',
		alternatives: "To log something new use log_food; to take one out use remove_food_entry.",
		params: {
			food_entry: ENTRY,
			food_day: DAY,
			food_new_servings: "Optional. How many servings they had in all (3, 0.5).",
			food_new_name: "Optional. A new name for it.",
			food_numbers: `Optional. ${NUMBERS}`,
		},
		normalize: async (raw = {}, ctx = {}) => chat().resolveFoodEdit(ctx.profileId, raw),
		summarize: (p) => chat().summarizeFoodEdit(p),
		// 3 servings, then 2, then 3 again is three real changes.
		sameAs: () => false,
		execute: (profileId, p) => chat().applyFoodEdit(profileId, p),
	},
	{
		...base,
		id: "remove_food_entry",
		label: "Remove a logged food",
		describe: "Take a food out of their log because they didn't have it or it was logged twice.",
		params: { food_entry: ENTRY, food_day: DAY },
		normalize: async (raw = {}, ctx = {}) => chat().resolveFoodRemoval(ctx.profileId, raw),
		summarize: (p) => chat().summarizeFoodRemoval(p),
		execute: (profileId, p) => chat().applyFoodRemoval(profileId, p),
	},
	{
		...base,
		id: "change_favorite_food",
		label: "Change favorite foods",
		describe: "Save a food to their favorites, change a favorite's numbers, name or serving size, or remove one. Saving doesn't log it.",
		alternatives: "To log a favorite use log_food.",
		params: {
			favorite_change: '"save", "edit" or "remove". Required.',
			favorite_food: "The food's name: one they logged lately, one of their favorites, or a new one with its numbers. Required.",
			food_new_name: "Optional. A new name for it.",
			food_numbers: `Optional; needed for a food they haven't logged. ${NUMBERS}`,
			favorite_serving: 'Optional. What one serving is ("1 cup").',
		},
		normalize: async (raw = {}, ctx = {}) => chat().resolveFavorite(ctx.profileId, raw),
		summarize: (p) => chat().summarizeFavorite(p),
		sameAs: () => false,
		execute: (profileId, p) => chat().applyFavorite(profileId, p),
	},
	{
		...base,
		id: "set_nutrition_targets",
		label: "Set nutrition and body targets",
		describe: 'Set or clear their daily targets, weekly cardio goal ("cap my sodium at 2,000", "fiber goal 35") or body goals. Only numbers they choose; never pick one for them.',
		params: {
			nutrition_targets:
				"Array of { target, amount }. target is calories, protein_g, carbs_g, fat_g, water_oz, fiber_g, sugar_g, sat_fat_g, sodium_mg, potassium_mg, caffeine_mg, sleep_hours, cardio_minutes (a WEEK, not a day), " +
				"target_weight_lb, target_body_fat_percent, target_lean_mass_lb, or where a body goal started: start_weight_lb, start_body_fat_percent, start_lean_mass_lb. Optional if nutrition_targets_clear is given.",
			nutrition_targets_clear: "Optional. Array of target names to remove.",
		},
		normalize: async (raw = {}, ctx = {}) => chat().resolveTargets(ctx.profileId, raw),
		summarize: (p) => chat().summarizeTargets(p),
		sameAs: () => false,
		execute: (profileId, p) => chat().applyTargets(profileId, p),
	},
	{
		...base,
		id: "log_symptom",
		label: "Log a symptom",
		standing: true,
		describe:
			'Log the person\'s OWN symptom in their private history: "log a headache", "I\'m constipated again, put it down". ' +
			"Only when they ask you to log it or are plainly reporting it for the log. Never diagnose.",
		alternatives: "For someone else in the family, or a watch the family shares with check-ins, use log_health_update.",
		params: { symptom: `What it is: ${SYMPTOM} Required.`, ...FIELDS },
		normalize: async (raw = {}, ctx = {}) => chat().resolveSymptom(ctx.profileId, raw),
		summarize: (p) => chat().summarizeSymptom(p),
		execute: (profileId, p) => chat().applySymptom(profileId, p),
	},
	{
		...base,
		id: "update_symptom",
		label: "Update a logged symptom",
		standing: true,
		describe: 'Change one of their own logged symptoms: it ended ("my headache\'s gone"), got worse, or a detail was wrong.',
		params: {
			symptom_entry: "The logged symptom's name. Required.",
			symptom_entry_day: ENTRY_DAY,
			symptom: `Optional, only to correct what it was: ${SYMPTOM}`,
			...FIELDS,
		},
		normalize: async (raw = {}, ctx = {}) => chat().resolveSymptomEdit(ctx.profileId, raw),
		summarize: (p) => chat().summarizeSymptomEdit(p),
		sameAs: () => false,
		execute: (profileId, p) => chat().applySymptomEdit(profileId, p),
	},
	{
		...base,
		id: "remove_symptom",
		label: "Remove a logged symptom",
		describe: "Take a symptom out of their own history because it was logged by mistake. If it's over, use update_symptom instead.",
		params: { symptom_entry: "The logged symptom's name. Required.", symptom_entry_day: ENTRY_DAY },
		normalize: async (raw = {}, ctx = {}) => chat().resolveSymptomRemoval(ctx.profileId, raw),
		summarize: (p) => chat().summarizeSymptomRemoval(p),
		execute: (profileId, p) => chat().applySymptomRemoval(profileId, p),
	},
	// Blood pressure and lab results (owner-authorized 2026-12-25). Always ask,
	// never standing: the card is where a misheard number is caught.
	{
		...base,
		id: "log_blood_pressure",
		label: "Log blood pressure",
		describe:
			'Log the person\'s OWN blood pressure: "log my blood pressure, 118 over 76, pulse 58". Only numbers they said or read out; never estimate, and never diagnose from one.',
		params: { bp_readings: `${BP_READINGS} Required.`, ...BP_FIELDS },
		normalize: async (raw = {}, ctx = {}) => records().resolvePressure(ctx.profileId, raw),
		summarize: (p) => records().summarizePressure(p),
		execute: (profileId, p) => records().applyPressure(profileId, p),
	},
	{
		...base,
		id: "update_blood_pressure",
		label: "Change a blood pressure reading",
		describe: "Correct one of their own logged blood pressure readings: a number, the day, the time or the note.",
		params: { ...BP_ENTRY, bp_readings: `Optional. All of that sitting's readings as they should be. ${BP_READINGS}`, ...BP_FIELDS },
		normalize: async (raw = {}, ctx = {}) => records().resolvePressureEdit(ctx.profileId, raw),
		summarize: (p) => records().summarizePressureEdit(p),
		sameAs: () => false,
		execute: (profileId, p) => records().applyPressureEdit(profileId, p),
	},
	{
		...base,
		id: "remove_blood_pressure",
		label: "Remove a blood pressure reading",
		describe: "Take one of their own blood pressure readings out of the log because it was wrong or logged twice.",
		params: BP_ENTRY,
		normalize: async (raw = {}, ctx = {}) => records().resolvePressureRemoval(ctx.profileId, raw),
		summarize: (p) => records().summarizePressureRemoval(p),
		execute: (profileId, p) => records().applyPressureRemoval(profileId, p),
	},
	{
		...base,
		id: "start_blood_pressure_week",
		label: "Measure blood pressure for a week",
		describe:
			'Start their 7-day "Measure for a week" plan, with a phone reminder every morning and evening, or change its times while it runs. Ask for the two times if they didn\'t say them.',
		params: {
			bp_morning: "Required. The morning reminder, 24-hour HH:MM.",
			bp_evening: "Required. The evening reminder, 24-hour HH:MM, at least 4 hours later.",
		},
		normalize: async (raw = {}, ctx = {}) => records().resolveWeek(ctx.profileId, raw),
		summarize: (p) => records().summarizeWeek(p),
		execute: (profileId, p) => records().applyWeek(profileId, p),
	},
	{
		...base,
		id: "end_blood_pressure_week",
		label: "End the blood pressure week",
		describe: 'Stop their "Measure for a week" plan and its reminders early. Readings already logged stay.',
		params: {},
		normalize: async (raw = {}, ctx = {}) => records().resolveWeekEnd(ctx.profileId, raw),
		summarize: () => records().summarizeWeekEnd(),
		execute: (profileId) => records().applyWeekEnd(profileId),
	},
	{
		...base,
		id: "add_lab_result",
		label: "Add a lab result",
		describe: 'Save ONE lab result of the person\'s OWN that they tell you: "my ApoB was 82 on Tuesday". Only numbers they said; never diagnose.',
		alternatives: "For a whole report, point them to Health > Labs > Add results, where they can photograph it.",
		params: {
			lab_test: 'The test as they said it ("ApoB", "LDL", "A1c"). Required.',
			lab_value: 'The value they gave, as text, with < or > if they said it. Required.',
			lab_unit: "Optional. The unit, only if they said it.",
			lab_day: 'The day the blood was drawn: "today", "yesterday" or YYYY-MM-DD. Ask when they didn\'t say. Required.',
			lab_range: 'Optional. The lab\'s printed range if they read it out ("0-100", "<201").',
		},
		normalize: async (raw = {}, ctx = {}) => records().resolveLab(ctx.profileId, raw),
		summarize: (p) => records().summarizeLab(p),
		execute: (profileId, p) => records().applyLab(profileId, p),
	},
	{
		...base,
		id: "update_lab_result",
		label: "Correct a lab result",
		describe: "Correct the value or unit of one of their own saved lab results.",
		params: { ...LAB_ENTRY, lab_value: "Optional. The right value, as text.", lab_unit: "Optional. The right unit." },
		normalize: async (raw = {}, ctx = {}) => records().resolveLabEdit(ctx.profileId, raw),
		summarize: (p) => records().summarizeLabEdit(p),
		sameAs: () => false,
		execute: (profileId, p) => records().applyLabEdit(profileId, p),
	},
	{
		...base,
		id: "set_lab_recheck",
		label: "Set when to redo labs",
		describe: 'Set, move or clear the date on their Labs card to have blood work done again by: "I want to retest in March". Only a date they or their doctor chose; ask if they gave none. It shows on the card and sends no reminder.',
		params: {
			lab_recheck_day: "YYYY-MM-DD, still to come. Required unless lab_recheck_clear is true.",
			lab_recheck_clear: "Optional. true to take the date off.",
		},
		normalize: async (raw = {}, ctx = {}) => records().resolveRecheck(ctx.profileId, raw),
		summarize: (p) => records().summarizeRecheck(p),
		sameAs: () => false,
		execute: (profileId, p) => records().applyRecheck(profileId, p),
	},
	{
		...base,
		id: "remove_lab_result",
		label: "Remove a lab result",
		describe: "Take one of their own saved lab results out because it was wrong or isn't theirs.",
		params: LAB_ENTRY,
		normalize: async (raw = {}, ctx = {}) => records().resolveLabRemoval(ctx.profileId, raw),
		summarize: (p) => records().summarizeLabRemoval(p),
		execute: (profileId, p) => records().applyLabRemoval(profileId, p),
	},
	// The prevention checklist (owner's rule, 2026-12-12). Always asks, never standing.
	{
		...base,
		id: "update_prevention_item",
		label: "Update the prevention checklist",
		describe:
			'Record a vaccine or screening the person had on their OWN prevention checklist ("I got my flu shot today", "my last tetanus shot was 2019"), mark one as not for them, or clear what was recorded. Only what they told you; never assume they had one.',
		params: {
			prevention_item: `Required. One of ${require("../preventionCatalog").ITEMS.map((i) => i.id).join(", ")}.`,
			prevention_status: 'Optional. "done" (default), "not_for_me", or "clear" to forget what was recorded.',
			prevention_day: 'The day they had it: "today", "yesterday" or YYYY-MM-DD; a year alone is YYYY-07-01. Ask if they didn\'t say; omit only for a one-time item when they don\'t know.',
			prevention_test: "Only for colon (colonoscopy, stool_dna, stool) and cervical (pap, hpv_test): which test it was.",
		},
		normalize: async (raw = {}, ctx = {}) => require("../preventionChat").resolve(ctx.profileId, raw),
		summarize: (p) => require("../preventionChat").summarize(p),
		sameAs: () => false,
		execute: (profileId, p) => require("../preventionChat").apply(profileId, p),
	},
];
