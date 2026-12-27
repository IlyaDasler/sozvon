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
  async function answer(roomId,text) {
    if (!tag.test(text)) return null;
    const settings = role(roomById(roomId));
    if (!settings) throw new Error('В этой комнате Совон не принимает вопросы. Сообщение осталось в черновике.');
    const question = text.replace(tag,' ').replace(/^[\s,.:;!?]+/,'').trim();
    if (!question || [...question].length > 2000) throw new Error('Добавь к @Совон вопрос до 2 000 символов.');
    if (/https?:\/\//i.test(question)) throw new Error('Убери ссылку из вопроса. Плейлист можно отправить Совону в личный чат.');
    const current = currentIdentitySession();
    const info = settings.cloud ? 'Сервер Созвона может передать текст вопроса внешнему ИИ-сервису в открытом виде.' : 'Вопрос получит сервер Созвона. Сейчас доступна встроенная справка.';
    if (!await ask(info+' История комнаты, цитаты и вложения не передаются. Вопрос и ответ увидит вся комната. Не отправляй пароли и коды.',{title:'Спросить Совона в комнате?', ok:'Спросить'})) {
      throw new Error('Вопрос остался в черновике.');
    }
    function check() {
      if (!current() || state.selectedRoomId !== roomId || role(roomById(roomId))?.cloud !== settings.cloud ||
          $('room-message-input').value.trim() !== text) throw new Error('Комната, запрос или права изменились. Отправка отменена.');
    }
    check();
    const button = $('room-message-form').querySelector('[type=submit]');
    const status = el('span',{className:'owl-pending',role:'status',textContent:'Совон отвечает…'});
    button?.before(status);
    try {
      const result = await Api.post('/sovon',{room:roomId,text:question,cloud:settings.cloud});
      check();
      if (result.source === 'privacy') throw new Error(result.answer);
      return result.answer;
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
