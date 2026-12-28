const mocks = { approveLink: jest.fn(async () => ({ success: true })), collectLink: jest.fn(), revokeDevice: jest.fn(async () => ({ success: true })) };
jest.mock('uuid', () => ({ v4: () => 'test-uuid' }));
jest.mock('../services/devices', () => mocks, { virtual: false });
jest.mock('../services/family', () => ({ authorizeChildForParent: jest.fn(), getChildrenForParent: jest.fn(async () => [{ uuid: 'c1', display_name: 'Robin', grade: 3 }]) }));
jest.mock('../services/audience', () => ({ audienceForProfile: jest.fn(async () => 'child') }));
jest.mock('../helpers/actor', () => ({ resolveActor: jest.fn(), requireAdultActor: jest.fn() }));
const family = require('../services/family');
const { requireAdultActor } = require('../helpers/actor');
const companion = require('./companion');

const call = async (fn, req) => {
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await fn({ body: {}, user: { kind: 'parent', googleId: 'g', tokenPayload: { email: 'parent@example.test' } }, ...req }, res);
  return res;
};
beforeEach(() => { jest.clearAllMocks(); requireAdultActor.mockResolvedValue({ profileId: 7 }); });

test('an adult links a PC for themself or a child in their own family', async () => {
  await call(companion.approveLink, { body: { request: 'r', code: 'c', name: 'Desk' } });
  expect(mocks.approveLink).toHaveBeenLastCalledWith(7, { request: 'r', code: 'c', name: 'Desk', email: 'parent@example.test' });
  family.authorizeChildForParent.mockResolvedValue({ child: { profile_id: 9 } });
  await call(companion.approveLink, { body: { child: 'c1', profile_id: 1, email: 'x@y.zz' } });
  expect(family.authorizeChildForParent).toHaveBeenCalledWith('g', 'c1');
  expect(mocks.approveLink).toHaveBeenLastCalledWith(9, expect.objectContaining({ email: 'parent@example.test' }));
});

test("a child, a device or someone else's child cannot be approved", async () => {
  family.authorizeChildForParent.mockRejectedValue(new Error('Child not found in your family'));
  expect((await call(companion.approveLink, { body: { child: 'stranger' } })).statusCode).toBe(404);
  requireAdultActor.mockResolvedValue(null); // it has already answered 403
  await call(companion.approveLink, { body: {} });
  await call(companion.linkPeople, {});
  expect(mocks.approveLink).not.toHaveBeenCalled();
  expect(family.getChildrenForParent).not.toHaveBeenCalled();
});

test('the page gets names only', async () => {
  expect((await call(companion.linkPeople, {})).body).toEqual({ children: [{ uuid: 'c1', name: 'Robin' }] });
});

test('the PC waits, then learns who it is for, without an internal id', async () => {
  expect((await call(companion.collectLink, {})).statusCode).toBe(202);
  mocks.collectLink.mockResolvedValue({ device_token: 't', device_uuid: 'pc', profile_id: 9, linked_by: 'p' });
  expect((await call(companion.collectLink, {})).body).toEqual({ device_token: 't', device_uuid: 'pc', linked_by: 'p', audience: 'child' });
});

test('only a device can check or end its own link', async () => {
  expect((await call(companion.thisDevice, { method: 'DELETE' })).statusCode).toBe(403);
  await call(companion.thisDevice, { method: 'DELETE', user: { kind: 'device', profileId: 9, deviceUuid: 'pc' } });
  expect(mocks.revokeDevice).toHaveBeenCalledWith(9, 'pc');
});
