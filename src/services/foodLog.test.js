jest.mock('./family', () => ({ getFamilyForProfile: jest.fn() }));
jest.mock('../helpers/db', () => ({ query: jest.fn() }));
jest.mock('./healthPlan', () => ({ favorites: jest.fn(), recentFoods: jest.fn(), addEntry: jest.fn(), timesFood: (f, k) => ({ ...f, calories: f.calories * k }) }));
jest.mock('./foodScan', () => ({ describe: jest.fn() }));
jest.mock('./audience', () => ({ audienceForProfile: jest.fn() }));
const db = require('../helpers/db');
const healthPlan = require('./healthPlan');
const foodScan = require('./foodScan');
const { audienceForProfile } = require('./audience');
const foodLog = require('./foodLog');

// 9 PM on the 27th in New York, already the 28th in UTC.
const NOW = new Date('2026-11-28T02:00:00Z');
const food = (label, calories = 100) => ({ uuid: label, label, calories, protein_g: 10, carbs_g: 5, fat_g: 2, water_oz: null, serving: '1', barcode: null });

beforeEach(() => {
  jest.clearAllMocks();
  db.query.mockResolvedValue([[{ timezone: 'America/New_York', google_id: 'g' }]]);
  audienceForProfile.mockResolvedValue('adult');
  healthPlan.favorites.mockResolvedValue([food('Breakfast bowl', 420), food('Fairlife protein shake', 150)]);
  healthPlan.recentFoods.mockResolvedValue([food('Cold brew coffee', 5), food('Turkey sandwich', 380)]);
  healthPlan.addEntry.mockImplementation(async (_id, e) => ({ uuid: `logged-${e.label}`, ...e }));
});

const resolve = (raw) => foodLog.resolve(42, raw, NOW);

test('their own foods take their own numbers, on their local day', async () => {
  const p = await resolve({ foods: ['my usual breakfast', 'protein shake'], calories: 9000 });
  expect(p.eaten_on).toBe('2026-11-27');
  expect(p.foods.map((f) => [f.label, f.known, f.calories])).toEqual([['Breakfast bowl', true, 420], ['Fairlife protein shake', true, 150]]);
  expect(foodLog.summarize(p)).toBe('Log Breakfast bowl (420 kcal), Fairlife protein shake (150 kcal)');
  expect(JSON.stringify(p)).not.toContain('9000');
});

test('servings line up with the foods and multiply their own numbers', async () => {
  foodScan.describe.mockResolvedValue({ entry: { uuid: 'u', label: 'Toast', calories: 160 } });
  const p = await resolve({ foods: ['Turkey sandwich', 'toast'], food_servings: [3, 2] });
  expect(foodLog.summarize(p)).toBe('Log 3 servings of Turkey sandwich (1140 kcal), 2 servings of "toast" (I\'ll look up the numbers)');
  await foodLog.log(42, p);
  expect(healthPlan.addEntry).toHaveBeenCalledWith(42, expect.objectContaining({ portions: 3, calories: 1140 }));
  expect(foodScan.describe).toHaveBeenCalledWith(42, { text: '2 servings of toast', eaten_on: '2026-11-27' });
  expect(foodLog.sameAs(p, await resolve({ foods: ['Turkey sandwich', 'toast'], food_servings: [1, 2] }))).toBe(false);
  await expect(resolve({ foods: ['Turkey sandwich', 'toast'], food_servings: [3] })).rejects.toThrow('one number for each food');
  await expect(resolve({ foods: ['toast'], food_servings: [0] })).rejects.toThrow('between 0.1 and 100');
});

test('one plain word is what they had, not the nearest food of theirs', async () => {
  const p = await resolve({ foods: ['coffee'] });
  expect(p.foods).toEqual([{ label: 'coffee', known: false }]);
  expect(foodLog.summarize(p)).toContain("I'll look up the numbers");
});

test('an unknown usual is asked about, never looked up', async () => {
  await expect(resolve({ foods: ['my usual dinner'] })).rejects.toThrow(/Theirs: "Breakfast bowl"/);
  expect(foodScan.describe).not.toHaveBeenCalled();
});

test('an ambiguous name is asked about', async () => {
  healthPlan.favorites.mockResolvedValue([food('Vanilla protein shake'), food('Chocolate protein shake')]);
  await expect(resolve({ foods: ['protein shake'] })).rejects.toThrow('ask which one');
});

test('days are bounded', async () => {
  expect((await resolve({ foods: ['toast'], food_day: 'yesterday' })).eaten_on).toBe('2026-11-26');
  await expect(resolve({ foods: ['toast'], food_day: '2026-11-28' })).rejects.toThrow("hasn't happened");
  await expect(resolve({ foods: ['toast'], food_day: '2026-10-01' })).rejects.toThrow('7 days');
  await expect(resolve({ foods: ['toast'], food_day: 'soon' })).rejects.toThrow('food_day');
  await expect(resolve({ foods: [] })).rejects.toThrow('ate or drank');
  await expect(resolve({ foods: Array(7).fill('toast') })).rejects.toThrow('At most 6');
});

test('a repeat is the same request unless they said another', async () => {
  const first = await resolve({ foods: ['Turkey sandwich'] });
  expect(foodLog.sameAs(first, await resolve({ foods: ['turkey sandwich'] }))).toBe(true);
  expect(foodLog.sameAs(first, await resolve({ foods: ['turkey sandwich'], food_again: true }))).toBe(false);
  expect(foodLog.sameAs(first, await resolve({ foods: ['turkey sandwich'], food_day: 'yesterday' }))).toBe(false);
});

