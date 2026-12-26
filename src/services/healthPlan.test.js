jest.mock('../helpers/db', () => ({ query: jest.fn(), getConnection: jest.fn() }));
jest.mock('./workoutHistory', () => ({ list: jest.fn(), cardioBetween: jest.fn(async () => 0) }));
jest.mock('./nutrientFill', () => ({ ...jest.requireActual('./nutrientFill'), quickly: jest.fn(async () => {}) }));
jest.mock('./research/fuel', () => ({ promptLine: jest.fn(async () => null) }));
const db = require('../helpers/db');
const workoutHistory = require('./workoutHistory');
const healthPlan = require('./healthPlan');

beforeEach(() => jest.clearAllMocks());
/** Fiber, sugar, saturated fat, sodium, potassium, caffeine, alcohol, the micros and which are estimates, all unknown. */
const NO_NUTRIENTS = Array(9).fill(null);

test('weeks run Monday to Sunday', () => {
  const { weekdayOf, mondayOf } = healthPlan._test;
  expect(weekdayOf('2026-10-12')).toBe(0); // Monday
  expect(weekdayOf('2026-10-18')).toBe(6); // Sunday
  expect(mondayOf('2026-10-14')).toBe('2026-10-12');
  expect(mondayOf('2026-10-18')).toBe('2026-10-12');
});

test('a recorded workout of the matching kind ticks the session; a mark wins over it', async () => {
  db.query
    .mockResolvedValueOnce([[{ id: 7, uuid: 'prog', name: 'Hypertrophy', goal: null, starts_on: '2026-10-05', weeks: 22 }]])
    .mockResolvedValueOnce([[
      { id: 1, uuid: 'mon', weekday: 0, kind: 'gym', title: 'Gym A', focus: 'Upper', detail: null, exercises: '[]' },
      { id: 2, uuid: 'tue', weekday: 1, kind: 'recovery', title: 'Recovery', focus: 'Active', detail: null, exercises: null },
      { id: 3, uuid: 'wed', weekday: 2, kind: 'gym', title: 'Gym B', focus: 'Lower', detail: null, exercises: '["Leg press","RDL"]' },
      { id: 4, uuid: 'thu', weekday: 3, kind: 'run', title: 'Run', focus: null, detail: '3–5 miles', exercises: null },
    ]])
    .mockResolvedValueOnce([[{ session_id: 4, done_on: '2026-10-15', status: 'skipped' }]]);
  workoutHistory.list.mockResolvedValue([
    { date: '2026-10-12', sport: 'weightlifting_msk', minutes: 60, strain: 11 },
    { date: '2026-10-15', sport: 'running', minutes: 30, strain: 9 },
  ]);
  const p = await healthPlan.program(42, { today: '2026-10-13' });
  expect(p.week_number).toBe(2);
  expect(p.sessions.map(s => [s.uuid, s.date, s.status])).toEqual([
    ['mon', '2026-10-12', 'done'],
    ['tue', '2026-10-13', 'today'],
    ['wed', '2026-10-14', 'planned'],
    ['thu', '2026-10-15', 'skipped'],
  ]);
  expect(p.sessions[2].exercises).toEqual(['Leg press', 'RDL']);
  // Every read is the caller's own rows.
  expect(db.query.mock.calls[0][1]).toEqual([42]);
  expect(db.query.mock.calls[2][1][1]).toBe(42);
});

test('marking a session checks it belongs to the caller before writing', async () => {
  db.query.mockResolvedValueOnce([[]]);
  await expect(healthPlan.markSession(42, 'someone-elses', { date: '2026-10-13', status: 'done' })).resolves.toBe(false);
  expect(db.query).toHaveBeenCalledTimes(1);
  expect(db.query.mock.calls[0][0]).toContain('p.profile_id = ?');
  await expect(healthPlan.markSession(42, 'x', { date: 'soon', status: 'done' })).rejects.toThrow('date');
  await expect(healthPlan.markSession(42, 'x', { date: '2026-10-13', status: 'crushed' })).rejects.toThrow('Status');
});

