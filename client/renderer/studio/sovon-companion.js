// Only the pose survives a send. No drafts, history entries or response text are retained.
window.SovonCompanion = (() => {
  const box = document.getElementById('sovon-dialog');
  const input = document.getElementById('sovon-input');
  const accents = `
    <span class="owl-thought"><i></i><i></i><i></i></span>
    <svg class="owl-heart" viewBox="0 0 40 38">
      <path fill="#ff8098" stroke="#ffd3c3" stroke-width="2" d="M20 35C-16 13 8 -7 20 8C32 -7 56 13 20 35Z"/>
      <path fill="none" stroke="#fff1df" stroke-width="3" stroke-linecap="round" d="M8 13Q8 9 12 9"/>
    </svg>
    <span class="owl-spark">✦</span><span class="owl-tune">♫</span>
    <span class="owl-keys"><i></i><i></i><i></i><i></i><i></i></span>`;
  for (const stage of box.querySelectorAll('.sovon-companion')) stage.innerHTML = SOVON_SVG + accents;

  let active = false, pending = false, reaction = 'nod', timer;
  function pose(name, duration, next) {
    clearTimeout(timer);
    box.dataset.pose = name;
    if (duration) timer = setTimeout(next || (() => pose('idle')), duration);
  }
  function toggle(value, waiting) {
    if (active === value) return;
    active = value;
    pending = waiting;
    reaction = 'nod';
    if (!active) pose('idle');
    else if (pending) pose('typing');
    else pose('hello', 1450);
  }
  function choose(text, media) {
    if (media) return 'music';
    const line = text.toLowerCase();
    // Give support precedence over greetings, laughter or a polite sign-off.
    if (/груст|мне плохо|одинок|тоскливо|устал|мне тяжело|боюсь|страшно|расстро|не смешно|не получи|не (?:очень )?рад|(?:^|\s)горе(?:\s|$)|😢|😭|😔|💔/u.test(line)) return 'comfort';
    if (/спасибо|благодар|большое спс|^спс|thank|❤|🥰|🙏/u.test(line)) return 'thanks';
    if (/(?:^|\s)(?:ха[ -]?ха|ахах|ура(?:[!\s]|$)|получилось|смешно)|😂|🤣|😄|🥳/u.test(line)) return 'joy';
    if (/^(привет|здравств|хай|доброе утро|добрый (день|вечер)|hello|hi\b)|👋/u.test(line)) return 'hello';
    if (/музык|плейлист|песн|🎵|🎧/u.test(line)) return 'music';
    return 'nod';
  }
  function begin(text, media) {
    if (!active) return;
    pending = true;
    reaction = choose(text, media);
    pose('listen', 360, () => pose('think', 1050, () => pose('typing')));
  }
  function finish(ok) {
    pending = false;
    if (active) pose(ok ? reaction : 'comfort', ok ? 2200 : 1400);
    reaction = 'nod';
  }
  input.addEventListener('input', () => {
    if (!active || pending) return;
    if (input.value.trim()) pose('listen', 1800);
    else pose('idle');
  });
  return { toggle, begin, finish };
})();
