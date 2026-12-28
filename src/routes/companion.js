const express = require("express");
const companion = require("../controllers/companion");
const { requireAuth, requireAuthOrDevice } = require("../middleware/auth");

/**
 * Companion platform routes: model router status + device manifest, paired
 * devices, and camera perception. Memory v2 lives under /memory.
 */
const router = express.Router();

// Inherits the global access boundary, then authenticates and resolves the
// adult caller. No caller-supplied profile or provider URL is accepted.
router.get('/dashboard', requireAuth, require('../controllers/dashboard').summary);
// Hands-free: the phone's timing of each turn, stage by stage. Logged, not
// stored, and never the person's words (controllers/handsFree.js).
router.post('/handsfree/turn', requireAuth, express.json({ limit: '4kb' }), require('../controllers/handsFree').recordTurn);
router.get('/dashboard/priority', requireAuth, require('../controllers/dashboard').priority);
router.get('/dashboard/task-targets', requireAuth, require('../controllers/dashboard').taskTargets);
router.get('/system/twilio-billing', requireAuth, require('../controllers/system').twilioBillingStatus);
router.get('/system/openai-billing', requireAuth, require('../controllers/system').openaiBillingStatus);
router.get('/system/gcp-billing', requireAuth, require('../controllers/system').gcpBillingStatus);
router.get('/system/health', requireAuth, require('../controllers/system').healthStatus);
router.get('/system/time-saved', requireAuth, require('../controllers/system').timeSavedStatus);
router.get('/system/installations', requireAuth, require('../controllers/system').installationsStatus);
// The Dreams log: what Athena did in her own database overnight, told plainly
// and as a dream. Read-only; statements leave redacted (services/dreams/redact).
router.get('/dreams', requireAuth, require('../controllers/dreams').list);
router.get('/dreams/latest', requireAuth, require('../controllers/dreams').latest);
router.get('/dreams/questions', requireAuth, require('../controllers/dreams').questions);
router.post('/dreams/questions/:uuid/dismiss', requireAuth, require('../controllers/dreams').dismissQuestion);
router.get('/dreams/:uuid', requireAuth, require('../controllers/dreams').night);
router.get('/dreams/:uuid/image', requireAuth, require('../controllers/dreams').picture);
// Family → Provisions: the Keep list read as stock, restock estimates, and
// meal ideas with a painted picture per dish (services/provisions). Read-only
// toward Keep; list changes stay on the update_grocery_list approval card.
router.get('/provisions', requireAuth, require('../controllers/provisions').summary);
router.post('/provisions/ideas/refresh', requireAuth, require('../controllers/provisions').refreshIdeas);
router.put('/provisions/ideas/:uuid/saved', requireAuth, express.json({ limit: '1kb' }), require('../controllers/provisions').saveIdea);
router.get('/provisions/ideas/:uuid/image', requireAuth, require('../controllers/provisions').ideaImage);
// Photo inventory: up to six downscaled photos of one place, read by the
// vision model and never stored (services/provisions/scan.js).
router.post('/provisions/scan', requireAuth, express.json({ limit: '12mb' }), require('../controllers/provisions').scan);
router.delete('/provisions/seen/:uuid', requireAuth, require('../controllers/provisions').removeSeen);
// News: the watch list is the person's, the interval is Athena's. There is no
// route for setting an interval by hand, by design — see services/news.
router.get('/dashboard/news', requireAuth, require('../controllers/dashboard').newsFeed);
router.get('/dashboard/news/sources', requireAuth, require('../controllers/dashboard').newsSources);
router.put('/dashboard/news/sources', requireAuth, express.json({ limit: '20kb' }), require('../controllers/dashboard').newsSources);
router.patch('/dashboard/news/sources/:uuid', requireAuth, express.json({ limit: '4kb' }), require('../controllers/dashboard').patchNewsSource);
router.delete('/dashboard/news/sources/:uuid', requireAuth, require('../controllers/dashboard').deleteNewsSource);
router.post('/dashboard/news/check', requireAuth, require('../controllers/dashboard').checkNews);

