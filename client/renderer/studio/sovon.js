// A separate conversation. Never create an addressable peer in the DM subsystem.
window.SovonChat = (() => {
  const box = $('sovon-dialog'), input = $('sovon-input'), feed = $('sovon-feed');
  const status = $('sovon-status'), cloud = $('sovon-cloud');
  const clear = $('sovon-clear');
  const matches = term => 'совон sovon ии-помощник'.includes(term);
  const scope = () => 'sovon:' + encodeURIComponent(Api.base) + ':' + state.me.id;
  const earlier = $('sovon-earlier');
  const scroller = $('sovon-scroll');
  let chat, confirmTimer, retryTimer;
  const counter=$('sovon-quota'), quotaInfo=$('sovon-quota-info');
  let snapshot,quotaTimer,quotaVersion=0;
  const tip=$('sovon-reset');
  function placeTip() {
    if (!tip.matches(':popover-open')) return;
    const rect=$('sovon-meter').getBoundingClientRect();
    const x=(rect.left+rect.right-tip.offsetWidth)/2;
    tip.style.left=Math.max(8,Math.min(innerWidth-tip.offsetWidth-8,x))+'px';
    tip.style.top=(rect.top>tip.offsetHeight+16?rect.top-tip.offsetHeight-10:rect.bottom+10)+'px';
  }
  function hideTip(){if (tip.matches(':popover-open')) tip.hidePopover();}
  function revealTip() {
    if (!state.sovonOpen || !counter.offsetWidth) return;
    if(snapshot) showQuota();
    if (!tip.matches(':popover-open')) tip.showPopover();
    placeTip();
  }
  counter.addEventListener('pointerenter',revealTip);
  counter.addEventListener('pointerleave',hideTip);
  counter.addEventListener('focus',()=>{if(counter.matches(':focus-visible')) revealTip();});
  counter.addEventListener('blur',hideTip);
  counter.addEventListener('keydown',e=>{if(e.key==='Escape') hideTip();});
  window.addEventListener('resize',placeTip);
  $('sovon-form').addEventListener('scroll',hideTip);
  function meter(percent,reset) {
    counter.querySelector('.perch-caption').textContent='Свободный диалог';
    counter.classList.toggle('empty',percent===0);
    box.dataset.energy=percent==null?'unknown':percent===0?'asleep':percent<=20?'dozing':percent<=45?'tired':percent<=70?'relaxed':'awake';
    $('sovon-percent').textContent=percent==null?'—':percent+'%';
    $('sovon-fill').style.width=(percent || 0)+'%';
    tip.textContent=reset;
    placeTip();
    counter.setAttribute('aria-label',reset+' Подробнее');
  }
  function showQuota() {
    if (!snapshot) return;
    const {remaining,limit,reset,free}=snapshot;
    const seconds=Math.max(0,Math.ceil((reset-Date.now())/1000));
    const unavailable=free==='unavailable' || free==='empty';
    const available=free==='available' || free==='local';
    const access=unavailable ? 'Свободный диалог временно недоступен по техническим причинам. Справка работает.' :
      free==='basic'?'Сейчас доступна только справка.':available?'Общение бесплатно.':'Пока не удалось проверить доступ. Справка работает.';
    const count='На этот час осталось '+remaining+' из '+limit+' сообщений.';
    const duration=(seconds>=60?Math.floor(seconds/60)+' мин ':'')+seconds%60+' сек.';
    const timing=seconds?'Лимит обновится через '+duration:'Час начнётся с первого сообщения в свободном диалоге.';
    const pause='Можно снова написать через '+duration;
    const showCount=available || (free==='unknown' && !cloud.checked);
    const tipText=showCount ? (remaining ? count+' '+timing : pause+' Справка доступна.') : access;
    meter(showCount ? Math.round(100*remaining/limit) : null,tipText);
    if (showCount) counter.querySelector('.perch-caption').textContent=remaining+' из '+limit+' за час';
    $('sovon-free-empty').classList.toggle('hidden',!unavailable || !cloud.checked || !quotaInfo.classList.contains('hidden'));
    $('sovon-quota-used').textContent=showCount ? count+' '+timing+' Учитываются твои сообщения Совону в личном чате и комнатах.' : '';
    $('sovon-quota-access').textContent=showCount ? (!remaining ? pause : !cloud.checked?'Свободный диалог выключен.':access) : access;
  }
  async function refreshQuota() {
    if (!state.sovonOpen || !chat || !state.me || chat.key!==scope()) return;
    const version=++quotaVersion;
    const data=await Api.get('/sovon/limits').catch(()=>null);
    if (version!==quotaVersion || !state.sovonOpen || !state.me || chat?.key!==scope()) return;
    if (!Number.isInteger(data?.limit) || data.limit<1 || !Number.isInteger(data.remaining) ||
        data.remaining<0 || data.remaining>data.limit || !Number.isInteger(data.resetSeconds) ||
        data.resetSeconds<0 || data.resetSeconds>3600 || data.windowSeconds!==3600) {
      snapshot=null;
      meter(null,'Нет данных. Нажми, чтобы обновить.');
      $('sovon-free-empty').classList.add('hidden');
      $('sovon-quota-used').textContent='Не удалось обновить счётчик. Проверь подключение.';
      $('sovon-quota-access').textContent='';
      return;
    }
    snapshot={...data,reset:data.resetSeconds ? Date.now()+data.resetSeconds*1000 : 0,updated:Date.now()};
    showQuota();
  }
  function stopQuota() {
    clearInterval(quotaTimer);
    quotaVersion++;
    snapshot=null;
    hideTip();
    meter(null,'Проверяю доступ…');
    $('sovon-free-empty').classList.add('hidden');
    counter.classList.remove('empty');
    counter.setAttribute('aria-expanded','false');
    quotaInfo.classList.add('hidden');
    $('sovon-quota-used').textContent=$('sovon-quota-access').textContent='';
  }
  counter.onclick=()=>{
    hideTip();
    const expanded=quotaInfo.classList.toggle('hidden')===false;
    counter.setAttribute('aria-expanded',String(expanded));
    showQuota();
    if (expanded || !snapshot) refreshQuota();
  };
  function startQuota() {
    refreshQuota();
    quotaTimer=setInterval(()=>{
      if (!snapshot) return;
      if ((snapshot.reset && Date.now()>=snapshot.reset) || (!document.hidden && Date.now()-snapshot.updated>=15000)) {
        if (snapshot.reset && Date.now()>=snapshot.reset) {
          snapshot=null;
          if (!counter.classList.contains('empty')) meter(null,'Обновляю лимит…');
        } else snapshot.updated=Date.now();
        refreshQuota();
        return;
      }
      showQuota();
    },1000);
  }
  window.addEventListener('online',refreshQuota);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden) refreshQuota();});
  const savedLinkReply = 'Сохранил ссылку в нашей переписке.';
  function paint() {
    if (!state.sovonOpen) { feed.replaceChildren(); return; }
    $('sovon-intro').classList.toggle('hidden', !!chat?.lines.length);
    const rows = new Map([...feed.children].map(row => [row.dataset.line, row]));
    let previous = null;
    for (const item of chat?.lines || []) {
      const existing = rows.get(item.id);
      if (existing) { rows.delete(item.id); previous = existing; continue; }
      const row = document.createElement('div');
      row.dataset.line = item.id;
      row.className = item.mine ? 'sovon-mine' : 'sovon-reply';
      const source = document.createElement('small');
      source.textContent = item.mine ? 'Вы' : item.topic?.startsWith('idea-') ? 'Совон · Черновик идеи' : item.offline ? 'Совон · Базовый режим' : 'Совон';
      const text = document.createElement('div');
      const playlist = window.OwlPlaylist.parse(item.playlist);
      // Older playlist replies mentioned a shortcut removed from personal chat.
      text.textContent = playlist && !item.mine ? savedLinkReply : item.text;
      row.append(source, text);
      if (playlist) row.append(window.OwlPlaylist.card(playlist));
      feed.insertBefore(row, previous ? previous.nextSibling : feed.firstChild);
      previous = row;
    }
    for (const row of rows.values()) {
      if (row.querySelector('iframe')) window.OwlPlaylist?.closeEmbed();
      row.remove();
    }
    scroller.scrollTop = scroller.scrollHeight;
  }
  function busy(value) {
    for (const el of [input, $('sovon-send'), cloud, clear, ...$('sovon-prompts').children]) el.disabled = value;
  }
  function syncError(session) {
    if (chat !== session) return;
    $('sovon-info').textContent = e2eeReady() ? 'Нет синхронизации. Повторю автоматически.' : 'Жду ключ профиля для загрузки истории…';
    clearTimeout(retryTimer);
    retryTimer = setTimeout(sync, 12000);
  }
  function sync() {
    const session = chat;
    if (!session || (!state.sovonOpen && !session.pending)) return;
    if (session.syncing) { session.again = true; return; }
    session.syncing = true;
    clearTimeout(retryTimer);
    const revision=session.preferenceRevision;
    const preferences=session.saving ? null : Api.get('/sovon/preferences').catch(()=>null);
    Promise.all([session.history.sync(),preferences]).then(([,prefs]) => {
      if (chat !== session) return;
      if (session.pending) {
        session.pending = false;
        status.textContent = '';
      }
      if (revision===session.preferenceRevision && !session.saving && !session.request) {
        if (prefs) {
          session.configured=prefs.configured;
          cloud.checked=prefs.cloud===true;
          if(cloud.checked) $('sovon-consent').classList.add('hidden');
        } else {
          cloud.checked=false;
          session.configured=false;
        }
        describeMode();
        showQuota();
        if (!prefs) $('sovon-info').textContent='Настройка диалога недоступна. Работает только справка.';
      }
      if (!session.ready) {
        session.ready = true;
        busy(false);
        if (state.sovonOpen) input.focus();
      }
    }).catch(() => syncError(session)).finally(() => {
      session.syncing = false;
      if (session.again && chat === session) { session.again = false; sync(); }
    });
  }
  function disarm() {
    clearTimeout(confirmTimer);
    window.OwlSurface.action(clear,'trash','Очистить историю чата');
    confirmTimer = null;
    if (chat) chat.confirm = null;
  }
  function toggle(value) {
    stopQuota();
    state.sovonOpen = value;
    box.classList.toggle('hidden', !value);
    window.SovonCompanion?.toggle(value, !!chat?.request);
    $('sovon-nav').classList.toggle('active', value);
    disarm();
    $('sovon-consent').classList.add('hidden');
    window.OwlPlaylist?.visitPersonal(value);
    if (!value) {
      if (!chat?.pending) clearTimeout(retryTimer);
      feed.replaceChildren();
      return;
    }
    if (!chat || chat.key !== scope()) {
      consent(false);
      const current = chat = { key: scope(), lines: [], last:0, first:0, preferenceRevision:0 };
      current.history = window.SovonHistory(current.key, () => chat === current && !!state.me && current.key === scope(), (entries, more, generation) => {
        const last = entries.at(-1)?.seq || 0, first = entries[0]?.seq || 0;
        if (current.last === last && current.first === first && current.generation === generation) return;
        const keep = current.first && first && (first < current.first || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 70);
        const oldHeight = scroller.scrollHeight, oldTop = scroller.scrollTop;
        const prepended = first < current.first;
        if (current.generation && current.generation !== generation) current.request?.abort();
        Object.assign(current, { last, first, generation, lines:entries.flatMap(e=>e.lines.map((l,i)=>({...l,id:e.id+'-'+i}))) });
        earlier.classList.toggle('hidden', !more);
        paint();
        if (keep) scroller.scrollTop = oldTop + (prepended ? scroller.scrollHeight - oldHeight : 0);
      });
      $('sovon-info').textContent = 'Синхронизирую историю…';
      busy(true);
    }
    startQuota();
    sync();
    requestAnimationFrame(() => { if (state.sovonOpen) { paint(); input.focus(); } });
  }
  function reset() {
    window.PersonalPlayer?.close();
    window.OwlPlaylist?.closePersonal();
    clearTimeout(retryTimer);
    chat?.request?.abort();
    chat = null;
    toggle(false);
    input.value = '';
    status.textContent = '';
    cloud.checked = false;
    consent(false);
    paint();
  }
  // Assemble only the contiguous replies to these prompts in this profile.
  // Never send previous draft fields back to the assistant or into a room.
  function ideaDraft(lines, text) {
    const labels = { 'idea-change':'Идея', 'idea-benefit':'Польза', 'idea-example':'Пример' };
    const fields = [];
    let value = text;
    for (let i=lines.length-1; i>=0 && fields.length<3; i-=2) {
      const prompt = lines[i];
      if (prompt.mine || !Object.hasOwn(labels, prompt.topic)) break;
      if (!/^(пропустить|дальше)[.!?]*$/iu.test(value)) fields.unshift(labels[prompt.topic] + ' — ' + value);
      if (prompt.topic==='idea-change') return fields.join('\n\n');
      if (!lines[i-1]?.mine || lines[i-1].playlist) break;
      value = lines[i-1].text;
    }
    return '';
  }
  async function send() {
    const session = chat;
    if (!state.sovonOpen || !session || session.request || input.disabled || scope() !== session.key) return;
    const text = input.value.trim();
    if (!text) return;
    const generation = session.generation;
    const url = text.match(/https?:\/\/\S+/i)?.[0];
    const playlist = url && window.OwlPlaylist.parse(url);
    if (url && !playlist) { status.textContent = 'Для плейлиста нужна публичная HTTPS-ссылка без пароля и токена.'; return; }
    const controller = session.request = new AbortController();
    // Respect the consent boundary. A local help exchange contributes a topic only.
    const context = [];
    if (cloud.checked) {
      for (let i=session.lines.length-1;i>=0 && context.length<6;i--) {
        const line=session.lines[i];
        if (line.playlist || line.topic?.startsWith('idea-')) break;
        if (line.shared !== true) continue;
        const chars=[...line.text];
        const excerpt=chars.length<=1000 ? line.text : chars.slice(0,480).join('')+' … '+chars.slice(-510).join('');
        context.unshift((line.mine ? 'Я: ' : 'Совон: ') + excerpt);
      }
    }
    const timeout = setTimeout(() => controller.abort(), 28000);
    busy(true);
    disarm();
    status.textContent = 'Совон отвечает…';
    let delivered = false;
    window.SovonCompanion?.begin(text, !!playlist);
    try {
      const history = session.lines;
      const last = history.at(-1);
      const previous = !last?.mine && (last?.topic || (last?.text==='Я Совон' ? 'identity' : ''));
      const response = playlist ? {answer:savedLinkReply} : await Api.post('/sovon', { text, cloud: cloud.checked, context, ...(previous ? { previous } : {}) }, controller.signal);
      if (chat !== session || session.key !== scope()) return;
      if (response.source==='offline' || response.source==='dialog' || response.topic==='quota') {
        session.basic = response.source==='offline';
        describeMode();
      }
      if (response.topic==='idea-draft' && response.source==='draft') {
        const draft = ideaDraft(history, text);
        response.answer = draft ? response.answer + '\n\n' + draft : 'Не вижу начала черновика. Напиши «Помоги оформить идею», чтобы начать заново.';
      }
      const shared = response.source === 'dialog';
      if (response.source === 'privacy') { status.textContent = response.answer; input.value = ''; return; }
      const lines = playlist ? [{mine:true,text:playlist.url},{text:response.answer,playlist:playlist.url}] :
        [{mine:true,text,shared},{text:response.answer,shared,topic:response.topic,...(response.source==='offline'?{offline:true}:{})}];
      try {
        await session.history.append(lines,generation);
        delivered = true;
      } catch (error) {
        if (chat !== session) return;
        session.pending = !!error.queued;
        if (session.pending) input.value = '';
        status.textContent = session.pending ? 'Ответ сохранён на устройстве. Повторять отправку не нужно.' : 'История изменилась или недоступна. Текст остался в поле ввода.';
        syncError(session);
        return;
      }
      if (chat !== session) return;
      input.value = '';
      status.textContent = '';
    } catch (error) {
      if (chat === session) {
        if (error.status===409 && cloud.checked) consent(false);
        status.textContent = error.status ? error.message : 'Нет связи. Сообщение сохранено в поле ввода.';
      }
    } finally {
      clearTimeout(timeout);
      session.request = null;
      if (chat === session) {
        if (!playlist) refreshQuota();
        window.SovonCompanion?.finish(delivered);
        busy(false);
        if (state.sovonOpen && !settingsOpen() && !document.querySelector('dialog[open]')) input.focus();
      }
    }
  }
  clear.onclick = () => {
    if (!confirmTimer) {
      if (!chat?.last) return;
      chat.confirm = [chat.generation,chat.last];
      clear.classList.remove('player-action');
      delete clear.dataset.action;
      delete clear.dataset.tip;
      clear.ariaLabel=clear.textContent='Очистить на всех устройствах?';
      confirmTimer = setTimeout(disarm, 4000);
      return;
    }
    const session = chat, confirm = chat.confirm;
    disarm();
    busy(true);
    status.textContent = '';
    session.history.clear(...confirm).catch(() => {
      if (chat !== session) return;
      status.textContent = 'Не удалось подтвердить очистку. Проверь новые сообщения.';
      sync();
    }).finally(()=>{ if (chat === session) busy(false); });
  };
  earlier.onclick = async () => {
    const session = chat;
    earlier.disabled = true;
    try { await session.history.earlier(); }
    catch { if (chat===session) status.textContent = 'Не удалось загрузить предыдущие сообщения. Попробуй ещё раз.'; }
    finally { earlier.disabled = false; }
  };
  function describeMode() {
    $('sovon-info').textContent = !cloud.checked ? 'История синхронизируется на твоих устройствах.' :
      chat?.basic && chat.configured ? 'Сейчас доступен базовый режим. Когда свободный диалог возобновится, новые вопросы сможет обработать внешний ИИ-сервис. Не отправляй секреты.' :
      chat?.configured ? 'Вопросы обрабатывает внешний ИИ-сервис. Для прогноза город передаётся Open-Meteo. Не отправляй секреты.' :
      'Выбор сохранён. Сейчас доступен базовый режим. Могу помочь с Созвоном или оформить идею.';
  }
  async function saveMode(value) {
    const session=chat;
    if (!session || session.saving || session.request || session.key!==scope()) return;
    session.saving=true;
    session.preferenceRevision++;
    busy(true);
    $('sovon-consent').classList.add('hidden');
    if (!value) consent(false);
    try {
      const prefs=await Api.put('/sovon/preferences',{cloud:value});
      if (chat!==session) return;
      session.configured=prefs.configured;
      consent(prefs.cloud===true);
      refreshQuota();
    } catch {
      if(chat===session) {
        consent(false);
        status.textContent='Не удалось сохранить выбор для всех устройств. Проверь подключение и повтори.';
      }
    } finally {
      session.saving=false;
      if (chat===session) busy(false);
    }
  }
  function consent(value) {
    cloud.checked = value;
    $('sovon-consent').classList.add('hidden');
    describeMode();
    showQuota();
    status.textContent = '';
  }
  cloud.onchange = () => {
    if (!cloud.checked) return saveMode(false);
    cloud.checked = false;
    $('sovon-consent').classList.remove('hidden');
    $('sovon-accept').focus();
  };
  $('sovon-accept').onclick = () => saveMode(true);
  $('sovon-cancel').onclick = () => consent(false);
  for (const button of $('sovon-prompts').children) button.onclick = () => {
    if (input.value.trim()) { input.focus(); return; }
    input.value = button.textContent;
    void send();
  };
  window.addEventListener('focus', () => {
    if (state.sovonOpen && chat && !chat.request && !chat.saving) sync();
  });
  $('sovon-form').onsubmit = e => { e.preventDefault(); void send(); };
  input.onkeydown = e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void send(); }
  };
  $('sovon-nav').onclick = $('sovon-friend').onclick = () => selectContact(null, { sovon: true });
  function resume() {
    if (!state.me || !e2eeReady()) return;
    if (chat) return sync();
    const name = scope();
    if ((!localStorage.getItem(name) || localStorage.getItem(name) === 'null') && !Object.keys(localStorage).some(k => k.startsWith(name + ':pending:'))) return;
    const valid = () => !chat && !!state.me && scope() === name;
    window.SovonHistory(name, valid, () => {}).sync().catch(() => {
      if (valid()) retryTimer = setTimeout(resume,30000);
    });
  }
  window.addEventListener('online', resume);
  return { toggle, reset, sync, resume, matches, filter: term => $('sovon-nav').classList.toggle('hidden', !matches(term)) };
})();
