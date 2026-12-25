// Поле ввода сообщения — одно и то же в чате с другом и в комнате.
// Enter — отправить, Shift+Enter — новая строка. «+» прикрепляет файлы (или перетащить в чат, или вставить
// из буфера обмена), кнопка со смайликом открывает выбор смайликов. Если в тексте есть ссылка, над полем
// появляется её превью; крестик убирает превью — тогда уйдёт только ссылка.

const MAX_FILE_MB = 25;
const MAX_FILES = 10;
const PREVIEW_DELAY_MS = 600;

const COMPOSER_ICONS = {
  attach: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M12 8v8M8 12h8"/></svg>',
  emoji: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01"/></svg>',
  send: '<svg viewBox="0 0 24 24"><path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7z"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  file: '<svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>',
};

const formatSize = (bytes) =>
  bytes < 1024 ? `${bytes} Б` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} КБ` : `${(bytes / 1024 / 1024).toFixed(1)} МБ`;

const COMPOSER_MAX = 240;
function autoGrow(area) {
  // Chromium умеет field-sizing: content — рост и предел делает CSS,
  // иначе считаем высоту вручную с тем же пределом
  if (window.CSS && CSS.supports('field-sizing: content')) {
    area.style.height = '';
    return;
  }
  const wanted = area.scrollHeight;
  area.style.height = `${Math.min(wanted, COMPOSER_MAX)}px`;
  area.style.overflowY = wanted > COMPOSER_MAX ? 'auto' : 'hidden';
}


// Загрузка с ходом в процентах (у fetch его нет)
async function uploadFile(file, onProgress, signal) {
  const checkSession = Api.sessionGuard();
  const deviceHeaders = await Api.deviceHeaders();
  checkSession();
  signal.throwIfAborted();
  const xhr = new XMLHttpRequest();
  const done = new Promise((resolve, reject) => {
    xhr.open('POST', `${Api.base}/api/uploads?name=${encodeURIComponent(file.name || 'файл')}`);
    xhr.setRequestHeader('Authorization', `Bearer ${Api.token}`);
    for (const [name, value] of Object.entries({ ...Api.versionHeaders(), ...deviceHeaders })) {
      xhr.setRequestHeader(name, value);
    }
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error(data.error || `Не удалось загрузить файл (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error(Api.netError()));
    xhr.onabort = () => reject(new Error('Загрузка отменена'));
    const abort = () => xhr.abort();
    signal.addEventListener('abort', abort, { once: true });
    xhr.onloadend = () => signal.removeEventListener('abort', abort);
    xhr.send(file);
  });
  const result = await done;
  checkSession();
  return result;
}

class Composer {
  /** send({ text, files, preview }) шифрует и отправляет сообщение */
  /** mentionCandidates() — кого можно упомянуть через «@» (собеседник или участники комнаты) */
  constructor(form, area, send, { mentionCandidates = () => [] } = {}) {
    this.form = form;
    this.area = area;
    this.send = send;
    this.mentionCandidates = mentionCandidates;
    this.mentions = null; // открытая подсказка: { list, index, start }
    this.files = []; // { file, url, progress, attachment, error, upload }
    this.preview = null; // { url, data }
    this.removedPreviews = new Set();
    this.previewTimer = null;
    this.pending = new Set();
    this.draftKey = null; // чей черновик сейчас в поле: 'dm:7', 'room:3'
    this.drafts = new Map(); // черновики остальных чатов: ключ -> { text, files, preview, removedPreviews, reply }
    this.build();
  }

