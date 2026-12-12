const { requireAdultActor } = require("../helpers/actor");
const symptomLog = require("../services/symptomLog");

/** The person's own symptom history. Adult-only; every call reads or writes the caller's own rows. */

const handler = (what, fn) => async (req, res) => {
	res.set("Cache-Control", "no-store");
	const actor = await requireAdultActor(req, res);
	if (!actor) return;
	try {
		return await fn(actor.profileId, req, res);
	} catch (err) {
		if (err.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ success: false, message: "The symptom log isn't set up on this server yet." });
		if (err.status) return res.status(err.status).json({ success: false, message: err.message });
		console.error(`[symptomLog] ${what} failed:`, err.message);
		return res.status(500).json({ success: false, message: `Could not ${what}.` });
	}
};
const missing = (res) => res.status(404).json({ success: false, message: "Not found." });

module.exports = {
	list: handler("load your symptoms", async (profileId, req, res) => res.json(await symptomLog.list(profileId, { today: req.query.today, days: req.query.days }))),
	add: handler("log that", async (profileId, req, res) => res.status(201).json({ entry: await symptomLog.add(profileId, req.body || {}) })),
	update: handler("save that", async (profileId, req, res) => {
		const entry = await symptomLog.update(profileId, req.params.uuid, req.body || {});
		return entry ? res.json({ entry }) : missing(res);
	}),
	remove: handler("remove that", async (profileId, req, res) => ((await symptomLog.remove(profileId, req.params.uuid)) ? res.json({ removed: true }) : missing(res))),
};
