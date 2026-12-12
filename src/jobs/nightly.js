#!/usr/bin/env node
/**
 * Athena's nightly job: memory maintenance, then a self-review of her
 * performance and abilities that ends in an improvement plan.
 *
 *   node src/jobs/nightly.js                 full run
 *   node src/jobs/nightly.js --dry-run       no DB writes; report printed + saved locally
 *   node src/jobs/nightly.js --only review   skip maintenance
 *   node src/jobs/nightly.js --only maintenance
 *   node src/jobs/nightly.js --only dream    just the dream (see services/dreams)
 *   node src/jobs/nightly.js --skip-evals    metrics + plan only (cheaper)
 *   node src/jobs/nightly.js --out <dir>     where to write the Markdown (default reports/self-review)
 *
 * Schedule it once per night (see docs/architecture/nightly-self-review.md):
 * Cloud Run Job + Cloud Scheduler in production, Task Scheduler / cron locally.
 * It runs local-first through the model router, so on a night with Orcwood
 * online the whole review uses idle local GPU, not frontier tokens.
 *
 * Exit code 0 even when individual steps fail (they're recorded in the
 * report); non-zero only if the report itself couldn't be produced.
 */
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const pool = require("../helpers/db");
const llm = require("../services/llm");
const memoryStore = require("../services/memoryStore");
const { startOfLocalDay, DEFAULT_TZ } = require("../services/memoryStore/timeRange");
const actions = require("../services/actions");
const initiative = require("../services/initiative");
const lookRequests = require("../services/lookRequests");
const dreams = require("../services/dreams");
const websites = require("../services/websites");
const { collectMetrics } = require("../services/selfReview/metrics");
const { runEvals } = require("../services/selfReview/evals");
const { ruleFindings, writePlan, fallbackPlan, renderMarkdown } = require("../services/selfReview/plan");

function parseArgs(argv) {
	const args = { dryRun: false, only: null, skipEvals: false, out: path.join(__dirname, "../../reports/self-review") };
	for (let i = 2; i < argv.length; i++) {
		const a = argv[i];
		if (a === "--dry-run") args.dryRun = true;
		else if (a === "--skip-evals") args.skipEvals = true;
		else if (a === "--only") args.only = argv[++i];
		else if (a === "--out") args.out = argv[++i];
	}
	return args;
}

const log = (...m) => console.log(`[nightly ${new Date().toISOString().slice(11, 19)}]`, ...m);

async function step(name, fn, results) {
	const started = Date.now();
	try {
		results[name] = { ok: true, ms: 0, ...(await fn()) };
	} catch (err) {
		results[name] = { ok: false, error: String(err?.message || err).slice(0, 300) };
		log(`step ${name} failed:`, err?.message || err);
	}
	results[name].ms = Date.now() - started;
	log(`step ${name}`, results[name].ok ? "ok" : "FAILED", `(${results[name].ms}ms)`);
}

