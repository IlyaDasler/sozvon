// Keep the client capability map aligned with server-go/internal/store.AdminPerm*.
(() => {
  'use strict';

  const bits = Object.freeze({
    usersView: 1 << 0,
    usersBan: 1 << 1,
    usersDelete: 1 << 2,
    channelsView: 1 << 3,
    channelsEdit: 1 << 4,
    reports: 1 << 5,
    auditOwn: 1 << 6,
  });
  const isSuper = (me) => Boolean(me?.isSuper);
  const can = (me, permission) => isSuper(me) || ((Number(me?.permissions) || 0) & permission) !== 0;
  const visibleTabs = (me) => ({
    users: can(me, bits.usersView),
    channels: can(me, bits.channelsView),
    reports: can(me, bits.reports),
    appeals: can(me, bits.reports),
    approvals: isSuper(me),
    roles: isSuper(me),
    audit: isSuper(me) || can(me, bits.auditOwn),
  });
  const resolveTab = (me, requestedTab) => {
    const visibility = visibleTabs(me);
    if (visibility[requestedTab]) return requestedTab;
    return Object.keys(visibility).find((tab) => visibility[tab]) || null;
  };

  const api = Object.freeze({ bits, can, isSuper, visibleTabs, resolveTab });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.ModerationCapabilities = api;
})();