// Nearby emergencies: the places watched for 911 calls (home, family homes),
// and what is active near them. Delivery is the athena-incidents job.
router.get('/dashboard/incidents', requireAuth, require('../controllers/nearbyIncidents').nearby);
router.get('/dashboard/alert', requireAuth, require('../controllers/nearbyIncidents').alert);
// The readiness board (docs/architecture/readiness-board.md): adults only; the click is the change.
const readiness = require('../controllers/readiness');
router.get('/dashboard/readiness', requireAuth, readiness.overview);
router.post('/dashboard/readiness/items', requireAuth, express.json({ limit: '1kb' }), readiness.addItem);
router.post('/dashboard/readiness/items/:key/check', requireAuth, express.json({ limit: '2kb' }), readiness.check);
router.patch('/dashboard/readiness/items/:key', requireAuth, express.json({ limit: '1kb' }), readiness.settings);
router.delete('/dashboard/readiness/items/:key', requireAuth, readiness.removeItem);
router.get('/dashboard/readiness/items/:key/photo', requireAuth, readiness.photo);
router.post('/dashboard/readiness/medicines', requireAuth, express.json({ limit: '1kb' }), readiness.saveMedicine);
router.put('/dashboard/readiness/medicines/:uuid', requireAuth, express.json({ limit: '1kb' }), readiness.saveMedicine);
router.delete('/dashboard/readiness/medicines/:uuid', requireAuth, readiness.removeMedicine);
// Security stance on Home, the household safety check-in, and heads-up alerts.
router.get('/dashboard/security-stance', requireAuth, require('../controllers/securityStance').home);
router.post('/dashboard/safety-checkins/:uuid/reply', requireAuth, express.json({ limit: '1kb' }), require('../controllers/securityStance').respond);
router.get('/dashboard/heads-up', requireAuth, require('../controllers/securityStance').alerts);
router.post('/dashboard/heads-up/propose', requireAuth, express.json({ limit: '1kb' }), require('../controllers/securityStance').proposeAlerts);
router.post('/dashboard/heads-up/not-now', requireAuth, express.json({ limit: '1kb' }), require('../controllers/securityStance').declineAlerts);
router.post('/dashboard/heads-up/:uuid/react', requireAuth, express.json({ limit: '1kb' }), require('../controllers/securityStance').reactAlerts);
router.post('/dashboard/alert/ack', requireAuth, express.json({ limit: '2kb' }), require('../controllers/nearbyIncidents').acknowledgeAlert);
// "Acknowledge" on a phone notification — the Android app, with its device token.
router.post('/dashboard/notifications/:uuid/ack', requireAuthOrDevice, express.json({ limit: '1kb' }), require('../controllers/nearbyIncidents').acknowledgePush);
// The notification inbox: every push is kept here until acknowledged.
router.get('/dashboard/inbox', requireAuth, require('../controllers/notifications').list);
router.post('/dashboard/inbox/ack-all', requireAuth, express.json({ limit: '1kb' }), require('../controllers/notifications').acknowledgeAll);
router.post('/dashboard/inbox/:uuid/ack', requireAuth, express.json({ limit: '1kb' }), require('../controllers/notifications').acknowledge);
router.get('/dashboard/incidents/places', requireAuth, require('../controllers/nearbyIncidents').listPlaces);
router.put('/dashboard/incidents/places', requireAuth, express.json({ limit: '4kb' }), require('../controllers/nearbyIncidents').savePlace);
router.patch('/dashboard/incidents/places/:uuid', requireAuth, express.json({ limit: '200kb' }), require('../controllers/nearbyIncidents').updatePlace);
router.delete('/dashboard/incidents/places/:uuid', requireAuth, require('../controllers/nearbyIncidents').removePlace);
router.get('/dashboard/incidents/geocode', requireAuth, require('../controllers/nearbyIncidents').lookupAddress);
// Test PulsePoint / weather alert: a made-up call at their own place, pushed.
router.post('/dashboard/incidents/test', requireAuth, express.json({ limit: '1kb' }), require('../controllers/nearbyIncidents').testAlert);
// The phone forwarding PulsePoint's own notifications — device-authenticated,
// because a handset speaks for itself (same rule as location samples).
router.post('/dashboard/incidents/phone-alert', requireAuthOrDevice, express.json({ limit: '8kb' }), require('../controllers/nearbyIncidents').phoneAlert);