  build() {
    const { form, area } = this;
    form.replaceChildren();
    this.filesBox = Object.assign(document.createElement('div'), { className: 'composer-files hidden' });
    this.previewBox = Object.assign(document.createElement('div'), { className: 'composer-preview hidden' });
    this.mentionBox = Object.assign(document.createElement('div'), { className: 'mention-popup hidden' });
    const bar = Object.assign(document.createElement('div'), { className: 'composer-bar' });
    const button = (cls, title, icon, type = 'button') => {
      const b = document.createElement('button');
      b.type = type;
      b.className = `composer-btn ${cls}`;
      b.title = title;
      b.innerHTML = icon;
      return b;
    };
    this.attachBtn = button('attach', 'Прикрепить файл (до 25 МБ) — можно и перетащить в чат', COMPOSER_ICONS.attach);
    this.emojiBtn = button('emoji', 'Смайлики', COMPOSER_ICONS.emoji);
    this.gifBtn = button('gif', 'Мои гифки', '<b>GIF</b>');
    this.sendBtn = button('send', 'Отправить (Enter)', COMPOSER_ICONS.send, 'submit');
    this.picker = Object.assign(document.createElement('input'), { type: 'file', multiple: true, hidden: true });
    bar.append(this.attachBtn, area, this.gifBtn, this.emojiBtn, this.sendBtn);
    form.append(this.mentionBox, this.filesBox, this.previewBox, bar, this.picker);

    this.attachBtn.onclick = () => this.picker.click();
    this.picker.onchange = () => {
      this.addFiles([...this.picker.files]);
      this.picker.value = '';
    };
    this.gifBtn.onclick = (e) => {
      e.stopPropagation();
      toggleGifPicker(this);
    };
    this.emojiBtn.onclick = (e) => {
      e.stopPropagation();
      toggleEmojiPicker(this);
    };
    area.addEventListener('input', (e) => {
      autoGrow(area);
      // Одна строка — кнопки по центру, много строк — прижаты к низу
      bar.classList.toggle('is-grow', area.scrollHeight > 40);
      this.saveDraftText();
      // inputType есть только у набора: черновик и правка, поставленные в поле программно, — не «печатает»
      if (e.inputType && area.value && !editDraft) noteOwnTyping(this.draftKey);
      this.schedulePreview();
      this.updateMentions();
    });
    area.addEventListener('click', () => this.updateMentions());
    area.addEventListener('blur', () => setTimeout(() => this.closeMentions(), 150));
    area.addEventListener('keydown', (e) => {
      if (this.mentions && this.mentionKey(e)) return;
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      form.requestSubmit();
    });
    // Картинку из буфера обмена (Ctrl+V скриншота) — сразу во вложения
    area.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData?.files || [])];
      if (!files.length) return;
      e.preventDefault();
      this.addFiles(files);
    });
    form.onsubmit = (e) => {
      e.preventDefault();
      this.submit();
    };
  }

  // ---------- Черновики ----------

  /** В поле — черновик чата key (null — никакого чата): текст, файлы и ответ не переезжают в чужой чат */
  openDraft(key) {
    if (key === this.draftKey) return;
    if (editDraft && composerOf(editDraft.chat) === this) cancelEdit();
    if (this.draftKey) this.drafts.set(this.draftKey, this.takeDraft());
    this.draftKey = key;
    this.sendBtn.disabled = this.area.disabled || this.pending.has(key);
    const draft = this.drafts.get(key) || loadComposerDraft(key);
    this.drafts.delete(key);
    this.files = draft.files || [];
    this.preview = draft.preview || null;
    this.removedPreviews = draft.removedPreviews || new Set();
    clearTimeout(this.previewTimer);
    this.area.value = draft.text;
    autoGrow(this.area);
    if (draft.reply) [replyDraft, replyChat] = draft.reply;
    this.renderFiles();
    this.renderPreview();
    renderReplyBars();
  }

  takeDraft() {
    const reply = replyChat && composerOf(replyChat) === this ? [replyDraft, replyChat] : null;
    if (reply) replyDraft = replyChat = null;
    return { text: this.area.value, files: this.files, preview: this.preview, removedPreviews: this.removedPreviews, reply };
  }

  /** Текст черновика — и на диск: он переживает перезапуск. Правка сообщения черновиком не считается */
  saveDraftText() {
    if (!this.draftKey || (editDraft && composerOf(editDraft.chat) === this)) return;
    setDraftText(this.draftKey, this.area.value);
  }

  // ---------- Упоминания ----------

  /** Перед курсором «@» и начало имени — подсказка, кого упомянуть */
  updateMentions() {
    const caret = this.area.selectionStart ?? this.area.value.length;
    const m = /(?:^|\s)@([\p{L}\p{N}_.]{0,32})$/u.exec(this.area.value.slice(0, caret));
    if (!m) return this.closeMentions();
    const q = m[1].toLowerCase();
    const list = this.mentionCandidates()
      .filter((u) => u && (u.username.toLowerCase().startsWith(q) || u.displayName.toLowerCase().startsWith(q)))
      .slice(0, 8);
    if (!list.length) return this.closeMentions();
    this.mentions = { list, index: 0, start: caret - m[1].length - 1 };
    this.renderMentions();
  }

  renderMentions() {
    const box = this.mentionBox;
    box.replaceChildren();
    this.mentions.list.forEach((u, i) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = `mention-item${i === this.mentions.index ? ' active' : ''}`;
      const name = document.createElement('b');
      name.textContent = u.displayName;
      const login = document.createElement('span');
      login.className = 'muted';
      login.textContent = `@${u.username}`;
      item.append(makeAvatar(u), name, login);
      item.onmousedown = (e) => e.preventDefault(); // поле не теряет фокус
      item.onclick = () => this.pickMention(u);
      box.append(item);
    });
    box.classList.remove('hidden');
  }

  /** Стрелки выбирают, Enter или Tab вставляют, Esc закрывает; true — клавиша наша */
  mentionKey(e) {
    const m = this.mentions;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      m.index = (m.index + (e.key === 'ArrowDown' ? 1 : m.list.length - 1)) % m.list.length;
      this.renderMentions();
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      this.pickMention(m.list[m.index]);
    } else if (e.key === 'Escape') {
      this.closeMentions();
    } else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  }

  pickMention(u) {
    const { start } = this.mentions;
    const caret = this.area.selectionStart ?? this.area.value.length;
    const insert = `@${u.username} `;
    this.area.value = this.area.value.slice(0, start) + insert + this.area.value.slice(caret);
    this.area.selectionStart = this.area.selectionEnd = start + insert.length;
    this.closeMentions();
    this.area.focus();
  }

  closeMentions() {
    this.mentions = null;
    this.mentionBox?.classList.add('hidden');
  }

  /** Отправить файл сразу отдельным сообщением (гифка из «Моих гифок»): шифруем, загружаем, отправляем */
  async sendFileNow(file) {
    const current = currentIdentitySession();
    const key = this.draftKey;
    if (!key || this.area.disabled) return;
    const reply = replyChat && composerOf(replyChat) === this ? replyDraft : null;
    const attachment = await uploadEncrypted(file, () => {}).done;
    if (!current()) return;
    await this.send({ text: '', files: [attachment], preview: null, reply }, key);
    if (reply && current()) this.clearSentReply(key, reply);
  }

  clearSentReply(key, reply) {
    if (key === this.draftKey && reply === replyDraft) clearReply();
    const draft = this.drafts.get(key);
    if (draft?.reply?.[0] === reply) draft.reply = null;
  }

  /** Перетаскивание файлов в область чата. skipWhenThread — пока открыто обсуждение,
      файл принимает только оно: общий чат не подсвечивается и ничего не добавляет */
  acceptDrops(zone, skipWhenThread = false) {
    const threadTakesOver = () => skipWhenThread && typeof window.isThreadOpen === 'function' && window.isThreadOpen();
    zone.addEventListener('dragover', (e) => {
      if (threadTakesOver()) return;
      if (!e.dataTransfer?.types.includes('Files') || this.area.disabled) return;
      e.preventDefault();
      zone.classList.add('drop-target');
    });
    zone.addEventListener('dragleave', (e) => {
      if (!zone.contains(e.relatedTarget)) zone.classList.remove('drop-target');
    });
    zone.addEventListener('drop', (e) => {
      zone.classList.remove('drop-target');
      if (threadTakesOver()) return;
      if (!e.dataTransfer?.files.length || this.area.disabled) return;
      e.preventDefault();
      this.addFiles([...e.dataTransfer.files]);
    });
  }

  setDisabled(disabled, placeholder) {
    for (const el of [this.area, this.attachBtn, this.gifBtn, this.emojiBtn, this.sendBtn]) el.disabled = disabled;
    this.sendBtn.disabled = disabled || this.pending.has(this.draftKey);
    this.area.placeholder = placeholder;
  }

  focus() {
    this.area.focus();
  }

  // ---------- Файлы ----------

  addFiles(list) {
    for (const file of list) {
      if (this.files.length >= MAX_FILES) {
        toast(`Можно прикрепить не больше ${MAX_FILES} файлов`);
        break;
      }
      if (file.size > MAX_FILE_MB * 1024 * 1024) {
        toast(`«${file.name}» больше ${MAX_FILE_MB} МБ`);
        continue;
      }
      const item = { file, url: /^image\//.test(file.type) ? URL.createObjectURL(file) : null, progress: 0 };
      item.upload = uploadEncrypted(file, (p) => {
        item.progress = p;
        this.renderFiles();
      });
      item.upload.done.then(
        (attachment) => (item.attachment = attachment),
        (err) => (item.error = err.message)
      ).finally(() => this.renderFiles());
      this.files.push(item);
    }
    this.renderFiles();
    this.focus();
  }

  removeFile(item) {
    item.upload?.abort();
    if (item.attachment) forgetDraftSend(this.draftKey);
    if (item.url) URL.revokeObjectURL(item.url);
    this.files = this.files.filter((f) => f !== item);
    this.renderFiles();
  }

  renderFiles() {
    this.filesBox.replaceChildren();
    this.filesBox.classList.toggle('hidden', !this.files.length);
    for (const item of this.files) {
      const chip = document.createElement('div');
      chip.className = `file-chip${item.error ? ' error' : ''}`;
      const thumb = document.createElement('div');
      thumb.className = 'file-thumb';
      if (item.url) thumb.style.backgroundImage = `url("${item.url}")`;
      else thumb.innerHTML = COMPOSER_ICONS.file;
      const name = document.createElement('div');
      name.className = 'file-name ellipsis';
      name.textContent = item.file.name;
      const sub = document.createElement('div');
      sub.className = 'muted small ellipsis';
      sub.textContent = item.error || (item.attachment ? formatSize(item.file.size) : `Загрузка ${Math.round(item.progress * 100)}%`);
      const bar = document.createElement('div');
      bar.className = 'file-progress';
      bar.style.width = `${item.attachment || item.error ? 0 : Math.round(item.progress * 100)}%`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'file-remove';
      remove.title = 'Убрать';
      remove.innerHTML = COMPOSER_ICONS.close;
      remove.onclick = () => this.removeFile(item);
      chip.append(thumb, name, sub, bar, remove);
      this.filesBox.append(chip);
    }
  }

  // ---------- Превью ссылки ----------

  schedulePreview() {
    clearTimeout(this.previewTimer);
    this.previewTimer = setTimeout(() => this.updatePreview(), PREVIEW_DELAY_MS);
  }

  async updatePreview() {
    const url = findLinks(this.area.value).find((u) => !this.removedPreviews.has(u)) || null;
    if (url === this.preview?.url) return;
    this.preview = url ? { url, data: undefined } : null;
    this.renderPreview();
    if (!url) return;
    // Превью делает само приложение: сервер не должен знать, какими ссылками делятся в зашифрованной переписке
    const data = await (window.desktop?.preview?.(url) ?? Promise.resolve(null)).catch(() => null);
    if (this.preview?.url !== url) return; // пока грузили, ссылка поменялась
    this.preview.data = data;
    this.renderPreview();
  }

  renderPreview() {
    const box = this.previewBox;
    box.replaceChildren();
    const p = this.preview;
    box.classList.toggle('hidden', !p || p.data === null);
    if (!p || p.data === null) return;
    box.append(p.data === undefined ? Object.assign(document.createElement('div'), { className: 'muted small', textContent: 'Загружаем превью ссылки…' }) : linkCard(p.data));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'file-remove';
    remove.title = 'Убрать карточку — останется короткая ссылка';
    remove.innerHTML = COMPOSER_ICONS.close;
    remove.onclick = () => {
      this.removedPreviews.add(p.url);
      this.preview = null;
      this.renderPreview();
      this.updatePreview();
    };
    box.append(remove);
  }

  // ---------- Отправка ----------

  async submit() {
    const key = this.draftKey;
    if (!key || this.area.disabled || this.pending.has(key)) return;
    const current = currentIdentitySession();
    const original = this.area.value;
    const text = original.trim();
    if (this.files.some((f) => !f.attachment && !f.error)) return toast('Подождите, файлы ещё загружаются');
    const ready = this.files.filter((f) => f.attachment);
    const editing = editDraft && composerOf(editDraft.chat) === this ? editDraft : null;
    if (!text && !ready.length && !editing) return;
    const reply = replyChat && composerOf(replyChat) === this ? replyDraft : null;
    this.pending.add(key);
    this.sendBtn.disabled = true;
    try {
      if (editing) {
        await finishEdit(editing, text);
        return;
      }
      this.saveDraftText();
      const link = findLinks(text).find((u) => !this.removedPreviews.has(u));
      let preview = link && this.preview?.url === link ? this.preview.data : undefined;
      const files = ready.map(f => f.attachment);
      const sendId = await draftSendId(key, original, files, reply);
      if (!current()) return;
      if (link && preview === undefined && window.desktop?.preview) {
        preview = await Promise.race([
          window.desktop.preview(link).catch(() => null),
          new Promise((resolve) => setTimeout(() => resolve(null), 3500)),
        ]);
      }
      if (!current()) return;
      await this.send({ text, files, preview: preview || null, reply }, key, sendId);
      if (!current()) return;
      forgetDraftSend(key, sendId);

      // A late acknowledgement owns only the text, files and quote we sent.
      const active = this.draftKey === key;
      const draft = active ? this : this.drafts.get(key);
      if (!draft) return;
      const remaining = active ? this.area.value : draft.text;
      if (remaining === original && !(active && editDraft && composerOf(editDraft.chat) === this)) {
        if (active) this.area.value = '';
        else draft.text = '';
        draft.preview = null;
        draft.removedPreviews.clear();
        setDraftText(key, '');
        if (active) resetOwnTyping();
      }
      for (const file of ready) if (file.url) URL.revokeObjectURL(file.url);
      draft.files = draft.files.filter((f) => !ready.includes(f));
      if (active) {
        autoGrow(this.area);
        this.renderFiles();
        this.renderPreview();
        emojiPopover?.classList.add('hidden');
      }
      if (reply) this.clearSentReply(key, reply);
    } catch (err) {
      if (current()) toast(err.message);
    } finally {
      if (current()) {
        this.pending.delete(key);
        if (key === this.draftKey) this.sendBtn.disabled = this.area.disabled;
      }
    }
  }
}

