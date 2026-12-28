const { requireAdultActor } = require('../helpers/actor');
const twilioBilling = require('../services/twilioBilling');
const openaiBilling = require('../services/openaiBilling');
const gcpBilling = require('../services/gcpBilling');
const systemHealth = require('../services/systemHealth');
const timeSaved = require('../services/timeSaved');
const installations = require('../services/installations');

/** One read-only view per route, so one provider failing never blanks the others. */
function systemRead(label, read) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const actor = await requireAdultActor(req, res);
    if (!actor) return;
    try {
      return res.json(await read());
    } catch (err) {
      console.warn(`[system] ${label} unavailable:`, err?.message || err);
      return res.status(503).json({ success: false, message: `${label} data is unavailable. Please retry.` });
    }
  };
}

/** Unlike the billing reads, this one is the caller's own: their actions, their minutes. */
async function timeSavedStatus(req, res) {
  res.set('Cache-Control', 'no-store');
  const actor = await requireAdultActor(req, res);
  if (!actor) return;
  try {
    return res.json(await timeSaved.getTimeSaved(actor.profileId));
  } catch (err) {
    console.warn('[system] Time saved unavailable:', err?.message || err);
    return res.status(503).json({ success: false, message: 'Time saved data is unavailable. Please retry.' });
  }
}

/**
 * GET /system/health. Every adult sees the same checks (the System page);
 * `owner` says whether this person gets the red banner. While something is
 * down for the owner it also lands in their notifications — once a day per
 * problem, never a push — so it is still there after the banner is gone.
 */
async function healthStatus(req, res) {
  res.set('Cache-Control', 'no-store');
  const actor = await requireAdultActor(req, res);
  if (!actor) return;
  try {
    const [health, owner] = await Promise.all([systemHealth.getHealth(), systemHealth.isOwner(actor.profileId)]);
    if (owner && health.status === 'down') {
      systemHealth.notifyOwner({ ...health, checks: health.checks.filter((c) => c.status === 'down') }, { profileIds: [actor.profileId] })
        .catch(() => undefined);
    }
    return res.json({ ...health, owner });
  } catch (err) {
    console.warn('[system] Health unavailable:', err?.message || err);
    return res.status(503).json({ success: false, message: 'Health data is unavailable. Please retry.' });
  }
}

/** GET /system/installations: where Athena is installed. Yours, plus your family's if you're the owner. */
async function installationsStatus(req, res) {
  res.set('Cache-Control', 'no-store');
  const actor = await requireAdultActor(req, res);
  if (!actor) return;
  try {
    return res.json(await installations.list(actor.profileId));
  } catch (err) {
    console.warn('[system] Installations unavailable:', err?.message || err);
    return res.status(503).json({ success: false, message: 'Installations are unavailable. Please retry.' });
  }
}

module.exports = {
  installationsStatus,
  timeSavedStatus,
  healthStatus,
  twilioBillingStatus: systemRead('Twilio billing', () => twilioBilling.getBilling()),
  openaiBillingStatus: systemRead('OpenAI billing', () => openaiBilling.getBilling()),
  gcpBillingStatus: systemRead('GCP billing', () => gcpBilling.getBilling()),
};
