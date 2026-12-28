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
  // Props use the mascot's own coordinate system, including the tilt of its eyes.
  function props(id) {
    const puff='<path d="M-26 8C-49-9-24-36-9-24C3-50 37-30 27-9C52 8 25 36 10 25C-7 47-37 29-26 8Z" fill="#fff1ba" stroke="#dc9742" stroke-width="5"/><path d="M-22-9Q-16-18-9-10Q1-33 14-18" fill="none" stroke="#ffffea" stroke-width="10" stroke-linecap="round"/>';
    return `<svg class="companion-props" viewBox="0 0 1254 1254">
      <defs>
        <linearGradient id="tub-${id}"><stop stop-color="#b92b4b"/><stop offset=".4" stop-color="#ff6855"/><stop offset="1" stop-color="#be2044"/></linearGradient>
        <linearGradient id="mitt-${id}" x2="0" y2="1"><stop stop-color="#ab78ec"/><stop offset="1" stop-color="#592b88"/></linearGradient>
      </defs>
      <g class="companion-notes" fill="#91ffea" stroke="#332855" stroke-width="10" paint-order="stroke">
        <path d="M76 302v-133l116-28v124c0 46-75 51-75 15 0-22 26-35 52-32v-68l-70 17v94c0 48-76 51-76 16 0-23 29-35 53-30Z"/>
        <path fill="#ffe397" d="M1124 240V106q7-12 21-4c12 30 81 39 45 102-1-30-19-32-37-40v80c0 51-86 61-86 20 0-21 27-37 57-30Z"/>
      </g>
      <g class="companion-cinema">
        <g transform="rotate(7 626 568)" stroke-linejoin="round">
          <path d="M186 505L325 535H924L1060 497" fill="none" stroke="#403258" stroke-width="55"/>
          <path d="M187 494L325 519H924L1058 486" fill="none" stroke="#fff5ec" stroke-width="37"/>
          ${[278,646].map((x,i)=>`<g transform="translate(${x} 427)">
            <rect y="10" width="328" height="270" rx="74" fill="#221839" fill-opacity=".26" stroke="#402544" stroke-width="41"/>
            <rect width="328" height="270" rx="74" fill="${i?'#12c6ff':'#ff2544'}" fill-opacity=".56" stroke="#fff7e9" stroke-width="36"/>
            <path d="M52 175L152 24H92L29 121V175ZM100 177L201 24H177L76 177Z" fill="white" opacity=".27"/>
            <path d="M7 79Q6 4 80 7H262" fill="none" stroke="white" stroke-width="11" stroke-linecap="round"/>
          </g>`).join('')}
        </g>
        <g transform="translate(567 920) rotate(-6)">
          <path d="M0 0H366L322 264Q183 300 44 264Z" fill="url(#tub-${id})" stroke="#782442" stroke-width="13"/>
          <path fill="#fff4dd" d="M35 0H92L116 277L73 270ZM151 0H215L207 282H160ZM274 0H331L293 270L250 277Z"/>
          <circle cx="183" cy="145" r="79" fill="#ffca59" stroke="#fff6d8" stroke-width="13"/>
          <path d="M183 88L201 125L244 131L213 160L221 202L183 183L145 202L153 160L122 131L165 125Z" fill="#d73746"/>
          ${[[95,-43],[161,-65],[222,-73],[277,-42],[46,-19],[117,-9],[186,-17],[248,-16],[318,-12]].map(([x,y])=>`<g transform="translate(${x} ${y}) rotate(${x}) scale(1.25)">${puff}</g>`).join('')}
          <rect x="-15" y="-2" width="396" height="40" rx="20" fill="#fff5d6" stroke="#e8a055" stroke-width="9"/>
        </g>
        <g class="companion-snack">
          <g class="companion-bite" transform="translate(649 836)">${puff}</g>
          <path d="M246 821Q245 734 327 761Q385 841 484 846Q539 815 588 818Q646 815 626 857Q681 836 669 881Q732 904 644 954Q520 1024 379 984Q264 961 246 821Z" fill="url(#mitt-${id})" stroke="#532785" stroke-width="9"/>
          <path d="M512 845Q565 821 600 833M555 882Q614 846 648 860" fill="none" stroke="#d4a0f4" stroke-width="10" stroke-linecap="round" opacity=".65"/>
        </g>
      </g>
    </svg>`;
  }
  let serial=0;
  function draw(stage,extras=''){
    stage.innerHTML=SOVON_SVG+extras;
    stage.querySelector('.sovon').insertAdjacentHTML('beforeend',props(serial++));
  }
  box.querySelectorAll('.sovon-companion').forEach(stage=>draw(stage,accents));
  // Keep the room separate from the private companion and its quota display.
  function room(anchor,kind,{inside=false}={}){
    if (!anchor) return;
    const node=document.createElement('div');
    node.className='room-companion';
    node.setAttribute('aria-hidden','true');
    node.dataset.pose=kind;
    const stage=document.createElement('div');
    stage.className='sovon-companion';
    draw(stage);
    node.append(stage);
    if (inside) anchor.append(node);
    else anchor.after(node);
    return {
      play(playing){node.classList.toggle('is-playing',!!playing);},
      remove(){node.remove();}
    };
  }

  let active = false, pending = false, reaction = 'nod', timer, playback;
  const subtitle=box.querySelector('.chat-head .muted');
  const moods={idle:'ИИ-помощник',listen:'Слушаю',think:'Думаю…',typing:'Печатаю…',read:'Читаю',hello:'Привет!',thanks:'Рад помочь',joy:'Ура!',music:'Ловлю ритм',comfort:'Я рядом',wink:'Подмигиваю',wow:'Вот это да!',curious:'Мне интересно',sleep:'Сладких снов',weather:'О погоде',party:'Празднуем!',nod:'Понял'};
  function pose(name, duration, next) {
    clearTimeout(timer);
    if (name==='idle' && active && playback) name=playback.kind;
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
    else if (playback) pose('idle');
    else pose('hello', 1450);
  }
  moods.soundtrack='Слушаю с тобой';
  moods.cinema='Смотрю с тобой';
  function media(source,kind) {
    if (!kind && playback?.source!==source) return;
    if (kind && playback?.source===source && playback.kind===kind) return;
    playback=kind?{source,kind}:null;
    if (active && !pending) pose('idle');
  }
  function watch(frame,kind) {
    const controller=new AbortController();
    const options={signal:controller.signal};
    const stop=()=>media(frame,null);
    if (frame instanceof HTMLMediaElement) {
      frame.addEventListener('playing',()=>media(frame,kind),options);
      for (const event of ['pause','waiting','ended','error','emptied']) frame.addEventListener(event,stop,options);
    } else {
      // Private YouTube frames only report state. Never join or control a room.
      const origin='https://www.youtube-nocookie.com';
      const id=crypto.randomUUID();
      const post=data=>frame.contentWindow?.postMessage(JSON.stringify({...data,id,channel:'widget'}),origin);
      let timer,ready=false;
      const listen=()=>{
        clearTimeout(timer);
        ready=false;
        stop();
        let attempts=0;
        function handshake() {
          post({event:'listening'});
          if (++attempts<10) timer=setTimeout(handshake,500);
        }
        handshake();
      };
      frame.addEventListener('load',listen,options);
      controller.signal.addEventListener('abort',()=>clearTimeout(timer));
      window.addEventListener('message',e=>{
        if (e.origin!==origin || !frame.isConnected || e.source!==frame.contentWindow || typeof e.data!=='string' || e.data.length>131072) return;
        let msg;
        try {msg=JSON.parse(e.data);} catch {return;}
        if (msg?.event==='onError' || msg?.event==='onAutoplayBlocked') return stop();
        if (!['initialDelivery','infoDelivery','onReady','onStateChange'].includes(msg?.event)) return;
        if (!ready) {
          ready=true;
          clearTimeout(timer);
          for (const event of ['onStateChange','onError','onAutoplayBlocked']) post({event:'command',func:'addEventListener',args:[event]});
        }
        const status=msg.event==='onStateChange'?msg.info:msg.info?.playerState;
        if (typeof status==='number') media(frame,status===1?kind:null);
      },options);
    }
    return ()=>{controller.abort();stop();};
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
  return { toggle, begin, finish, media, watch, room };
})();
