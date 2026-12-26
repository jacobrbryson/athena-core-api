jest.mock('../helpers/db', () => ({ query: jest.fn() }));
jest.mock('./workoutHistory', () => ({ list: async () => [] }));
jest.mock('uuid', () => ({ v4: () => 'uuid' }));
jest.mock('./audience', () => ({ audienceForProfile: jest.fn() }));
const db = require('../helpers/db');
const { audienceForProfile } = require('./audience');
const bp = require('./bloodPressure');
const labs = require('./labResults');
const chat = require('./healthRecordsChat');
const registry = require('./actions/registry');

const NOW = new Date('2026-12-13T02:00:00Z'); // still the 12th in New York
const sitting = (uuid, on, systolic, diastolic) => ({ uuid, taken_on: on, taken_time: null, arm: null, notes: null, systolic, diastolic, pulse: null, readings: [{ systolic, diastolic, pulse: null }] });
const result = (marker, name, value, over = {}) => ({ uuid: `u-${marker}`, marker, name, printed_name: name, comparator: null, value, unit: 'mg/dL', printed_value: String(value), printed_unit: 'mg/dL', ...over });
beforeEach(() => {
  jest.restoreAllMocks();
  db.query.mockResolvedValue([[{ timezone: 'America/New_York', google_id: 'g' }]]);
  audienceForProfile.mockResolvedValue('adult');
  jest.spyOn(bp, 'list').mockResolvedValue({ sittings: [sitting('b', '2026-12-12', 118, 76), sitting('a', '2026-12-10', 124, 72)] });
  for (const f of ['add', 'update']) jest.spyOn(bp, f).mockResolvedValue({ sitting: { uuid: 'new' }, warning: null });
  jest.spyOn(bp, 'remove').mockResolvedValue(true);
  jest.spyOn(labs, 'historyFor').mockResolvedValue({ last: () => null, had: () => false });
  jest.spyOn(labs, 'reports').mockResolvedValue([{ collected_on: '2026-12-01', results: [result('ldl_direct', 'LDL (direct)', 120), result('apob', 'ApoB', 82)] }, { collected_on: '2026-06-01', results: [result('apob', 'ApoB', 95)] }]);
  for (const f of ['addResult', 'updateResult', 'removeResult']) jest.spyOn(labs, f).mockResolvedValue(true);
});

test('all six always ask first', () => {
  for (const id of ['log_blood_pressure', 'update_blood_pressure', 'remove_blood_pressure', 'add_lab_result', 'update_lab_result', 'remove_lab_result']) {
    expect(registry.get(id)).toMatchObject({ id, standing: false, jsonParams: true, consentType: 'action_authority' });
  }
});

test('the card says every number, on their local day', async () => {
  const p = await chat.resolvePressure(1, { bp_readings: [{ systolic: 118, diastolic: 76, pulse: 58 }], bp_note: 'after coffee' }, NOW);
  expect(chat.summarizePressure(p)).toBe('Log blood pressure 118/76, pulse 58, 2026-12-12, "after coffee"');
  await chat.applyPressure(1, p);
  expect(bp.add).toHaveBeenCalledWith(1, expect.objectContaining({ taken_on: '2026-12-12', source: 'chat' }));
  await expect(chat.resolvePressure(1, { bp_readings: [{ systolic: 76, diastolic: 118 }] }, NOW)).rejects.toMatchObject({ code: 'invalid_action_params' });
});

test('a very high reading carries the warning on the card, whole, whatever the note', async () => {
  const p = await chat.resolvePressure(1, { bp_readings: [{ systolic: 182, diastolic: 100 }], bp_note: 'x'.repeat(500) }, NOW);
  const said = chat.summarizePressure(p);
  expect(said.length).toBeLessThanOrEqual(500);
  expect(said).toContain('182/100');
  expect(said.endsWith(bp.VERY_HIGH)).toBe(true);
});

