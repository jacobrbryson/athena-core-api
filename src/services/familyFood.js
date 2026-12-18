/**
 * Kids' food logs (owner, 2026-12-17): "open my kids' profiles and log their
 * foods just like I do my own", and the kids log from their own kid Base.
 *
 * A child's log is the same nutrition rows as an adult's, on the child's own
 * profile, so every healthPlan function works on it unchanged. What this file
 * decides is who may reach those rows:
 *   - an adult with a parent role in a family reaches that family's children
 *     (family.getFamilyForProfile: owner, parent or guardian), never a child
 *     in another family;
 *   - a child reaches only their own, and sees it without numbers (kidView):
 *     no calories, macros, nutrients or targets on a child's screen, the
 *     owner's choice. Parents see everything on their view of the child.
 */
const pool = require("../helpers/db");
const { getFamilyForProfile } = require("./family");

const firstName = (name) => String(name || "").trim().split(/\s+/)[0] || "";

/** The children in the family this adult is a parent in, oldest profile first. Empty without one. */
async function kidsOf(profileId) {
	const family = await getFamilyForProfile(profileId);
	if (!family) return [];
	const [rows] = await pool.query(
		`SELECT cp.uuid, cp.display_name, cp.profile_id, p.uuid AS profile_uuid
		 FROM child_profiles cp JOIN profile p ON p.id = cp.profile_id
		 WHERE cp.family_id = ? AND cp.deleted_at IS NULL ORDER BY cp.created_at, cp.id`,
		[family.id],
	);
	return rows.map((r) => ({ uuid: r.uuid, profileUuid: r.profile_uuid, profileId: r.profile_id, name: r.display_name, firstName: firstName(r.display_name) }));
}

/** One of their children, by child_profiles uuid, profile uuid or a person-page key `child:<uuid>`. Null when it isn't theirs. */
async function kidFor(profileId, ref) {
	const key = String(ref || "").trim().replace(/^child:/i, "").toLowerCase();
	if (!/^[0-9a-f-]{36}$/.test(key)) return null;
	return (await kidsOf(profileId)).find((k) => k.uuid.toLowerCase() === key || String(k.profileUuid).toLowerCase() === key) || null;
}

/**
 * One of their children by name ("Thomas", "Thomas Bryson"). Null when none
 * fits; two children with the same first name throw, so the caller asks.
 */
async function kidByName(profileId, name) {
	const wanted = String(name || "").trim().toLowerCase().replace(/'s$/, "");
	if (!wanted) return null;
	const kids = await kidsOf(profileId);
	const full = kids.find((k) => k.name.trim().toLowerCase() === wanted);
	if (full) return full;
	const first = kids.filter((k) => k.firstName.toLowerCase() === wanted);
	if (first.length > 1) throw Object.assign(new Error(`Two children are called ${first[0].firstName}: ${first.map((k) => k.name).join(" or ")}`), { status: 400, code: "invalid_action_params" });
	return first[0] || null;
}

/** Whether this profile is a child's (a live child_profiles row). */
async function isChild(profileId) {
	const [rows] = await pool.query(`SELECT 1 FROM child_profiles WHERE profile_id = ? AND deleted_at IS NULL LIMIT 1`, [profileId]);
	return rows.length > 0;
}

// --- The child's own view: what they ate and drank, no numbers. ------------

const kidFood = (f) => (f ? { uuid: f.uuid, label: f.label, serving: f.serving ?? null } : f);
const kidEntry = (e) =>
	e ? { uuid: e.uuid, eaten_on: e.eaten_on, label: e.label, portions: e.portions ?? 1, water_oz: e.water_oz ?? null, source: e.source, serving: e.serving ?? null, favorite: e.favorite ?? null, created_at: e.created_at } : e;

/** A NutritionDay with every number but water taken out. */
function kidDay(n) {
	if (!n) return n;
	return {
		date: n.date,
		entries: (n.entries || []).map(kidEntry),
		totals: { water_oz: n.totals?.water_oz ?? 0 },
		days: (n.days || []).map((d) => ({ date: d.date, logged: d.logged, totals: { water_oz: d.totals?.water_oz ?? 0 } })),
		favorites: (n.favorites || []).map(kidFood),
		recent: (n.recent || []).map(kidFood),
		dislikes: n.dislikes || [],
	};
}

/** Any answer the food routes give, as a child may see it. Unknown keys are dropped, never passed through. */
function kidView(body) {
	if (!body || typeof body !== "object") return body;
	const out = {};
	if ("nutrition" in body) out.nutrition = kidDay(body.nutrition);
	if ("entry" in body) out.entry = kidEntry(body.entry);
	if ("how" in body) out.how = body.how;
	if ("dislikes" in body) out.dislikes = body.dislikes;
	if ("success" in body) out.success = body.success;
	if ("message" in body) out.message = body.message;
	return out;
}

module.exports = { kidsOf, kidFor, kidByName, isChild, kidView, kidDay, firstName };
