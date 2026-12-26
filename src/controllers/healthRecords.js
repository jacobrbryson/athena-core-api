const { requireAdultActor } = require("../helpers/actor");
const bloodPressure = require("../services/bloodPressure");
const pressureWeek = require("../services/pressureWeek");
const labResults = require("../services/labResults");
const labScan = require("../services/labScan");

/** The person's own blood pressure and lab results. Adult-only; every call reads or writes the caller's own rows. */

const handler = (what, fn) => async (req, res) => {
	res.set("Cache-Control", "no-store");
	const actor = await requireAdultActor(req, res);
	if (!actor) return;
	try {
		return await fn(actor.profileId, req, res);
	} catch (err) {
		if (err.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ success: false, message: "Blood pressure and labs aren't set up on this server yet." });
		// `rows`: which results on the check sheet need a look, and why.
		if (err.status && err.status < 500) return res.status(err.status).json({ success: false, message: err.message, ...(err.code ? { code: err.code } : {}), ...(err.rows ? { rows: err.rows } : {}) });
		// Its code only: a database error's message can quote the values.
		console.error(`[healthRecords] could not ${what}:`, err.code || err.name);
		return res.status(500).json({ success: false, message: `Could not ${what}.` });
	}
};
const found = (res, value) => (value ? res.json(value === true ? { ok: true } : value) : res.status(404).json({ success: false, message: "Not found." }));

/** `reminders`: whether a push can reach them, so the app can say when it can't. */
async function weekFor(profileId) {
	const [week, reminders] = await Promise.all([pressureWeek.current(profileId), pressureWeek.reachable(profileId)]);
	return { week, reminders };
}

module.exports = {
	pressures: handler("load your blood pressure", async (id, req, res) => res.json(await bloodPressure.list(id, { today: req.query.today, days: req.query.days }))),
	addPressure: handler("log that", async (id, req, res) => res.status(201).json(await bloodPressure.add(id, req.body || {}))),
	updatePressure: handler("save that", async (id, req, res) => found(res, await bloodPressure.update(id, req.params.uuid, req.body || {}))),
	removePressure: handler("remove that", async (id, req, res) => found(res, await bloodPressure.remove(id, req.params.uuid))),
	pressureWeek: handler("load your week", async (id, req, res) => res.json(await weekFor(id))),
	startPressureWeek: handler("start your week", async (id, req, res) => {
		const { morning, evening, time_zone } = req.body || {};
		await pressureWeek.start(id, { morning, evening, time_zone });
		res.json(await weekFor(id));
	}),
	endPressureWeek: handler("end your week", async (id, req, res) => found(res, await pressureWeek.end(id))),
	labs: handler("load your labs", async (id, req, res) => res.json(await labResults.list(id))),
	scanLabs: handler("read that photo", async (id, req, res) => res.json(await labScan.scan(id, req.body || {}))),
	addLabs: handler("save those results", async (id, req, res) => res.status(201).json(await labResults.add(id, req.body || {}))),
	updateLabs: handler("save those results", async (id, req, res) => found(res, await labResults.update(id, req.params.uuid, req.body || {}))),
	setLabRecheck: handler("save that date", async (id, req, res) => res.json(await labResults.setRecheck(id, req.body?.recheck_on))),
	removeLabs: handler("remove that report", async (id, req, res) => found(res, await labResults.remove(id, req.params.uuid))),
	restoreLabs: handler("bring that report back", async (id, req, res) => found(res, await labResults.restore(id, req.params.uuid))),
};
