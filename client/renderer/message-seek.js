(() => {
  async function seek(box, id, jumpToMessage, onMissing) {
    const target = Number(id);
    if (!Number.isSafeInteger(target) || target <= 0) return false;
    const feed = box?.feed;
    const request = {};
    if (box) box.pendingSeek = request;
    const active = () => box?.feed === feed && box?.pendingSeek === request;
    const find = () => box?.querySelector(`[data-msg-id="${target}"]`);
    const first = () => Number(box?.querySelector('[data-msg-id]')?.dataset.msgId);
    if (!find() && box?.seekHistory) {
      const result = await box.seekHistory(target, active);
      if (!active() || result == null) return false;
      if (result && find()) return jumpToMessage(box, target);
      onMissing?.();
      return false;
    }
    while (!find() && Number.isFinite(first()) && first() > target && typeof box?.older === 'function') {
      const before = first();
      const loaded = await box.older();
      if (!active()) return false;
      if (!loaded) break;
      const after = first();
      if (!Number.isFinite(after) || after >= before) break;
    }
    if (find()) return jumpToMessage(box, target);
    onMissing?.();
    return false;
  }
  const api = Object.freeze({ seek });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.SozvonMessageSeek = api;
})();
