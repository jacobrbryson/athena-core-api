const express = require("express");
const { requireAuth } = require("../middleware/auth");
const c = require("../controllers/chatImages");

// Images in chat (owner, 2026-11-30). The upload body limit is set in
// server.js, ahead of the global parser.
const router = express.Router();
router.get("/", requireAuth, c.library);
router.post("/", requireAuth, c.upload);
router.get("/:uuid", requireAuth, c.read);
router.get("/:uuid/file", requireAuth, c.file);
router.post("/:uuid/retry", requireAuth, c.retry);
router.delete("/:uuid", requireAuth, c.remove);

module.exports = router;
