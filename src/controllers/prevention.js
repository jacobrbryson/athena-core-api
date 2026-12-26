const { requireAdultActor } = require("../helpers/actor");
const prevention = require("../services/prevention");

/** The person's own prevention checklist. Adult-only; every call reads or writes the caller's own rows, and answers with the list. */
const handler = (what, fn) => async (req, res) => {
	res.set("Cache-Control", "no-store");
	const actor = await requireAdultActor(req, res);
	if (!actor) return;
	try {
		if (fn && (await fn(actor.profileId, req)) === false) return res.status(404).json({ success: false, message: "Not found." });
		return res.json(await prevention.list(actor.profileId, { today: req.query.today || req.body?.today }));
	} catch (err) {
		if (err.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ success: false, message: "The prevention checklist isn't set up on this server yet." });
		if (err.status && err.status < 500) return res.status(err.status).json({ success: false, message: err.message });
		console.error(`[prevention] could not ${what}:`, err.code || err.name);
		return res.status(500).json({ success: false, message: `Could not ${what}.` });
	}
};

module.exports = {
	list: handler("load your checklist"),
	setup: handler("save that", (id, req) => prevention.saveSetup(id, req.body || {})),
	save: handler("save that", (id, req) => prevention.save(id, req.params.item, { ...(req.body || {}), source: "manual" })),
	clear: handler("clear that", async (id, req) => { await prevention.clear(id, req.params.item); }),
};
