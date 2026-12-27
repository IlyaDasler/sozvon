function roomMembershipChanged(previous, next) {
  if (!previous || !next) return true;
  const previousIds = new Set((previous.members || []).map((member) => Number(member.id)));
  const nextIds = new Set((next.members || []).map((member) => Number(member.id)));
  return previousIds.size !== nextIds.size || [...previousIds].some((id) => !nextIds.has(id));
}

if (typeof module !== 'undefined' && module.exports) module.exports = roomMembershipChanged;
else globalThis.roomMembershipChanged = roomMembershipChanged;