async function maintenance({ dryRun }) {
	const results = {};
	if (dryRun) return { skipped: "dry run — no memory writes" };

	const audienceFor = Object.assign((id) => memoryStore.audienceForProfile(id), {
		memoryEnabled: (id) => memoryStore.memoryEnabledForProfile(id),
	});
	await step("extraction", () => memoryStore.extractPendingSessions({ audienceFor }), results);
	// People who agreed to be remembered in a group conversation whose page closed before it was read.
	await step("group_voices", () => require("../services/live/group").learn(), results);

	// Reflect on the previous local day.
	await step(
		"reflections",
		async () => {
			const today = startOfLocalDay(new Date(), DEFAULT_TZ);
			const from = new Date(today.getTime() - 86_400_000);
			const profiles = await memoryStore.profilesNeedingReflection(from, today);
			let written = 0;
			for (const profileId of profiles) {
				if (!(await memoryStore.memoryEnabledForProfile(profileId))) continue;
				const audience = await memoryStore.audienceForProfile(profileId);
				if (await memoryStore.reflectOnDay(profileId, { from, to: today, audience }).catch(() => null)) written += 1;
			}
			return { profiles: profiles.length, written };
		},
		results
	);
	await step("consolidation", () => memoryStore.consolidate(), results);
	// News BEFORE the backfill: ingest writes memories whose embeddings happen in
	// the background, so backfilling afterwards catches anything that failed the
	// same night instead of leaving it unsearchable until tomorrow.
	//
	// This is no longer where news is FETCHED — src/jobs/news.js does that all
	// day on each source's own interval. What happens here is the catch-up: any
	// world-scope headline stored today whose memory write failed, plus the
	// seeding of the env-declared house sources. Then the old headlines nobody
	// will look at again are dropped, so news_item stays a working set.
	await step("news", () => memoryStore.ingestNews(), results);
	await step("newsPrune", () => require("../services/news").prune(30), results);
	await step("embeddingBackfill", () => memoryStore.backfillEmbeddings({ limit: 1000 }), results);
	// Retire proposals nobody answered. Cheap, idempotent, and the reason the
	// action table never accumulates rows that read as pending forever — an
	// approvable-looking card from last Tuesday is worse than no card.
	await step("actionExpiry", async () => ({ expired: await actions.expireStale() }), results);
	// Same for nudges nobody answered. An interruption that is still sitting
	// there tomorrow was never an interruption, and leaving it pending would
	// let it surface hours after it stopped being true.
	await step("nudgeExpiry", async () => ({ expired: await initiative.expireStale() }), results);
	// Look requests nobody answered. `pendingFor` already filters on expiry, so a
	// missed run delays tidying, never correctness.
	await step("lookExpiry", async () => ({ expired: await lookRequests.expireStale() }), results);
	// Fold in every outcome the fast path did not see — nudges that were
	// dismissed, and nudges that reached someone and were never answered — so a
	// trigger nobody wants gets quieter on its own instead of waiting for
	// somebody to read a report about it. Runs AFTER expiry so the night's
	// unanswered nudges are already terminal and get counted.
	await step("nudgeAppraisal", () => initiative.sweepAppraisals(), results);
	// Websites: read Search Console and Analytics for every person's sites and
	// store today's snapshot, so the Projects panel and chat answer from numbers
	// that are at most a day old. Read-only; a person whose Google link is gone
	// gets the reconnect message on their sites, not a failed night.
	await step("websites", () => websites.refreshEveryone(), results);
	await step("websitesPrune", async () => ({ pruned: await websites.prune(120) }), results);
	// Uptime: one check of every site, so the Work page's monitors are never
	// more than a day old even when nobody opens it; two weeks of checks kept.
	await step("siteChecks", () => require("../services/siteChecks").checkEveryone(), results);
	await step("siteChecksPrune", async () => ({ pruned: await require("../services/siteChecks").prune(14) }), results);
	// Grocery list: one read of each Keep list Athena has already seen, so a
	// tick on it is noticed within a day even when nobody asks about dinner.
	// Keep never dates items; this read is how "bought" gets a time at all.
	// Camera sightings and their frames are kept 30 days (owner, 2026-10-18).
	await step("sightingsPrune", () => require("../services/sightings").prune(), results);
	await step("nestReadingsPrune", () => require("../services/nestHistory").prune(), results);
	await step("packageWatch", () => require("../services/packageWatch").maintain(), results);
	await step("deliveriesPrune", () => require("../services/deliveries").prune(), results);
	await step("vehicleRecalls", () => require("../services/vehicleRecalls").refreshEveryone(), results);
	await step("smartcar", () => require("../services/connectors/smartcar").syncEveryone(), results);
	await step("keepGroceries", () => require("../services/connectors/googleKeep").observeEveryone(), results);
	// Webull's 2FA token has a fixed ~15-day expiry: renew it three nights
	// ahead so the owner never has to re-run the link script (webull.md).
	await step("webullToken", () => require("../services/connectors/webull").renewEveryone(), results);
	// Trading: measure what each day's signals went on to do (outcome columns
	// only — assessments are never rewritten), refresh daily summaries, prune.
	await step("tradingOutcomes", () => require("../services/trading/outcomes").nightly(), results);
	// Collections past their last day (a Christmas list after Dec 26) leave
	// Home and go to the archive. Reads already hide them; this makes it stick.
	await step("collectionsSweep", () => require("../services/collections").sweep(), results);
	await dreamSteps(results);
	return results;
}

/**
 * Dreaming: Athena reorganizing her memories into her own tables. After
 * extraction and reflection, so tonight's facts are in the mirror she builds
 * from. Then the Dreams log keeps 30 days, and questions nobody answered in
 * their two weeks retire.
 *
 * Off since 2026-12-10 unless ATHENA_DREAMING=on (services/dreams/index.js).
 * While off, the tidy still runs: it retires any question left waiting, so
 * nothing from dreaming is asked after it stopped, and the old log ages out.
 */
async function dreamSteps(results) {
	const on = dreams.enabled();
	if (on) await step("dream", () => dreams.dream({ log }), results);
	else log("dream skipped: dreaming is off (ATHENA_DREAMING is not 'on')");
	await step(
		"dreamTidy",
		async () => ({
			expiredQuestions: on ? await dreams.questions.expireStale() : await dreams.questions.retirePending(),
			prunedQuestions: await dreams.questions.prune(30),
			prunedDreams: await dreams.pruneAudit(30),
		}),
		results
	);
}

async function previousPlan() {
	try {
		const [rows] = await pool.query(
			`SELECT report_date, plan FROM self_review_report ORDER BY report_date DESC LIMIT 1;`
		);
		if (!rows.length) return null;
		const plan = typeof rows[0].plan === "string" ? JSON.parse(rows[0].plan) : rows[0].plan;
		return { date: rows[0].report_date, ...plan };
	} catch {
		return null;
	}
}

/**
 * Recent nights' evals and plans, newest first — so one night's eval failure
 * can be read against its history, and a plan item that keeps coming back
 * unmoved is escalated instead of re-planned.
 */
