(() => {
  async function seek(box, id, jumpToMessage, onMissing) {
    const target = Number(id);
    if (!Number.isSafeInteger(target) || target <= 0) return false;
    const find = () => box?.querySelector(`[data-msg-id="${target}"]`);
    const first = () => Number(box?.querySelector('[data-msg-id]')?.dataset.msgId);
    while (!find() && Number.isFinite(first()) && first() > target && typeof box?.older === 'function') {
      const before = first();
      if (!(await box.older())) break;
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
