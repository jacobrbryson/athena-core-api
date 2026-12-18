jest.mock('./healthPlan', () => ({ searchLogged: jest.fn(async () => []), dislikes: jest.fn(async () => []), isDisliked: jest.fn(() => false) }));
jest.mock('./secrets', () => ({ getSecret: jest.fn() }));
const healthPlan = require('./healthPlan');
const secrets = require('./secrets');
const { search, _test } = require('./foodSearch');

const realFetch = global.fetch;
const n = (nutrientId, unitName, value) => ({ nutrientId, unitName, value });
const egg = { fdcId: 1, description: 'Egg, whole, boiled or poached', foodNutrients: [n(1008, 'KCAL', 143), n(1003, 'G', 12.5), n(1093, 'MG', 129), n(1178, 'UG', 1.1), n(1106, 'IU', 500)],
  foodMeasures: [{ disseminationText: 'Quantity not specified', gramWeight: 50, rank: 4 }, { disseminationText: '1 cup', gramWeight: 135, rank: 3 }, { disseminationText: '1 egg', gramWeight: 50, rank: 1 }] };
const yogurt = { fdcId: 2, description: 'VANILLA GREEK YOGURT', brandName: 'YOPLAIT', servingSize: 163, servingSizeUnit: 'GRM', householdServingFullText: '2/3 CUP', gtinUpc: '10070470411672', foodNutrients: [n(1008, 'KCAL', 92)] };
const answer = (sets) => jest.fn(async (_url, { body }) => {
  const foods = sets[JSON.parse(body).dataType[0]];
  return foods ? { ok: true, json: async () => ({ foods }) } : { ok: false, status: 500 };
});

beforeEach(() => { jest.clearAllMocks(); _test.cache.clear(); secrets.getSecret.mockResolvedValue('key'); jest.spyOn(console, 'warn').mockImplementation(() => {}); });
afterAll(() => { global.fetch = realFetch; });

test('a USDA food keeps its portions, per-100 numbers and units', () => {
  const f = _test.foodOf(egg);
  expect(f.portions).toEqual([{ name: '1 egg', amount: 50 }, { name: '1 cup', amount: 135 }, { name: '100 g', amount: 100 }]);
  // Vitamin A came in IU, which can't be converted, so it's unknown.
  expect(f.per100).toMatchObject({ calories: 143, protein_g: 12.5, carbs_g: null, sodium_mg: 129, fiber_g: null, micros: { vitamin_b12_mcg: 1.1 } });
  expect(_test.foodOf(yogurt)).toMatchObject({ label: 'Vanilla Greek Yogurt', brand: 'Yoplait', barcode: '10070470411672', portions: [{ name: '2/3 cup', amount: 163 }, { name: '100 g', amount: 100 }] });
  expect(_test.foodOf({ description: 'No calories', foodNutrients: [] })).toBeNull();
});

test('a label serving is tidied', () => {
  expect(['2 ONZ', '8 OZA', '1 bag | null', '150g', '', undefined].map(_test.householdOf)).toEqual(['2 oz', '8 fl oz', '1 bag', null, null, null]);
});

test('plain names come first, and baby food only when asked for', () => {
  const foods = ['Baby Toddler bananas', 'Pudding, banana', 'Banana chips', 'Banana, raw', 'Banana, raw'].map(label => ({ label }));
  expect(_test.ranked(foods, 'banan').map(f => f.label)).toEqual(['Banana, raw', 'Banana chips', 'Pudding, banana', 'Baby Toddler bananas']);
  expect(_test.ranked(foods, 'baby banana')[0].label).toBe('Baby Toddler bananas');
});

test('searches both USDA sets with only the words typed, then answers from the cache', async () => {
  global.fetch = answer({ 'Survey (FNDDS)': [egg], Branded: [yogurt] });
  healthPlan.searchLogged.mockResolvedValue([{ uuid: 'mine' }]);
  const r = await search(42, ' Egg* boil ');
  expect(r).toMatchObject({ mine: [{ uuid: 'mine' }], usda: { status: 'ok', foods: [{ id: 1 }, { id: 2 }] } });
  expect(healthPlan.searchLogged).toHaveBeenCalledWith(42, 'Egg* boil');
  const sent = JSON.parse(global.fetch.mock.calls[0][1].body);
  expect(sent).toEqual({ query: 'egg boil*', dataType: ['Survey (FNDDS)'], requireAllWords: true, pageSize: 50 });
  expect(global.fetch.mock.calls[0][0]).not.toContain('key');
  await search(43, 'egg boil');
  expect(global.fetch).toHaveBeenCalledTimes(2);
});

test('their own foods still come back when USDA is short, off, half down or down', async () => {
  healthPlan.searchLogged.mockResolvedValue([{ uuid: 'mine' }]);
  global.fetch = answer({ Branded: [yogurt] });
  expect((await search(42, 'eg')).usda.status).toBe('short');
  expect(global.fetch).not.toHaveBeenCalled();
  expect((await search(42, 'yogurt')).usda).toMatchObject({ status: 'ok', foods: [{ id: 2 }] });
  global.fetch = answer({});
  await expect(search(42, 'bagel')).resolves.toMatchObject({ mine: [{ uuid: 'mine' }], usda: { status: 'failed' } });
  secrets.getSecret.mockResolvedValue(null);
  await expect(search(42, 'bagel')).resolves.toMatchObject({ mine: [{ uuid: 'mine' }], usda: { status: 'off' } });
  await expect(search(42, undefined)).resolves.toMatchObject({ mine: [] });
});
