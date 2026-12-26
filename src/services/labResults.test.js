jest.mock('../helpers/db', () => ({ query: jest.fn(), getConnection: jest.fn() }));
const db = require('../helpers/db');
const labMarkers = require('./labMarkers');
const labs = require('./labResults');

const conn = { beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(), query: jest.fn() };
beforeEach(() => {
  jest.clearAllMocks();
  db.query.mockReset().mockResolvedValue([[]]);
  conn.query.mockReset().mockResolvedValue([{ insertId: 9 }]);
  db.getConnection.mockResolvedValue(conn);
});
const read = (name, value, unit, range = '', flag = '', history) => labs.read({ name, value, unit, range, flag }, history);
const must = (r) => r.problems.filter((p) => p.must).map((p) => p.field);
const soft = (r) => r.problems.filter((p) => !p.must).map((p) => p.field);

test('no name means two markers, unless their units tell them apart', () => {
  const seen = new Map();
  for (const m of labMarkers.MARKERS) for (const n of new Set([m.name, ...m.aliases].map(labMarkers.normName))) seen.set(n, [...(seen.get(n) || []), m]);
  const shared = [...seen].filter(([, ms]) => ms.length > 1);
  for (const [, ms] of shared) expect(ms.map((m) => m.id)).toEqual(['lpa_nmol', 'lpa_mg']);
  expect(new Set(labMarkers.MARKERS.map((m) => m.id)).size).toBe(labMarkers.MARKERS.length);
});

test('short names a report prints find their marker, and look-alikes do not', () => {
  const id = (name, unit) => labMarkers.match(name, unit)?.id ?? null;
  expect(['Creat', 'NA', 'K', 'Alb', 'TProtein', 'Tbil', 'A/G', 'BUN/Creat', 'Chol', 'Chol/HDL', 'VLDL CHOL', 'Glucose, Serum'].map((n) => id(n, ''))).toEqual(
    ['creatinine', 'sodium', 'potassium', 'albumin', 'total_protein', 'bilirubin', 'ag_ratio', 'bun_creatinine_ratio', 'total_cholesterol', 'chol_hdl_ratio', 'vldl', 'glucose']);
  expect(id('LDL Direct', 'mg/dL')).toBe('ldl_direct');
  expect(id('LDL Chol Calc (NIH)', 'mg/dL')).toBe('ldl');
  expect(id('Albumin, Urine', 'mg/L')).toBeNull();
  expect([id('Lipoprotein (a)', 'nmol/L'), id('Lp(a)', 'mg/dL'), id('Lp(a)', '')]).toEqual(['lpa_nmol', 'lpa_mg', null]);
});

test('units convert, with the range, and what was printed is kept', () => {
  const r = read('LDL', '4.0', 'mmol/L', '0-2.6').row;
  expect(r).toMatchObject({ marker: 'ldl', value: 154.68, unit: 'mg/dL', ref_high: 100.542, printed_value: '4.0', printed_unit: 'mmol/L', printed_range: '0-2.6' });
  expect(read('HbA1c', '39', 'mmol/mol').row.value).toBeCloseTo(5.72, 2);
  expect(read('Glucose', '5.5', 'mmol/L').row.value).toBeCloseTo(99.1, 1);
  expect(read('Creatinine', '88.42', 'µmol/L').row.value).toBeCloseTo(1, 3);
  expect(read('WBC', '5.2', 'x10E3/uL').row).toMatchObject({ value: 5.2, unit: 'K/uL' });
  expect(read('Platelet count', '250', '10^9/L').row.value).toBe(250);
  // A ratio has no unit, whatever the report prints beside it.
  expect(read('A/G', '1.5', 'g/dL').row).toMatchObject({ unit: null, printed_unit: null, value: 1.5 });
});

