function requestE2EExit(app, processObject, code, fallbackMs = 1500) {
  // Let Electron close windows and run its shutdown hooks first. Keep the
  // fallback referenced so a Chromium/media handle cannot strand the runner.
  // Electron's normal quit path may otherwise report status 0 even when the
  // test failed, so re-apply the requested status at the final lifecycle hook.
  processObject.exitCode = code;
  let fallback;
  const finishWithCode = () => {
    if (fallback) clearTimeout(fallback);
    if (typeof app.exit === 'function') app.exit(code);
    else processObject.exit(code);
  };
  if (typeof app.once === 'function') app.once('will-quit', finishWithCode);
  fallback = setTimeout(finishWithCode, fallbackMs);
  if (typeof app.quit === 'function') app.quit();
  else finishWithCode();
  return fallback;
}

module.exports = { requestE2EExit };
