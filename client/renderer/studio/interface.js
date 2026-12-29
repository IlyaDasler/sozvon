(() => {
  const root = document.documentElement;
  const directory = $('directory');
  const defaults = { alpha: 21, blur: 20, 'type-size': 14, adapt: true, calm: false };
  const choices = { ...defaults, ...store.get('studioLook', {}) };
  const button = (text, onclick, title = text) => Object.assign(document.createElement('button'), {
    type: 'button', textContent: text, title, onclick,
  });

  function syncAppearance() {
    for (const [key, initial] of Object.entries(defaults)) {
      const field = $(key);
      if (typeof initial === 'boolean') field.checked = Boolean(choices[key]);
      else {
        field.value = choices[key];
        $(key + '-label').textContent = field.value + (key === 'alpha' ? '%' : ' px');
        paintRange(field);
      }
    }
    root.style.setProperty('--opacity', (100 - Number($('alpha').value)) + '%');
    root.style.setProperty('--blur', $('blur').value + 'px');
    root.style.setProperty('--fs-body', $('type-size').value + 'px');
    root.classList.toggle('calm', choices.calm);
    root.classList.toggle('adaptive', choices.adapt);
  }
  for (const key of Object.keys(defaults)) {
    $(key).oninput = ({ target }) => {
      choices[key] = target.type === 'checkbox' ? target.checked : Number(target.value);
      syncAppearance();
      store.set('studioLook', choices);
    };
  }
  $('appearance-reset').onclick = () => {
    Object.assign(choices, defaults);
    store.set('studioLook', choices);
    store.set('density', false);
    store.set('uiFont', 'inter');
    applyDensity();
    applyFont();
    syncAppearance();
  };
  syncAppearance();

  // Sample only server-hosted covers. The palette stays local to the surface.
  const palettes = new Map();
  function cover(surface, image, path, fallback) {
    const url = /^\/api\/(?:banners\/[a-f0-9]{32}(?:\.\w+)?|hubs\/\d+\/(?:icon|cover)(?:\?\d+)?|avatars\/[a-f0-9]{32}\.webp)$/.test(path) ? Api.base + path : '';
    const key = url + ':' + fallback;
    if (surface.dataset.coverKey === key) return;
    surface.dataset.coverKey = key;
    if (fallback) surface.style.setProperty('--cover-color', fallback);
    else surface.style.removeProperty('--cover-color');
    image.style.setProperty('--cover-photo', url ? 'url("' + url + '")' : 'none');
    if (!url) return;
    if (!palettes.has(url)) {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = url;
      const palette = img.decode().then(() => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 16;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, 16, 16);
        const data = ctx.getImageData(0, 0, 16, 16).data;
        const sums = [0, 0, 0];
        let weight = 0;
        for (let i = 0; i < data.length; i += 4) {
          const rgb = data.subarray(i, i + 3);
          const saturation = Math.max(...rgb) - Math.min(...rgb);
          const w = data[i + 3] * (1 + saturation ** 2);
          for (let j = 0; j < 3; j++) sums[j] += rgb[j] * w;
          weight += w;
        }
        return weight ? 'rgb(' + sums.map(v => Math.round(v / weight)).join(' ') + ')' : null;
      }).catch(() => null);
      if (palettes.size >= 64) palettes.delete(palettes.keys().next().value);
      palettes.set(url, palette);
    }
    palettes.get(url).then(color => {
      if (color && surface.dataset.coverKey === key) surface.style.setProperty('--cover-color', color);
    });
  }

  const chooser = $('profile-cover-choose');
  const [acceptCover, cancelCover] = chooser.querySelectorAll('button');
  let chosenCover;
  function resetCover() {
    chosenCover = null;
    chooser.classList.add('hidden');
    for (const tile of $('profile-covers').children) tile.ariaPressed = 'false';
    previewProfile();
  }
  for (const [id, title] of HUB_COVERS) {
    const img = el('img', { src:'studio/covers/' + id + '.webp', alt:'', draggable:false });
    const tile = el('button', { type:'button', title, ariaLabel:title, ariaPressed:'false' }, img);
    tile.onclick = () => {
      if (acceptCover.disabled) return;
      chosenCover = img;
      for (const option of $('profile-covers').children) option.ariaPressed = String(option === tile);
      chooser.querySelector('span').textContent = title;
      chooser.classList.remove('hidden');
      previewProfile();
    };
    $('profile-covers').append(tile);
  }
  cancelCover.onclick = resetCover;
  acceptCover.onclick = async () => {
    const img = chosenCover;
    if (!img || acceptCover.disabled) return;
    acceptCover.disabled = true;
    const current = currentIdentitySession();
    try {
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext('2d').drawImage(img, 0, 0);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.94));
      if (current() && chosenCover === img && blob && await uploadBanner(blob, true)) resetCover();
    } catch {
      if (current()) $('settings-error').textContent = 'Не удалось прочитать обложку';
    } finally { acceptCover.disabled = false; }
  };
  for (const id of ['banner-upload-btn','banner-remove-btn']) $(id).addEventListener('click', resetCover);

  function previewProfile() {
    if (!state.me) return;
    const profile = $('live-profile');
    const draft = { ...state.me, displayName: $('set-display').value.trim() || state.me.displayName, avatarColor: pickedColor };
    const name = document.createElement('b');
    name.textContent = draft.displayName;
    name.style.color = pickedName || '';
    const bio = document.createElement('p');
    bio.textContent = $('set-bio').value;
    const avatar = makeAvatar(draft);
    avatar.removeAttribute('data-profile');
    profile.querySelector('.live-info').replaceChildren(avatar, name, '@' + draft.username, bio);
    const banner = profile.querySelector('.live-banner');
    cover(profile, banner, draft.bannerUrl, pickedBanner || pickedColor);
    if (chosenCover) {
      banner.style.setProperty('--cover-photo', 'url("' + chosenCover.src + '")');
      delete profile.dataset.coverKey;
    }
  }

  function profileCard(card, user) {
    card.classList.remove('full-profile');
    cover(card, card.querySelector('.pc-banner'), user.bannerUrl, user.bannerColor || user.avatarColor);
    const expand = button('Развернуть', () => {
      const expanded = card.classList.toggle('full-profile');
      expand.title = expanded ? 'Свернуть профиль' : 'Развернуть профиль';
      expand.textContent = expanded ? 'Свернуть' : 'Развернуть';
      expand.setAttribute('aria-expanded', String(expanded));
      if (!expanded) placeCard(card);
    }, 'Развернуть профиль');
    expand.className = 'expand-profile';
    expand.setAttribute('aria-expanded', 'false');
    card.append(expand);
    return expand;
  }
  $('view-profile').onclick = () => {
    openProfileCard(state.me.id, $('view-profile'));
    $('profile-card').querySelector('.expand-profile')?.click();
  };
  for (const field of ['set-display', 'set-bio']) $(field).addEventListener('input', previewProfile);

  const sections = {profile: 'Личное', look: 'Приложение', account: 'Безопасность', about: 'Система'};
  const icons = {
    profile: 'M5 21v-2a7 7 0 0 1 14 0v2M12 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10',
    look: 'M3 6h6m4 0h8M3 12h12m4 0h2M3 18h3m4 0h11M11 4v4m6 2v4m-9 2v4',
    services: 'M9 18V6l12-3v12M9 18a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0M21 15a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0M9 10l12-3',
    sound: 'M3 10v4m4-8v12m5-15v18m5-13v8m4-6v4',
    notify: 'M5 10a7 7 0 1 1 14 0q0 5 2 7H3q2-2 2-7M10 20q2 3 4 0',
    account: 'M10 14a6 6 0 1 1 4 1l-2 2H9v3H6v2H2v-4zM16 8h.1',
    privacy: 'M12 2 3 6v5q0 7 9 11 9-4 9-11V6zM8 12l3 3 5-6',
    training: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
    about: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M12 11v5m0-9v.4',
    admin: 'M12 2 3 6v5q0 7 9 11 9-4 9-11V6zM12 7v9M8 11h8',
    logout: 'M10 4H4v16h6M9 12h12m-5-5 5 5-5 5',
  };
  for (const item of $('set-nav').querySelectorAll(':scope > button')) {
    const key = item.dataset.tab || 'logout';
    if (sections[key]) item.before(Object.assign(document.createElement('span'), {
      className: 'studio-section', textContent: sections[key],
    }));
    if (icons[key]) item.insertAdjacentHTML('afterbegin', '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="' + icons[key] + '"/></svg>');
  }
  const tools = document.createElement('div');
  tools.id = 'studio-tools';
  const face = button('', () => openProfileCard(state.me.id, face), 'Мой профиль');
  face.className = 'avatar';
  const search = button('', () => showDirectory(), 'Найти канал (Ctrl+K)');
  search.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>';
  const server = document.createElement('div');
  server.id = 'server-tools';
  server.append($('conn-dot'), $('sidebar-update-check'));
  tools.append(server, search, $('notif-btn'), $('settings-btn'), face);
  $('titlebar').append($('rail'), tools);
  // Действия верхней панели открывают основной экран. Стрелки работают и внутри настроек.
  $('titlebar').addEventListener('click', (event) => {
    if (!settingsOpen() || !event.target.closest('#rail button, #studio-tools button')) return;
    closeSettings();
    if (event.target.closest('#settings-btn')) event.stopPropagation();
  }, true);
  document.body.append($('notif-panel'));
  const sidebar = document.querySelector('.sidebar-head');
  const details = document.createElement('small');
  $('hub-menu-btn').append(details);

  const localFind = $('local-find');
  localFind.oninput = () => state.view === 'home' ? renderContactList() : renderRooms();

  const pref = railPref;
  function ids(name) {
    const saved = store.get(pref(name), []);
    return Array.isArray(saved) ? saved.filter(id => state.hubs.has(id)) : [];
  }
  const quick = $('quick-hubs');
  let moving = null;
  let visible = [];
  let offset = 0;
  let total = 0;
  let wheel = 0;
  let wheelTime = 0;
  let grouping = null;

  function scrollRail(steps) {
    if (moving || total <= visible.length) return;
    offset = ((offset + steps) % total + total) % total;
    hideRailTip();
    refresh();
  }
  $('rail').addEventListener('wheel', event => {
    if (event.ctrlKey || event.metaKey || moving || total <= visible.length) return;
    event.preventDefault();
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (event.timeStamp - wheelTime > 180 || wheel * delta < 0) wheel = 0;
    wheelTime = event.timeStamp;
    wheel += event.deltaMode ? Math.sign(delta) * 48 : Math.max(-48, Math.min(48, delta));
    if (Math.abs(wheel) >= 48) {
      scrollRail(Math.sign(wheel));
      wheel = 0;
    }
  }, { passive: false });

  function renderQuickRail(hub, unread) {
    const all = $('all-hubs');
    const label = 'Все ' + state.hubs.size + (state.hubInvites.length ? ' · +' + state.hubInvites.length : '');
    if (all.textContent !== label) all.textContent = label;
    if (moving) return;
    // Оставляем место под стрелки, системные кнопки, личный звонок и счётчик.
    const left = $('nav-forward').getBoundingClientRect().right;
    const right = tools.getBoundingClientRect().left;
    const width = 2 * Math.min(innerWidth / 2 - left, right - innerWidth / 2) - 24;
    const free = width - all.offsetWidth - 135 - (state.call ? 46 : 0);
    const count = Math.max(1, Math.min(10, Math.floor(free / 48)));
    const { items, fixed } = quickRail(currentLayout(), ids('pins'));
    total = items.length;
    offset = total > count ? offset % total : 0;
    visible = railWindow(items, offset, count);
    quick.classList.toggle('scrollable', total > count);
    const thumbnail = id => {
      const h = hubById(id);
      return [id, h.name, h.iconColor, h.iconUrl, unread.has(id), hubInVoice(id)];
    };
    const key = JSON.stringify([state.me.id, fixed, offset, total, visible.map(entry => typeof entry === 'number'
      ? thumbnail(entry)
      : [entry.folder, entry.name, entry.color, entry.hubs, entry.hubs.slice(0, 4).map(thumbnail), entry.hubs.some(id => unread.has(id))])]);
    if (key !== quickKey) {
      quickKey = key;
      const children = visible.map((entry, i) => {
        let item;
        if (typeof entry === 'number') {
          const actions = state.hubs.size > 1 ? [{
            label: 'Собрать в папку…', onclick: () => showDirectory('Все', entry),
          }] : [];
          item = hubItem(hubById(entry), actions, unread);
          item.querySelector('button').ariaLabel = hubById(entry).name;
        } else {
          item = folderItem(entry, () => showDirectory(entry.folder), unread);
        }
        item.classList.toggle('fixed-slot', (offset + i) % total < fixed);
        return item;
      });
      const previous = new Map([...quick.children].map(node => [keyOf(node), node.offsetLeft]));
      quick.replaceChildren(...children);
      if (previous.size && !root.classList.contains('calm') && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const offsets = children.map(node => previous.get(keyOf(node)) - node.offsetLeft);
        children.forEach((node, i) => {
          const dx = offsets[i];
          if (dx) node.animate([{ transform: 'translateX(' + dx + 'px)' }, { transform: 'none' }], {
            duration: 155, easing: 'cubic-bezier(.2,.8,.2,1)',
          });
        });
      }
    }
    let active = false;
    visible.forEach((entry, i) => {
      const selected = typeof entry === 'number' ? entry === hub?.id : entry.hubs.includes(hub?.id);
      quick.children[i].classList.toggle('active', selected);
      active ||= selected;
    });
    all.classList.toggle('active', Boolean(hub && !active));
  }

  function finishMove() {
    if (!moving) return;
    moving.item.classList.remove('dragging');
    quick.querySelector('.insert-left, .insert-right')?.classList.remove('insert-left', 'insert-right');
    moving = null;
    refresh();
  }

  quick.addEventListener('dragstart', event => {
    const item = event.target.closest('[data-hub], [data-folder]');
    if (!item || !state.me || !state.hubsLoaded) return event.preventDefault();
    const id = keyOf(item);
    const group = [...quick.children].filter(node => node.classList.contains('fixed-slot') === item.classList.contains('fixed-slot'));
    if (group.length < 2) return event.preventDefault();
    moving = { item, id, group, scope: pref('pins') };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-sozvon-channel', String(id));
    item.classList.add('dragging');
    hideRailTip();
  });

  // Ближайшая позиция в своём ряду, включая зазоры между иконками.
  function dropSlot(x) {
    let best = Infinity;
    let slot;
    for (const item of moving.group) {
      const rect = item.getBoundingClientRect();
      const distance = Math.abs(x - rect.left - rect.width / 2);
      if (distance < best) {
        best = distance;
        slot = item;
      }
    }
    return slot;
  }

  quick.addEventListener('dragover', event => {
    if (!moving) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const target = dropSlot(event.clientX);
    if (target === moving.target) return;
    moving.target?.classList.remove('insert-left', 'insert-right');
    moving.target = target;
    if (target !== moving.item) {
      const after = moving.group.indexOf(target) > moving.group.indexOf(moving.item);
      target.classList.add(after ? 'insert-right' : 'insert-left');
    }
  });
  quick.addEventListener('dragleave', event => {
    if (!moving || quick.contains(event.relatedTarget)) return;
    moving.target?.classList.remove('insert-left', 'insert-right');
    moving.target = null;
  });
  quick.addEventListener('drop', event => {
    if (!moving) return;
    event.preventDefault();
    if (state.me && moving.scope === pref('pins')) {
      const layout = currentLayout();
      const next = reorderRail(layout, ids('pins'), visible, moving.id, keyOf(dropSlot(event.clientX)));
      if (next !== layout) saveLayout(next);
    }
    finishMove();
  });
  quick.addEventListener('dragend', finishMove);
  window.addEventListener('blur', finishMove);
  let lastView;
  let filter = 'Все';
  let quickKey = '';
  let scheduled = false;
  function refresh() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      if (!state.me) return;
      const hub = currentHub();
      if (lastView !== state.view) {
        lastView = state.view;
        if (hub) store.set(pref('recent'), [hub.id, ...ids('recent').filter(id => id !== hub.id)].slice(0, 30));
      }
      sidebar.classList.toggle('with-cover', Boolean(hub));
      cover(root, sidebar, hub?.coverUrl || hub?.iconUrl, hub?.iconColor);
      if (hub) details.textContent = 'Участников · ' + hub.members.length;
      fillAvatar(face, state.me, state.me.status || 'online');
      renderQuickRail(hub, unreadHubs());
      if (directory.open && filter === 'Порядок и папки') renderDirectory();
    });
  }
  function showDirectory(section, source = null) {
    if (!state.me || settingsOpen() || directory.open) return;
    grouping = source;
    filter = section ?? (state.hubInvites.length ? 'Порядок и папки' : 'Все');
    $('directory').querySelector('header b').textContent = source ? 'Собрать в папку' : 'Каналы';
    $('find-hub').placeholder = source ? 'Выберите второй канал или канал в папке' : 'Поиск по каналам';
    $('find-hub').value = '';
    directory.show();
    closePopovers();
    $('rail-list').classList.add('hidden');
    renderDirectory();
    $('find-hub').focus();
  }
  function renderDirectory() {
    const term = $('find-hub').value.trim().toLowerCase();
    const pins = ids('pins');
    const layout = currentLayout();
    const folders = layout.items.filter(item => typeof item !== 'number');
    const filters = ['Все', 'Закреплённые', 'Недавние', 'Непрочитанные', 'Порядок и папки'];
    const nav = $('hub-filters');
    if (!filters.includes(filter) && !folders.some(f => f.folder === filter)) filter = 'Все';
    nav.replaceChildren();
    for (const [index, title] of [...filters, ...folders.map(f => f.name || 'Папка')].entries()) {
      if (grouping && title === 'Порядок и папки') continue;
      const id = index < filters.length ? title : folders[index - filters.length].folder;
      const tab = button(title, () => { filter = id; renderDirectory(); });
      tab.classList.toggle('selected', filter === id);
      nav.append(tab);
    }
    nav.querySelector('.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const grid = $('catalog');
    const organize = !term && filter === filters[4];
    const entering = organize && $('rail-list').classList.contains('hidden');
    $('rail-list').classList.toggle('hidden', !organize);
    if (entering) renderRail();
    grid.classList.toggle('hidden', organize);
    grid.replaceChildren();
    if (organize) return;
    let list = hubOrder(layout);
    if (filter === filters[1]) list = pins;
    if (filter === filters[2]) list = ids('recent');
    if (filter === filters[3]) list = [...new Set([...state.roomUnread].flatMap(([id, n]) => n ? [state.rooms.get(id)?.hubId] : []))];
    if (!filters.includes(filter)) list = folders.find(f => f.folder === filter)?.hubs || [];
    if (grouping) list = list.filter(id => id !== grouping);
    const matches = list.map(hubById).filter(h => h && h.name.toLowerCase().includes(term));
    if (!matches.length) grid.textContent = term ? 'Ничего не найдено' : 'Здесь пока нет каналов';
    let index = 0;
    const next = () => {
      for (const hub of matches.slice(index, index + 60)) {
        const row = document.createElement('div');
        const open = button('', () => {
          if (!grouping) return openHub(hub.id);
          const layout = currentLayout();
          const source = grouping;
          directory.close();
          if (!layout.items.includes(source) || !state.hubs.has(hub.id)) return;
          const folder = folderWith(layout.items, hub.id);
          if (!folder) {
            openFolderEdit({ folder: newFolderId(), name: '' }, [source, hub.id]);
            return;
          }
          saveLayout(groupHubs(layout, source, hub.id, folder.folder));
          toast('Канал добавлен в папку');
        }, hub.name);
        const icon = document.createElement('span');
        fillHubIcon(icon, hub);
        const name = document.createElement('b');
        name.textContent = hub.name;
        open.append(icon, name);
        const pinned = pins.includes(hub.id);
        const pin = button(pinned ? '★' : '☆', () => {
          if (!pinned) offset = 0;
          saveLayout(currentLayout(), pinned ? pins.filter(id => id !== hub.id) : [hub.id, ...pins]);
          renderDirectory();
          refresh();
        }, pinned ? 'Открепить' : 'Закрепить');
        row.append(open);
        if (!grouping) row.append(pin);
        grid.append(row);
      }
      index += 60;
    };
    next();
    grid.scrollTop = 0;
    grid.onscroll = () => {
      if (index < matches.length && grid.scrollHeight - grid.scrollTop < grid.clientHeight + 240) next();
    };
  }
  $('all-hubs').onclick = () => showDirectory();
  $('find-hub').oninput = renderDirectory;
  $('directory-close').onclick = () => directory.close();
  window.addEventListener('resize', refresh, { passive: true });
  document.addEventListener('pointerdown', e => {
    if (directory.open && !directory.inert && !e.target.closest('#directory,#all-hubs,#popup-menu')) directory.close();
  }, true);
  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || document.querySelector('.modal:not(.hidden)')) return;
    if (e.key === 'Escape' && directory.open && !anyPopoverOpen()) {
      e.preventDefault();
      directory.close();
      $('all-hubs').focus();
    }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyK' && !$('main').classList.contains('hidden')) {
      e.preventDefault();
      showDirectory();
    }
  });
  new MutationObserver(() => {
    if ($('main').classList.contains('hidden')) {
      directory.close();
      finishMove();
      offset = total = wheel = 0;
      visible = [];
      grouping = null;
      quickKey = '';
      lastView = null;
      $('quick-hubs').replaceChildren();
      $('catalog').onscroll = null;
      $('catalog').replaceChildren();
      $('hub-filters').replaceChildren();
      $('find-hub').value = '';
      root.style.removeProperty('--cover-color');
      delete root.dataset.coverKey;
    } else refresh();
  }).observe($('main'), { attributes: true, attributeFilter: ['class'] });
  function syncRail() {
    offset = 0;
    if (directory.open) renderDirectory();
  }
  window.studio = { resetCover, refresh, syncAppearance, previewProfile, profileCard, syncRail };
})();
