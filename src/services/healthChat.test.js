jest.mock('../helpers/db', () => ({ query: jest.fn() }));
jest.mock('./workoutHistory', () => ({ list: async () => [] }));
jest.mock('./audience', () => ({ audienceForProfile: jest.fn() }));
jest.mock('./foodScan', () => ({ describe: jest.fn() }));
const db = require('../helpers/db');
const { audienceForProfile } = require('./audience');
const healthPlan = require('./healthPlan');
const symptomLog = require('./symptomLog');
const chat = require('./healthChat');

// 9 PM on the 12th in New York, already the 13th in UTC.
const NOW = new Date('2026-12-13T02:00:00Z');
const food = (label, over = {}) => ({ uuid: `u-${label}`, label, portions: 1, calories: 310, protein_g: 17, carbs_g: 33, fat_g: 11, water_oz: null, sodium_mg: 820, fiber_g: 3, micros: null, serving: '1 cup', ...over });
const symptom = (name, over = {}) => ({ uuid: `s-${name}-${over.started_on || ''}`, kind: name.toLowerCase(), label: null, name, severity: 3, started_on: '2026-12-11', started_time: null, ended_on: '2026-12-11', ended_time: null, ongoing: false, notes: null, ...over });

beforeEach(() => {
  jest.restoreAllMocks();
  db.query.mockResolvedValue([[{ timezone: 'America/New_York', google_id: 'g' }]]);
  audienceForProfile.mockResolvedValue('adult');
  jest.spyOn(healthPlan, 'nutrition').mockResolvedValue({ entries: [food('Great Value Lasagna'), food('Side salad', { calories: 60 })] });
  jest.spyOn(healthPlan, 'favorites').mockResolvedValue([food('Breakfast bowl', { calories: 420 })]);
  jest.spyOn(healthPlan, 'recentFoods').mockResolvedValue([food('Great Value Lasagna')]);
  for (const f of ['updateEntry', 'removeEntry', 'updateFavorite', 'removeFavorite']) jest.spyOn(healthPlan, f).mockResolvedValue(true);
  jest.spyOn(healthPlan, 'saveFavorite').mockResolvedValue({ uuid: 'fav' });
  jest.spyOn(healthPlan, 'saveTargets').mockResolvedValue({});
  jest.spyOn(symptomLog, 'list').mockResolvedValue({ entries: [symptom('Headache', { started_on: '2026-12-12', ended_on: null, ongoing: true }), symptom('Headache'), symptom('Constipation')] });
  jest.spyOn(symptomLog, 'add').mockResolvedValue({ uuid: 'new' });
  jest.spyOn(symptomLog, 'update').mockResolvedValue({});
  jest.spyOn(symptomLog, 'remove').mockResolvedValue(true);
});

test('"make the lasagna 3 servings" multiplies what is stored, on their local day', async () => {
  const p = await chat.resolveFoodEdit(1, { food_entry: 'lasagna', food_new_servings: 3 }, NOW);
  expect(healthPlan.nutrition).toHaveBeenCalledWith(1, { today: '2026-12-12' });
  expect(chat.summarizeFoodEdit(p)).toBe('Change Great Value Lasagna, logged 2026-12-12, to 3 servings');
  expect((await chat.applyFoodEdit(1, p)).detail).toBe('Now 930 kcal');
  expect(healthPlan.updateEntry).toHaveBeenCalledWith(1, 'u-Great Value Lasagna', expect.objectContaining({ portions: 3, calories: 930, sodium_mg: 2460, fiber_g: 9 }));
});

test('a stated number is for one serving and leaves the others alone', async () => {
  healthPlan.nutrition.mockResolvedValue({ entries: [food('Lasagna', { portions: 2, calories: 620, sodium_mg: 1640 })] });
  const p = await chat.resolveFoodEdit(1, { food_entry: 'lasagna', food_numbers: [{ nutrient: 'sodium_mg', amount: 900 }, { nutrient: 'iron_mg', amount: 2 }] }, NOW);
  await chat.applyFoodEdit(1, p);
  expect(healthPlan.updateEntry.mock.calls[0][2]).toMatchObject({ portions: 2, calories: 620, sodium_mg: 1800, micros: { iron_mg: 4 } });
});

