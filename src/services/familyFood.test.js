jest.mock('../helpers/db', () => ({ query: jest.fn() }));
jest.mock('./family', () => ({ getFamilyForProfile: jest.fn() }));
const db = require('../helpers/db');
const { getFamilyForProfile } = require('./family');
const familyFood = require('./familyFood');

const T = '11111111-1111-1111-1111-111111111111';
const S = '22222222-2222-2222-2222-222222222222';
beforeEach(() => {
  jest.clearAllMocks();
  getFamilyForProfile.mockResolvedValue({ id: 1 });
  db.query.mockResolvedValue([[
    { uuid: T, display_name: 'Thomas Bryson', profile_id: 3, profile_uuid: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' },
    { uuid: S, display_name: 'Skylar Bryson', profile_id: 5, profile_uuid: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' },
  ]]);
});

test('a parent reaches the children of their own family only', async () => {
  expect((await familyFood.kidFor(1, T)).profileId).toBe(3);
  expect((await familyFood.kidFor(1, `child:${S}`)).profileId).toBe(5);
  expect((await familyFood.kidFor(1, 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb')).profileId).toBe(5);
  expect(db.query.mock.calls[0][1]).toEqual([1]);
  expect(await familyFood.kidFor(1, '33333333-3333-3333-3333-333333333333')).toBeNull();
  expect(await familyFood.kidFor(1, "x' OR 1=1")).toBeNull();
});

test('someone with no parent role in a family has no children to reach', async () => {
  getFamilyForProfile.mockResolvedValue(null);
  expect(await familyFood.kidsOf(3)).toEqual([]);
  expect(await familyFood.kidFor(3, T)).toBeNull();
  expect(db.query).not.toHaveBeenCalled();
});

test('children by name: first or full, case aside', async () => {
  expect((await familyFood.kidByName(1, 'skylar')).profileId).toBe(5);
  expect((await familyFood.kidByName(1, "Thomas's")).profileId).toBe(3);
  expect((await familyFood.kidByName(1, 'Thomas Bryson')).profileId).toBe(3);
  expect(await familyFood.kidByName(1, 'Lena')).toBeNull();
});

test('a child sees what they ate and their water, never a number', () => {
  const entry = { uuid: 'e', eaten_on: '2026-12-17', label: 'Pizza', portions: 2, calories: 600, protein_g: 20, carbs_g: 70, fat_g: 24, water_oz: null, sodium_mg: 900, source: 'photo', serving: '1 slice', favorite: null, created_at: 'x' };
  const day = {
    date: '2026-12-17', entries: [entry], totals: { calories: 600, protein_g: 20, carbs_g: 70, fat_g: 24, water_oz: 16 }, nutrients: { sodium_mg: { total: 900 } },
    days: [{ date: '2026-12-17', logged: true, totals: { calories: 600, water_oz: 16 }, nutrients: {} }],
    favorites: [{ uuid: 'f', label: 'Pizza', calories: 300, serving: '1 slice' }], recent: [], dislikes: [{ uuid: 'd', label: 'Olives' }],
  };
  const seen = familyFood.kidView({ entry, how: 'photo', note: 'About 600 kcal', nutrition: day, targets: { calories: 2000 } });
  const text = JSON.stringify(seen);
  for (const word of ['calories', 'protein', 'carbs', 'fat_g', 'sodium', 'kcal', 'targets', '600', '2000']) expect(text).not.toContain(word);
  expect(seen.nutrition.totals).toEqual({ water_oz: 16 });
  expect(seen.nutrition.entries[0]).toMatchObject({ label: 'Pizza', portions: 2, serving: '1 slice' });
  expect(seen.nutrition.favorites).toEqual([{ uuid: 'f', label: 'Pizza', serving: '1 slice' }]);
  expect(seen.nutrition.dislikes).toEqual([{ uuid: 'd', label: 'Olives' }]);
});