test('ranges with one side or none, and signs on values', () => {
  expect([labs.parseRange('74-99 (mg/dL)'), labs.parseRange('<201'), labs.parseRange('>= 60'), labs.parseRange('0.0–5.0'), labs.parseRange('')]).toEqual(
    [{ low: 74, high: 99 }, { low: null, high: 201 }, { low: 60, high: null }, { low: 0, high: 5 }, { low: null, high: null }]);
  expect([labs.parseRange('normal'), labs.parseRange('99-74')]).toEqual([null, null]);
  expect([labs.parseValue('>90'), labs.parseValue('1,250'), labs.parseValue('Negative'), labs.parseValue('1,2'), labs.parseValue('9.3.1')]).toEqual(
    [{ comparator: '>', value: 90 }, { comparator: null, value: 1250 }, null, null, null]);
  const at = (value, range, flag) => labs.statusOf(read('eGFR', value, 'mL/min/1.73m2', range, flag).row);
  expect([at('>90', '>90'), at('55', '>60'), at('75', ''), at('75', '', 'H')]).toEqual(['in', 'low', null, 'high']);
  expect(labs.statusOf(read('hs-CRP', '<0.3', 'mg/L', '0-3').row)).toBe('in');
});

test('what must be fixed, and what only needs a second look', () => {
  expect(must(read('Glucose', '', 'mg/dL'))).toEqual(['value']);
  expect(must(read('Glucose', '9O', 'mg/dL'))).toEqual(['value']);
  expect(must(read('Glucose', '93', ''))).toEqual(['unit']);
  expect(must(read('Glucose', '93', 'furlongs'))).toEqual(['unit']);
  expect(must(read('Glucose', '93', 'mg/dL', 'see note'))).toEqual(['range']);
  expect(read('Glucose', '93', 'mg/dL', '74-99').problems).toEqual([]);
  expect(soft(read('Potassium', '48', 'mmol/L'))).toEqual(['value']);
  expect(soft(read('ALT', '40', 'U/L', '10-49', 'H'))).toEqual(['range']);
  expect(read('Chol', '201', 'mg/dL', '<201', 'H').problems).toEqual([]);
  const history = { last: () => ({ value: 90 }), had: () => false };
  expect(soft(read('ApoB', '9', 'mg/dL', '', '', { ...history, last: () => null }))).toEqual(['value']);
  expect(soft(read('Glucose', '290', 'mg/dL', '', '', history))).toEqual(['value']);
  expect(read('Glucose', '120', 'mg/dL', '', '', history).problems).toEqual([]);
  // A test the catalog doesn't know is kept as printed.
  expect(read('Zinc', '80', 'ug/dL', '60-120')).toMatchObject({ row: { marker: null, printed_name: 'Zinc', value: 80, unit: 'ug/dL' }, problems: [] });
});

const good = { name: 'ApoB', value: '82', unit: 'mg/dL', range: '<90' };
test('nothing is written while a row is open, and the answer says which', async () => {
  const save = (results, over = {}) => labs.add(42, { collected_on: '2026-12-01', results, ...over });
  await expect(save([good, { name: 'Potassium', value: '48', unit: 'mmol/L' }])).rejects.toMatchObject({ status: 422, rows: [{ index: 1 }] });
  // Confirming can't wave through something unreadable.
  await expect(save([{ ...good, value: 'n/a', confirmed: true }])).rejects.toMatchObject({ status: 422 });
  await expect(save([good, { ...good, value: '83' }])).rejects.toMatchObject({ rows: [{ index: 1 }] });
  await expect(save([])).rejects.toMatchObject({ status: 400 });
  await expect(save([good], { collected_on: undefined })).rejects.toMatchObject({ status: 400 });
  await expect(save([good], { collected_on: '2999-01-01' })).rejects.toMatchObject({ status: 400 });
  expect(db.getConnection).not.toHaveBeenCalled();
  await save([good, { name: 'Potassium', value: '48', unit: 'mmol/L', confirmed: true }], { fasting_hours: '8' });
  expect(conn.query.mock.calls[0][1].slice(1)).toEqual([42, '2026-12-01', null, 1, 8, null, 'manual']);
  expect(conn.query.mock.calls[1][1][0]).toHaveLength(2);
  expect(conn.commit).toHaveBeenCalled();
});

test('a result already saved for that day is asked about', async () => {
  db.query.mockResolvedValue([[{ marker: 'apob', printed_name: 'ApoB', comparator: null, value: '82.0000', collected_on: '2026-12-01' }]]);
  await expect(labs.add(42, { collected_on: '2026-12-01', results: [good] })).rejects.toMatchObject({ rows: [{ problems: [{ field: 'duplicate' }] }] });
});

