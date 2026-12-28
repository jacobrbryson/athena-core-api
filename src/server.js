require("dotenv").config();
const express = require("express");
const http = require("http");
const createRouter = require("./routes");
const { startWebSocketServer } = require("./websocket/wsServer");
const config = require("./config");
const llm = require("./services/llm");
const memoryStore = require("./services/memoryStore");

const app = express();
app.set("trust proxy", 1);
// Provider-authenticated ingress: the controller validates WHOOP's signature
// over exact bytes, then only persists work for opted-in, connected owners.
// All model work runs later under that owner's live access context.
app.post('/webhooks/whoop', express.raw({ type: 'application/json', limit: '32kb', inflate: false }), require('./controllers/whoopWebhook').receive);
// Google Nest events via Pub/Sub push: the controller verifies Google's OIDC
// token for the configured subscription account before reading anything.
app.post('/webhooks/nest', express.json({ limit: '96kb' }), require('./controllers/nestWebhook').receive);
// Household Eufy bridge: motion/doorbell/person events with one frame (base64) each.
app.post('/webhooks/eufy', express.json({ limit: '8mb' }), require('./controllers/eufyEvents').receive);
// Guardian Engine dispatch from the athena-incidents job and Cloud Tasks: the
// controller verifies a Google ID token for an allowed service account, and
// the body carries nothing the engine reads (docs/architecture/guardian-engine.md).
app.post('/internal/guardian/dispatch', express.json({ limit: '4kb' }), require('./controllers/guardian').dispatch);
// Trading monitor ticks (Cloud Tasks chain + incidents-job backstop), same
// caller check as the Guardian dispatch (services/trading/monitor.js).
app.post('/internal/trading/tick', express.json({ limit: '4kb' }), require('./controllers/tradingMonitor').tick);
// A Guardians mission step's deadline (services/guardianMissions/runner.js), same caller check.
app.post('/internal/guardian-missions/tick', express.json({ limit: '4kb' }), require('./controllers/guardianMissions').tick);
// One background pass of a company PR review (Cloud Tasks), same caller check.
app.post('/internal/workspace-review/pass', express.json({ limit: '4kb' }), require('./controllers/workspaceReviews').pass);
// The initiative pass: hourly from the incidents job and at booked moments
// from Cloud Tasks (services/initiative/schedule.js), same caller check.
app.post('/internal/initiative/pass', express.json({ limit: '4kb' }), require('./controllers/initiativePass').pass);
// Image-bearing routes (photo memories, camera keyframes, project photos) get a larger body
// limit; everything else keeps the 100kb default. body-parser skips a body
// that is already parsed, so the global parser below is a no-op for these.
app.use(["/memory/photos", "/vision/observe", "/vision/describe", "/projects/:uuid/entries", "/projects/property", "/dashboard/health/nutrition/scan", "/dashboard/health/labs/scan", "/guardian-missions/steps/:uuid/photos", "/guardian-missions/my-steps/:uuid/photo", "/guardian-missions/kid/steps/:uuid/photo", "/guardian-missions/kid/readiness/items", "/guardian-missions/kid/ispy/rounds", "/guardian-missions/kid/ispy/athena", "/guardian-missions/ispy-demo/guess", "/guardian-missions/ispy-demo/pick", "/guardian-missions/ispy-demo/clue"], express.json({ limit: "8mb" }));
// An image attached in chat: 8 MB, base64-encoded.
app.use('/chat-images', express.json({ limit: '12mb' }));
app.use('/dashboard/family/people/:factUuid/portrait', express.json({ limit: '200kb' }));
// Up to six photos of the pantry or fridge at once (ProvisionsScan), base64-encoded.
app.use('/provisions/scan', express.json({ limit: '12mb' }));
// One stretch of speech from a group conversation: 20 s of 16 kHz audio, base64-encoded.
app.use('/live/group/heard', express.json({ limit: '1200kb' }));
// One picture of an adult's PC screen (services/live/look).
app.use('/live/look', express.json({ limit: '3mb' }));
// Routes whose own limit is a little over the default. Set here too, since the
// parser below runs before theirs; after the image routes, so those keep 8mb.
app.use('/dashboard/workplaces/:uuid/pull-request/propose', express.json({ limit: '180kb' }));
app.use('/dashboard/incidents/places/:uuid', express.json({ limit: '200kb' }));
app.use(['/dashboard/community/door-rounds/:uuid/sync', '/heart/minutes'], express.json({ limit: '256kb' }));
app.use('/projects', express.json({ limit: '128kb' }));
// Chats a linked Windows PC held while it was offline, up to 20 at a time.
app.use('/devices/sync', express.json({ limit: '512kb' }));
app.use(express.json());

// Keep fact embeddings in sync with every writer, and watch Orcwood health.
memoryStore.start();
llm.startHealthLoop();

const server = http.createServer(app);
const clients = startWebSocketServer(server);

app.use("/", createRouter(clients));

const port = process.env.PORT || config.API_PORT;
server.listen(port, () => {
	console.log(`API + WS server running on port ${port}`);
});
