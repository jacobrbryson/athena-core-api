jest.mock('../services/family', () => ({ getFamilyForProfile: jest.fn() }));
jest.mock('../helpers/actor', () => ({ resolveActor: jest.fn() }));
jest.mock('../services/healthPlan', () => ({ nutrition: jest.fn(), saveTargets: jest.fn(), addEntry: jest.fn(), history: jest.fn(), starEntry: jest.fn(), saveFavorite: jest.fn(), favoriteImage: jest.fn() }));
jest.mock('../services/foodScan', () => ({ describe: jest.fn(), scan: jest.fn() }));
jest.mock('../services/foodSearch', () => ({ search: jest.fn() }));
jest.mock('../services/guardianMissions/taste', () => ({ adultState: jest.fn(), adultRate: jest.fn(), foodImage: jest.fn() }));
jest.mock('../helpers/db', () => ({ query: jest.fn(async () => [[{ full_name: 'Ross Bryson' }]]) }));
jest.mock('../services/familyFood', () => ({ ...jest.requireActual('../services/familyFood'), kidFor: jest.fn(), kidsOf: jest.fn(), isChild: jest.fn() }));
const { resolveActor } = require('../helpers/actor');
const healthPlan = require('../services/healthPlan');
const foodScan = require('../services/foodScan');
const familyFood = require('../services/familyFood');
const c = require('./healthPlan');

const DAY = { date: '2026-12-17', entries: [{ uuid: 'e', label: 'Pizza', calories: 600, protein_g: 20 }], totals: { calories: 600, water_oz: 8 }, days: [], favorites: [], recent: [], dislikes: [] };
function call(handler, { query = {}, body = {}, params = {} } = {}) {
  const res = { statusCode: 200, body: null, set: jest.fn(), status(code) { this.statusCode = code; return this; }, json(b) { this.body = b; return this; }, end: jest.fn() };
  return handler({ query, body, params }, res).then(() => res);
}
const KID = { uuid: '11111111-1111-1111-1111-111111111111', profileId: 3, firstName: 'Thomas' };
beforeEach(() => {
  jest.clearAllMocks();
  healthPlan.nutrition.mockResolvedValue(DAY);
  healthPlan.saveTargets.mockResolvedValue({ calories: 1800 });
});

test('an adult reaches their own log, or a child of theirs with ?for', async () => {
  resolveActor.mockResolvedValue({ profileId: 1, audience: 'adult' });
  await call(c.saveTargets, { body: { calories: 1800 } });
  expect(healthPlan.saveTargets).toHaveBeenLastCalledWith(1, { calories: 1800 });
  familyFood.kidFor.mockResolvedValue(KID);
  const res = await call(c.saveTargets, { query: { for: KID.uuid }, body: { calories: 1800 } });
  expect(familyFood.kidFor).toHaveBeenCalledWith(1, KID.uuid);
  expect(healthPlan.saveTargets).toHaveBeenLastCalledWith(3, { calories: 1800 });
  expect(res.body).toEqual({ targets: { calories: 1800 } });
});

test('a child who is not theirs is a 404 and nothing is read or written', async () => {
  resolveActor.mockResolvedValue({ profileId: 6, audience: 'adult' });
  familyFood.kidFor.mockResolvedValue(null);
  const res = await call(c.addEntry, { query: { for: KID.uuid }, body: { label: 'x', calories: 1 } });
  expect(res.statusCode).toBe(404);
  expect(healthPlan.addEntry).not.toHaveBeenCalled();
});

test('a child logs on their own profile, sends no numbers, and sees none', async () => {
  resolveActor.mockResolvedValue({ profileId: 3, audience: 'child' });
  familyFood.isChild.mockResolvedValue(true);
  foodScan.describe.mockResolvedValue({ entry: { uuid: 'e', label: 'Pizza', calories: 600 }, how: 'described', note: '600 kcal' });
  const res = await call(c.describe, { body: { text: 'pizza', calories: 1, eaten_on: '2026-12-17' } });
  expect(foodScan.describe).toHaveBeenCalledWith(3, { text: 'pizza', eaten_on: '2026-12-17' });
  expect(JSON.stringify(res.body)).not.toMatch(/calories|protein|kcal|600/);
  // Water is the one number a child logs.
  await call(c.addEntry, { body: { water_oz: 8, calories: 500, label: 'Soda' } });
  expect(healthPlan.addEntry).toHaveBeenCalledWith(3, { water_oz: 8 });
  const food = await call(c.addEntry, { body: { label: 'Cake', calories: 500 } });
  expect(food.statusCode).toBe(400);
});

test('a child can\'t reach targets, history, another profile, or star a food by numbers', async () => {
  resolveActor.mockResolvedValue({ profileId: 3, audience: 'child' });
  familyFood.isChild.mockResolvedValue(true);
  expect((await call(c.saveTargets, { body: { calories: 9 } })).statusCode).toBe(403);
  expect((await call(c.history)).statusCode).toBe(403);
  expect((await call(c.day, { query: { for: KID.uuid, date: '2026-12-17' } })).statusCode).toBe(403);
  expect((await call(c.saveFavorite, { body: { label: 'Cake', calories: 9 } })).statusCode).toBe(400);
  healthPlan.starEntry.mockResolvedValue({});
  expect((await call(c.saveFavorite, { body: { entry: 'e' } })).statusCode).toBe(201);
  expect(healthPlan.starEntry).toHaveBeenCalledWith(3, 'e');
  expect(healthPlan.saveTargets).not.toHaveBeenCalled();
  expect(healthPlan.saveFavorite).not.toHaveBeenCalled();
});

test('a non-adult who is not a child profile gets nothing', async () => {
  resolveActor.mockResolvedValue({ profileId: 9, audience: 'teen' });
  familyFood.isChild.mockResolvedValue(false);
  expect((await call(c.day, { query: { date: '2026-12-17' } })).statusCode).toBe(403);
});

test('a grown-up plays their own Taste Quest, never a child\'s, and a child is turned away', async () => {
  const taste = require('../services/guardianMissions/taste');
  taste.adultRate.mockResolvedValue({ done: 1 });
  resolveActor.mockResolvedValue({ profileId: 1, audience: 'adult' });
  const res = await call(c.tasteRate, { params: { key: 'pizza' }, body: { answer: 'rated', rating: 5 } });
  expect(taste.adultRate).toHaveBeenCalledWith(1, 'Ross Bryson', 'pizza', { answer: 'rated', rating: 5 });
  expect(res.body).toEqual({ taste: { done: 1 } });
  familyFood.kidFor.mockResolvedValue(KID);
  expect((await call(c.tasteRate, { query: { for: KID.uuid }, params: { key: 'pizza' }, body: { answer: 'never' } })).statusCode).toBe(403);
  resolveActor.mockResolvedValue({ profileId: 3, audience: 'child' });
  familyFood.isChild.mockResolvedValue(true);
  expect((await call(c.tasteState)).statusCode).toBe(403);
  expect(taste.adultRate).toHaveBeenCalledTimes(1);
});
