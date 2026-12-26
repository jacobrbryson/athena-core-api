/**
 * Security stances, the safety check-in and heads-up alerts, over HTTP.
 *
 * Nothing here changes a stance or a switch: `propose` writes the approval
 * card (services/actions) and the app's Approve button runs it. The stance
 * page is the Security tab's own gate (propertySecurity.actorFor); the
 * check-in is open to any member of the family, children included, for their
 * own answer only; heads-up alerts are each adult's own.
 */
const actions = require('../services/actions');
const stance = require('../services/securityStance');
const headsUp = require('../services/headsUp');
const consent = require('../services/consent');
const { resolveActor, requireAdultActor } = require('../helpers/actor');
const { actorFor } = require('./propertySecurity');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const member = async (req, res) => {
  try {
    return await resolveActor(req);
  } catch {
    res.status(401).json({ message: 'Unauthorized' });
    return null;
  }
};
const guarded = (gate, what, fn) => async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const actor = await gate(req, res);
  if (!actor) return undefined;
  try {
    return await fn(req, res, actor);
  } catch (error) {
    if (error.status && error.status < 500) return res.status(error.status).json({ message: error.message, ...(error.code ? { code: error.code } : {}) });
    console.warn(`[${what}] request failed`, { message: error?.message });
    return res.status(503).json({ message: 'That is unavailable right now.' });
  }
};

/** Write the card. A refusal says why in words the person can act on. */
async function card(res, actor, id, params) {
  if (!(await consent.hasConsentForProfile(actor.profileId, 'action_authority'))) {
    return res.status(409).json({ code: 'consent_required', message: 'Let Athena take actions you approve first: the ⋯ menu, Actions.' });
  }
  const { proposal, rejected } = await actions.attempt(actor.profileId, null, { id, params, rationale: 'You asked for this in the app' });
  if (rejected || !proposal) return res.status(rejected?.stage === 'params' ? 400 : 409).json({ message: rejected?.reason || 'That could not be set up.' });
  return res.status(201).json({ action: proposal });
}

const overview = guarded(actorFor, 'stance', async (req, res, actor) => res.json(await stance.overview(actor.profileId)));

const propose = guarded(actorFor, 'stance', async (req, res, actor) => {
  // `auth_at` is set by the proxy at Google sign-in and never by a session refresh.
  await stance.noteSignIn(actor.profileId, req.user?.tokenPayload?.auth_at);
  return card(res, actor, 'set_security_stance', { stance: req.body?.stance, until: req.body?.until || undefined, why: req.body?.why || undefined });
});

/** What Home needs in one read: the chip, an offer, and an open check-in. */
const home = guarded(member, 'stance', async (req, res, actor) => {
  const out = await stance.home(actor.profileId);
  return res.json(actor.audience === 'adult' && actor.kind === 'parent' ? out : { stance: null, offer: null, checkin: out.checkin });
});

const decline = guarded(actorFor, 'stance', async (req, res, actor) => {
  const key = String(req.body?.key || '').slice(0, 120);
  if (!key) return res.status(400).json({ message: 'Nothing to put away.' });
  await stance.decline(actor.profileId, key);
  return res.status(204).end();
});

const respond = guarded(member, 'check-in', async (req, res, actor) => {
  if (!UUID.test(req.params.uuid)) return res.status(400).json({ message: 'Invalid check-in.' });
  return res.json({ checkin: await stance.respond(actor.profileId, req.params.uuid, req.body?.status) });
});

const alerts = guarded(requireAdultActor, 'heads-up', async (req, res, actor) => res.json(await headsUp.overview(actor.profileId)));
const proposeAlerts = guarded(requireAdultActor, 'heads-up', (req, res, actor) => card(res, actor, 'set_heads_up_alerts', { heads_up: req.body?.on === true ? 'on' : 'off' }));
const declineAlerts = guarded(requireAdultActor, 'heads-up', async (req, res, actor) => {
  await headsUp.decline(actor.profileId);
  return res.status(204).end();
});
const reactAlerts = guarded(requireAdultActor, 'heads-up', async (req, res, actor) => {
  if (!UUID.test(req.params.uuid)) return res.status(400).json({ message: 'Invalid heads-up.' });
  return res.json(await headsUp.react(actor.profileId, req.params.uuid, req.body?.reaction));
});

module.exports = { overview, propose, home, decline, respond, alerts, proposeAlerts, declineAlerts, reactAlerts };
