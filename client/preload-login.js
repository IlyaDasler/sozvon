// Only the primary catalogue document can answer the private main-process
// probe. No page bridge, media hooks or access to the identity provider.
if (process.isMainFrame && location.origin === 'https://zvuk.com') {
  const { ipcRenderer, webFrame } = require('electron');
  ipcRenderer.once('login:profile', (event) => {
    const [port] = event.ports;
    if (!port) return;
    port.onmessage = async ({ data: { id, code } }) => {
      let value = null;
      try {
        value = await webFrame.executeJavaScriptInIsolatedWorld(997, [{ code }], false);
      } catch {
        // Navigation can end the document while a check is in progress.
      }
      port.postMessage({ id, value });
    };
  });
}