// Reading incoming texts (services/textMessages): the phone forwards each new
// Google Messages text (device token only); the notification's buttons decide
// a calendar suggestion or close a reply one. Nothing is ever sent from here.
router.post('/dashboard/texts/incoming', requireAuthOrDevice, express.json({ limit: '16kb' }), require('../controllers/textMessages').incoming);
router.get('/dashboard/texts/recent', requireAuthOrDevice, require('../controllers/textMessages').recent);
router.post('/dashboard/texts/suggestions/:uuid/approve', requireAuthOrDevice, express.json({ limit: '1kb' }), require('../controllers/textMessages').approve);
router.post('/dashboard/texts/suggestions/:uuid/decline', requireAuthOrDevice, express.json({ limit: '1kb' }), require('../controllers/textMessages').decline);
router.post('/dashboard/texts/suggestions/:uuid/used', requireAuthOrDevice, express.json({ limit: '1kb' }), require('../controllers/textMessages').used);

// Websites: the sites the person manages and their Search Console / Analytics
// numbers (read-only). Shown on the Projects page.
router.get('/dashboard/websites', requireAuth, require('../controllers/websites').list);
router.get('/dashboard/websites/discover', requireAuth, require('../controllers/websites').discover);
router.post('/dashboard/websites', requireAuth, express.json({ limit: '2kb' }), require('../controllers/websites').save);
router.post('/dashboard/websites/check', requireAuth, require('../controllers/websites').check);
router.post('/dashboard/websites/refresh', requireAuth, require('../controllers/websites').refresh);
router.patch('/dashboard/websites/:uuid', requireAuth, express.json({ limit: '2kb' }), require('../controllers/websites').update);
router.post('/dashboard/websites/:uuid/refresh', requireAuth, require('../controllers/websites').refresh);
router.delete('/dashboard/websites/:uuid', requireAuth, require('../controllers/websites').remove);

// Workplaces: where the person works, their role there, and the connections
// and email addresses that belong to each. Shown on Work.
router.get('/dashboard/work/agents', requireAuth, require('../controllers/work').agents);
router.get('/dashboard/workplaces', requireAuth, require('../controllers/workplaces').list);
router.post('/dashboard/workplaces', requireAuth, express.json({ limit: '2kb' }), require('../controllers/workplaces').save);
router.patch('/dashboard/workplaces/:uuid', requireAuth, express.json({ limit: '2kb' }), require('../controllers/workplaces').update);
router.get('/dashboard/workplaces/:uuid/dashboard', requireAuth, require('../controllers/workplaces').dashboard);
router.get('/dashboard/workplaces/:uuid/sprint', requireAuth, require('../controllers/workplaces').sprint);
router.get('/dashboard/workplaces/:uuid/review-settings', requireAuth, require('../controllers/workspaceReviews').settings);
router.patch('/dashboard/workplaces/:uuid/review-settings', requireAuth, express.json({ limit: '2kb' }), require('../controllers/workspaceReviews').saveSettings);
router.get('/dashboard/workplaces/:uuid/repository-review', requireAuth, require('../controllers/workspaceReviews').criteria);
router.patch('/dashboard/workplaces/:uuid/repository-review', requireAuth, express.json({ limit: '80kb' }), require('../controllers/workspaceReviews').saveCriteria);
router.get('/dashboard/workplaces/:uuid/pull-request', requireAuth, require('../controllers/workspaceReviews').detail);
router.get('/dashboard/workplaces/:uuid/pull-request/review', requireAuth, require('../controllers/workspaceReviews').status);
router.post('/dashboard/workplaces/:uuid/pull-request/draft', requireAuth, express.json({ limit: '2kb' }), require('../controllers/workspaceReviews').generate);
router.post('/dashboard/workplaces/:uuid/pull-request/propose', requireAuth, express.json({ limit: '180kb' }), require('../controllers/workspaceReviews').propose);
router.delete('/dashboard/workplaces/:uuid', requireAuth, require('../controllers/workplaces').remove);
router.post('/dashboard/workplaces/:uuid/links', requireAuth, express.json({ limit: '1kb' }), require('../controllers/workplaces').link);
router.delete('/dashboard/workplaces/:uuid/links/:linkUuid', requireAuth, require('../controllers/workplaces').unlink);

