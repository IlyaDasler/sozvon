const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const {
  getLiveWebContents,
  safeWebContentsExecute,
  safeWebContentsOnce,
  safeWebContentsSend,
  safeWindowSend
} = require('../webcontents-send');

test('does not send to a WebContents already destroyed', () => {
  let sent = false;
  const contents = {
    isDestroyed: () => true,
    send: () => {
      sent = true;
    }
  };

  assert.equal(safeWebContentsSend(contents, 'test:event'), false);
  assert.equal(sent, false);
});

test('ignores a destroy race while sending', () => {
  const contents = {
    isDestroyed: () => false,
    send: () => {
      throw new TypeError('Object has been destroyed');
    }
  };

  assert.equal(safeWebContentsSend(contents, 'test:event'), false);
});

test('does not hide unrelated WebContents errors', () => {
  const error = new Error('Unexpected send failure');
  const contents = {
    isDestroyed: () => false,
    send: () => {
      throw error;
    }
  };

  assert.throws(
    () => safeWebContentsSend(contents, 'test:event'),
    (received) => received === error
  );
});

test('safe one-shot WebContents listener runs once and removes itself while alive', () => {
  const contents = new EventEmitter();
  contents.isDestroyed = () => false;
  const received = [];
  safeWebContentsOnce(contents, 'did-finish-load', (...args) => received.push(args));

  contents.emit('did-finish-load', 'loaded');
  contents.emit('did-finish-load', 'again');

  assert.deepEqual(received, [['loaded']]);
  assert.equal(contents.listenerCount('did-finish-load'), 0);
  assert.equal(contents.listenerCount('destroyed'), 0);
});

test('safe one-shot listener contains destruction during event cleanup', () => {
  const contents = new EventEmitter();
  let destroyed = false;
  let removeAttempts = 0;
  const removeListener = contents.removeListener.bind(contents);
  contents.isDestroyed = () => destroyed;
  contents.removeListener = (event, listener) => {
    removeAttempts++;
    if (!destroyed) {
      destroyed = true;
      throw new TypeError('Object has been destroyed');
    }
    return removeListener(event, listener);
  };
  let calls = 0;
  safeWebContentsOnce(contents, 'did-finish-load', () => calls++);

  assert.doesNotThrow(() => contents.emit('did-finish-load'));
  assert.equal(calls, 0);
  assert.equal(removeAttempts, 1);
});

test('safe one-shot listener ignores its target after WebContents destruction', () => {
  const contents = new EventEmitter();
  let destroyed = false;
  contents.isDestroyed = () => destroyed;
  let calls = 0;
  safeWebContentsOnce(contents, 'did-finish-load', () => calls++);

  destroyed = true;
  assert.doesNotThrow(() => contents.emit('destroyed'));
  assert.doesNotThrow(() => contents.emit('did-finish-load'));
  assert.equal(calls, 0);
});

test('does not access BrowserWindow.webContents after the window is destroyed', () => {
  let accessed = false;
  const win = {
    isDestroyed: () => true,
    get webContents() {
      accessed = true;
      throw new TypeError('Object has been destroyed');
    }
  };

  assert.equal(getLiveWebContents(win), null);
  assert.equal(safeWindowSend(win, 'test:event'), false);
  assert.equal(accessed, false);
});

test('contains a BrowserWindow destruction race between the check and webContents access', () => {
  let destroyed = false;
  const win = {
    isDestroyed: () => destroyed,
    get webContents() {
      destroyed = true;
      throw new TypeError('Object has been destroyed');
    }
  };

  assert.equal(getLiveWebContents(win), null);
  assert.equal(safeWindowSend(win, 'test:event'), false);
});

test('ignores a WebContents destroyed while splash JavaScript is executing', async () => {
  let destroyed = false;
  const contents = {
    isDestroyed: () => destroyed,
    executeJavaScript: () => {
      destroyed = true;
      throw new TypeError('Object has been destroyed');
    }
  };

  assert.equal(await safeWebContentsExecute(contents, 'showStatus("loading")'), false);
});

test('does not hide unrelated splash JavaScript errors', async () => {
  const error = new Error('Unexpected executeJavaScript failure');
  const contents = { isDestroyed: () => false, executeJavaScript: () => Promise.reject(error) };

  await assert.rejects(safeWebContentsExecute(contents, 'showStatus("loading")'), (received) => received === error);
});
