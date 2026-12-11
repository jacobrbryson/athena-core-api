/**
 * Dreaming — Athena organizing her memories into tables of her own design.
 *
 *   mind.js       athena_mind: her connection, the fact mirror, guard + purge
 *   dream.js      the nightly pass (model rounds + audit trail)
 *   questions.js  what she wants to ask people afterwards
 *   recall.js     what the chat prompt reads back during the day
 *
 * Architecture: docs/architecture/dreaming.md.
 *
 * Off since 2026-12-10 (owner: "not creating value and costing money; we'll
 * revisit later"). Nothing dreams, and nothing from athena_mind or the Dreams
 * log reaches a prompt, unless ATHENA_DREAMING=on. The code and tables stay so
 * turning it back on is one variable.
 */
const mind = require("./mind");
const { dream, pruneAudit } = require("./dream");
const questions = require("./questions");
const recall = require("./recall");

/** Whether dreaming is switched on. Off unless ATHENA_DREAMING=on. */
const enabled = () => String(process.env.ATHENA_DREAMING || "").trim().toLowerCase() === "on";

module.exports = {
	enabled,
	configured: mind.configured,
	dream,
	pruneAudit,
	questions,
	promptBlock: recall.promptBlock,
};
