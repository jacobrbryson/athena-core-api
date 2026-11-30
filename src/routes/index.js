const express = require("express");

const getOrCreateSession = require("../controllers/session");
const { getMessage, addMessage, waitForReply } = require("../controllers/message");
const { getTopics } = require("../controllers/sessionTopic");
const {
	getLearningMoments,
} = require("../controllers/sessionLearningMoment");
const { validateCode } = require("../controllers/childAuth");
const { validateGuardian, redeemGuardianToken } = require("../controllers/guardianAuth");
const { generateSpeech } = require("../controllers/speech");
const { generateImage } = require("../controllers/image");
const {
	getCurrentMission,
	getMissionFamilies,
	getMissionState,
	postMissionContribute,
	postTrailReportKey,
	postTrailCompleteKey,
	postTrailReset,
	getIndex,
	postIndexReport,
	postIndexClueStart,
	postIndexClueComplete,
	postIndexReset,
} = require("../controllers/mission");
const { listModes } = require("../services/conversationMode");
const profileRouter = require("./profile");
const parentRouter = require("./parent");
const catalogRouter = require("./catalog");
const familyRouter = require("./family");
const consentRouter = require("./consent");
const memoryRouter = require("./memory");
const integrationRouter = require("./integration");
const companionRouter = require("./companion");
const actionsRouter = require("./actions");
const initiativeRouter = require("./initiative");
const locationRouter = require("./location");
const heartRateRouter = require("./heartRate");
const smsRouter = require("./sms");

/**
 * Router factory
 * @param {Map<string, WebSocket>} clients - map of sessionId -> WebSocket
 * @returns {Router}
 */
module.exports = (clients) => {
	const router = express.Router();
	router.use(require("../middleware/access").accessBoundary);
	// Labels post-deploy smoke traffic so it doesn't read as production health.
	// After the access boundary on purpose — it decides nothing about access.
	router.use(require("../middleware/smokeTest"));

	router.get("/session", getOrCreateSession);
	router.get("/session/:sessionId/topic", getTopics);
	router.get("/session/:sessionId/learning-moment", getLearningMoments);
	router.get("/message", getMessage);
	// Hands-free: one held request for her reply instead of polling the transcript.
	router.get("/message/reply", waitForReply);
	router.post("/message", (req, res) => addMessage(req, res, clients));
	// Authenticated Guardian-only neural voice. The proxy forwards the Guardian
	// session JWT in x-user-authorization while keeping the Gemini key private.
	router.post("/speech", generateSpeech);
	// Live conversation (Gemini Live): a locked one-use voice token, her
	// look_up tool, and saving each finished exchange. services/live.
	router.use("/live", require("./live"));

	// Image generation (OpenAI). Behind the same access boundary as every other
	// model call — accessBoundary above has already required Guardian access or
	// an owner grant, and the adapter re-checks at provider dispatch.
	router.post("/image", express.json({ limit: "64kb" }), generateImage);

	// Guardian "Current Mission" panel: per-family onboarding status, scoped to
	// the caller's adventure (derived from the forwarded Guardian session JWT).
	router.get("/mission/current", getCurrentMission);
	router.get("/mission/families", getMissionFamilies);

	// Cooperative missions (Mission 2 "Convergence"): the caller's own piece +
	// live progress, and reporting a family's contribution. Adventure + family
	// are derived from the Guardian session JWT, so the piece can't be spoofed.
	router.get("/mission/state", getMissionState);
	router.post("/mission/contribute", postMissionContribute);

	// Rescue Ratatouille trail mission: report a found decryption key, complete
	// its decryption (reveals the next clue, strictly in order), and the
	// test-only self-reset. Guardian identity comes from the session JWT.
	router.post("/mission/trail/report-key", postTrailReportKey);
	router.post("/mission/trail/complete-key", postTrailCompleteKey);
	router.post("/mission/trail/reset", postTrailReset);

	// Mission 3 "The First Watch": the shared index. Reporting a card code
	// advances the index for EVERY Guardian in the adventure at once, so these
	// read and write adventure-scoped state, not per-guardian state.
	router.get("/mission/index", getIndex);
	router.post("/mission/index/report", postIndexReport);
	router.post("/mission/index/clue/start", postIndexClueStart);
	router.post("/mission/index/clue/complete", postIndexClueComplete);
	router.post("/mission/index/reset", postIndexReset);

	// Public: conversation mode catalog (used by the chat mode switcher).
	router.get("/modes", async (req, res) => {
		try {
			res.json(await listModes());
		} catch (err) {
			console.error("[modes]", err.message);
			res.status(500).json({ success: false, message: "Failed to load modes" });
		}
	});

	// Public: child login-code redeem (proxy mints the JWT after this passes).
	router.post("/auth/child/validate", express.json(), validateCode);

	// Public: Guardian credential validation (proxy mints the JWT after this
	// passes). Returns a generic error on failure — never reveals which part
	// of the credential was wrong.
	router.post("/auth/guardian/validate", express.json(), validateGuardian);

	// Public: redeem a single-use QR login token (proxy mints the JWT after this
	// passes). Same generic-error contract as /validate.
	router.post("/auth/guardian/redeem-token", express.json(), redeemGuardianToken);

	router.use("/profile", profileRouter);
	router.use("/parent", parentRouter);
	router.use("/catalog", catalogRouter);
	router.use("/family", familyRouter);
	router.use("/consent", consentRouter);
	router.use("/actions", actionsRouter);
	router.use("/initiative", initiativeRouter);
	router.use("/location", locationRouter);
	router.use("/place-reminders", require("./placeReminders"));
	router.use("/heart", heartRateRouter);
	router.use("/minecraft", require("./minecraft"));
	// Twilio, which has no session and no device token. It authenticates by
	// signing the request; the controller verifies that before anything else.
	router.use("/sms", smsRouter);
	router.use("/memory", memoryRouter);
	router.use("/attention", require('./attention'));
	router.use("/workouts", require("./workouts"));
	router.use("/finance", require("./finance"));
	router.use("/trading", require("./trading"));
	router.use("/projects", require("./projects"));
	router.use("/work-items", require("./workItems"));
	// Images attached to and made in chat (migration 0131).
	router.use("/chat-images", require("./chatImages"));
	// Companion → Guardians: capabilities, missions and their controls (migration 0103).
	router.use("/guardian-missions", require("./guardianMissions"));
	// Secret Morse messages between people with access (Signal Relay, 11-25).
	router.use("/relay-messages", require("./relayMessages"));
	router.use("/integrations", integrationRouter);
	router.use("/", companionRouter);

	// Optional catch-all
	router.use((req, res) => {
		console.log(`API Service: Received request for ${req.url}`);
		res.status(200).json({
			message: "Data successfully fetched from the main API service.",
			timestamp: new Date().toISOString(),
		});
	});

	return router;
};