test('another person\'s report is not found', async () => {
  await expect(labs.update(42, 'theirs', { collected_on: '2026-12-01', results: [good] })).resolves.toBeNull();
  expect(db.query.mock.calls[0][1]).toEqual(['theirs', 42]);
  db.query.mockResolvedValue([{ affectedRows: 0 }]);
  await expect(labs.remove(42, 'theirs')).resolves.toBe(false);
  await expect(labs.removeResult(42, 'theirs')).resolves.toBe(false);
  expect(db.query.mock.calls.at(-1)[1]).toEqual(['theirs', 42]);
});

test('the prompt says latest, before and range; a child gets nothing', async () => {
  const r = (report_id, value, over = {}) => ({ uuid: `r${report_id}`, report_id, marker: 'glucose', printed_name: 'Gluc', comparator: null, value, unit: 'mg/dL', printed_value: String(value), ref_low: '74', ref_high: '99', flag: null, ...over });
  db.query.mockResolvedValueOnce([[{ id: 2, uuid: 'b', collected_on: '2026-12-01', fasting: null }, { id: 1, uuid: 'a', collected_on: '2025-12-01', fasting: 1 }]]).mockResolvedValueOnce([[r(1, '90'), r(2, '104')]]);
  const said = await labs.buildContext(42, { audience: 'adult', force: true });
  expect(said).toContain("- Glucose: 104 mg/dL, 2026-12-01, fasting unknown, range 74-99, ABOVE this lab's range; before that 90 mg/dL on 2025-12-01");
  expect(await labs.buildContext(42, { audience: 'child', force: true })).toBeNull();
});

describe('the recheck date', () => {
  const NOW = new Date('2026-12-26T15:00:00Z');
  const standing = async (recheck_on, latest_on, collected) => {
    db.query.mockImplementation(async (sql) => {
      if (/FROM lab_recheck/.test(sql)) return [[{ recheck_on, latest_on }]];
      if (/FROM lab_report/.test(sql)) return [collected.map((collected_on, i) => ({ id: i + 1, uuid: `r${i}`, collected_on }))];
      return [[]];
    });
    return (await labs.list(1)).recheck_on;
  };
  test('an early one-off or an old report added late leaves it; one from around the date settles it', async () => {
    expect(await standing('2027-03-26', '2026-11-24', ['2026-11-24'])).toBe('2027-03-26');
    expect(await standing('2027-03-26', '2026-11-24', ['2027-01-10', '2026-11-24'])).toBe('2027-03-26');
    expect(await standing('2027-03-26', '2026-11-24', ['2026-11-24', '2024-05-01'])).toBe('2027-03-26');
    expect(await standing('2027-03-26', '2026-11-24', ['2027-03-10', '2026-11-24'])).toBeNull();
    expect(await standing('2027-03-26', '2026-11-24', ['2027-05-02', '2026-11-24'])).toBeNull();
    // Set for two weeks after a report: that same report doesn't settle it.
    expect(await standing('2027-01-08', '2026-12-24', ['2026-12-24'])).toBe('2027-01-08');
  });
  test('no table yet reads as no date', async () => {
    db.query.mockImplementation(async (sql) => {
      if (/lab_recheck/.test(sql)) throw Object.assign(new Error('x'), { code: 'ER_NO_SUCH_TABLE' });
      return [[]];
    });
    expect((await labs.list(1)).recheck_on).toBeNull();
  });
  test('only a real day still to come, within three years', () => {
    expect(labs.recheckDay('2027-03-26', NOW)).toBe('2027-03-26');
    for (const bad of [undefined, 'March', '2027-02-31', '2026-12-01', '2031-01-01']) expect(() => labs.recheckDay(bad, NOW)).toThrow('Pick a day');
  });
  test('null clears it, for that person only', async () => {
    await expect(labs.setRecheck(4, null)).resolves.toEqual({ recheck_on: null });
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining('DELETE FROM lab_recheck WHERE profile_id = ?'), [4]);
  });
});
