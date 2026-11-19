// Не запускаем стандартную вкладку «Пользователи» параллельно с нужной жалобой.
async function openModerationNotification(reportId, { openSettings, openReport }) {
  const id = Number(reportId);
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  await openSettings('admin', { loadAdmin: false });
  await openReport(id);
  return true;
}

if (typeof window !== 'undefined') window.openModerationNotification = openModerationNotification;
if (typeof module !== 'undefined') module.exports = { openModerationNotification };