// Community: points of interest (the places above, with what they are),
// neighbours and local events — typed by the person, read into chat.
router.get('/dashboard/community', requireAuth, require('../controllers/community').overview);
router.get('/dashboard/community/weather', requireAuth, require('../controllers/community').weather);
// The longer forecast (7 days, frost by night) and the person's own weather alerts.
router.get('/dashboard/weather/outlook', requireAuth, require('../controllers/weatherAlerts').outlook);
router.get('/dashboard/weather/alerts', requireAuth, require('../controllers/weatherAlerts').list);
router.post('/dashboard/weather/alerts', requireAuth, express.json({ limit: '2kb' }), require('../controllers/weatherAlerts').save);
router.patch('/dashboard/weather/alerts/:uuid', requireAuth, express.json({ limit: '2kb' }), require('../controllers/weatherAlerts').update);
router.delete('/dashboard/weather/alerts/:uuid', requireAuth, require('../controllers/weatherAlerts').remove);
router.get('/dashboard/community/calendar', requireAuth, require('../controllers/community').calendar);
router.get('/dashboard/community/contacts', requireAuth, require('../controllers/community').searchContacts);
router.get('/dashboard/community/contacts/at', requireAuth, require('../controllers/community').contactsAtAddress);
router.post('/dashboard/community/neighbors', requireAuth, express.json({ limit: '4kb' }), require('../controllers/community').saveNeighbor);
router.patch('/dashboard/community/neighbors/:uuid', requireAuth, express.json({ limit: '4kb' }), require('../controllers/community').updateNeighbor);
router.delete('/dashboard/community/neighbors/:uuid', requireAuth, require('../controllers/community').removeNeighbor);
// Door-to-door street checks: a street listed ahead of time, then each house marked.
router.get('/dashboard/community/door-rounds', requireAuth, require('../controllers/doorToDoor').list);
router.post('/dashboard/community/door-rounds', requireAuth, express.json({ limit: '1kb' }), require('../controllers/doorToDoor').start);
router.get('/dashboard/community/door-rounds/:uuid', requireAuth, require('../controllers/doorToDoor').get);
router.post('/dashboard/community/door-rounds/:uuid/doors', requireAuth, express.json({ limit: '1kb' }), require('../controllers/doorToDoor').addDoor);
router.post('/dashboard/community/door-rounds/:uuid/sync', requireAuth, express.json({ limit: '256kb' }), require('../controllers/doorToDoor').sync);
router.post('/dashboard/community/door-rounds/:uuid/close', requireAuth, express.json({ limit: '1kb' }), require('../controllers/doorToDoor').close);
router.delete('/dashboard/community/door-rounds/:uuid', requireAuth, require('../controllers/doorToDoor').remove);
// The address of the house under a tap on the Community map, for "Add resident".
router.get('/dashboard/community/house-at', requireAuth, require('../controllers/doorToDoor').houseAt);
router.post('/dashboard/community/events', requireAuth, express.json({ limit: '4kb' }), require('../controllers/community').saveEvent);
router.patch('/dashboard/community/events/:uuid', requireAuth, express.json({ limit: '4kb' }), require('../controllers/community').updateEvent);
router.delete('/dashboard/community/events/:uuid', requireAuth, require('../controllers/community').removeEvent);

// "Right now": one suggestion for the gap in front of them, and the places
// list it draws on (projects live under /projects). The suggestion route reads; it never acts. Places are read
// on Athena's rhythm like news pages, so there is no route for setting one.
router.get('/dashboard/right-now', requireAuth, require('../controllers/rightNow').suggestion);
router.get('/dashboard/places', requireAuth, require('../controllers/rightNow').listPlaces);
router.post('/dashboard/places', requireAuth, express.json({ limit: '4kb' }), require('../controllers/rightNow').addPlace);
router.patch('/dashboard/places/:uuid', requireAuth, express.json({ limit: '4kb' }), require('../controllers/rightNow').patchPlace);
router.delete('/dashboard/places/:uuid', requireAuth, require('../controllers/rightNow').deletePlace);
router.post('/dashboard/places/:uuid/check', requireAuth, require('../controllers/rightNow').checkPlace);

