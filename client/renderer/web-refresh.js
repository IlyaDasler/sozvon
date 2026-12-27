// Веб-версия: после релиза не ждём, пока человек сам почистит кэш.
// Сервер кладёт текущий тег в /.release; открытая вкладка замечает смену
// и перезагружается без ручных действий. В Electron этот код не работает.
(() => {
  if (window.desktop) return;
  const KEY = 'sozvonWebRelease';
  let checking = false;
  const valid = value => /^v\d+\.\d+\.\d+$/.test(value);

  function busy() {
    if (state.call || state.room || state.incoming || window.threadSendPending?.()) return true;
    if (document.querySelector('.modal:not(.hidden), #recovery:not(.hidden)')) return true;
    if (document.getElementById('thread-input')?.value || document.activeElement?.matches('input, textarea, [contenteditable="true"]')) return true;
    if (document.querySelector('#auth:not(.hidden)') && [...document.querySelectorAll('#auth input')].some(el => el.value && el.type !== 'checkbox')) return true;
    for (const composer of [dmComposer, roomComposer]) {
      if (composer.area.value || composer.files.length || composer.pending.size) return true;
      for (const draft of composer.drafts.values()) if (draft.files?.length) return true;
    }
    return false;
  }

  async function check() {
    if (checking) return;
    checking = true;
    try {
      const res = await fetch(`/.release?t=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
      if (!res.ok || res.redirected || Number(res.headers.get('content-length')) > 64 ||
          res.headers.get('content-type')?.includes('text/html')) return;
      const release = (await res.text()).trim();
      if (release.length > 64 || !valid(release)) return;
      const seen = sessionStorage.getItem(KEY);
      if (!valid(seen)) {
        sessionStorage.setItem(KEY, release);
        return;
      }
      if (seen !== release && !busy()) {
        sessionStorage.setItem(KEY, release);
        location.reload();
      }
    } catch {
      // нет сети — просто попробуем в следующий раз
    } finally {
      checking = false;
    }
  }

  check();
  setInterval(check, 30_000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) check();
  });
  window.addEventListener('focus', check);
})();
