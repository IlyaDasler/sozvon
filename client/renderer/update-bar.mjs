// The same buttons keep their handlers when switching between login and chat.
export function placeUpdateBar(doc = document) {
  const bar = doc.getElementById('update-bar');
  if (!bar) return;
  const auth = doc.getElementById('auth');
  const anchor = doc.getElementById(auth && !auth.classList.contains('hidden') ? 'auth-version-row' : 'voice-details');
  if (anchor && bar.nextElementSibling !== anchor) anchor.before(bar);
}

if (typeof window !== 'undefined') {
  window.UpdateBar = { place: placeUpdateBar };
  placeUpdateBar();
}
