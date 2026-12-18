#!/usr/bin/env node
/**
 * Paint the Taste Quest's 100 food pictures ahead of time (owner, 12-17), so a
 * kid never waits on one. Uses provisions.dishImage: low quality, stored once
 * in athena_meal_image by name and shared with meal ideas. Skips any already
 * painted. Four at a time.
 *   node scripts/paintTasteFoods.js
 */
require("dotenv").config({ quiet: true });
const pool = require("../src/helpers/db");
const provisions = require("../src/services/provisions");
const { FOODS } = require("../src/config/tasteFoods");

(async () => {
	const queue = [...FOODS];
	let painted = 0;
	const failed = [];
	const worker = async () => {
		for (let f = queue.shift(); f; f = queue.shift()) {
			try {
				await provisions.dishImage(f.name);
				painted += 1;
				if (painted % 10 === 0) console.log(`${painted}/${FOODS.length}`);
			} catch (err) {
				failed.push(`${f.key}: ${err.message}`);
			}
		}
	};
	await Promise.all([worker(), worker(), worker(), worker()]);
	console.log(`done: ${painted} ready, ${failed.length} failed`);
	for (const f of failed) console.log("  !", f);
	await pool.end?.();
	process.exit(failed.length ? 1 : 0);
})();
