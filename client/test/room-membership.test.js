const test = require('node:test');
const assert = require('node:assert/strict');
const roomMembershipChanged = require('../renderer/room-membership');

test('new room and added/removed people change the member set', () => {
  const room = { members: [{ id: 1 }, { id: 2 }] };
  assert.equal(roomMembershipChanged(null, room), true);
  assert.equal(roomMembershipChanged(room, { members: [{ id: 1 }, { id: 2 }, { id: 3 }] }), true);
  assert.equal(roomMembershipChanged(room, { members: [{ id: 2 }] }), true);
});

test('member order, numeric string IDs and role updates do not change the member set', () => {
  const previous = { members: [{ id: 1, role: 'member' }, { id: 2, role: 'admin' }] };
  const next = { members: [{ id: '2', role: 'member' }, { id: '1', role: 'admin' }] };
  assert.equal(roomMembershipChanged(previous, next), false);
});
