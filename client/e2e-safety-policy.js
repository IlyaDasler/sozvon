'use strict';

function e2eSafetyHazards(source, { scenario, env = process.env } = {}) {
  let text = String(source || '');
  const hazards = [];
  if (scenario === 'e2e-sfu' && env.E2E_SFU_SKIP_SCREEN === '1') {
    const guardedCapture = /\/\* E2E_REAL_SCREEN_BEGIN \*\/[\s\S]*?\/\* E2E_REAL_SCREEN_END \*\//;
    if (guardedCapture.test(text)) text = text.replace(guardedCapture, '');
    else hazards.push('SFU screen-capture guard markers');
  }
  if (
    (env.E2E_REAL_DEVICES === '1' && /e2e-lib|getUserMedia|startScreen/i.test(text)) ||
    /\bE2E_REAL_DEVICES\s*=\s*['"]1['"]/.test(text)
  ) {
    hazards.push('real camera/microphone/screen capture');
  }
  // e2e-buttons declares every screen on one line each. When a caller opts
  // into a named subset, only inspect the matching screen declaration; this
  // lets safe button checks run without opening the OS display picker.
  if (scenario === 'e2e-buttons' && env.E2E_ONLY) {
    text = text
      .split(/\r?\n/)
      .filter((line) => !/name:\s*['"][^'"]+['"]/.test(line) || line.includes(env.E2E_ONLY))
      .join('\n');
  }
  const usesScreenToggle = /\b(?:toggleScreen|startScreen)\s*\(/.test(text);
  const usesScreenCaptureApi =
    /\bdesktopCapturer\.getSources\s*\(|\bgetDisplayMedia\s*\(|#screen-picker|#screen-sources/.test(text);
  if (
    ((usesScreenToggle && !isMockedWebScreenStop(text, scenario)) || usesScreenCaptureApi) &&
    !hazards.includes('real camera/microphone/screen capture')
  ) {
    hazards.push('real screen capture or OS display picker');
  }
  if (scenario === 'e2e-buttons' && /name:\s*['"]канал:\s*голосовая комната/i.test(text)) {
    hazards.push('voice-room screen-sharing controls');
  }
  if (/keybd_event\s*\(|uIOhook\.emit\s*\(/.test(text)) hazards.push('synthetic system keyboard input');
  if (
    (env.E2E_SHOW === '1' && /\b(?:openClient|showE2EWindow)\s*\(/.test(text)) ||
    /\b(?:win[A-Za-z0-9_]*|w)\.show\s*\(/.test(text) ||
    /\bE2E_SHOW\s*=\s*['"]1['"]/.test(text)
  ) {
    hazards.push('visible application window');
  }
  if (
    /new\s+BrowserWindow\s*\(\s*\{[^}]*\bshow\s*:\s*true\b/s.test(text) &&
    !hazards.includes('visible application window')
  ) {
    hazards.push('visible application window');
  }
  if (
    /\bclipboard\.(?:clear|read|write|writeText|writeImage)\s*\(/.test(text) ||
    /\{\s*clipboard\s*\}\s*=\s*require\(['"]electron['"]\)/.test(text)
  ) {
    hazards.push('system clipboard');
  }
  return hazards;
}

function isMockedWebScreenStop(source, scenario) {
  return (
    scenario === 'e2e-screen-web-stop' &&
    /typeof window\.desktop/.test(source) &&
    /webMode !== ['"]undefined['"]/.test(source) &&
    /stopScreen\(\)\s*\{\s*window\.__webScreenStopped\s*=\s*true;?\s*\}/.test(source) &&
    !/\b(?:desktopCapturer\.getSources|getDisplayMedia)\s*\(|#screen-picker|#screen-sources/.test(source)
  );
}

function e2eMissingPrerequisites(scenario, env = process.env) {
  if (scenario !== 'e2e-sfu') return [];
  return ['LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET'].filter((name) => !env[name]);
}

function e2eScenarioPreflight(scenario, source, { env = process.env, helperScripts = new Set() } = {}) {
  if (!/^e2e-[a-z0-9-]+$/.test(scenario)) return { ok: false, reason: 'invalid scenario name' };
  if (helperScripts.has(scenario)) return { ok: false, reason: 'helper process is not a standalone scenario' };
  const missing = e2eMissingPrerequisites(scenario, env);
  if (missing.length) return { ok: false, reason: `missing prerequisites: ${missing.join(', ')}` };
  if (
    !/\brunTest\s*\(/.test(source) &&
    !/\bapp\.whenReady\s*\(/.test(source) &&
    !/require\(['"]\.\.\/main\.js['"]\)/.test(source)
  ) {
    return { ok: false, reason: 'script is not a runnable E2E scenario' };
  }
  try {
    // Parse as CommonJS without executing any scenario code or opening Electron.
    require('node:vm').compileFunction(source, ['exports', 'require', 'module', '__filename', '__dirname'], {
      filename: `${scenario}.js`
    });
  } catch (error) {
    const location = error.stack?.split('\n')[0] || scenario;
    return { ok: false, reason: `${location}: ${error.name}: ${error.message}` };
  }
  const hazards = e2eSafetyHazards(source, { scenario, env });
  if (hazards.length && env.E2E_ALLOW_UNSAFE_DESKTOP_TESTS !== '1') {
    return { ok: false, reason: `requires explicit opt-in for: ${hazards.join(', ')}`, hazards };
  }
  return { ok: true, hazards };
}

module.exports = { e2eSafetyHazards, e2eMissingPrerequisites, e2eScenarioPreflight };