// Mail: on-demand Gmail triage. Scanning and proposing are POSTs that call out
// (to the model / to Gmail via the action layer) so they get their own json
// limit rather than the bare express.json() used for small bodies elsewhere.
router.get('/dashboard/email', requireAuth, require('../controllers/email').list);
router.get('/dashboard/email/receipts', requireAuth, require('../controllers/email').receipts);
router.get('/dashboard/email/:uuid', requireAuth, require('../controllers/email').detail);
router.post('/dashboard/email/scan', requireAuth, express.json({ limit: '4kb' }), require('../controllers/email').scan);
router.post('/dashboard/email/group/propose', requireAuth, express.json({ limit: '16kb' }), require('../controllers/email').proposeGroup);
router.post('/dashboard/email/delete', requireAuth, express.json({ limit: '4kb' }), require('../controllers/email').deleteEmails);
router.post('/dashboard/email/unsubscribe', requireAuth, express.json({ limit: '4kb' }), require('../controllers/email').proposeUnsubscribe);
router.post('/dashboard/email/events', requireAuth, express.json({ limit: '8kb' }), require('../controllers/email').proposeEvents);
router.post('/dashboard/email/archive', requireAuth, express.json({ limit: '8kb' }), require('../controllers/email').proposeArchive);
router.post('/dashboard/email/undo-archive', requireAuth, express.json({ limit: '1kb' }), require('../controllers/email').proposeUndoArchive);
router.post('/dashboard/email/:uuid/propose', requireAuth, express.json({ limit: '8kb' }), require('../controllers/email').propose);
router.post('/dashboard/email/:uuid/reply/suggest', requireAuth, express.json({ limit: '1kb' }), require('../controllers/email').suggestReply);
router.post('/dashboard/email/:uuid/reply/propose', requireAuth, express.json({ limit: '16kb' }), require('../controllers/email').proposeDraft);
router.post('/dashboard/email/:uuid/dismiss', requireAuth, express.json({ limit: '1kb' }), require('../controllers/email').dismiss);

// Family health watch: who's under the weather right now. Read lives on the
// dashboard summary's `familyHealth` source; each watch also has a page of
// its own (dates, history, recurring checks) read and written below.
const familyHealthCtl = require('../controllers/familyHealth');
router.post('/dashboard/health/family', requireAuth, express.json({ limit: '4kb' }), familyHealthCtl.report);
router.patch('/dashboard/health/family/:uuid/resolve', requireAuth, express.json({ limit: '1kb' }), familyHealthCtl.resolve);
router.get('/dashboard/health/family/:uuid', requireAuth, familyHealthCtl.detail);
router.patch('/dashboard/health/family/:uuid', requireAuth, express.json({ limit: '2kb' }), familyHealthCtl.edit);
router.post('/dashboard/health/family/:uuid/entries', requireAuth, express.json({ limit: '2kb' }), familyHealthCtl.addUpdate);
router.delete('/dashboard/health/family/:uuid/entries/:entry', requireAuth, familyHealthCtl.removeEntry);
router.post('/dashboard/health/family/:uuid/checks', requireAuth, express.json({ limit: '2kb' }), familyHealthCtl.addCheck);
router.patch('/dashboard/health/family/:uuid/checks/:check', requireAuth, express.json({ limit: '2kb' }), familyHealthCtl.updateCheck);
router.delete('/dashboard/health/family/:uuid/checks/:check', requireAuth, familyHealthCtl.removeCheck);
router.post('/dashboard/health/family/:uuid/checks/:check/mark', requireAuth, express.json({ limit: '1kb' }), familyHealthCtl.markCheck);

// Body calibration: lab references (DEXA, InBody, a measured height) that
// correct the scale. Read on the dashboard summary's `body` source.
router.post('/dashboard/health/body/calibration', requireAuth, express.json({ limit: '2kb' }), require('../controllers/bodyCalibration').add);
router.delete('/dashboard/health/body/calibration/:uuid', requireAuth, require('../controllers/bodyCalibration').remove);

