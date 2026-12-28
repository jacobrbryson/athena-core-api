const crypto = require('crypto');
jest.mock('uuid', () => ({ v4: () => 'test-uuid' }));
jest.mock('../helpers/db', () => ({ query: jest.fn() }));
jest.mock('../security/access', () => ({ allowed: jest.fn() }));
const pool = require('../helpers/db');
const { allowed } = require('../security/access');
const devices = require('./devices');

const secret = 'a'.repeat(43);
const request = crypto.createHash('sha256').update(secret).digest('hex');
const code = devices.linkCode(request);
const waiting = { id: 4, uuid: 'pc', profile_id: 9, google_id: 'g', capabilities: '{"linkedBy":"parent@example.test"}' };
const writes = () => pool.query.mock.calls.filter(([sql]) => /INSERT|UPDATE/.test(sql));

beforeEach(() => {
  jest.clearAllMocks();
  devices._clearCache();
  allowed.mockResolvedValue(true);
  pool.query.mockImplementation(async (sql) => [/^\s*SELECT google_id/.test(sql) ? [{ google_id: 'g' }] : /^\s*SELECT/.test(sql) ? [waiting] : { affectedRows: 1 }]);
});

test('the code matches the one the Windows program shows', () => {
  // The same pair is checked in kids-pc/KidTests.cs.
  expect([request, code]).toEqual(['66d34fba71f8f450f7e45598853e53bfc23bbd129027cbb131a2f4ffd7878cd0', 'CTMG7SZS']);
  expect(code).toMatch(/^[A-HJKMNP-Z2-9]{8}$/);
});

test('approving needs the code from the PC, and stores neither it nor the request', async () => {
  await expect(devices.approveLink(9, { request, code: 'AAAA-AAAA' })).rejects.toMatchObject({ status: 400 });
  await expect(devices.approveLink(9, { request: 'x', code })).rejects.toMatchObject({ status: 400 });
  expect(writes()).toHaveLength(0);
  await devices.approveLink(9, { request, code: `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase(), name: 'Desk', email: 'parent@example.test' });
  const [sql, params] = writes()[0];
  expect(sql).toContain("'windows'");
  expect(JSON.stringify(params)).not.toContain(request);
  expect(JSON.stringify(params)).not.toContain(code);
});

test('someone without access online cannot be linked, and a second press changes nothing', async () => {
  allowed.mockResolvedValue(false);
  await expect(devices.approveLink(9, { request, code })).rejects.toMatchObject({ status: 403 });
  expect(writes()).toHaveLength(0);
  allowed.mockResolvedValue(true);
  pool.query.mockImplementation(async (sql) => { if (/INSERT/.test(sql)) throw Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' }); return [[{ google_id: 'g' }]]; });
  await expect(devices.approveLink(12, { request, code })).resolves.toEqual({ success: true });
});

test('the PC collects its token once, with the secret itself', async () => {
  await expect(devices.collectLink(request)).resolves.toBeNull(); // the fingerprint is not enough
  expect(pool.query).not.toHaveBeenCalled();
  const got = await devices.collectLink(secret);
  expect(got).toMatchObject({ device_uuid: 'pc', profile_id: 9, linked_by: 'parent@example.test' });
  expect(got.device_token).toMatch(/^athd_[\w-]{43}$/);
  const [sql, params] = writes()[0];
  expect(sql).toContain('token_hash IS NULL');
  expect(params).not.toContain(got.device_token);
  pool.query.mockImplementation(async (q) => [/^\s*SELECT/.test(q) ? [waiting] : { affectedRows: 0 }]);
  await expect(devices.collectLink(secret)).resolves.toBeNull();
});

test('access that ended before the PC asked gives no token', async () => {
  allowed.mockResolvedValue(false);
  await expect(devices.collectLink(secret)).resolves.toBeNull();
  expect(writes()).toHaveLength(0);
});

test('a phone cannot pair itself as a Windows PC', async () => {
  await devices.createPairingCode(7, { name: 'x', platform: 'windows' });
  expect(writes()[0][1]).toContain('android');
  await devices.redeemPairingCode('ABCDEFGH', { platform: 'windows' });
  expect(writes()[1][1]).not.toContain('windows');
});

test("unlinking covers your own devices and your children's PCs only", async () => {
  await devices.revokeDevice(7, 'pc');
  const [sql, params] = writes()[0];
  expect(sql).toContain("d.platform = 'windows'");
  expect(sql).toContain("me.role IN ('owner', 'parent', 'guardian')");
  expect(params).toEqual(['pc', 7, 7]);
});