test('a program is validated before anything is written', async () => {
  await expect(healthPlan.saveProgram(42, { name: 'X', weeks: 8, sessions: [] })).rejects.toThrow('at least one session');
  await expect(healthPlan.saveProgram(42, { name: 'X', weeks: 8, sessions: [{ weekday: 7, kind: 'gym', title: 'A' }] })).rejects.toThrow('weekday');
  await expect(healthPlan.saveProgram(42, { name: 'X', weeks: 8, sessions: [{ weekday: 0, kind: 'nap', title: 'A' }] })).rejects.toThrow('kind');
  await expect(healthPlan.saveProgram(42, { name: '', weeks: 8, sessions: [{ weekday: 0, kind: 'gym', title: 'A' }] })).rejects.toThrow('name');
  expect(db.getConnection).not.toHaveBeenCalled();
});

test('saving a program ends the old one inside the same transaction', async () => {
  const conn = { beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(), query: jest.fn() };
  conn.query.mockResolvedValueOnce([[{ id: 3 }]]).mockResolvedValueOnce([{}]).mockResolvedValueOnce([{ insertId: 9 }]).mockResolvedValueOnce([{}]).mockResolvedValueOnce([{}]);
  db.getConnection.mockResolvedValue(conn);
  await healthPlan.saveProgram(42, { name: 'Hypertrophy', weeks: 22, starts_on: '2026-10-05', sessions: [{ weekday: 0, kind: 'gym', title: 'Gym A', exercises: ['Bench', 5] }] });
  expect(conn.query.mock.calls[1][0]).toContain('SET ended_at');
  expect(conn.query.mock.calls[1][1]).toEqual([42]);
  const rows = conn.query.mock.calls[3][1][0];
  expect(rows[0][1]).toBe(9);
  expect(JSON.parse(rows[0][7])).toEqual(['Bench']);
  // This week's ticks follow the edit onto the new sessions, the caller's only.
  expect(conn.query.mock.calls[4][0]).toContain('INSERT IGNORE INTO training_log');
  expect(conn.query.mock.calls[4][1]).toEqual([9, [3], 42]);
  expect(conn.commit).toHaveBeenCalled();
  expect(conn.release).toHaveBeenCalled();
});

test('food entries are bounded, and a water-only entry names itself', async () => {
  await expect(healthPlan.addEntry(42, { label: 'Shake' })).rejects.toThrow('calories');
  await expect(healthPlan.addEntry(42, { label: 'Feast', calories: 90000 })).rejects.toThrow('calories must be');
  db.query.mockResolvedValueOnce([{}]);
  const water = await healthPlan.addEntry(42, { eaten_on: '2026-10-13', water_oz: 16 });
  expect(water.label).toBe('Water');
  expect(db.query.mock.calls[0][1].slice(1, 4)).toEqual([42, '2026-10-13', 'Water']);
});

test('nutrition totals sum the day and fill the week with empty days', async () => {
  db.query.mockResolvedValueOnce([[
    { uuid: 'a', eaten_on: '2026-10-13', label: 'Eggs', calories: 300, protein_g: '24.0', carbs_g: '2.0', fat_g: '20.0', water_oz: null, created_at: new Date() },
    { uuid: 'b', eaten_on: '2026-10-13', label: 'Shake', calories: 200, protein_g: '40.5', carbs_g: null, fat_g: null, water_oz: '12.0', created_at: new Date() },
    { uuid: 'c', eaten_on: '2026-10-10', label: 'Pasta', calories: 800, protein_g: null, carbs_g: null, fat_g: null, water_oz: null, created_at: new Date() },
  ]]).mockResolvedValueOnce([[{ uuid: 'fav-1', label: 'shake', calories: 200, protein_g: '40.5', carbs_g: null, fat_g: null, water_oz: null, serving: null, barcode: null }]])
    .mockResolvedValueOnce([[]])
    .mockResolvedValueOnce([[{ uuid: 'd1', label: 'Mushrooms' }]]);
  const n = await healthPlan.nutrition(42, { today: '2026-10-13' });
  expect(n.totals).toEqual({ calories: 500, protein_g: 64.5, carbs_g: 2, fat_g: 20, water_oz: 12 });
  expect(n.entries).toHaveLength(2);
  expect(n.days).toHaveLength(7);
  expect(n.days[0].date).toBe('2026-10-07');
  expect(n.days.find(d => d.date === '2026-10-10').totals.calories).toBe(800);
  expect(n.days.find(d => d.date === '2026-10-11').logged).toBe(false);
  // A favorite with the same name (any case) stars the entry; an entry without one isn't.
  expect(n.entries.map(e => [e.label, e.favorite, e.source])).toEqual([['Eggs', null, 'manual'], ['Shake', 'fav-1', 'manual']]);
  expect(n.favorites.map(f => f.uuid)).toEqual(['fav-1']);
  expect(n.dislikes).toEqual([{ uuid: 'd1', label: 'Mushrooms' }]);
});