// Текст черновиков на диске — свой у каждого аккаунта
// Legacy desktop drafts belong to the default server. A custom server can
// assign the same numeric user id and must never inherit these drafts.
const draftsStoreKey = () => Api.base === DEFAULT_SERVER
  ? `drafts:${state.me.id}`
  : `drafts:${encodeURIComponent(Api.base)}:${state.me.id}`;
let draftSession = null;
let draftWrites = Promise.resolve();

async function openDrafts() {
  const session = { key: draftsStoreKey(), texts: {}, writable: false, queued: false };
  draftSession = session;
  await draftWrites;
  if (draftSession !== session) return;
  try {
    session.texts = await store.getSecret(session.key, {});
    session.writable = true;
  } catch {
    // Don't overwrite a sealed record that the OS keychain could not open.
    if (draftSession === session) toast('Не удалось открыть черновики. Новые черновики останутся только в памяти.');
  }
}

function setDraftText(key, text) {
  const session = draftSession;
  if (!session || (session.texts[key] || '') === text) return;
  delete session.texts['send:' + key];
  if (text) session.texts[key] = text;
  else delete session.texts[key];
  saveDrafts(session);
}

function loadComposerDraft(key) {
  const texts = draftSession?.texts;
  const retry = texts?.['send:' + key];
  const draft = { text: texts?.[key] || '' };
  if (retry?.files) draft.files = retry.files.map(attachment => ({ file: attachment, attachment }));
  if (retry?.reply) {
    const [kind, id] = key.split(':');
    const chat = kind === 'dm' ? { kind, peerId: Number(id) } : { kind, roomId: Number(id) };
    draft.reply = [retry.reply, chat];
  }
  return draft;
}

