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
    <span class="owl-zzz"><i>Z</i><i>Z</i><i>Z</i><i>Z</i><i>Z</i></span>
    <span class="owl-dream">Z<span>z</span></span>
    <span class="owl-wonder">?</span><span class="owl-wow">!</span>
    <span class="owl-confetti"><i></i><i></i><i></i><i></i><i></i><i></i></span>
    <span class="owl-weather">☀</span>
    <span class="owl-keys"><i></i><i></i><i></i><i></i><i></i></span>`;
  for (const stage of box.querySelectorAll('.sovon-companion')) stage.innerHTML = SOVON_SVG + accents;

  let active = false, pending = false, reaction = 'nod', timer;
  const subtitle=box.querySelector('.chat-head .muted');
  const moods={idle:'ИИ-помощник',listen:'Слушаю',think:'Думаю…',typing:'Печатаю…',read:'Читаю',hello:'Привет!',thanks:'Рад помочь',joy:'Ура!',music:'Ловлю ритм',comfort:'Я рядом',wink:'Подмигиваю',wow:'Вот это да!',curious:'Мне интересно',sleep:'Сладких снов',weather:'О погоде',party:'Празднуем!',nod:'Понял'};
  function pose(name, duration, next) {
    clearTimeout(timer);
    if (box.dataset.pose!==name) {
      box.dataset.pose = name;
      if (subtitle) subtitle.textContent=moods[name] || moods.idle;
    }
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
    if (/спокойной ночи|сладких снов|иду спать|засыпаю|😴/u.test(line)) return 'sleep';
    if (/поздрав|с праздником|днем рождения|днём рождения|новым годом|🎉|🎂/u.test(line)) return 'party';
    if (/ничего себе|вот это да|ого[!\s]|^ого$|вау|😲|😮/u.test(line)) return 'wow';
    if (/подмигни|😉|шучу/u.test(line)) return 'wink';
    if (/спасибо|благодар|большое спс|^спс|thank|❤|🥰|🙏/u.test(line)) return 'thanks';
    if (/(?:^|\s)(?:ха[ -]?ха|ахах|ура(?:[!\s]|$)|получилось|смешно)|😂|🤣|😄|🥳/u.test(line)) return 'joy';
    if (/^(привет|здравств|хай|доброе утро|добрый (день|вечер)|hello|hi\b)|👋/u.test(line)) return 'hello';
    if (/музык|плейлист|песн|🎵|🎧/u.test(line)) return 'music';
    if (/погод|солнц|снег|дожд|☀|🌦|🌧/u.test(line)) return 'weather';
    if (/шутк|анекдот|пошути|отлично|круто|классно|здорово|радуюсь|😊|😆/u.test(line)) return 'joy';
    if (/^(как |что |давай |зачем |расскажи |почему |сколько |объясни )/u.test(line)) return 'curious';
    if (/[?？]$|🤔/u.test(line)) return 'curious';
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
    if (active) pose(ok ? reaction : 'comfort', ok ? 4400 : 3200);
    reaction = 'nod';
  }
  input.addEventListener('input', () => {
    if (!active || pending) return;
    const draft=input.value.trim();
    if (!draft) return pose('idle');
    const mood=choose(draft.slice(-180),false);
    pose(mood==='nod' ? 'listen' : mood, 3200);
  });
  input.addEventListener('focus',()=>{
    if (active && !pending && box.dataset.pose==='idle') pose('listen',1200);
  });
  box.querySelector('#sovon-scroll')?.addEventListener('scroll',()=>{
    if (active && !pending && ['idle','read'].includes(box.dataset.pose)) pose('read',1000);
  },{passive:true});
  return { toggle, begin, finish };
})();