test('recent foods are the caller\'s own, distinct by name, newest first, and skip favorites', async () => {
  const row = (uuid, label) => ({ uuid, label, calories: 100, protein_g: null, carbs_g: null, fat_g: null, water_oz: null, serving: null, barcode: null });
  const rows = [row('e1', 'Toast'), row('e2', 'Shake'), row('e3', 'toast '), row('e4', 'Eggs')];
  for (let i = 0; i < 40; i++) rows.push(row(`x${i}`, `Food ${i}`));
  db.query.mockResolvedValueOnce([rows]);
  const recent = await healthPlan.recentFoods(42, [{ uuid: 'fav-1', label: 'shake' }]);
  expect(db.query.mock.calls[0][1]).toEqual([42]);
  expect(db.query.mock.calls[0][0]).toContain('deleted_at IS NULL');
  expect(recent).toHaveLength(25);
  expect(recent.slice(0, 3).map(f => [f.uuid, f.label])).toEqual([['e1', 'Toast'], ['e4', 'Eggs'], ['x0', 'Food 0']]);
});

test('the manual form\'s favorite box stars the food as it logs it', async () => {
  const inserts = [];
  db.query.mockImplementation(async (sql, params) => { if (/^INSERT/.test(sql)) { inserts.push([sql, params]); return [{}]; } return [[]]; });
  const e = await healthPlan.addEntry(42, { eaten_on: '2026-10-13', label: 'Greek yogurt', calories: 150, protein_g: 20, source: 'nonsense', favorite: true });
  expect(e.source).toBe('manual');
  expect(inserts[0][1].slice(-3)).toEqual(['manual', null, null]);
  expect(inserts[1][0]).toContain('INSERT INTO nutrition_favorite');
  expect(inserts[1][1].slice(1, 4)).toEqual([42, 'Greek yogurt', 150]);
  db.query.mockReset();
});

test('correcting an entry is the caller\'s own, and carries to its favorite', async () => {
  db.query.mockResolvedValueOnce([[]]);
  await expect(healthPlan.updateEntry(42, 'someone-elses', { label: 'X', calories: 1 })).resolves.toBe(false);
  expect(db.query.mock.calls[0][1]).toEqual(['someone-elses', 42]);
  db.query.mockReset();
  db.query
    .mockResolvedValueOnce([[{ id: 5, label: 'Granola bar', barcode: '0123456789012' }]])
    .mockResolvedValueOnce([{}])
    .mockResolvedValueOnce([[{ uuid: 'fav-9', label: 'granola bar', calories: 900 }]])
    .mockResolvedValueOnce([{}]);
  await expect(healthPlan.updateEntry(42, 'mine', { label: 'Granola bar', calories: 190, protein_g: 4 })).resolves.toBe(true);
  expect(db.query.mock.calls[1][1]).toEqual(['Granola bar', 190, 4, null, null, null, ...NO_NUTRIENTS, 1, null, 5]);
  expect(db.query.mock.calls[3][0]).toContain('UPDATE IGNORE nutrition_favorite');
  expect(db.query.mock.calls[3][1].slice(-2)).toEqual(['fav-9', 42]);
});