// Preserve the encrypted draft's retry ID and the parts needed to recreate
// the same send. Keep uploaded references only, never File objects or blobs.
async function draftSendId(key, original, files, reply) {
  const session = draftSession;
  if (!session || (session.texts[key] || '') !== original) return crypto.randomUUID();
  const slot = 'send:' + key;
  const parts = JSON.stringify([reply?.id, files.map(file => file.id)]);
  const previous = session.texts[slot];
  if (previous?.parts === parts) return previous.id;
  const id = crypto.randomUUID();
  const retry = { id, parts };
  if (files.length) retry.files = files;
  if (reply && !key.startsWith('thread:')) retry.reply = reply;
  session.texts[slot] = retry;
  saveDrafts(session);
  await draftWrites;
  return id;
}

function forgetDraftSend(key, id) {
  const slot = 'send:' + key;
  const pending = draftSession?.texts[slot];
  if (pending && (id === undefined || pending.id === id)) {
    delete draftSession.texts[slot];
    saveDrafts(draftSession);
  }
}

function saveDrafts(session) {
  if (!session.writable || session.queued) return;
  // Coalesce keystrokes while a prior snapshot is being sealed. The captured
  // account owns this write even if logout happens before the vault responds.
  session.queued = true;
  draftWrites = draftWrites.then(async () => {
    session.queued = false;
    try {
      await store.setSecret(session.key, session.texts);
      session.warned = false;
    } catch {
      if (!session.warned && session === draftSession) toast('Не удалось сохранить черновик на диске.');
      session.warned = true;
    }
  });
}