// Training program + nutrition (migration 0073): what the person means to do
// and what they ate — the two things no connected device can see.
const healthPlan = require('../controllers/healthPlan');
router.get('/dashboard/health/plan', requireAuth, healthPlan.overview);
// Bedroom temperature against WHOOP or Fitbit sleep (docs/capabilities/sleep-climate.md).
router.get('/dashboard/health/sleep-climate', requireAuth, require('../controllers/propertyThermostats').sleepClimate);
// Research: every study, one read (docs/capabilities/research.md).
router.get('/research', requireAuth, require('../controllers/research').list);
router.put('/dashboard/health/program', requireAuth, express.json({ limit: '16kb' }), healthPlan.saveProgram);
router.delete('/dashboard/health/program', requireAuth, healthPlan.endProgram);
router.put('/dashboard/health/program/sessions/:uuid/mark', requireAuth, express.json({ limit: '1kb' }), healthPlan.markSession);
router.put('/dashboard/health/targets', requireAuth, express.json({ limit: '2kb' }), healthPlan.saveTargets);
router.post('/dashboard/health/nutrition', requireAuth, express.json({ limit: '2kb' }), healthPlan.addEntry);
router.delete('/dashboard/health/nutrition/:uuid', requireAuth, healthPlan.removeEntry);
// Food by camera and favorites (migration 0074). The scan's photo arrives as
// base64 JSON; server.js gives this path an 8 MB parser, as for memory photos.
router.get('/dashboard/health/nutrition', requireAuth, healthPlan.day);
router.get('/dashboard/health/nutrition/history', requireAuth, healthPlan.history);
router.post('/dashboard/health/nutrition/scan', requireAuth, express.json({ limit: '8mb' }), healthPlan.scan);
// "Tell Athena": a few words ("Big Mac from McDonald's"), looked up and logged.
router.post('/dashboard/health/nutrition/describe', requireAuth, express.json({ limit: '2kb' }), healthPlan.describe);
// The search bar: foods they've logged, then USDA's database.
router.get('/dashboard/health/foods/search', requireAuth, healthPlan.searchFoods);
router.patch('/dashboard/health/nutrition/:uuid', requireAuth, express.json({ limit: '2kb' }), healthPlan.updateEntry);
router.post('/dashboard/health/favorites', requireAuth, express.json({ limit: '2kb' }), healthPlan.saveFavorite);
router.patch('/dashboard/health/favorites/:uuid', requireAuth, express.json({ limit: '2kb' }), healthPlan.updateFavorite);
router.get('/dashboard/health/favorites/:uuid/image', requireAuth, healthPlan.favoriteImage);
router.delete('/dashboard/health/favorites/:uuid', requireAuth, healthPlan.removeFavorite);
router.post('/dashboard/health/favorites/:uuid/log', requireAuth, express.json({ limit: '1kb' }), healthPlan.logFavorite);
// Kids' food logs and disliked foods (2026-12-17). Every food route also takes ?for=<child uuid> for a parent.
router.post('/dashboard/health/nutrition/:uuid/repeat', requireAuth, express.json({ limit: '1kb' }), healthPlan.repeatEntry);
router.get('/dashboard/health/taste', requireAuth, healthPlan.tasteState);
router.post('/dashboard/health/taste/foods/:key', requireAuth, express.json({ limit: '1kb' }), healthPlan.tasteRate);
router.get('/dashboard/health/taste/foods/:key/image', requireAuth, healthPlan.tasteImage);
router.post('/dashboard/health/dislikes', requireAuth, express.json({ limit: '1kb' }), healthPlan.saveDislike);
router.delete('/dashboard/health/dislikes/:uuid', requireAuth, healthPlan.removeDislike);
router.get('/dashboard/health/kids', requireAuth, healthPlan.kids);

// The person's own symptom history (migration 0137). Private to them, unlike
// the family health watch above.
const symptomLog = require('../controllers/symptomLog');
router.get('/dashboard/health/symptoms', requireAuth, symptomLog.list);
router.post('/dashboard/health/symptoms', requireAuth, express.json({ limit: '2kb' }), symptomLog.add);
router.patch('/dashboard/health/symptoms/:uuid', requireAuth, express.json({ limit: '2kb' }), symptomLog.update);
router.delete('/dashboard/health/symptoms/:uuid', requireAuth, symptomLog.remove);

