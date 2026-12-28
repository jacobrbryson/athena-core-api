/**
 * Live conversation (services/live): start a Gemini Live voice session, run
 * her look_up tool, save each finished exchange.
 *
 * Mounted under the access boundary like every other model route, and each
 * call also needs a signed-in profile that owns (or was admitted to) the
 * session — the same check POST /message makes.
 */
const express = require("express");
const live = require("../services/live");
const { look } = require("../services/live/look");
const sessionService = require("../services/session");
const { resolveCallerProfileId } = require("../helpers/callerIdentity");
const { decodeGuardianFromRequest } = require("../helpers/guardianToken");

const router = express.Router();
router.use(express.json({ limit: "64kb" }));

async function sessionFor(req, res) {
	// Guardian (kids' game) sessions keep the old conversation mode.
	if (decodeGuardianFromRequest(req)) {
		res.status(403).json({ success: false, message: "Live conversation is for adults" });
		return null;
	}
	const profileId = await resolveCallerProfileId(req).catch(() => null);
	const sessionId = req.body?.sessionId;
	if (!profileId || typeof sessionId !== "string" || !sessionId.trim()) {
		res.status(400).json({ success: false, message: "A signed-in session is required" });
		return null;
	}
	const session = await sessionService.getAuthorizedSession(sessionId.trim(), { callerProfileId: profileId });
	if (!session) {
		res.status(404).json({ success: false, message: "Session not found" });
		return null;
	}
	return { session, profileId };
}

function timeZoneOf(req) {
	const tz = req.body?.timeZone;
	return typeof tz === "string" ? tz.slice(0, 64) : undefined;
}

router.post("/session", async (req, res) => {
	try {
		const found = await sessionFor(req, res);
		if (!found) return;
		const out = await live.start(found.session, found.profileId, {
			timeZone: timeZoneOf(req),
			// This client plays recorded "let me check" clips itself (an older one doesn't).
			fillers: req.body?.fillers === true,
			// This client has the voice matcher a group conversation needs.
			canGroup: req.body?.canGroup === true,
			room: req.body?.group === true,
			groupId: live.group.idOf(req.body?.groupId),
			// This client can show the person a picture of their screen and ask before sending it.
			screen: req.body?.screen === true,
		});
		res.set("Cache-Control", "no-store");
		res.json(out);
	} catch (err) {
		if (err.status) return res.status(err.status).json({ success: false, code: err.code, message: err.message });
		console.error("[live] start failed:", err.message);
		res.status(502).json({ success: false, message: "Live conversation is unavailable right now" });
	}
});

router.post("/tool", async (req, res) => {
	try {
		const found = await sessionFor(req, res);
		if (!found) return;
		const name = req.body?.name;
		const groupId = live.group.idOf(req.body?.groupId);
		if (name === live.TOOL) {
			const onlyPublic = !!groupId && !(await live.group.mayRead(found.session, found.profileId, groupId, req.body?.voice));
			const phoneLocation = typeof req.body?.location === "string" ? req.body.location : undefined;
			return res.json(await live.lookUp(found.profileId, req.body?.args, { timeZone: timeZoneOf(req), phoneLocation, onlyPublic }));
		}
		// Their spoken request is the approval; `heard` is what they said this turn.
		if (name === live.ACT) {
			const heard = typeof req.body?.heard === "string" ? req.body.heard : "";
			return res.json(await live.act(found.session, found.profileId, req.body?.args, { heard, groupId }));
		}
		res.status(400).json({ success: false, message: "Unknown tool" });
	} catch (err) {
		if (err.status) return res.status(err.status).json({ success: false, message: err.message });
		console.error("[live] tool failed:", err.message);
		res.json({ result: "That failed just now. Say so plainly; don't guess or claim it worked." });
	}
});

// One picture of the window in front, which the person saw and chose to send.
router.post("/look", async (req, res) => {
	try {
		const found = await sessionFor(req, res);
		if (!found) return;
		res.set("Cache-Control", "no-store");
		res.json(await look(found.session, found.profileId, { image: req.body?.image, question: req.body?.question, spoken: req.body?.spoken === true }));
	} catch (err) {
		if (err.status) return res.status(err.status).json({ success: false, message: err.message });
		console.error("[live] look failed:", err.message);
		res.status(502).json({ success: false, message: "I couldn't read that picture just now" });
	}
});

// A client's summary of one conversation (the phone's LiveSession.Stats, the
// browser's few numbers): numbers and labels only, never audio or words,
// logged as `[live] phone report` so a conversation can be diagnosed from the
// server logs. `usage` is Live's token counts, written to llm_call_log.
router.post("/report", async (req, res) => {
	try {
		const found = await sessionFor(req, res);
		if (!found) return;
		const stats = live.cleanReport(req.body?.stats);
		const usage = live.recordUsage(req.body?.usage, { durationMs: stats.durationMs });
		console.info("[live] phone report", JSON.stringify({ session: found.session.uuid, ...stats, ...(usage ? { usage } : {}) }));
		res.json({ ok: true });
	} catch (err) {
		console.error("[live] report failed:", err.message);
		res.status(500).json({ success: false });
	}
});

router.post("/turn", async (req, res) => {
	try {
		const found = await sessionFor(req, res);
		if (!found) return;
		const { heard, said, interrupted, voice } = req.body || {};
		res.json(await live.saveTurn(found.session, found.profileId, { heard, said, interrupted: interrupted === true, groupId: live.group.idOf(req.body?.groupId), voice }));
	} catch (err) {
		console.error("[live] save failed:", err.message);
		res.status(500).json({ success: false, message: "Couldn't save that turn" });
	}
});

/**
 * A group conversation (services/live/group): one stretch of speech, a tap on
 * the voices strip, two letters that were one person, and the end.
 */
function groupRoute(path, run) {
	router.post(`/group/${path}`, async (req, res) => {
		try {
			const found = await sessionFor(req, res);
			if (!found) return;
			const groupId = live.group.idOf(req.body?.groupId);
			if (!groupId) return res.status(400).json({ success: false, message: "Which conversation?" });
			res.set("Cache-Control", "no-store");
			res.json(await run(found, groupId, req.body));
		} catch (err) {
			if (err.status) return res.status(err.status).json({ success: false, message: err.message });
			console.error(`[live] group ${path} failed:`, err.message);
			res.status(500).json({ success: false, message: "That didn't go through" });
		}
	});
}
groupRoute("heard", (f, id, body) => live.groupHeard(f.session, f.profileId, id, body));
groupRoute("voice", (f, id, body) => live.groupTap(f.session, f.profileId, id, body));
groupRoute("merged", (f, id, body) => live.group.merged(f.session, f.profileId, id, body));
groupRoute("end", (f, id) => live.group.learn({ groupId: id, profileId: f.profileId }));

module.exports = router;