/** Выход из аккаунта: черновики в памяти и в полях — следующему они не достаются */
function closeDrafts() {
  draftSession = null;
  for (const composer of [dmComposer, roomComposer]) {
    composer.openDraft(null);
    for (const draft of composer.drafts.values()) {
      for (const file of draft.files) {
        file.upload?.abort();
        if (file.url) URL.revokeObjectURL(file.url);
      }
    }
    composer.drafts.clear();
    composer.pending.clear();
  }
}

// ---------- Смайлики ----------

const EMOJI_GROUPS = [
  ['Смайлы', '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 😉 😊 😇 🥰 😍 🤩 😘 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 😌 😔 😪 😴 😷 🤒 🤕 🤢 🤮 🥵 🥶 🥴 😵 🤯 🤠 🥳 😎 🤓 🧐 😕 😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 💩 🤡 👻 👽 🤖'],
  ['Жесты', '👍 👎 👌 🤌 🤏 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🤚 🖐️ 🖖 👋 👏 🙌 👐 🤲 🤝 🙏 💪 🫡 🫶 👀 🧠 🫠 🤷 🤦 🙋 🙅 🙆 💃 🕺'],
  ['Сердца', '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💯 💢 💥 💫 💦 💨 🔥 ✨ ⭐ 🌟 ⚡'],
  ['Игры', '🎮 🕹️ 🎯 🎲 🧩 ♟️ 🏆 🥇 🥈 🥉 🏅 🎖️ ⚽ 🏀 🏈 ⚾ 🎾 🏐 🏓 🥊 🏹 🛡️ ⚔️ 🗡️ 🔫 💣 🧨 🪓 🔧 🛠️ 💎 👑 🎧 🎤 📸 💻 🖥️ ⌨️ 🖱️'],
  ['Природа', '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🐦 🦆 🦅 🦉 🐺 🐗 🐴 🦄 🐝 🐛 🦋 🐌 🐞 🐢 🐍 🦖 🐙 🦀 🐬 🐳 🌵 🌲 🌸 🌻 🍀 🍁 🌙 ☀️ ☁️ 🌧️ ❄️ 🌈'],
  ['Еда', '🍏 🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🥑 🍆 🥔 🥕 🌽 🌶️ 🥒 🍞 🧀 🥚 🍳 🥓 🍔 🍟 🍕 🌭 🥪 🌮 🍣 🍜 🍩 🍪 🎂 🍰 🍫 🍿 ☕ 🍵 🥤 🍺 🍻 🥂 🍷'],
  ['Символы', '✅ ❌ ❓ ❗ ‼️ ⚠️ 🚫 ⛔ 🔞 💤 🆗 🆒 🆕 🔝 🎉 🎊 🎁 🎈 📌 📎 🔗 🔒 🔑 🔔 🔕 📣 💬 💭 🕐 ⏰ ⌛ 🚀 ✈️ 🚗 🏠 🌍 💰 💸 📈 📉'],
];

