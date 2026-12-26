jest.mock('../helpers/db', () => ({ query: jest.fn(), getConnection: jest.fn() }));
jest.mock('./llm', () => ({ generateJson: jest.fn() }));
jest.mock('./consent', () => ({ hasConsentForProfile: jest.fn() }));
const db = require('../helpers/db');
const llm = require('./llm');
const consent = require('./consent');
const { scan, _test: { sameName } } = require('./labScan');

const photo = { imageBase64: 'aaaa', mimeType: 'image/jpeg' };
const line = (name, value, unit, range = '', flag = '', confidence = 'high') => ({ name, value, unit, range, flag, confidence });
const page = (over = {}) => ({ data: { kind: 'lab_report', collected_on: '2026-12-01', lab_name: 'Some Clinic', patient_name: 'DOE, JAN Q', accession: 'A1', hours_fasting: '8', fasting: '', results: [line('Gluc', '93', 'mg/dL', '74-99')], ...over } });
beforeEach(() => {
  jest.clearAllMocks();
  consent.hasConsentForProfile.mockResolvedValue(true);
  db.query.mockImplementation(async (sql) => (/full_name/.test(sql) ? [[{ full_name: 'Jan Doe' }]] : [[]]));
  llm.generateJson.mockResolvedValue(page());
});

test('a page comes back as a draft and nothing is written or logged', async () => {
  const log = ['log', 'info', 'warn', 'error'].map((k) => jest.spyOn(console, k).mockImplementation(() => {}));
  const d = await scan(42, photo);
  expect(d).toMatchObject({ collected_on: '2026-12-01', fasting_hours: 8, other_name: null, results: [{ marker: 'glucose', value: '93', problems: [] }] });
  expect(db.getConnection).not.toHaveBeenCalled();
  expect(db.query.mock.calls.every(([sql]) => /^\s*SELECT/.test(sql))).toBe(true);
  for (const l of log) { expect(l).not.toHaveBeenCalled(); l.mockRestore(); }
});

test('an unsure row, a missing date and someone else\'s name are all said', async () => {
  llm.generateJson.mockResolvedValue(page({ collected_on: '12/1', patient_name: 'ROE, SAM', hours_fasting: '', results: [line('Gluc', '93', 'mg/dL', '', '', 'medium'), line('VLDL', '13', '', '5-40')] }));
  const d = await scan(42, photo);
  expect(d).toMatchObject({ collected_on: null, fasting_hours: null, fasting: null, other_name: 'ROE, SAM' });
  expect(d.results[0].problems).toMatchObject([{ must: false }]);
  expect(d.results[1].problems).toMatchObject([{ field: 'unit', must: true }]);
  expect([sameName('Doe, Jan', 'Jan Doe'), sameName('', 'Jan Doe'), sameName('Jan Roe', 'Jan Doe')]).toEqual([true, true, false]);
});

test('no consent, no photo sent; not a report, no draft', async () => {
  consent.hasConsentForProfile.mockResolvedValueOnce(false);
  await expect(scan(42, photo)).rejects.toMatchObject({ status: 403 });
  await expect(scan(42, { ...photo, mimeType: 'application/pdf' })).rejects.toMatchObject({ status: 400 });
  expect(llm.generateJson).not.toHaveBeenCalled();
  llm.generateJson.mockResolvedValue(page({ kind: 'other', results: [] }));
  await expect(scan(42, photo)).rejects.toMatchObject({ status: 422 });
});