test('an unclear, missing or pointless edit is refused with the choices', async () => {
  await expect(chat.resolveFoodEdit(1, { food_entry: 'pizza', food_new_servings: 2 }, NOW)).rejects.toThrow('"Side salad"');
  await expect(chat.resolveFoodEdit(1, { food_entry: 'lasagna' }, NOW)).rejects.toThrow('what to change');
  await expect(chat.resolveFoodEdit(1, { food_entry: 'lasagna', food_new_servings: 0 }, NOW)).rejects.toMatchObject({ code: 'invalid_action_params' });
  await expect(chat.resolveFoodEdit(1, { food_entry: 'lasagna', food_numbers: [{ nutrient: 'constructor', amount: 1 }] }, NOW)).rejects.toThrow('nutrient is one of');
  healthPlan.nutrition.mockResolvedValue({ entries: [food('Beef lasagna'), food('Veggie lasagna')] });
  await expect(chat.resolveFoodRemoval(1, { food_entry: 'lasagna' }, NOW)).rejects.toThrow('ask which one');
});

test('a food gone since the card was shown fails instead of changing another', async () => {
  const p = await chat.resolveFoodEdit(1, { food_entry: 'lasagna', food_new_servings: 3 }, NOW);
  healthPlan.nutrition.mockResolvedValue({ entries: [] });
  await expect(chat.applyFoodEdit(1, p)).rejects.toMatchObject({ status: 404 });
  expect(healthPlan.updateEntry).not.toHaveBeenCalled();
});

test('favorites are saved from the log, or from numbers they gave', async () => {
  const p = await chat.resolveFavorite(1, { favorite_change: 'save', favorite_food: 'lasagna' });
  expect(p.food).toMatchObject({ label: 'Great Value Lasagna', calories: 310, sodium_mg: 820 });
  expect(p.food.uuid).toBeUndefined();
  await expect(chat.resolveFavorite(1, { favorite_change: 'save', favorite_food: 'Protein shake' })).rejects.toThrow('ask for its calories');
  expect((await chat.resolveFavorite(1, { favorite_change: 'save', favorite_food: 'Protein shake', food_numbers: [{ nutrient: 'calories', amount: 160 }] })).food).toMatchObject({ label: 'Protein shake', calories: 160 });
  const edit = await chat.resolveFavorite(1, { favorite_change: 'edit', favorite_food: 'breakfast bowl', food_numbers: [{ nutrient: 'calories', amount: 400 }] });
  await chat.applyFavorite(1, edit);
  expect(healthPlan.updateFavorite).toHaveBeenCalledWith(1, 'u-Breakfast bowl', expect.objectContaining({ calories: 400, sodium_mg: 820, label: 'Breakfast bowl' }));
  await expect(chat.resolveFavorite(1, { favorite_change: 'wipe', favorite_food: 'x' })).rejects.toThrow('save, edit or remove');
});

test('targets: pounds become kilograms, ranges hold, and clearing is explicit', async () => {
  const p = await chat.resolveTargets(1, { nutrition_targets: [{ target: 'sodium_mg', amount: 2000 }, { target: 'target_weight_lb', amount: 200 }], nutrition_targets_clear: ['fiber_g'] });
  expect(chat.summarizeTargets(p)).toBe('Set your targets: sodium 2000 mg, target weight 200 lb; no target for fiber');
  await chat.applyTargets(1, p);
  expect(healthPlan.saveTargets).toHaveBeenCalledWith(1, { sodium_mg: 2000, target_weight_kg: 90.72, fiber_g: null });
  await expect(chat.resolveTargets(1, { nutrition_targets: [{ target: 'sodium_mg', amount: null }] })).rejects.toThrow('between 500 and 10000');
  await expect(chat.resolveTargets(1, { nutrition_targets: [{ target: 'profile_id', amount: 2 }] })).rejects.toThrow('A target is one of');
  await expect(chat.resolveTargets(1, {})).rejects.toThrow('which target');
});

