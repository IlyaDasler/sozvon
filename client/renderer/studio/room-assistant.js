// Only the author requests a reply. The result travels inside their encrypted
// message and has the same provenance as a quotation, never an admin command.
window.RoomAssistant = (() => {
  const assistant = {username:'Совон',displayName:'Совон · помощник',avatarColor:'#6048a0'};
  const tag = /(?:^|\s)@совон(?=$|[\s,.:;!?])/iu;
  function role(room) {
    const hub = room && hubById(room.hubId);
    const settings = hub?.sovon;
    if (!settings?.replies || !can(room,PERMS.write) || (settings.adminOnly && !window.ChannelOwl.leader(hub,settings.guestRole))) return null;
    return settings;
  }
  function candidates(room) {
    return role(room) ? [assistant] : [];
  }
  // Consent is bound to the profile, room and disclosure. Never reuse help-only consent for cloud questions.
  const consentKey=()=> 'room-sovon-consent-v1:'+JSON.stringify([Api.base,state.me.id]);
  function remembered() {
    try {
      const entries=JSON.parse(localStorage.getItem(consentKey()));
      if (Array.isArray(entries)) return entries.filter(v=>typeof v==='string');
    } catch {}
    return [];
  }
  $('owl-confirm-reset').onclick=()=>{
    try {
      localStorage.removeItem(consentKey());
      toast('Совон снова спросит перед отправкой вопроса в комнате.');
    } catch { toast('Не удалось вернуть подтверждения.'); }
  };
  async function answer(roomId,text) {
    if (!tag.test(text)) return null;
    const settings = role(roomById(roomId));
    if (!settings) throw new Error('В этой комнате Совон не принимает вопросы. Сообщение осталось в черновике.');
    const question = text.replace(tag,' ').replace(/^[\s,.:;!?]+/,'').trim();
    if (!question || [...question].length > 2000) throw new Error('Добавь к @Совон вопрос до 2 000 символов.');
    if (/https?:\/\//i.test(question)) throw new Error('Убери ссылку из вопроса. Плейлист можно отправить Совону в личный чат.');
    const current = currentIdentitySession();
    const info = settings.cloud ? 'Сервер Созвона может передать текст вопроса внешнему ИИ-сервису в открытом виде. Для прогноза погоды город получит Open-Meteo.' : 'Вопрос получит сервер Созвона. Сейчас доступна встроенная справка.';
    const scope=roomId+':'+(settings.cloud?'cloud-weather':'help');
    const remember=el('input',{type:'checkbox',id:'owl-remember'});
    const option=el('label',{className:'owl-remember'},remember,el('span',{textContent:'Больше не спрашивать в этой комнате'}));
    if (!remembered().includes(scope) && !await ask(info+' История комнаты, цитаты и вложения не передаются. Вопрос и ответ увидит вся комната. Не отправляй пароли и коды.',{title:'Спросить Совона в комнате?', ok:'Спросить',option})) {
      throw new Error('Вопрос остался в черновике.');
    }
    function check() {
      if (!current() || state.selectedRoomId !== roomId || role(roomById(roomId))?.cloud !== settings.cloud ||
          $('room-message-input').value.trim() !== text) throw new Error('Комната, запрос или права изменились. Отправка отменена.');
    }
    check();
    if (remember.checked) {
      try { localStorage.setItem(consentKey(),JSON.stringify([...new Set([...remembered(),scope])])); }
      catch { toast('Не удалось запомнить выбор на устройстве.'); }
    }
    const button = $('room-message-form').querySelector('[type=submit]');
    const status = el('span',{className:'owl-pending',role:'status',textContent:'Совон отвечает…'});
    button?.before(status);
    try {
      // Only a public help topic from this author's latest mention in this room.
      const last = state.roomHistory.get(roomId)?.findLast(m=>m.fromId===state.me.id && m.enc && m.plain?.sovonAnswer && tag.test(m.plain.text));
      const previous=last?.plain.sovonTopic || (last?.plain.sovonAnswer==='Я Совон'?'identity':'');
      const result = await Api.post('/sovon',{room:roomId,text:question,cloud:settings.cloud,...(previous?{previous}:{})});
      check();
      if (result.source === 'privacy') throw new Error(result.answer);
      return {sovonAnswer:result.answer,sovonTopic:result.topic};
    } finally {status.remove();}
  }
  const normalized = text => text.normalize('NFKC').toLowerCase().replace(/[\u200B-\u200F\uFEFF]/g,'').trim().replace(/\s+/g,' ');
  function flags(roomId,list) {
    const room = roomById(roomId);
    const rules = room && hubById(room.hubId)?.sovon;
    if (!rules || !(rules.links || rules.words || rules.repeats)) return null;
    const words = (rules.words || '').split(',').map(normalized).filter(Boolean);
    const result = new Map(), seen = new Map();
    for (const m of list) {
      const raw = m.enc ? m.plain?.text : m.text;
      if (typeof raw !== 'string' || !raw) continue;
      const text = normalized(raw + (typeof m.plain?.sovonAnswer === 'string' ? ' '+m.plain.sovonAnswer : ''));
      if (rules.links && /(?:https?:\/\/|www\.|t\.me\/)/i.test(text)) result.set(m.id,'ссылка');
      else if (words.some(w => text.includes(w))) result.set(m.id,'слово из фильтра');
      else if (rules.repeats) {
        const key = m.fromId+':'+text;
        const times = seen.get(key) || [];
        if (times.length === 2 && m.createdAt-times[0] <= 60000) result.set(m.id,'повтор');
        seen.set(key,[...times.slice(-1),m.createdAt]);
      }
    }
    return result;
  }
  function content(m,reason) {
    function reveal() {
      const body = messageContent(m);
      const reply = m.plain?.sovonAnswer;
      if (m.roomId && typeof reply === 'string' && reply && tag.test(m.plain.text)) {
        body.append(el('div',{className:'owl-answer'},el('b',{textContent:'Совон · ответ передан автором'}),
          el('div',{textContent:reply.slice(0,16000)})));
      }
      return body;
    }
    if (!reason) return reveal();
    const box = el('div',{className:'owl-filter'},el('span',{textContent:'Совон скрыл сообщение · '+reason}));
    box.append(smallButton('Показать','',()=>box.replaceChildren(reveal())));
    return box;
  }
  return {candidates, answer, flags, content, tagged:text=>tag.test(text)};
})();
