const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { productName } = require('../package.json');

function startupLog() {
  const parent = process.platform === 'win32' ? process.env.APPDATA : path.join(os.homedir(), 'Library', 'Application Support');
  return path.join(parent, productName, 'update.log');
}

function hasStarted(file, { pid, version, since, recovered = false }) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  return text.split('\n').some(line => {
    const index = line.indexOf(' ');
    if (index < 0 || !line.includes('"window-ready"') || !(Date.parse(line.slice(0, index)) >= since)) return false;
    try {
      const row = JSON.parse(line.slice(index + 1));
      return row.state === 'window-ready' && row.version === version && row.pid === pid &&
        (row.recovered === true) === recovered;
    } catch {
      return false;
    }
  });
}

async function waitForStartup(launch, file = startupLog(), timeout = 30000) {
  const deadline = Date.now() + timeout;
  do {
    if (hasStarted(file, launch)) return;
    if (Date.now() >= deadline) break;
    await delay(250);
  } while (true);
  throw Error(`Процесс ${launch.pid} не подтвердил открытие интерфейса ${launch.version}`);
}

module.exports = { waitForStartup };