test('a symptom is logged on their day, in their words when it has no kind', async () => {
  const p = await chat.resolveSymptom(1, { symptom: 'headache', symptom_severity: 4, symptom_ongoing: true }, NOW);
  expect(p).toMatchObject({ kind: 'headache', severity: 4, started_on: '2026-12-12', ended_on: null, ongoing: true });
  expect(chat.summarizeSymptom(p)).toBe('Log in your private symptom history: Headache, 4 of 5 (bad), 2026-12-12, still going');
  await chat.applySymptom(1, p);
  expect(symptomLog.add).toHaveBeenCalledWith(1, expect.objectContaining({ source: 'chat', ongoing: true }));
  expect(await chat.resolveSymptom(1, { symptom: 'ringing ears', symptom_day: 'yesterday' }, NOW)).toMatchObject({ kind: 'other', label: 'ringing ears', started_on: '2026-12-11', ended_on: '2026-12-11' });
  await expect(chat.resolveSymptom(1, { symptom: 'headache', symptom_severity: 9 }, NOW)).rejects.toMatchObject({ code: 'invalid_action_params' });
});

test('"my headache is gone" ends the one still going; two old ones are asked about', async () => {
  const p = await chat.resolveSymptomEdit(1, { symptom_entry: 'headache', symptom_ended_day: 'today' }, NOW);
  expect(p.changes).toEqual({ ended_on: '2026-12-12' });
  expect((await chat.resolveSymptomEdit(1, { symptom_entry: 'headache', symptom_entry_day: '2026-12-11', symptom_severity: 2 }, NOW)).started_on).toBe('2026-12-11');
  symptomLog.list.mockResolvedValue({ entries: [symptom('Headache'), symptom('Headache', { started_on: '2026-12-03', ended_on: '2026-12-03' })] });
  await expect(chat.resolveSymptomRemoval(1, { symptom_entry: 'headache' }, NOW)).rejects.toThrow('Ask which one');
  await expect(chat.resolveSymptomEdit(1, { symptom_entry: 'rash', symptom_severity: 2 }, NOW)).rejects.toThrow('No logged symptom');
});

test('nothing here is open to a child account', async () => {
  audienceForProfile.mockResolvedValue('child');
  for (const go of [chat.resolveFoodEdit, chat.resolveFoodRemoval, chat.resolveFavorite, chat.resolveTargets, chat.resolveSymptom, chat.resolveSymptomEdit, chat.resolveSymptomRemoval]) {
    await expect(go(1, { food_entry: 'x', symptom: 'headache', symptom_entry: 'headache', favorite_change: 'remove', favorite_food: 'x' }, NOW)).rejects.toThrow('adult accounts');
  }
});

test('corrections and targets can never have a standing approval', () => {
  const actions = require('./actions/healthActions');
  expect(actions.filter((a) => a.standing).map((a) => a.id)).toEqual(['log_symptom', 'update_symptom']);
  // The names the model is told are the names accepted.
  const told = (id, param) => actions.find((a) => a.id === id).params[param];
  for (const name of chat.TARGET_NAMES) expect(told('set_nutrition_targets', 'nutrition_targets')).toContain(name);
  for (const name of chat.NUTRIENT_NAMES.filter((n) => !/^(cholesterol|calcium|iron|magnesium|zinc|vitamin|folate)/.test(n))) expect(told('update_food_entry', 'food_numbers')).toContain(name);
});

test('the cardio goal is said as a weekly one', async () => {
  const p = await chat.resolveTargets(1, { nutrition_targets: [{ target: 'cardio_minutes', amount: 150 }] });
  expect(chat.summarizeTargets(p)).toBe('Set your targets: cardio 150 minutes a week');
  await expect(chat.resolveTargets(1, { nutrition_targets: [{ target: 'cardio_minutes', amount: 5 }] })).rejects.toThrow('between 10 and 1500 minutes a week');
});
