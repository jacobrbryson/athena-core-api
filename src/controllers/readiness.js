/** The readiness board over HTTP. Adults of the family only; kids report through their mission. */
const readiness = require('../services/readiness');
const { requireAdultActor } = require('../helpers/actor');

const guarded = (fn) => async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const actor = await requireAdultActor(req, res);
  if (!actor) return undefined;
  try {
    return await fn(req, res, actor);
  } catch (error) {
    if (error.status && error.status < 500) return res.status(error.status).json({ message: error.message, ...(error.code ? { code: error.code } : {}) });
    console.warn('[readiness] request failed', { message: error?.message });
    return res.status(503).json({ message: 'The readiness board is unavailable right now.' });
  }
};
/** Every change answers with the board as it now stands. */
const change = (fn) => guarded(async (req, res, actor) => {
  await fn(req, actor);
  return res.json(await readiness.overview(actor));
});

const overview = guarded(async (req, res, actor) => res.json(await readiness.overview(actor)));
const check = change((req, actor) => {
  const { same, level, amount, working, note } = req.body || {};
  return readiness.check(actor.familyId, req.params.key, { same, level, amount, working, note }, { profileId: actor.profileId, via: 'tap' });
});
const settings = change((req, actor) => readiness.settings(actor.familyId, req.params.key, { hidden: req.body?.hidden, target: req.body?.target }));
const addItem = change((req, actor) => readiness.addOwn(actor.familyId, req.body?.label));
const removeItem = change((req, actor) => readiness.removeOwn(actor.familyId, req.params.key));
const medicine = ({ params, body }, actor) => readiness.saveMedicine(actor.familyId, actor.profileId, { uuid: params.uuid || null, label: body?.label, runsOutOn: body?.runsOutOn, expiresOn: body?.expiresOn });
const saveMedicine = change(medicine);
const removeMedicine = change((req, actor) => readiness.removeMedicine(actor.familyId, req.params.uuid));
const photo = guarded(async (req, res, actor) => {
  const { buf, type } = await readiness.photo(actor.familyId, req.params.key);
  res.set('Content-Type', type);
  return res.send(buf);
});

module.exports = { overview, check, settings, addItem, removeItem, saveMedicine, removeMedicine, photo };
