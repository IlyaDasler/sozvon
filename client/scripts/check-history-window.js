// Runs in the renderer in Electron, Firefox and WebKit.
module.exports = async function checkHistory({ kind, id, first, web }) {
  const box = document.getElementById(kind === 'dm' ? 'messages' : 'room-messages');
  const data = kind === 'dm' ? dmHistory(id) : roomHistory(id);
  const target = first + 49999;
  const get = Api.get;
  const pages = [];
  Api.get = (url, ...args) => {
    if (url.startsWith(data.url + '?')) {
      const query = url.slice(data.url.length + 1);
      // Room key recovery reads replies in parallel with navigation.
      if (kind !== 'room' || new URLSearchParams(query).get('includeThreads') !== '1') pages.push(query);
    }
    return get(url, ...args);
  };
  const rows = () => [...box.querySelectorAll('[data-msg-id]')];
  const check = (ok, why) => { if (!ok) throw Error(kind + ': ' + why); };
  const row = value => box.querySelector('[data-msg-id="' + value + '"]');
  const reconnect = async duringOutage => {
    const previous = data.map.get(id);
    const ws = socket.ws;
    const closed = new Promise(resolve => ws.addEventListener('close', resolve, {once:true}));
    ws.close();
    await closed;
    if (duringOutage) await duringOutage();
    for (let i = 0; i < 250 && data.map.get(id) === previous; i++)
      await new Promise(resolve => setTimeout(resolve, 40));
    check(Api.online && data.map.get(id) !== previous, 'reconnect did not refresh history');
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  };
  const scroll = async top => {
    const edge = top ? -1 : 0;
    const before = rows().at(edge).dataset.msgId;
    box.scrollTop = top;
    box.dispatchEvent(new Event('scroll'));
    for (let i=0; i<120 && before === rows().at(edge).dataset.msgId && !row(first + 99999); i++)
      await new Promise(resolve => setTimeout(resolve, 20));
    check(before !== rows().at(edge).dataset.msgId, 'page did not advance from ' + before);
    const ids = rows().map(m => Number(m.dataset.msgId));
    check(ids.length <= 200 && ids.every((v,i) => !i || v === ids[i-1]+1), 'page gap or row limit');
  };
  try {
    check(await seekMessage(box, target), 'seek failed');
    check(pages.length === 2 && pages.includes('before=' + target) && pages.includes('after=' + (target - 1)),
      'expected two pages around ' + target + ', got ' + pages.join(', '));
    check(row(target)?.textContent.includes(kind + '-50000'), 'wrong row');
    check(row(target).classList.contains('msg-flash'), 'no highlight');
    const y = row(target).getBoundingClientRect().top;
    check(y >= box.getBoundingClientRect().top && y < box.getBoundingClientRect().bottom, 'target offscreen');
    await reconnect();
    check(row(target) && Math.abs(y - row(target).getBoundingClientRect().top) < 3, 'reconnect moved the reader from ' + y + ' to ' + row(target)?.getBoundingClientRect().top);
    const oldest = Number(rows()[0].dataset.msgId);
    for (let i=0;i<5;i++) await scroll(0);
    check(row(oldest - 250), 'could not page back');
    const newest = Number(rows().at(-1).dataset.msgId);
    for (let i=0;i<6;i++) await scroll(box.scrollHeight);
    check(row(newest + 6*49), 'could not page forward');
    check(await seekMessage(box, first), 'oldest message missing');
    check(row(first).textContent.includes(kind + '-1'), 'wrong first message');
    check(!box.jumpBar.classList.contains('hidden'), 'no return button');
    box.jumpBar.click();
    check(row(first+99999) && nearBottom(box), 'return failed');
    const pin = document.getElementById(kind === 'dm' ? 'chat-pinned' : 'room-pinned');
    await Api.put(data.url + '/' + target + '/pin', {});
    await refreshPinned(kind === 'dm' ? {kind,peerId:id} : {kind,roomId:id});
    for (let i=0;i<80 && pin.classList.contains('hidden');i++) await new Promise(resolve=>setTimeout(resolve,25));
    pin.click();
    for (let i=0;i<80 && !row(target);i++) await new Promise(resolve=>setTimeout(resolve,25));
    check(row(target)?.classList.contains('msg-flash'), 'pin click did not jump');
    if (kind === 'room') {
      await openThread({ id: first }, { roomId: id });
      check(!document.getElementById('thread-origin').disabled, 'thread failed to open');
      const place = historyAnchor(box);
      const placeId = Number(place.dataset.msgId);
      const top = place.getBoundingClientRect().top;
      document.getElementById('thread-origin').click();
      for (let i=0;i<80 && !document.getElementById('return-reading');i++) await new Promise(resolve=>setTimeout(resolve,25));
      check(row(first)?.classList.contains('msg-flash'), 'thread origin failed');
      data.render();
      document.getElementById('return-reading').click();
      for (let i=0;i<80 && !row(placeId);i++) await new Promise(resolve=>setTimeout(resolve,25));
      check(row(placeId) && Math.abs(row(placeId).getBoundingClientRect().top - top) < 3, 'thread return lost position');
      if (!web) {
        await Api.del(data.url + '/' + target);
        for (let i=0;i<80 && row(target);i++) await new Promise(resolve=>setTimeout(resolve,25));
        check(!row(target) && row(target + 1), 'deleted message remained visible');
      }
    }
    if (web) await Api.del(data.url + '/' + target + '/pin');
    box.jumpBar.click();
    const pending = seekMessage(box, target + 2);
    await seekMessage(box, first+99998);
    await pending;
    check(row(first+99998)?.classList.contains('msg-flash'), 'late response hijacked navigation');
    if (kind === 'room') {
      // The browsers share one fixture. Keep deletions outside the common paging range.
      const place = first + (web === 'firefox' ? 10000 : 20000);
      check(await seekMessage(box, place), 'old page missing');
      const gone = Number(historyAnchor(box).dataset.msgId);
      const next = gone + 1;
      const before = row(next).getBoundingClientRect().top;
      await reconnect(() => Api.del(data.url + '/' + gone));
      check(!row(gone), 'deleted anchor remained visible');
      check(row(next) && Math.abs(before - row(next).getBoundingClientRect().top) < 3, 'anchor deletion lost position');
      const delayed = seekMessage(box, target + 10);
      await selectContact(null);
      check(!(await delayed), 'stale jump after leaving room');
    }
    return true;
  } finally {
    Api.get = get;
  }
};