test('a reading is found by its numbers or day; the latest when neither is said', async () => {
  expect(await chat.resolvePressureRemoval(1, {}, NOW)).toMatchObject({ uuid: 'b' });
  expect(await chat.resolvePressureRemoval(1, { bp_entry: '124 over 72' }, NOW)).toMatchObject({ uuid: 'a' });
  await expect(chat.resolvePressureRemoval(1, { bp_entry: '190/99' }, NOW)).rejects.toThrow('118/76 on 2026-12-12');
  const p = await chat.resolvePressureEdit(1, { bp_entry_day: '2026-12-10', bp_note: 'at the doctor\'s' }, NOW);
  expect(p).toMatchObject({ uuid: 'a', changes: { notes: 'at the doctor\'s' }, after: { readings: [{ systolic: 124 }] } });
  bp.update.mockResolvedValue(null);
  await expect(chat.applyPressureEdit(1, p)).rejects.toMatchObject({ status: 404 });
});

test('a lab result says its unit, and is refused when it could mean two things', async () => {
  const p = await chat.resolveLab(1, { lab_test: 'apo B', lab_value: '82', lab_day: '2026-12-01' }, NOW);
  expect(chat.summarizeLab(p)).toBe('Add to your lab results: ApoB 82 mg/dL, drawn 2026-12-01 (I assumed the unit)');
  await expect(chat.resolveLab(1, { lab_test: 'ApoB', lab_value: '82' }, NOW)).rejects.toThrow('what day');
  await expect(chat.resolveLab(1, { lab_test: 'Lp(a)', lab_value: '20', lab_day: 'today' }, NOW)).rejects.toThrow('nmol/L or mg/dL');
  await expect(chat.resolveLab(1, { lab_test: 'ApoB', lab_value: 'fine', lab_day: 'today' }, NOW)).rejects.toMatchObject({ code: 'invalid_action_params' });
  const odd = await chat.resolveLab(1, { lab_test: 'potassium', lab_value: '48', lab_day: 'today' }, NOW);
  expect(chat.summarizeLab(odd)).toContain('Check the decimal point');
});

test('several of the same test: which day', async () => {
  await expect(chat.resolveLabRemoval(1, { lab_entry: 'ApoB' }, NOW)).rejects.toThrow('Ask which day');
  const p = await chat.resolveLabEdit(1, { lab_entry: 'ApoB', lab_entry_day: '2026-06-01', lab_value: '96' }, NOW);
  expect(chat.summarizeLabEdit(p)).toBe('Change your saved ApoB 95 mg/dL from 2026-06-01 to 96 mg/dL');
});

test('a child is refused before anything is read', async () => {
  audienceForProfile.mockResolvedValue('child');
  await expect(chat.resolvePressure(1, { bp_readings: [{ systolic: 118, diastolic: 76 }] }, NOW)).rejects.toThrow('adult');
  await expect(chat.resolveLabRemoval(1, { lab_entry: 'ApoB' }, NOW)).rejects.toThrow('adult');
  expect(labs.reports).not.toHaveBeenCalled();
});

test('a recheck date always asks, says the day, and promises no reminder', async () => {
  expect(registry.get('set_lab_recheck')).toMatchObject({ standing: false, jsonParams: true, consentType: 'action_authority' });
  jest.spyOn(labs, 'setRecheck').mockResolvedValue({});
  const p = await chat.resolveRecheck(1, { lab_recheck_day: '2027-03-26' }, NOW);
  expect(chat.summarizeRecheck(p)).toBe('Show "recheck by 2027-03-26" on your Labs card (no reminder is sent)');
  await chat.applyRecheck(1, p);
  expect(labs.setRecheck).toHaveBeenCalledWith(1, '2027-03-26');
  expect(await chat.resolveRecheck(1, { lab_recheck_clear: true }, NOW)).toEqual({ on: null });
  await expect(chat.resolveRecheck(1, {}, NOW)).rejects.toMatchObject({ code: 'invalid_action_params' });
  await expect(chat.resolveRecheck(1, { lab_recheck_day: '2025-03-26' }, NOW)).rejects.toMatchObject({ code: 'invalid_action_params' });
});