test('a favorite logs one serving only for its owner', async () => {
  db.query.mockResolvedValueOnce([[]]);
  await expect(healthPlan.logFavorite(42, 'not-mine')).resolves.toBeNull();
  db.query.mockResolvedValueOnce([[{ uuid: 'fav-1', label: 'Shake', calories: 200, protein_g: '40', carbs_g: null, fat_g: null, water_oz: null, serving: '1 scoop', barcode: null }]]).mockResolvedValueOnce([{}]);
  const e = await healthPlan.logFavorite(42, 'fav-1', { eaten_on: '2026-10-13' });
  expect(e).toMatchObject({ label: 'Shake', calories: 200, protein_g: 40, serving: '1 scoop', source: 'favorite' });
});

test('editing a favorite is the caller\'s own, keeps its barcode and refuses a taken name', async () => {
  db.query.mockResolvedValueOnce([[]]);
  await expect(healthPlan.updateFavorite(42, 'not-mine', { label: 'X', calories: 1 })).resolves.toBe(false);
  expect(db.query.mock.calls[0][1]).toEqual(['not-mine', 42]);
  db.query.mockReset();
  db.query.mockResolvedValueOnce([[{ id: 5, barcode: '012345678' }]]).mockResolvedValueOnce([{}]);
  await expect(healthPlan.updateFavorite(42, 'mine', { label: 'Oats', calories: 300, serving: '1 bowl' })).resolves.toBe(true);
  expect(db.query.mock.calls[1][1]).toEqual(['Oats', 300, null, null, null, null, ...NO_NUTRIENTS, '1 bowl', 5, 42]);
  db.query.mockReset();
  db.query.mockResolvedValueOnce([[{ id: 5, barcode: null }]]).mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' }));
  await expect(healthPlan.updateFavorite(42, 'mine', { label: 'Shake', calories: 300 })).rejects.toThrow('already have a favorite');
});

test('a favorite\'s picture is only for its owner', async () => {
  db.query.mockResolvedValueOnce([[]]);
  await expect(healthPlan.favoriteImage(42, 'not-mine')).resolves.toBeNull();
  expect(db.query).toHaveBeenCalledTimes(1);
});

test('the streak counts back from today, or yesterday while today is empty', () => {
  const { streakOf } = healthPlan._test;
  expect(streakOf(['2026-10-13', '2026-10-12', '2026-10-10'], '2026-10-13')).toBe(2);
  expect(streakOf(['2026-10-12', '2026-10-11'], '2026-10-13')).toBe(2);
  expect(streakOf(['2026-10-11'], '2026-10-13')).toBe(0);
  expect(streakOf([], '2026-10-13')).toBe(0);
});

test('history covers the full days before today plus today, and water alone isn\'t a logged day', async () => {
  const row = (uuid, eaten_on, label, calories, water_oz = null) => ({ uuid, eaten_on, label, calories, protein_g: null, carbs_g: null, fat_g: null, water_oz, created_at: new Date() });
  db.query.mockImplementation(async (sql) => {
    if (/FROM nutrition_target/.test(sql)) return [[]];
    if (/FROM nutrition_favorite/.test(sql)) return [[{ uuid: 'fav-1', label: 'Eggs', calories: 300 }]];
    if (/SELECT DISTINCT/.test(sql)) return [[{ eaten_on: '2026-10-12' }]];
    if (/BETWEEN/.test(sql)) return [[row('w', '2026-10-11', 'Water', null, 16), row('a', '2026-10-12', 'eggs', 300)]];
    return [[]];
  });
  const h = await healthPlan.history(42, { today: '2026-10-13', days: 7 });
  expect(h.days).toHaveLength(8);
  expect([h.days[0].date, h.days[7].date]).toEqual(['2026-10-06', '2026-10-13']);
  expect(h.days.filter(d => d.logged).map(d => d.date)).toEqual(['2026-10-12']);
  expect(h.days[5].totals.water_oz).toBe(16);
  expect(h.entries.map(e => [e.uuid, e.favorite])).toEqual([['a', 'fav-1'], ['w', null]]);
  expect(h.streak).toBe(1);
  expect(h.targets).toBeNull();
  // Every read is the caller's own rows.
  for (const [, params] of db.query.mock.calls) expect(params[0]).toBe(42);
  db.query.mockReset();
});

