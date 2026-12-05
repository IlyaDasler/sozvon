const test = require('node:test');
const assert = require('node:assert/strict');
const { bits, can, visibleTabs, resolveTab } = require('../renderer/moderation-capabilities');

test('regular users have no moderation sections or actions', () => {
  const me = null;
  assert.deepEqual(visibleTabs(me), {
    users: false,
    channels: false,
    reports: false,
    appeals: false,
    approvals: false,
    roles: false,
    audit: false,
  });
  assert.equal(can(me, bits.usersBan), false);
  assert.equal(can(me, bits.channelsEdit), false);
  assert.equal(resolveTab(me, 'reports'), null);
});

test('moderator sees only sections granted by permission bits', () => {
  const me = { isSuper: false, permissions: bits.usersView | bits.reports | bits.auditOwn };
  assert.deepEqual(visibleTabs(me), {
    users: true,
    channels: false,
    reports: true,
    appeals: true,
    approvals: false,
    roles: false,
    audit: true,
  });
  assert.equal(can(me, bits.usersBan), false);
  assert.equal(can(me, bits.channelsEdit), false);
  assert.equal(resolveTab(me, 'channels'), 'users');
});

test('full moderator gets allowed sections but never super-admin sections', () => {
  const me = { isSuper: false, permissions: 127 };
  assert.deepEqual(visibleTabs(me), {
    users: true,
    channels: true,
    reports: true,
    appeals: true,
    approvals: false,
    roles: false,
    audit: true,
  });
  assert.equal(can(me, bits.usersBan), true);
  assert.equal(can(me, bits.channelsEdit), true);
  assert.equal(resolveTab(me, 'roles'), 'users');
});

test('super admin sees every section and has all action capabilities', () => {
  const me = { isSuper: true, permissions: 0 };
  assert.deepEqual(visibleTabs(me), {
    users: true,
    channels: true,
    reports: true,
    appeals: true,
    approvals: true,
    roles: true,
    audit: true,
  });
  assert.equal(can(me, bits.usersBan), true);
  assert.equal(can(me, bits.channelsEdit), true);
  assert.equal(resolveTab(me, 'roles'), 'roles');
});
