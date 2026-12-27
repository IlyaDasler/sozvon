function isDestroyedObjectError(error) {
  return error?.message === 'Object has been destroyed';
}

function safeWebContentsSend(contents, channel, ...args) {
  if (!contents || (typeof contents.isDestroyed === 'function' && contents.isDestroyed())) return false;
  try {
    contents.send(channel, ...args);
    return true;
  } catch (error) {
    if (isDestroyedObjectError(error)) return false;
    if (typeof contents.isDestroyed === 'function' && contents.isDestroyed()) return false;
    throw error;
  }
}

function safeWebContentsOnce(contents, event, listener) {
  if (!contents || typeof listener !== 'function' || event === 'destroyed') return false;
  const isLive = () => {
    try {
      return !(typeof contents.isDestroyed === 'function' && contents.isDestroyed());
    } catch (error) {
      if (isDestroyedObjectError(error)) return false;
      throw error;
    }
  };
  if (!isLive()) return false;

  let settled = false;
  const remove = (name, handler) => {
    if (!isLive()) return;
    try {
      contents.removeListener(name, handler);
    } catch (error) {
      if (isDestroyedObjectError(error) || !isLive()) return;
      throw error;
    }
  };
  const onDestroyed = () => {
    settled = true;
  };
  const onEvent = (...args) => {
    if (settled) return;
    settled = true;
    remove(event, onEvent);
    remove('destroyed', onDestroyed);
    if (isLive()) listener(...args);
  };

  try {
    // Do not use EventEmitter.once: Electron's wrapper calls removeListener
    // before invoking the callback, which can throw during native teardown.
    contents.on(event, onEvent);
    contents.on('destroyed', onDestroyed);
  } catch (error) {
    settled = true;
    remove(event, onEvent);
    remove('destroyed', onDestroyed);
    if (isDestroyedObjectError(error) || !isLive()) return false;
    throw error;
  }

  return () => {
    if (settled) return false;
    settled = true;
    remove(event, onEvent);
    remove('destroyed', onDestroyed);
    return true;
  };
}

function safeWindowSend(window, channel, ...args) {
  if (!window || (typeof window.isDestroyed === 'function' && window.isDestroyed())) return false;
  try {
    return safeWebContentsSend(window.webContents, channel, ...args);
  } catch (error) {
    if (isDestroyedObjectError(error)) return false;
    if (typeof window.isDestroyed === 'function' && window.isDestroyed()) return false;
    throw error;
  }
}

function safeWebContentsExecute(contents, script) {
  if (!contents || (typeof contents.isDestroyed === 'function' && contents.isDestroyed()))
    return Promise.resolve(false);
  try {
    const result = contents.executeJavaScript(script);
    return Promise.resolve(result).then(() => true, (error) => {
      if (isDestroyedObjectError(error) || (typeof contents.isDestroyed === 'function' && contents.isDestroyed()))
        return false;
      throw error;
    });
  } catch (error) {
    if (isDestroyedObjectError(error) || (typeof contents.isDestroyed === 'function' && contents.isDestroyed()))
      return Promise.resolve(false);
    throw error;
  }
}

function getLiveWebContents(window) {
  if (!window || (typeof window.isDestroyed === 'function' && window.isDestroyed())) return null;
  try {
    const contents = window.webContents;
    return contents && !(typeof contents.isDestroyed === 'function' && contents.isDestroyed()) ? contents : null;
  } catch (error) {
    if (isDestroyedObjectError(error) || (typeof window.isDestroyed === 'function' && window.isDestroyed()))
      return null;
    throw error;
  }
}

module.exports = { getLiveWebContents, safeWebContentsExecute, safeWebContentsOnce, safeWebContentsSend, safeWindowSend };
