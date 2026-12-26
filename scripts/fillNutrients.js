/**
 * Fiber and saturated fat for food already logged, marked as estimates
 * (services/nutrientFill.js; new food fills itself as it's logged).
 *
 *   node scripts/fillNutrients.js <profile id>           # shows them, writes nothing
 *   node scripts/fillNutrients.js <profile id> --write   # after migration 0143
 *
 * Only empty numbers are filled, so running it again is safe.
 */
require("dotenv").config({ quiet: true });
const pool = require("../src/helpers/db");
const { fill } = require("../src/services/nutrientFill");

(async () => {
	const profileId = Number(process.argv[2]);
	const write = process.argv.includes("--write");
	if (!Number.isInteger(profileId) || profileId < 1) throw new Error("Give the profile id.");
	const { foods, filled } = await fill(profileId, { limit: 2000, dry: !write });
	for (const f of foods) console.log([f.fiber_g ?? "?", f.sat_fat_g ?? "?", f.calories ?? "-", `x${f.rows}`, f.label, f.serving || ""].join("\t"));
	console.log(`${foods.length} foods, ${foods.reduce((n, f) => n + f.rows, 0)} rows; ${write ? `${filled} filled` : "nothing written"}`);
})()
	.catch((err) => { console.error(err.message); process.exitCode = 1; })
	.finally(() => pool.end());
