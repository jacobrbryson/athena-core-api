const dispatch = require('../services/guardianEngine/dispatch');
const schedule = require('../services/initiative/schedule');

/**
 * POST /internal/initiative/pass — not a person's route. The athena-incidents
 * job (hourly) and Cloud Tasks call it with a Google-signed ID token for an
 * allowed service account. Nothing in the body is read, so nothing in it can
 * select a person or a trigger.
 */
async function pass(req, res, { verify = dispatch.verifyCaller, run = schedule.pass } = {}) {
  res.set('Cache-Control', 'no-store');
  if (!(await verify(req))) return res.status(401).json({ message: 'Unauthorized' });
  try {
    const r = await run();
    return res.json({ profiles: r.profiles, sent: r.sent, held: r.held, released: r.released, errors: r.errors, booked: r.booked });
  } catch (error) {
    console.error('[initiative] scheduled pass failed', { message: error?.message });
    return res.status(503).json({ message: 'Initiative pass failed' });
  }
}

module.exports = { pass: (req, res) => pass(req, res), passWith: pass };