let emojiPopover = null;
let emojiTarget = null;

function insertEmoji(composer, emoji) {
  const area = composer.area;
  const start = area.selectionStart ?? area.value.length;
  const end = area.selectionEnd ?? start;
  area.value = area.value.slice(0, start) + emoji + area.value.slice(end);
  area.selectionStart = area.selectionEnd = start + emoji.length;
  area.dispatchEvent(new Event('input')); // высота поля, превью и черновик — как при наборе
  area.focus();
  const recent = [emoji, ...store.get('recentEmoji', []).filter((e) => e !== emoji)].slice(0, 16);
  store.set('recentEmoji', recent);
}

/** Смайлики канала открытой комнаты; в личных чатах их нет */
const pickerHubEmojis = () => (emojiTarget === roomComposer ? hubById(roomById(state.selectedRoomId)?.hubId)?.emojis || [] : []);

function insertHubEmoji(composer, name) {
  const area = composer.area;
  const at = area.selectionStart ?? area.value.length;
  const token = `:${name}: `;
  area.value = area.value.slice(0, at) + token + area.value.slice(area.selectionEnd ?? at);
  area.selectionStart = area.selectionEnd = at + token.length;
  area.dispatchEvent(new Event('input'));
  area.focus();
}

function buildEmojiPopover() {
  const pop = document.createElement('div');
  pop.className = 'emoji-popover hidden';
  pop.addEventListener('click', (e) => e.stopPropagation());
  const tabs = document.createElement('div');
  tabs.className = 'emoji-tabs';
  const grid = document.createElement('div');
  grid.className = 'emoji-grid';
  const show = (name) => {
    if (name === 'Канал') {
      grid.replaceChildren();
      for (const t of tabs.children) t.classList.toggle('active', t.dataset.group === name);
      for (const e of pickerHubEmojis()) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'emoji';
        b.title = `:${e.name}:`;
        b.append(Object.assign(document.createElement('img'), { className: 'hub-emoji', src: `${Api.base}${e.url}`, alt: e.name }));
        b.onclick = () => insertHubEmoji(emojiTarget, e.name);
        grid.append(b);
      }
      return;
    }
    const group = name === 'Недавние' ? store.get('recentEmoji', []) : EMOJI_GROUPS.find(([n]) => n === name)[1].split(' ');
    grid.replaceChildren();
    for (const t of tabs.children) t.classList.toggle('active', t.dataset.group === name);
    if (!group.length) grid.append(Object.assign(document.createElement('p'), { className: 'muted small emoji-empty', textContent: 'Отправьте смайлик — и он появится здесь' }));
    for (const emoji of group) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'emoji';
      b.textContent = emoji;
      b.onclick = () => insertEmoji(emojiTarget, emoji);
      grid.append(b);
    }
  };
  for (const [name, list] of [['Канал', '⭐'], ['Недавние', '🕐'], ...EMOJI_GROUPS.map(([n, l]) => [n, l.split(' ')[0]])]) {
    const t = document.createElement('button');
    t.type = 'button';
    t.className = 'emoji-tab';
    t.dataset.group = name;
    t.title = name;
    t.textContent = list;
    t.onclick = () => show(name);
    tabs.append(t);
  }
  pop.append(tabs, grid);
  pop.show = () => {
    const own = pickerHubEmojis().length > 0;
    tabs.querySelector('[data-group="Канал"]').classList.toggle('hidden', !own);
    show(own ? 'Канал' : store.get('recentEmoji', []).length ? 'Недавние' : EMOJI_GROUPS[0][0]);
  };
  document.body.append(pop);
  return pop;
}