test('targets reject out-of-range values', async () => {
  await expect(healthPlan.saveTargets(42, { protein_g: 5000 })).rejects.toThrow('protein g');
  await expect(healthPlan.saveTargets(42, { start_lean_mass_kg: 5 })).rejects.toThrow('start lean mass kg');
  expect(db.query).not.toHaveBeenCalled();
});

test('saving targets changes only the fields sent, so the two forms do not clear each other', async () => {
  db.query.mockResolvedValueOnce([{}]).mockResolvedValueOnce([[{ calories: 2800, target_body_fat_percent: '14.0', target_lean_mass_kg: '80.00' }]]);
  const t = await healthPlan.saveTargets(42, { target_body_fat_percent: 14, target_lean_mass_kg: 80 });
  const [sql, params] = db.query.mock.calls[0];
  expect(sql).toContain('(profile_id, target_body_fat_percent, target_lean_mass_kg)');
  expect(sql).not.toContain('calories');
  expect(params).toEqual([42, 14, 80]);
  expect(t).toMatchObject({ calories: 2800, target_body_fat_percent: 14, target_lean_mass_kg: 80, target_weight_kg: null });
  await expect(healthPlan.saveTargets(42, { target_body_fat_percent: 90 })).rejects.toThrow('target body fat percent');
});

