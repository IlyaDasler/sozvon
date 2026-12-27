// Окно запоминает размер, место и «развёрнуто» (window-state.js в настоящем окне Electron).
// Запуск: npx electron scripts/e2e-window.js
const { app, BrowserWindow, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { restoreBounds, readState, trackWindow } = require('../window-state');

const isolatedUserData = process.env.SOZVON_E2E_USER_DATA;
const isolatedSessionData = process.env.SOZVON_E2E_SESSION_DATA;
if (isolatedUserData && path.isAbsolute(isolatedUserData) && fs.existsSync(isolatedUserData)) {
  app.setPath('userData', isolatedUserData);
}
if (isolatedSessionData && path.isAbsolute(isolatedSessionData) && fs.existsSync(isolatedSessionData)) {
  app.setPath('sessionData', isolatedSessionData);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN = { width: 820, height: 540 };

app.whenReady().then(async () => {
  let tempDir;
  let win;
  let file;
  let exitCode = 0;
  try {
    if (isolatedUserData && path.isAbsolute(isolatedUserData) && fs.existsSync(isolatedUserData)) {
      file = path.join(isolatedUserData, 'window-state-e2e.json');
    } else {
      tempDir = fs.mkdtempSync(path.join(__dirname, '.e2e-window-'));
      file = path.join(tempDir, 'window.json');
    }
    const area = screen.getPrimaryDisplay().workArea;
    const width = Math.min(960, Math.max(MIN.width, area.width - 20));
    const height = Math.min(640, Math.max(MIN.height, area.height - 20));
    const x = area.x + Math.max(10, Math.min(120, area.width - width - 10));
    const y = area.y + Math.max(10, Math.min(90, area.height - height - 10));
    win = new BrowserWindow({ show: false, width: 1100, height: 720, minWidth: MIN.width, minHeight: MIN.height });
    trackWindow(win, file);

    const want = { x, y, width, height };
    win.setBounds(want);
    await sleep(900);
    const moved = readState(file);
    if (!moved || moved.x !== want.x || moved.width !== want.width || moved.maximized)
      throw new Error(`Не запомнилось место: ${JSON.stringify(moved)}`);
    console.log('✔ место и размер окна запоминаются');

    win.maximize();
    await sleep(900);
    const max = readState(file);
    if (!max.maximized || max.width !== want.width)
      throw new Error(`Развёрнутое окно запомнилось не так: ${JSON.stringify(max)}`);
    console.log('✔ «развёрнуто» запоминается, обычный размер сохраняется');

    // Следующий запуск: окно вернётся туда же и развернётся
    const back = restoreBounds(
      readState(file),
      screen.getAllDisplays().map((d) => d.workArea),
      MIN
    );
    if (!back || back.x !== want.x || !back.maximized)
      throw new Error(`При запуске вернётся не то: ${JSON.stringify(back)}`);
    console.log('✔ при следующем запуске окно вернётся как было');
    console.log('\nВсе проверки пройдены');
  } catch (err) {
    console.error('✖', err.message);
    exitCode = 1;
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    try {
      if (file) fs.rmSync(file, { force: true });
      if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
    } catch (err) {
      console.warn('Не удалось очистить тестовое состояние окна:', err.message);
      exitCode = 1;
    }
    app.exit(exitCode);
  }
});