function toggleEmojiPicker(composer) {
  emojiPopover ??= buildEmojiPopover();
  const open = !emojiPopover.classList.contains('hidden') && emojiTarget === composer;
  if (open) return emojiPopover.classList.add('hidden');
  emojiTarget = composer;
  emojiPopover.show();
  emojiPopover.classList.remove('hidden');
  const r = composer.emojiBtn.getBoundingClientRect();
  emojiPopover.style.right = `${Math.max(8, innerWidth - r.right)}px`;
  emojiPopover.style.bottom = `${innerHeight - r.top + 8}px`;
}

document.addEventListener('click', () => emojiPopover?.classList.add('hidden'));

// ---------- Ответ на сообщение: черновик и строка над полем ввода ----------

let replyDraft = null;
let replyChat = null;
// Правка своего сообщения: { m, chat } — текст в поле ввода, над ним полоса «Изменение сообщения»
let editDraft = null;

function renderReplyBars() {
  for (const [id, kind] of [['chat-reply', 'dm'], ['room-reply', 'room']]) {
    const bar = $(id);
    if (!bar) continue;
    bar.classList.toggle('editing', editDraft?.chat.kind === kind);
    if (editDraft?.chat.kind === kind) {
      const label = document.createElement('b');
      label.textContent = 'Изменение сообщения';
      const hint = document.createElement('span');
      hint.textContent = 'Enter — сохранить, Esc — отменить';
      const close = document.createElement('button');
      close.type = 'button';
      close.title = 'Отменить правку';
      close.textContent = '×';
      close.onclick = () => cancelEdit();
      bar.replaceChildren(label, hint, close);
      bar.classList.remove('hidden');
      continue;
    }
    if (!replyDraft || replyChat?.kind !== kind) {
      bar.classList.add('hidden');
      bar.replaceChildren();
      continue;
    }
    const author = userById(replyDraft.fromId) || { displayName: '?' };
    const name = document.createElement('b');
    name.textContent = author.displayName;
    const text = document.createElement('span');
    text.textContent = replyDraft.text || 'вложение';
    const close = document.createElement('button');
    close.type = 'button';
    close.title = 'Отменить ответ';
    close.textContent = '×';
    close.onclick = () => clearReply();
    bar.replaceChildren(name, text, close);
    bar.classList.remove('hidden');
  }
}