test('a server without the tables reads as nothing set up', async () => {
  db.query.mockRejectedValue(Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE' }));
  await expect(healthPlan.overview(42, { today: '2026-10-13' })).resolves.toEqual({ program: null, targets: null, nutrition: null });
});

test('chat grounding is adult-only and topic-gated', async () => {
  await expect(healthPlan.buildContext(42, { message: 'how much protein today?', audience: 'child' })).resolves.toBeNull();
  await expect(healthPlan.buildContext(42, { message: 'tell me a joke', audience: 'adult' })).resolves.toBeNull();
  expect(db.query).not.toHaveBeenCalled();
  expect(healthPlan.matches("what's tomorrow's workout")).toBe(true);
});

describe('nutrients', () => {
  // `rows(sql, params)` answers reads; every write is kept.
  const database = (rows) => {
    const writes = [];
    db.query.mockImplementation(async (sql, params) => {
      if (/^\s*(INSERT|UPDATE)/.test(sql)) { writes.push({ sql, params }); return [{ affectedRows: 1 }]; }
      return [rows(sql, params) || []];
    });
    return writes;
  };
  afterEach(() => db.query.mockReset());

  test('an edit that does not mention sodium keeps it; one that does changes it', async () => {
    const stored = { id: 5, label: 'Soup', barcode: null, sodium_mg: '890.0', fiber_g: '4.0', micros: '{"iron_mg":2}' };
    const writes = database(sql => (/FROM nutrition_entry WHERE uuid/.test(sql) ? [stored] : []));
    // The phone app before this feature sends only these.
    await healthPlan.updateEntry(42, 'mine', { label: 'Soup', calories: 200, protein_g: 8, carbs_g: 20, fat_g: 6, water_oz: null, serving: null });
    expect(writes[0].params).toEqual(['Soup', 200, 8, 20, 6, null, 4, null, null, 890, null, null, null, '{"iron_mg":2}', null, 1, null, 5]);
    await healthPlan.updateEntry(42, 'mine', { label: 'Soup', calories: 200, sodium_mg: 600, fiber_g: null });
    expect(writes[1].params.slice(6, 10)).toEqual([null, null, null, 600]);
  });

  test('logging the same food again carries its nutrients; a different amount does not', async () => {
    const writes = database((sql, params) => (/IS NOT NULL/.test(sql) && params[1] === 'Soup' && params[2] === 199 ? [{ sodium_mg: '890.0' }] : []));
    await expect(healthPlan.addEntry(42, { label: 'Soup', calories: 200 })).resolves.toMatchObject({ sodium_mg: 890 });
    await expect(healthPlan.addEntry(42, { label: 'Soup', calories: 400 })).resolves.toMatchObject({ sodium_mg: null });
    // Two servings of it are the same food, so twice the sodium.
    await expect(healthPlan.addEntry(42, { label: 'Soup', calories: 400, portions: 2 })).resolves.toMatchObject({ sodium_mg: 1780 });
    // A photo is a new estimate, so it never borrows.
    await expect(healthPlan.addEntry(42, { label: 'Soup', calories: 200, source: 'photo' })).resolves.toMatchObject({ sodium_mg: null });
    expect(writes).toHaveLength(4);
    for (const [, params] of db.query.mock.calls.filter(([sql]) => /IS NOT NULL/.test(sql))) expect(params[0]).toBe(42);
  });

  test('a day says how much of it is known, and chat is told so', async () => {
    const row = (uuid, label, sodium_mg, calories = 300) => ({ uuid, eaten_on: '2026-12-12', label, calories, sodium_mg, created_at: new Date() });
    database(sql => (/BETWEEN/.test(sql) ? [row('a', 'Soup', '890.0'), row('b', 'Bread', '200.0'), row('c', 'Mystery', null), { uuid: 'w', eaten_on: '2026-12-12', label: 'Water', water_oz: 12, created_at: new Date() }] : /FROM nutrition_target/.test(sql) ? [{ sodium_mg: '2300.0' }] : []));
    const n = await healthPlan.nutrition(42, { today: '2026-12-12' });
    // Water isn't a food whose sodium is missing.
    expect(n.nutrients).toEqual({ sodium_mg: { total: 1090, known: 2, foods: 3 } });
    expect(n.days.at(-1).nutrients).toEqual(n.nutrients);
    expect(n.totals).not.toHaveProperty('sodium_mg');
    const text = await healthPlan.buildContext(42, { message: 'how much sodium have I had?', audience: 'adult', today: '2026-12-12' });
    expect(text).toContain('sodium 1090 / 2300 mg (known for 2 of 3 foods');
    expect(text).toContain('unknown, not zero');
    expect(text).not.toContain('Cardio');
    // 2026-12-12 is a Saturday; the week began on Monday the 7th.
    workoutHistory.cardioBetween.mockResolvedValueOnce(84);
    expect(await healthPlan.buildContext(42, { message: 'how much cardio this week?', audience: 'adult', today: '2026-12-12' })).toContain('Cardio this week, Monday through today: 84 minutes, no weekly goal set');
    expect(workoutHistory.cardioBetween).toHaveBeenLastCalledWith(42, '2026-12-07', '2026-12-12');
  });

  test('three servings log three times the numbers and leave the favorite at one', async () => {
    const lasagna = { uuid: 'fav-1', label: 'Great Value Lasagna', calories: 310, protein_g: '17.0', carbs_g: '34.0', fat_g: '12.0', water_oz: null, sodium_mg: '820.0', micros: '{"calcium_mg":150}', serving: '1 cup', barcode: null };
    let writes = database(sql => (/FROM nutrition_favorite/.test(sql) ? [lasagna] : []));
    await expect(healthPlan.logFavorite(42, 'fav-1', { eaten_on: '2026-12-12', portions: 3 })).resolves.toMatchObject({ calories: 930, protein_g: 51, sodium_mg: 2460, micros: { calcium_mg: 450 }, portions: 3, serving: '1 cup', water_oz: null });
    expect(writes).toHaveLength(1);
    await expect(healthPlan.logFavorite(42, 'fav-1', { portions: 0 })).rejects.toThrow('Servings');
    // Logged again from Recent, it starts from one serving.
    const entry = { ...lasagna, id: 9, uuid: 'e1', calories: 930, protein_g: '51.0', sodium_mg: '2460.0', portions: '3.00' };
    database(() => [entry]);
    expect((await healthPlan.recentFoods(42))[0]).toMatchObject({ calories: 310, protein_g: 17, sodium_mg: 820, serving: '1 cup' });
    // Correcting the three corrects the favorite's one.
    writes = database(sql => (/FROM nutrition_favorite/.test(sql) ? [lasagna] : [entry]));
    await healthPlan.updateEntry(42, 'e1', { label: 'Great Value Lasagna', calories: 900 });
    expect(writes.map(w => w.params[1])).toEqual([900, 300]);
    // Starring it saves one.
    writes = database(() => []);
    await healthPlan.saveFavorite(42, { label: 'Great Value Lasagna', calories: 930, sodium_mg: 2460, portions: 3 });
    expect(writes[0].params[3]).toBe(310);
    expect(writes[0].params).toContain(820);
  });

  test('out-of-range nutrients are refused', async () => {
    await expect(healthPlan.addEntry(42, { label: 'Salt lick', calories: 1, sodium_mg: 90000 })).rejects.toThrow('sodium mg must be between');
    await expect(healthPlan.saveTargets(42, { sodium_mg: 5 })).rejects.toThrow('sodium mg');
  });

  test('searching what they logged is their own rows, every word, distinct, with wildcards taken literally', async () => {
    database(() => [{ uuid: 'a', label: 'Greek Yogurt' }, { uuid: 'b', label: 'greek yogurt ' }, { uuid: 'c', label: 'Greek yogurt bowl' }]);
    expect((await healthPlan.searchLogged(42, ' yog 2%_ ')).map(f => f.uuid)).toEqual(['a', 'c']);
    expect(db.query.mock.calls[0][1]).toEqual([42, '%yog%', '%2\\%\\_%']);
    await expect(healthPlan.searchLogged(42, '  ')).resolves.toEqual([]);
    expect(db.query).toHaveBeenCalledTimes(1);
  });
});

test('a dislike matches a whole word in a food name, singular or plural', () => {
  const list = [{ label: 'Mushrooms' }, { label: 'green beans' }];
  expect(healthPlan.isDisliked('Mushroom pizza', list)).toBe(true);
  expect(healthPlan.isDisliked('Sauteed mushrooms', list)).toBe(true);
  expect(healthPlan.isDisliked('Green bean casserole', list)).toBe(true);
  expect(healthPlan.isDisliked('Beans and rice', list)).toBe(false);
  expect(healthPlan.isDisliked('Mushroomy', list)).toBe(false);
  expect(healthPlan.isDisliked('Toast', [])).toBe(false);
});

test('dislikes are per person and read as none before the table exists', async () => {
  db.query.mockRejectedValueOnce(Object.assign(new Error('missing'), { code: 'ER_NO_SUCH_TABLE' }));
  expect(await healthPlan.dislikes(42)).toEqual([]);
  db.query.mockResolvedValueOnce([{}]).mockResolvedValueOnce([[{ uuid: 'd1', label: 'Olives' }]]);
  expect(await healthPlan.saveDislike(42, { label: '  Olives ' })).toEqual([{ uuid: 'd1', label: 'Olives' }]);
  expect(db.query.mock.calls[1][0]).toContain('INSERT IGNORE INTO nutrition_dislike');
  expect(db.query.mock.calls[1][1].slice(1)).toEqual([42, 'Olives']);
  await expect(healthPlan.saveDislike(42, { label: ' ' })).rejects.toMatchObject({ status: 400 });
  db.query.mockResolvedValueOnce([{ affectedRows: 0 }]);
  expect(await healthPlan.removeDislike(42, 'someone-elses')).toBe(false);
  expect(db.query.mock.calls.at(-1)[1]).toEqual(['someone-elses', 42]);
});

test('repeating an entry logs one serving of it times the portions asked, only from their own log', async () => {
  db.query.mockResolvedValueOnce([[]]);
  expect(await healthPlan.repeatEntry(42, 'not-mine', {})).toBeNull();
  expect(db.query.mock.calls[0][1]).toEqual(['not-mine', 42]);
  db.query.mockResolvedValueOnce([[{ label: 'Pancakes', calories: 600, protein_g: '12.0', carbs_g: '90.0', fat_g: '18.0', water_oz: null, portions: '2', serving: '1 stack', barcode: null, source: 'described' }]])
    .mockResolvedValueOnce([{}]);
  const entry = await healthPlan.repeatEntry(42, 'mine', { eaten_on: '2026-12-17', portions: 1 });
  expect(entry).toMatchObject({ label: 'Pancakes', calories: 300, protein_g: 6, portions: 1, source: 'manual', eaten_on: '2026-12-17' });
});

describe('estimates', () => {
  const { quickly } = require('./nutrientFill');
  const row = { id: 5, label: 'Chili', calories: 400, portions: 2, fiber_g: 12, sat_fat_g: 6, estimated: 'fiber_g,sat_fat_g' };
  /** The food the edit wrote, by the UPDATE's own column order. */
  const edited = async (body, was = row) => {
    db.query.mockReset().mockImplementation(async (sql) => (/^SELECT id, label/.test(sql) ? [[was]] : /^SELECT/.test(sql) ? [[]] : [{ affectedRows: 1 }]));
    await healthPlan.updateEntry(42, 'mine', body);
    const [, p] = db.query.mock.calls.find(([sql]) => /^UPDATE nutrition_entry/.test(sql));
    return { fiber_g: p[6], sat_fat_g: p[8], estimated: p[14] };
  };

  test('a number the person corrects is theirs; the other stays an estimate', async () => {
    expect(await edited({ label: 'Chili', calories: 400, portions: 2, fiber_g: 16, sat_fat_g: 6 })).toEqual({ fiber_g: 16, sat_fat_g: 6, estimated: 'sat_fat_g' });
  });

  test('the edit form’s rounding is not a correction, and more servings take the estimate along', async () => {
    expect(await edited({ label: 'Chili', calories: 600, portions: 3, fiber_g: 18, sat_fat_g: 9.1 })).toEqual({ fiber_g: 18, sat_fat_g: 9.1, estimated: 'fiber_g,sat_fat_g' });
  });

  test('new calories or a new name drop the old estimates and ask for fresh ones', async () => {
    const none = { fiber_g: null, sat_fat_g: null, estimated: null };
    expect(await edited({ label: 'Chili', calories: 700, portions: 2, fiber_g: 12, sat_fat_g: 6 })).toEqual(none);
    quickly.mockClear();
    expect(await edited({ label: 'Beef stew', calories: 400, portions: 2, fiber_g: 12, sat_fat_g: 6 })).toEqual(none);
    expect(quickly).toHaveBeenCalledWith(42);
    // A label's number stays through both.
    expect(await edited({ label: 'Beef stew', calories: 700, portions: 2 }, { ...row, estimated: null })).toEqual({ fiber_g: 12, sat_fat_g: 6, estimated: null });
  });

  test('only a food without fiber or saturated fat waits for an estimate; water never does', async () => {
    db.query.mockReset().mockResolvedValue([[]]);
    quickly.mockClear();
    await healthPlan.addEntry(42, { water_oz: 16 });
    await healthPlan.addEntry(42, { label: 'Bar', calories: 200, fiber_g: 5, sat_fat_g: 2, source: 'barcode' });
    expect(quickly).not.toHaveBeenCalled();
    await healthPlan.addEntry(42, { label: 'Toast', calories: 90 });
    expect(quickly).toHaveBeenCalledTimes(1);
  });

  test('a day’s sum says how many of its foods are estimates', () => {
    const nutrients = require('./nutrients');
    const foods = [{ calories: 1, fiber_g: 5, estimated: ['fiber_g'] }, { calories: 1, fiber_g: 3, estimated: null }, { calories: 1, fiber_g: null }];
    expect(nutrients.sums(foods, () => true)).toEqual({ fiber_g: { total: 8, known: 2, foods: 3, estimated: 1 } });
    // A mark without a number, or for a field that isn't one, is dropped.
    expect(nutrients.fromBody({ fiber_g: 4, estimated: ['fiber_g', 'sat_fat_g', 'calories'] }).estimated).toEqual(['fiber_g']);
  });
});