async function recentReports(before, nights = 7) {
	const parse = (v) => (typeof v === "string" ? JSON.parse(v) : v);
	try {
		const [rows] = await pool.query(
			`SELECT report_date, evals, plan FROM self_review_report WHERE report_date < ? ORDER BY report_date DESC LIMIT ?;`,
			[before, nights]
		);
		return rows.map((r) => ({ date: r.report_date, evals: parse(r.evals), plan: parse(r.plan) }));
	} catch {
		return [];
	}
}

async function review({ dryRun, skipEvals, out }, maintenanceResults) {
	const date = new Date().toLocaleDateString("en-CA", { timeZone: DEFAULT_TZ }); // YYYY-MM-DD
	const status = llm.status();
	log("collecting metrics");
	const metrics = await collectMetrics({ embeddingSpace: status.embeddingSpace });

	let evals = { skipped: true, endpoints: {} };
	if (!skipEvals) {
		log("running capability evals");
		evals = await runEvals().catch((err) => ({ error: err.message, endpoints: {} }));
	}

	const evalHistory = await recentReports(date);
	const findings = ruleFindings({
		metrics,
		evals,
		evalHistory,
		planHistory: evalHistory,
		maintenance: maintenanceResults,
		config: { orcwoodCount: status.orcwood.length },
	});
	const prior = await previousPlan();

	log("writing plan");
	let plan;
	try {
		plan = await writePlan({ metrics, evals, findings, previousPlan: prior, date, evalHistory });
	} catch (err) {
		log("no model could write the plan — using rules only:", err.message);
		plan = fallbackPlan(findings);
	}

	const markdown = renderMarkdown({ date, metrics, evals, findings, plan, maintenance: maintenanceResults });

	fs.mkdirSync(out, { recursive: true });
	const file = path.join(out, `${date}${dryRun ? ".dry-run" : ""}.md`);
	fs.writeFileSync(file, markdown);
	fs.writeFileSync(file.replace(/\.md$/, ".json"), JSON.stringify({ date, metrics, evals, findings, plan }, null, 2));
	log(`report written: ${file}`);

	if (!dryRun) {
		await pool
			.query(
				`INSERT INTO self_review_report (report_date, metrics, evals, plan, markdown, served_by)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE metrics = VALUES(metrics), evals = VALUES(evals), plan = VALUES(plan),
           markdown = VALUES(markdown), served_by = VALUES(served_by), created_at = CURRENT_TIMESTAMP;`,
				// Step results ride along so the System page and the red banner can
				// see a step that "succeeded" with failed: 1 (systemHealth nightlySteps).
				[date, JSON.stringify({ ...metrics, maintenance: maintenanceResults || undefined }), JSON.stringify(evals), JSON.stringify(plan), markdown, String(plan.servedBy || "").slice(0, 80)]
			)
			.then(() => log("report stored in self_review_report"))
			.catch((err) => log("could not store report in DB (file still written):", err.message));
	}
	return { file, markdown };
}

async function main() {
	const args = parseArgs(process.argv);
	log(`starting${args.dryRun ? " (dry run)" : ""}; policy=${llm.status().policy}`);
	await llm.startHealthLoop?.();

	if (args.only === "dream") {
		if (args.dryRun) log("dream skipped: a dream runs real DDL, so there is no dry run");
		else await dreamSteps({});
		await pool.end().catch(() => undefined);
		return;
	}

	let maintenanceResults = null;
	if (args.only !== "review") maintenanceResults = await maintenance(args);
	let result = null;
	if (args.only !== "maintenance") result = await review(args, maintenanceResults);

	// After self-review: Athena drafts missions for the Guardians page. Drafts wait
	// there with no push, and an adult decides. A failure here costs a night's
	// drafts and nothing else.
	if (result && !args.dryRun) {
		await require("../services/guardianMissions/planning")
			.nightly(llm)
			.then((out) => log("mission drafts:", JSON.stringify(out.map((f) => ({ family: f.familyId, saved: f.saved.length, dropped: f.dropped.length, skipped: f.skipped || null })))))
			.catch((err) => log("mission drafts skipped:", err.message));
	}

	// Last, so tonight's report and every step's outcome are in: anything broken
	// goes into the owner's notifications (inbox only, no push).
	if (!args.dryRun) {
		const systemHealth = require("../services/systemHealth");
		await systemHealth
			.getHealth()
			.then((health) => systemHealth.notifyOwner(health))
			.then((n) => log(`system health: ${n} new notification(s)`))
			.catch((err) => log("system health check skipped:", err.message));
	}

	if (result && args.dryRun) console.log(`\n${result.markdown}`);
	await pool.end().catch(() => undefined);
}

if (require.main === module) {
	main()
		.then(() => process.exit(0))
		.catch((err) => {
			console.error("[nightly] fatal:", err);
			process.exit(1);
		});
}

module.exports = { main, parseArgs };