// Blood pressure and lab results (migration 0141). Private to the person, like
// the symptom log. A scan reads one page and writes nothing.
const healthRecords = require('../controllers/healthRecords');
router.get('/dashboard/health/blood-pressure', requireAuth, healthRecords.pressures);
router.post('/dashboard/health/blood-pressure', requireAuth, express.json({ limit: '4kb' }), healthRecords.addPressure);
// "Measure for a week" (migration 0142); before /:uuid, which would swallow it.
router.get('/dashboard/health/blood-pressure/week', requireAuth, healthRecords.pressureWeek);
router.post('/dashboard/health/blood-pressure/week', requireAuth, express.json({ limit: '1kb' }), healthRecords.startPressureWeek);
router.delete('/dashboard/health/blood-pressure/week', requireAuth, healthRecords.endPressureWeek);
router.patch('/dashboard/health/blood-pressure/:uuid', requireAuth, express.json({ limit: '4kb' }), healthRecords.updatePressure);
router.delete('/dashboard/health/blood-pressure/:uuid', requireAuth, healthRecords.removePressure);
router.get('/dashboard/health/labs', requireAuth, healthRecords.labs);
router.post('/dashboard/health/labs/scan', requireAuth, express.json({ limit: '8mb' }), healthRecords.scanLabs);
router.post('/dashboard/health/labs', requireAuth, express.json({ limit: '64kb' }), healthRecords.addLabs);
router.put('/dashboard/health/labs/recheck', requireAuth, express.json({ limit: '1kb' }), healthRecords.setLabRecheck);
router.put('/dashboard/health/labs/:uuid', requireAuth, express.json({ limit: '64kb' }), healthRecords.updateLabs);
router.post('/dashboard/health/labs/:uuid/restore', requireAuth, healthRecords.restoreLabs);
router.delete('/dashboard/health/labs/:uuid', requireAuth, healthRecords.removeLabs);

// The prevention checklist (migration 0144): vaccines and screenings, private to the person.
const prevention = require('../controllers/prevention');
router.get('/dashboard/health/prevention', requireAuth, prevention.list);
router.put('/dashboard/health/prevention/setup', requireAuth, express.json({ limit: '1kb' }), prevention.setup);
router.put('/dashboard/health/prevention/items/:item', requireAuth, express.json({ limit: '1kb' }), prevention.save);
router.delete('/dashboard/health/prevention/items/:item', requireAuth, prevention.clear);

// Family card: children's birthdays from the family profiles, and the Google
// Contact (if any) linked to each remembered family member. Contact search is
// the community one — same address book, same endpoint.
router.get('/dashboard/family/people', requireAuth, require('../controllers/familyPeople').overview);
router.put('/dashboard/family/people/:factUuid/contact', requireAuth, express.json({ limit: '1kb' }), require('../controllers/familyPeople').link);
router.delete('/dashboard/family/people/:factUuid/contact', requireAuth, require('../controllers/familyPeople').unlink);
router.delete('/dashboard/family/people/:factUuid', requireAuth, require('../controllers/familyPeople').remove);
router.post('/dashboard/family/people/:factUuid/merge', requireAuth, express.json({ limit: '1kb' }), require('../controllers/familyPeople').merge);
router.put('/dashboard/family/people/:factUuid/portrait', requireAuth, express.json({ limit: '200kb' }), require('../controllers/familyPeople').portrait);
// A person's own page (/family/people/<key>): what it adds of its own (a
// write-up, interests, related people) plus memories, health and sightings.
// :key is a memory uuid or child:<child profile uuid>.
const personPageCtl = require('../controllers/personPage');
router.get('/dashboard/family/person/:key', requireAuth, personPageCtl.read);
router.patch('/dashboard/family/person/:key', requireAuth, express.json({ limit: '2kb' }), personPageCtl.saveAbout);
router.post('/dashboard/family/person/:key/interests', requireAuth, express.json({ limit: '1kb' }), personPageCtl.addInterest);
router.delete('/dashboard/family/person/:key/interests/:uuid', requireAuth, personPageCtl.removeInterest);
router.post('/dashboard/family/person/:key/related', requireAuth, express.json({ limit: '1kb' }), personPageCtl.addRelated);
router.delete('/dashboard/family/person/:key/related/:uuid', requireAuth, personPageCtl.removeRelated);
// Collections (owner, 2026-11-28): lists and trackers defined as data.
const collectionsCtl = require('../controllers/collections');
router.get('/dashboard/collections', requireAuth, collectionsCtl.overview);
router.get('/dashboard/collections/person/:key', requireAuth, collectionsCtl.forPerson);
router.post('/dashboard/collections/subjects/:uuid/done', requireAuth, express.json({ limit: '1kb' }), collectionsCtl.setDone);
router.patch('/dashboard/collections/items/:uuid', requireAuth, express.json({ limit: '2kb' }), collectionsCtl.updateItem);
router.delete('/dashboard/collections/items/:uuid', requireAuth, collectionsCtl.removeItem);
router.post('/dashboard/collections/items/:uuid/restore', requireAuth, collectionsCtl.restoreItem);
router.get('/dashboard/collections/:uuid', requireAuth, collectionsCtl.detail);

