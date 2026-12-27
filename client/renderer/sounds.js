// Свои звуки: любой звук приложения (звонок, уведомление, вход в голос…) можно заменить своим файлом.
// Файлы лежат на этом компьютере (IndexedDB), в разговор и на сервер не уходят. Играет их Tone (call.js).

const SOUND_EVENTS = [
  ['ring', 'Входящий звонок'],
  ['ringback', 'Ожидание ответа'],
  ['notify', 'Уведомление'],
  ['join', 'Кто-то зашёл в голос'],
  ['leave', 'Кто-то вышел из голоса'],
  ['end', 'Конец звонка'],
];
const SOUND_MAX_SECONDS = 30;
const SOUND_MAX_BYTES = 5 * 1024 * 1024;

const customSounds = new Map(); // событие -> { name, buffer: AudioBuffer }

function soundsDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('sozvon-sounds', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('sounds');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function soundsStore(mode, fn) {
  const db = await soundsDb();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction('sounds', mode);
      const req = fn(tx.objectStore('sounds'));
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error);
    } finally {
      db.close();
    }
  });
}

// Свои звуки — у каждого аккаунта на этом компьютере свои
let soundSession = 0;
const soundKey = (kind) => Api.base === DEFAULT_SERVER
  ? `${state.me.id}:${kind}`
  : `${encodeURIComponent(Api.base)}:${state.me.id}:${kind}`;

function clearCustomSounds() {
  soundSession++;
  customSounds.clear();
  $('custom-sounds').replaceChildren();
}

async function decodeSound(data) {
  const ctx = new AudioContext();
  try {
    return await ctx.decodeAudioData(data.slice(0));
  } finally {
    ctx.close();
  }
}

/** При входе: свои звуки этого аккаунта — в память, чтобы играли сразу */
async function loadCustomSounds() {
  clearCustomSounds();
  const session = soundSession;
  for (const [kind] of SOUND_EVENTS) {
    if (session !== soundSession) return;
    try {
      const key = soundKey(kind);
      const rec = await soundsStore('readonly', (s) => s.get(key));
      if (!rec || session !== soundSession) continue;
      const buffer = await decodeSound(rec.data);
      if (session === soundSession && !customSounds.has(kind)) customSounds.set(kind, { name: rec.name, buffer });
    } catch {}
  }
  if (session === soundSession && soundOpen()) renderSoundSettings();
}

/** Свой файл для события: проверяем, что это звук и он не длиннее 30 секунд */
async function saveCustomSound(kind, file) {
  if (file.size > SOUND_MAX_BYTES) throw new Error('Файл больше 5 МБ — выберите покороче');
  const session = soundSession;
  const key = soundKey(kind);
  const data = await file.arrayBuffer();
  let buffer;
  try {
    buffer = await decodeSound(data);
  } catch {
    throw new Error('Не получилось прочитать звук — подойдут MP3, WAV, OGG');
  }
  if (buffer.duration > SOUND_MAX_SECONDS) throw new Error(`Звук длиннее ${SOUND_MAX_SECONDS} секунд — выберите покороче`);
  if (session !== soundSession) return;
  await soundsStore('readwrite', (s) => s.put({ name: file.name, data }, key));
  if (session !== soundSession) return;
  customSounds.set(kind, { name: file.name, buffer });
  renderSoundSettings();
}

async function resetCustomSound(kind) {
  const session = soundSession;
  const key = soundKey(kind);
  await soundsStore('readwrite', (s) => s.delete(key));
  if (session !== soundSession) return;
  customSounds.delete(kind);
  renderSoundSettings();
}

/** Настройки → Звук → «Свои звуки»: событие, какой звук, прослушать, выбрать файл, вернуть стандартный */
function renderSoundSettings() {
  const box = $('custom-sounds');
  if (!box) return;
  box.replaceChildren();
  for (const [kind, label] of SOUND_EVENTS) {
    const row = document.createElement('div');
    row.className = 'sound-row';
    row.dataset.sound = kind;
    const custom = customSounds.get(kind);
    const name = document.createElement('div');
    name.className = 'sound-name';
    name.innerHTML = '<b></b><span class="muted small ellipsis"></span>';
    name.querySelector('b').textContent = label;
    name.querySelector('span').textContent = custom ? custom.name : 'стандартный';
    const play = Object.assign(document.createElement('button'), { type: 'button', className: 'icon-btn', title: 'Прослушать' });
    play.innerHTML = '<svg viewBox="0 0 24 24"><path d="M7 4v16l13-8z"/></svg>';
    play.onclick = () => tone.blip(kind, undefined, 0.12);
    const pick = Object.assign(document.createElement('input'), { type: 'file', accept: 'audio/*', hidden: true });
    const session = soundSession;
    pick.onchange = async () => {
      const file = pick.files[0];
      pick.value = '';
      if (!file || session !== soundSession) return;
      try {
        await saveCustomSound(kind, file);
        if (session === soundSession) toast(`«${label}» — теперь ваш звук`);
      } catch (err) {
        if (session === soundSession) toast(err.message, 6000);
      }
    };
    const choose = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: custom ? 'Другой файл' : 'Свой файл' });
    choose.onclick = () => pick.click();
    row.append(name, play, choose, pick);
    if (custom) {
      const reset = Object.assign(document.createElement('button'), { type: 'button', className: 'btn sound-reset', textContent: 'Стандартный' });
      reset.onclick = async () => {
        if (session !== soundSession) return;
        try {
          await resetCustomSound(kind);
        } catch {
          if (session === soundSession) toast('Не удалось вернуть стандартный звук');
        }
      };
      row.append(reset);
    }
    box.append(row);
  }
}