test('a failed lookup never costs the foods that were found', async () => {
  foodScan.describe.mockRejectedValue(new Error('no numbers'));
  const p = await resolve({ foods: ['moon cheese', 'Turkey sandwich'] });
  const out = await foodLog.log(42, p);
  expect(out.ref).toBe('logged-Turkey sandwich');
  expect(out.detail).toContain('moon cheese');
  expect(healthPlan.addEntry).toHaveBeenCalledTimes(1);
  await expect(foodLog.log(42, await resolve({ foods: ['moon cheese'] }))).rejects.toThrow('Enter it on the Health page');
});

test('a looked-up food reports its numbers', async () => {
  foodScan.describe.mockResolvedValue({ entry: { uuid: 'u', label: 'Big Mac', calories: 590, protein_g: 25 } });
  const out = await foodLog.log(42, await resolve({ foods: ['a Big Mac'] }));
  expect(out.detail).toBe('Big Mac: 590 kcal, 25 g protein');
  expect(foodScan.describe).toHaveBeenCalledWith(42, { text: 'a Big Mac', eaten_on: '2026-11-27' });
});

test('only an adult account of its own may log', async () => {
  audienceForProfile.mockResolvedValueOnce('child');
  await expect(resolve({ foods: ['toast'] })).rejects.toThrow('adult accounts');
  db.query.mockResolvedValue([[{ google_id: 'g' }]]);
  audienceForProfile.mockResolvedValue('child');
  expect(await foodLog.adult(1)).toBe(false);
  audienceForProfile.mockResolvedValue('adult');
  expect(await foodLog.adult(1)).toBe(true);
  db.query.mockResolvedValue([[{ google_id: null }]]);
  expect(await foodLog.adult(1)).toBe(false);
});

describe('a parent logging a child\'s food (log_kid_food)', () => {
  const familyFood = require('./familyFood');
  const THOMAS = { uuid: '11111111-1111-1111-1111-111111111111', profileUuid: 'p3', profileId: 3, name: 'Thomas Bryson', firstName: 'Thomas' };
  let kids = [THOMAS];
  const spies = [];
  beforeEach(() => {
    kids = [THOMAS];
    spies.push(jest.spyOn(familyFood, 'kidsOf').mockImplementation(async () => kids));
    spies.push(jest.spyOn(familyFood, 'kidByName').mockImplementation(async (_id, n) => kids.find((k) => k.firstName.toLowerCase() === String(n).toLowerCase()) || null));
    spies.push(jest.spyOn(familyFood, 'kidFor').mockImplementation(async (_id, uuid) => kids.find((k) => k.uuid === uuid) || null));
  });
  afterEach(() => spies.splice(0).forEach((s) => s.mockRestore()));

  test('matches the child by first name and uses the child\'s own foods, on the parent\'s day', async () => {
    healthPlan.favorites.mockImplementation(async (id) => (id === 3 ? [food('PB&J sandwich', 350)] : [food('Breakfast bowl', 420)]));
    healthPlan.recentFoods.mockResolvedValue([]);
    const p = await foodLog.resolveKid(42, { kid: 'thomas', foods: ['PB&J sandwich'] }, NOW);
    expect(p.kid).toEqual({ uuid: THOMAS.uuid, name: 'Thomas' });
    expect(p.eaten_on).toBe('2026-11-27');
    expect(p.foods[0]).toMatchObject({ label: 'PB&J sandwich', known: true, calories: 350 });
    expect(foodLog.summarize(p)).toBe("Log PB&J sandwich (350 kcal) to Thomas's food log");
    expect(healthPlan.favorites).toHaveBeenCalledWith(3);
  });

  test('refuses a child who isn\'t theirs, and a caller who isn\'t an adult', async () => {
    await expect(foodLog.resolveKid(42, { kid: 'Lena', foods: ['apple'] }, NOW)).rejects.toThrow(/Thomas/);
    audienceForProfile.mockResolvedValue('child');
    await expect(foodLog.resolveKid(3, { kid: 'Thomas', foods: ['apple'] }, NOW)).rejects.toThrow(/Only a parent/);
  });

  test('checks the child again when it runs, and writes to the child\'s profile', async () => {
    const p = { kid: { uuid: THOMAS.uuid, name: 'Thomas' }, eaten_on: '2026-11-27', foods: [{ ...food('Apple', 95), known: true }] };
    await foodLog.logKid(42, p);
    expect(healthPlan.addEntry).toHaveBeenCalledWith(3, expect.objectContaining({ label: 'Apple' }));
    kids = [];
    healthPlan.addEntry.mockClear();
    await expect(foodLog.logKid(42, p)).rejects.toMatchObject({ status: 403 });
    expect(healthPlan.addEntry).not.toHaveBeenCalled();
  });

  test('the same food for two children is two requests', () => {
    const a = { kid: { uuid: 'a' }, eaten_on: '2026-11-27', foods: [{ label: 'Apple' }] };
    expect(foodLog.sameAs(a, { ...a, kid: { uuid: 'b' } })).toBe(false);
    expect(foodLog.sameAs(a, { ...a })).toBe(true);
  });
});