// Public: the on-device model manifest carries no secrets, and devices poll it
// before (and after) pairing.
router.get("/llm/manifest", companion.llmManifest);
// Public: redeem a pairing code — the short-lived code is the credential.
router.post("/devices/pair", express.json(), companion.redeemPairingCode);

router.get("/llm/status", requireAuthOrDevice, companion.llmStatus);
// The Brain panel's "what I almost said": the caller's own turns only.
router.get("/llm/monologue", requireAuth, companion.llmMonologue);
router.post("/llm/device-report", requireAuthOrDevice, companion.deviceReport);

// The Models tab's stats and test tools. Owner only (checked in the controller).
const llmLab = require("../controllers/llmLab");
router.get("/llm/lab", requireAuth, llmLab.overview);
router.get("/llm/lab/stats", requireAuth, llmLab.stats);
router.get("/llm/lab/evals", requireAuth, llmLab.evals);
router.post("/llm/lab/evals", requireAuth, llmLab.runEvalsNow);
router.get("/llm/lab/preview", requireAuth, llmLab.preview);
router.get("/llm/lab/ping", requireAuth, llmLab.ping);
router.post("/llm/lab/drill/test", requireAuth, express.json({ limit: "4kb" }), llmLab.drillTest);
router.post("/llm/lab/drill/server", requireAuth, express.json({ limit: "1kb" }), llmLab.serverDrillStart);
router.delete("/llm/lab/drill/server", requireAuth, llmLab.serverDrillStop);
router.post("/llm/lab/compare", requireAuth, express.json({ limit: "4kb" }), llmLab.compare);

// Where to reach a handset. Device-authenticated: only the device knows its
// own registration, and revoking the device revokes this with it.
router.post("/devices/push-token", requireAuthOrDevice, express.json(), companion.registerPushToken);
router.delete("/devices/push-token", requireAuthOrDevice, companion.forgetPushToken);

// Device management happens from the signed-in Companion app, never a device.
router.post("/devices/pairing-code", requireAuth, companion.createPairingCode);
// A Windows PC: it asks, a signed-in adult approves, it collects its token.
router.post("/devices/link", express.json({ limit: "1kb" }), companion.collectLink);
router.get("/devices/link/people", requireAuth, companion.linkPeople);
router.post("/devices/link/approve", requireAuth, express.json({ limit: "2kb" }), companion.approveLink);
router.get("/devices/this", requireAuthOrDevice, companion.thisDevice);
router.delete("/devices/this", requireAuthOrDevice, companion.thisDevice);
router.post("/devices/sync", requireAuthOrDevice, companion.syncPc);
router.get("/devices", requireAuth, companion.listDevices);
router.delete("/devices/:uuid", requireAuth, companion.revokeDevice);

// The Android app itself: signed-in download (a short-lived signed link, the
// APK is too big for Cloud Run to serve) and the installed app's update check.
router.get("/android/release", requireAuthOrDevice, companion.androidRelease);
router.post("/android/release/link", requireAuthOrDevice, companion.androidDownloadLink);

// Offline Athena for a kid's Windows PC: an adult signed in on the site only.
router.get("/windows/release", requireAuth, companion.windowsRelease);
router.post("/windows/release/link", requireAuth, companion.windowsDownloadLink);

router.post("/vision/observe", requireAuthOrDevice, companion.observe);
router.post("/vision/describe", requireAuthOrDevice, companion.describeScene);

// What Athena has asked to see. Read by whichever client is open; a request is
// something a client may honour, never something it must (services/lookRequests).
router.get("/vision/look-requests", requireAuthOrDevice, companion.listLookRequests);
router.post(
	"/vision/look-requests/:uuid/decline",
	requireAuthOrDevice,
	express.json(),
	companion.declineLookRequest
);

module.exports = router;