function setReplyDraft(draft, chat) {
  if (replyDraft?.id !== draft.id) forgetDraftSend(composerOf(chat).draftKey);
  replyDraft = draft;
  replyChat = chat;
  renderReplyBars();
  (chat.kind === 'dm' ? dmComposer : roomComposer)?.focus?.();
}

function clearReply() {
  if (replyChat) forgetDraftSend(composerOf(replyChat).draftKey);
  replyDraft = null;
  replyChat = null;
  renderReplyBars();
}

const composerOf = (chat) => (chat.kind === 'dm' ? dmComposer : roomComposer);

function setComposerText(composer, text) {
  composer.area.value = text;
  composer.area.dispatchEvent(new Event('input')); // высота поля под текст
  composer.area.focus();
  composer.area.setSelectionRange(text.length, text.length);
}

function startEdit(m, chat) {
  if (editDraft) cancelEdit();
  clearReply();
  editDraft = { m, chat, kept: composerOf(chat).area.value };
  renderReplyBars();
  setComposerText(composerOf(chat), m.plain?.text || '');
}

function cancelEdit() {
  if (!editDraft) return;
  const composer = composerOf(editDraft.chat);
  const { kept } = editDraft;
  editDraft = null;
  renderReplyBars();
  setComposerText(composer, kept); // что было набрано до правки
}

/** Отправка из поля, пока идёт правка: сохраняем правку вместо нового сообщения */
async function finishEdit(target, text) {
  const { m, chat, kept } = target;
  const composer = composerOf(chat);
  await saveEdit(m, chat, text);
  if (editDraft !== target || composer.area.value.trim() !== text) return;
  editDraft = null;
  renderReplyBars();
  setComposerText(composer, kept);
}

// ---------- Два поля ввода: чат с другом и комната ----------

async function postChatMessage(path, body) {
  const saved = await Api.post(path, body);
  if (!Number.isSafeInteger(saved?.id) || saved.id < 1) {
    throw new Error('Сервер не подтвердил отправку. Повторите попытку.');
  }
  return saved;
}

const dmComposer = new Composer($('message-form'), $('message-input'), async (payload, key, sendId) => {
  const peerId = Number(key.slice(3));
  const { body, plain } = await encryptOutgoing(dmConvOf(peerId), payload);
  addMessage({ ...(await postChatMessage(`/messages/${peerId}`, { ...body, sendId })), plain });
}, { mentionCandidates: () => [state.contacts.get(state.selectedId)] });
dmComposer.acceptDrops($('chat'));

const roomComposer = new Composer($('room-message-form'), $('room-message-input'), async (payload, key, sendId) => {
  const roomId = Number(key.slice(5));
  const { body, plain } = await encryptOutgoing(roomConvOf(roomId), payload);
  // @all: текст зашифрован, поэтому серверу передаём отдельный флаг
  if (/@all\b/i.test(payload.text || '')) body.mentionAll = true;
  addRoomMessage({ ...(await postChatMessage(`/rooms/${roomId}/messages`, { ...body, sendId })), plain });
}, { mentionCandidates: () => (roomById(state.selectedRoomId)?.members || []).filter((m) => m.id !== state.me.id) });
roomComposer.acceptDrops($('room-view'), true);

// Esc в поле во время правки — отменить её
for (const [composer, kind] of [[dmComposer, 'dm'], [roomComposer, 'room']])
  composer.area.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || editDraft?.chat.kind !== kind) return;
    e.preventDefault();
    cancelEdit();
  });
