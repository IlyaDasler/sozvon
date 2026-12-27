// Клиентская модерация: обычная сессия приложения, отдельного входа нет.
// Все данные — только метаданные; переписка и ключи сюда не приходят.
(() => {
  'use strict';

  const state = { me: null, tab: 'users' };
  let moderationAccessRequest = 0;
  const { bits: permissions, can, isSuper, visibleTabs, resolveTab } = window.ModerationCapabilities;
  const el = (id) => document.getElementById(id);
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const fmt = (ms) => (ms ? new Date(Number(ms)).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : '—');
  function updateTabVisibility() {
    for (const [tab, visible] of Object.entries(visibleTabs(state.me))) {
      const button = document.querySelector(`#admin-tabs [data-admin-tab="${tab}"]`);
      if (button) button.classList.toggle('hidden', !visible);
    }
  }

  async function api(path, options = {}) {
    return Api.request(options.method || 'GET', `/moderation${path}`, options.body);
  }

  function fail(message) {
    el('admin-error').textContent = message || '';
  }

  async function refreshModerationAccess(retry = 2) {
    const requestId = ++moderationAccessRequest;
    // The moderation script initializes before the saved desktop session is
    // restored. Avoid sending an unauthenticated /me request (and a noisy 401)
    // during that normal startup window; enterMain retries after authentication.
    if (!Api.token) {
      state.me = null;
      el('settings-admin-tab').classList.add('hidden');
      updateTabVisibility();
      document.querySelectorAll('[data-super-only]').forEach((card) => card.classList.add('hidden'));
      return false;
    }
    try {
      const me = await api('/me');
      // Startup and session restoration can overlap. An older response must
      // not hide or downgrade access established by a newer authenticated call.
      if (requestId !== moderationAccessRequest) return Boolean(state.me);
      state.me = me;
      el('settings-admin-tab').classList.remove('hidden');
      updateTabVisibility();
      document.querySelectorAll('[data-super-only]').forEach((card) => card.classList.toggle('hidden', !isSuper(state.me)));
      return true;
    } catch (error) {
      if (requestId !== moderationAccessRequest) return Boolean(state.me);
      state.me = null;
      el('settings-admin-tab').classList.add('hidden');
      updateTabVisibility();
      document.querySelectorAll('[data-super-only]').forEach((card) => card.classList.add('hidden'));
      if (error?.data?.needsTotp) toast(error.message, 10000);
      // После обновления приложение может стартовать раньше, чем восстановится
      // сессия/сеть. Несколько коротких повторов не прячут меню навсегда.
      if (retry > 0 && error?.status !== 403) {
        setTimeout(() => {
          if (requestId === moderationAccessRequest) refreshModerationAccess(retry - 1);
        }, 2000);
      }
      return false;
    }
  }

  // Запросы списка могут завершаться после смены вкладки или фильтра.
  let listVersion = 0;
  async function loadList(path) {
    const version = ++listVersion;
    const token = Api.token;
    const current = () => version === listVersion && token === Api.token;
    fail('');
    try {
      const result = await api(path);
      return current() ? result : null;
    } catch (error) {
      if (current()) fail(error.message);
      return null;
    }
  }

  const roleTitle = (role) => role === 'super_admin' ? 'Суперадминистратор' : role === 'moderator' ? 'Модератор' : esc(role);

  function rolePermissions(role) {
    if (role.Role === 'super_admin') return 'Все права';
    const names = [
      [permissions.usersView, 'Просмотр пользователей'], [permissions.usersBan, 'Блокировки'],
      [permissions.usersDelete, 'Удаление пользователей'], [permissions.channelsView, 'Просмотр каналов'],
      [permissions.channelsEdit, 'Управление каналами'], [permissions.reports, 'Жалобы'], [permissions.auditOwn, 'Свои действия'],
    ];
    return names.filter(([bit]) => role.Permissions & bit).map(([, name]) => name).join(', ') || 'Нет прав';
  }

  function actionButtons(user) {
    if (!can(state.me, permissions.usersBan)) return 'Только просмотр';
    const self = Number(state.me?.user?.id);
    if (user.ID === self || user.Role === 'super_admin' ||
        (!isSuper(state.me) && user.Role) || (user.DeletedAt && !user.BannedAt)) return '—';
    const { ID: id, BannedAt: banned, SuspendedAt: suspended } = user;
    const buttons = [];
    if (banned) return isSuper(state.me) || user.BannedBy === self
      ? `<button type="button" class="btn small" data-mod-action="unban" data-id="${esc(id)}">Разбанить</button>` : '—';
    if (!suspended) buttons.push(`<button type="button" class="btn small" data-mod-action="suspend" data-id="${esc(id)}">Заморозить</button>`);
    else if (isSuper(state.me) || user.SuspendedBy === self) buttons.push(`<button type="button" class="btn small" data-mod-action="unsuspend" data-id="${esc(id)}">Разморозить</button>`);
    buttons.push(`<button type="button" class="btn small danger" data-mod-action="ban" data-id="${esc(id)}">Забанить</button>`);
    return buttons.join('');
  }

  function table(rows, headers, render) {
    if (!rows?.length) return '<div class="mod-empty">Ничего нет</div>';
    const renderRow = (row) => {
      let column = 0;
      return render(row).replace(/<td(?=[ >])/g, () => `<td data-label="${esc(headers[column++])}"`);
    };
    return `<table class="mod-table"><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${renderRow(row)}</tr>`).join('')}</tbody></table>`;
  }

  function pageControls(list, { page, limit, total }, load) {
    if (!page || !limit || (total <= limit && page === 1)) return;
    const pages = Math.max(1, Math.ceil(total / limit));
    const nav = document.createElement('nav');
    nav.className = 'mod-pages';
    nav.setAttribute('aria-label', 'Страницы списка');
    const go = (label, target) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn small';
      button.textContent = label;
      button.disabled = target < 1 || target > pages || target === page;
      button.onclick = async () => {
        button.disabled = true;
        try {
          await load(target);
          if (list.isConnected && !nav.isConnected) el('settings').querySelector('.set-body').scrollTop = 0;
        } catch (error) {
          if (nav.isConnected) fail(error.message);
        } finally {
          button.disabled = false;
        }
      };
      return button;
    };
    const position = document.createElement('span');
    position.textContent = `${page} из ${pages} · всего ${total}`;
    position.setAttribute('aria-live', 'polite');
    nav.append(go('В начало', 1), go('Назад', page - 1), position, go('Далее', page + 1), go('В конец', pages));
    list.prepend(nav);
  }

  async function usersTab() {
    el('admin-content').innerHTML = `
      <div class="moderation-toolbar">
        <input aria-label="Поиск пользователей" id="mod-users-q" placeholder="ID, логин или имя">
        <select id="mod-users-status"><option value="">Все статусы</option><option value="active">Активные</option><option value="suspended">Замороженные</option><option value="banned">Забаненные</option><option value="deleted">Удалённые</option></select>
        <button type="button" class="btn" id="mod-users-refresh">Обновить</button>
      </div>
      <p class="mod-note">Дата последнего входа и сессии — даже для забаненных и удалённых. Переписка и ключи недоступны.</p>
      <div id="mod-users-list"></div>`;
    const load = async (page = 1) => {
      const q = encodeURIComponent(el('mod-users-q').value.trim());
      const status = encodeURIComponent(el('mod-users-status').value);
      const data = await loadList(`/users?q=${q}&status=${status}&limit=100&page=${page}`);
      if (!data) return;
      el('mod-users-list').innerHTML = table(data.users, ['Действия', 'ID', 'Логин', 'Почта', 'Имя', 'Статус', 'Последний вход', 'Роль'], (user) => `
        <td><div class="mod-actions">${actionButtons(user)}</div></td>
        <td><code>#${esc(user.ID)}</code></td>
        <td><code>@${esc(user.Username)}</code></td>
        <td title="${esc(user.Email)}">${user.Email ? esc(user.Email) : '—'}</td>
        <td><b>${esc(user.DisplayName)}</b></td>
        <td>${user.BannedAt ? '<span class="mod-pill danger">забанен</span>' : user.SuspendedAt ? '<span class="mod-pill warn">заморожен</span>' : user.DeletedAt ? '<span class="mod-pill">удалён</span>' : '<span class="mod-pill ok">активен</span>'}</td>
        <td>${fmt(user.LastLoginAt)}</td>
        <td>${user.Role ? `<span class="mod-pill">${roleTitle(user.Role)}</span>` : '—'}</td>`);
      pageControls(el('mod-users-list'), data, load);
    };
    el('mod-users-refresh').onclick = () => load().catch((error) => fail(error.message));
    el('mod-users-status').onchange = () => load().catch((error) => fail(error.message));
    el('mod-users-q').onkeydown = (event) => { if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); load().catch((error) => fail(error.message)); } };
    await load();
  }

  async function channelsTab() {
    el('admin-content').innerHTML = `
      <div class="moderation-toolbar">
        <input aria-label="Поиск каналов" id="mod-channels-q" placeholder="Название или ID">
        <select id="mod-channels-kind"><option value="">Все типы</option><option value="hub">Хабы</option><option value="room">Комнаты</option></select>
        <button type="button" class="btn" id="mod-channels-refresh">Обновить</button>
      </div>
      <p class="mod-note">Блокировка закрывает доступ участникам и сохраняет историю. Блокировка канала действует на все его комнаты.</p>
      <div id="mod-channels-list"></div>`;
    const load = async (page = 1) => {
      const q = encodeURIComponent(el('mod-channels-q').value.trim());
      const kind = encodeURIComponent(el('mod-channels-kind').value);
      const data = await loadList(`/channels?q=${q}&kind=${kind}&limit=100&page=${page}`);
      if (!data) return;
      const canEdit = can(state.me, permissions.channelsEdit);
      el('mod-channels-list').innerHTML = table(data.channels, ['Действия', 'Канал', 'Тип', 'Статус', 'Владелец', 'Участники', 'Приватность'], (channel) => `
        <td><div class="mod-actions">${canEdit ? `
          <button type="button" class="btn small ${channel.BlockedAt ? '' : 'danger'}" data-mod-action="${channel.BlockedAt ? 'unblock-channel' : 'block-channel'}" data-kind="${esc(channel.Kind)}" data-id="${esc(channel.ID)}">${channel.BlockedAt ? 'Разблокировать' : 'Заблокировать'}</button>
          <button type="button" class="btn small danger" data-mod-action="delete-channel" data-kind="${esc(channel.Kind)}" data-id="${esc(channel.ID)}">Удалить</button>` : 'Только просмотр'}</div></td>
        <td><b>${esc(channel.Name)}</b><div class="muted small">#${esc(channel.ID)}</div></td>
        <td>${channel.Kind === 'hub' ? 'Канал' : 'Комната'}</td>
        <td>${channel.BlockedAt ? '<span class="mod-pill danger">Заблокирован</span>' : channel.HubBlockedAt ? '<span class="mod-pill warn">Канал заблокирован</span>' : '<span class="mod-pill ok">Доступен</span>'}</td>
        <td>${esc(channel.OwnerName)} <span class="muted small">#${esc(channel.OwnerID)}</span></td>
        <td>${esc(channel.Members)}</td>
        <td>${canEdit ? `<select data-mod-privacy="${esc(channel.Kind)}:${esc(channel.ID)}"><option value="public" ${channel.Privacy === 'public' ? 'selected' : ''}>Публичный</option><option value="hidden" ${channel.Privacy === 'hidden' ? 'selected' : ''}>Скрытый</option></select>` : channel.Privacy === 'public' ? 'Публичный' : channel.Privacy === 'hidden' ? 'Скрытый' : esc(channel.Privacy)}</td>`);
      pageControls(el('mod-channels-list'), data, load);
      for (const select of el('mod-channels-list').querySelectorAll('[data-mod-privacy]')) {
        select.onchange = async () => {
          const [kindValue, id] = select.dataset.modPrivacy.split(':');
          try {
            await api(`/channels/${kindValue}/${id}/privacy`, { method: 'PATCH', body: { privacy: select.value, reason: 'Смена приватности в клиенте' } });
            toast('Приватность обновлена');
          } catch (error) {
            if (!select.isConnected) return;
            await load(page);
            if (state.tab === 'channels') fail(error.message);
          }
        };
      }
    };
    el('mod-channels-refresh').onclick = () => load().catch((error) => fail(error.message));
    el('mod-channels-kind').onchange = () => load().catch((error) => fail(error.message));
    el('mod-channels-q').onkeydown = (event) => { if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); load().catch((error) => fail(error.message)); } };
    await load();
  }

  async function reportsTab(page = 1) {
    el('admin-content').innerHTML = '<p class="mod-note">Только метаданные жалобы. Переписка не прикладывается.</p><div id="mod-reports-list"></div>';
    const data = await loadList(`/reports?status=open&limit=100&page=${page}`);
    if (!data) return;
    renderReports(data.reports);
    pageControls(el('mod-reports-list'), data, reportsTab);
  }

  function renderReports(reports) {
    el('mod-reports-list').innerHTML = table(reports, ['ID', 'Цель', 'Категория', 'Причина', 'Создана', 'Действия'], (report) => `
      <td>${esc(report.ID)}</td><td>${esc(report.TargetType)} #${esc(report.TargetID)}</td><td>${esc(report.Category)}</td>
      <td>${esc(report.Reason)}</td><td>${fmt(report.CreatedAt)}</td>
      <td><div class="mod-actions"><button type="button" class="btn small" data-mod-action="report-resolve" data-id="${esc(report.ID)}" data-status="resolved">Решена</button><button type="button" class="btn small danger" data-mod-action="report-resolve" data-id="${esc(report.ID)}" data-status="rejected">Отклонить</button></div></td>`);
    [...el('mod-reports-list').querySelectorAll('tbody tr')].forEach((row, index) => {
      row.dataset.reportId = String(reports[index]?.ID ?? '');
    });
  }

  async function appealsTab() {
    el('admin-content').innerHTML = '<p class="mod-note">Обращения забаненных пользователей.</p><div id="mod-appeals-list"></div>';
    const data = await loadList('/appeals?status=open');
    if (!data) return;
    el('mod-appeals-list').innerHTML = table(data.appeals, ['ID', 'Логин', 'Контакт', 'Причина', 'Создана', 'Действия'], (appeal) => `
      <td>${esc(appeal.id)}</td><td>${esc(appeal.username)}</td><td>${esc(appeal.contact)}</td><td>${esc(appeal.reason)}</td><td>${fmt(appeal.createdAt)}</td>
      <td><div class="mod-actions"><button type="button" class="btn small" data-mod-action="appeal-resolve" data-id="${esc(appeal.id)}" data-status="accepted">Принять</button><button type="button" class="btn small danger" data-mod-action="appeal-resolve" data-id="${esc(appeal.id)}" data-status="rejected">Отклонить</button></div></td>`);
  }

  async function approvalsTab() {
    el('admin-content').innerHTML = '<p class="mod-note">Подтвердить необратимое действие может только суперадминистратор.</p><div id="mod-approvals-list"></div>';
    const data = await loadList('/approvals?status=pending');
    if (!data) return;
    el('mod-approvals-list').innerHTML = table(data.approvals, ['ID', 'Действие', 'Цель', 'Причина', 'Запросил', 'Действия'], (item) => `
      <td>${esc(item.ID)}</td><td>${esc(item.Action)}</td><td>${esc(item.TargetType)} #${esc(item.TargetID)}</td><td>${esc(item.Reason)}</td><td>#${esc(item.RequestedBy)}</td>
      <td><div class="mod-actions"><button type="button" class="btn small" data-mod-action="approve" data-id="${esc(item.ID)}">Подтвердить</button><button type="button" class="btn small danger" data-mod-action="reject" data-id="${esc(item.ID)}">Отклонить</button></div></td>`);
  }

  async function rolesTab() {
    el('admin-content').innerHTML = `
      <p class="mod-note">Только суперадминистратор может выдавать и отзывать роли.</p>
      <div id="mod-role-form" class="mod-form">
        <label>ID пользователя<input form="mod-role-action" id="mod-role-user" inputmode="numeric" type="number" min="1" required></label>
        <label>Роль<select form="mod-role-action" id="mod-role-name"><option value="moderator">Модератор</option><option value="super_admin">Суперадминистратор</option></select></label>
        <label>До<input form="mod-role-action" id="mod-role-expires" type="date"></label>
        <label>Причина<input form="mod-role-action" id="mod-role-reason" required></label>
        <button id="mod-role-submit" form="mod-role-action" class="btn primary" type="submit">Выдать</button>
      </div>
      <div id="mod-roles-list"></div>`;
    const load = async () => {
      const data = await loadList('/roles');
      if (!data) return;
      el('mod-roles-list').innerHTML = table(data.roles, ['Пользователь', 'Роль', 'Права', 'До', 'Действия'], (role) => `
        <td>#${esc(role.UserID)}</td><td>${roleTitle(role.Role)}</td><td>${rolePermissions(role)}</td><td>${role.ExpiresAt ? fmt(role.ExpiresAt) : 'бессрочно'}</td>
        <td>${Number(role.UserID) === Number(state.me.user?.id)
          ? '<span class="muted">Ваша роль</span>'
          : `<button type="button" class="btn small danger" data-mod-action="revoke-role" data-id="${esc(role.UserID)}">Отозвать роль</button>`}</td>`);
    };
    const submit = el('mod-role-submit');
    el('mod-role-action').onsubmit = async (event) => {
      event.preventDefault();
      if (!submit.isConnected || submit.disabled) return;
      submit.disabled = true;
      try {
        const expires = el('mod-role-expires').value ? new Date(`${el('mod-role-expires').value}T23:59:59`).getTime() : 0;
        await api('/roles', { method: 'POST', body: { userId: Number(el('mod-role-user').value), role: el('mod-role-name').value, expiresAt: expires, reason: el('mod-role-reason').value } });
        toast('Роль выдана');
        if (!submit.isConnected) return;
        el('mod-role-user').value = '';
        el('mod-role-expires').value = '';
        el('mod-role-reason').value = '';
        await load();
      } catch (error) {
        if (submit.isConnected) fail(error.message);
      } finally {
        submit.disabled = false;
      }
    };
    await load();
  }

  async function auditTab() {
    el('admin-content').innerHTML = '<p class="mod-note">Модератор видит свои действия, суперадминистратор — все.</p><div id="mod-audit-list"></div>';
    const data = await loadList('/audit');
    if (!data) return;
    el('mod-audit-list').innerHTML = table(data.audit, ['Время', 'Кто', 'Действие', 'Цель', 'Причина'], (entry) => `
      <td>${fmt(entry.CreatedAt)}</td><td>#${esc(entry.ActorID)}</td><td>${esc(entry.Action)}</td><td>${entry.TargetType ? `${esc(entry.TargetType)} #${esc(entry.TargetID)}` : '—'}</td><td>${esc(entry.Reason)}</td>`);
  }

  const tabs = { users: usersTab, channels: channelsTab, reports: reportsTab, appeals: appealsTab, approvals: approvalsTab, roles: rolesTab, audit: auditTab };

  async function openTab(tab) {
    const requestedTab = tabs[tab] ? tab : 'users';
    tab = resolveTab(state.me, requestedTab);
    if (!tab || !tabs[tab]) return false;
    listVersion++;
    state.tab = tab;
    fail('');
    for (const button of document.querySelectorAll('#admin-tabs [data-admin-tab]')) {
      button.classList.toggle('active', button.dataset.adminTab === state.tab);
    }
    window.syncSettingsNav?.();
    try { await tabs[state.tab](); } catch (error) { fail(error.message); }
    return tab === requestedTab;
  }

  async function openAdminTab(tab = 'users') {
    if (!state.me && !(await refreshModerationAccess())) return;
    return openTab(tab);
  }

  window.openModerationReport = async (reportId) => {
    if (!Number.isSafeInteger(Number(reportId)) || Number(reportId) <= 0) return;
    if (!(await openAdminTab('reports'))) return toast('Нет доступа к жалобам');
    const reportList = el('mod-reports-list');
    if (!reportList || state.tab !== 'reports' || el('admin-error').textContent) return;
    const findRow = () => reportList.querySelector(`[data-report-id="${Number(reportId)}"]`);
    let row = findRow();
    if (!row) {
      // Уведомление могло прийти раньше, чем накопилась ещё сотня жалоб.
      const data = await loadList(`/reports/${Number(reportId)}`);
      if (!data || !reportList.isConnected) return;
      if (data.report?.Status !== 'open') return toast('Жалоба уже рассмотрена или не найдена');
      renderReports([data.report]);
      const back = document.createElement('button');
      back.type = 'button';
      back.className = 'btn small';
      back.textContent = 'Все открытые жалобы';
      back.onclick = () => openTab('reports');
      reportList.prepend(back);
      row = findRow();
      if (!row) return;
    }
    const calm = document.documentElement.classList.contains('calm') || matchMedia('(prefers-reduced-motion: reduce)').matches;
    row.scrollIntoView({ behavior: calm ? 'instant' : 'smooth', block: 'center' });
    row.classList.add('mod-report-notice-target');
    setTimeout(() => row.classList.remove('mod-report-notice-target'), 1800);
  };

  async function runAction(action, dataset) {
    if (action === 'revoke-role' && !(await ask(`Пользователь #${dataset.id} потеряет доступ к администрированию.`, { title: 'Отозвать роль?', ok: 'Отозвать роль', danger: true }))) return;
    if (action === 'approve' && !(await ask(`Заявка #${dataset.id} будет выполнена. Действие нельзя отменить.`, { title: 'Подтвердить заявку?', ok: 'Подтвердить', danger: true }))) return;
    const needsReason = ['suspend', 'ban', 'block-channel', 'unblock-channel', 'delete-channel', 'reject', 'report-resolve', 'appeal-resolve'].includes(action);
    const descriptions = {
      ban: 'Бан закрывает доступ к аккаунту и удаляет данные. Для временного ограничения выберите «Заморозить».',
      'block-channel': 'Участники потеряют доступ. История и состав участников сохранятся.',
      'unblock-channel': 'Участники снова получат доступ, если родительский канал открыт.',
      'delete-channel': 'Канал и его история будут удалены безвозвратно.',
      'report-resolve': 'Этот текст получит человек, который отправил жалобу.',
    };
    const reason = needsReason ? (await askText(action === 'report-resolve' ? 'Ответ автору жалобы' : 'Причина', '', { label: action === 'report-resolve' ? 'Ответ' : 'Причина', hint: descriptions[action] || 'Укажите причину действия.', maxlength: 2000 }))?.trim() : '';
    if (needsReason && !reason) return;
    try {
      let confirmation = 'Готово';
      if (action === 'suspend') await api(`/users/${dataset.id}/suspend`, { method: 'POST', body: { reason } });
      if (action === 'unsuspend') await api(`/users/${dataset.id}/suspend`, { method: 'DELETE' });
      if (action === 'ban') {
        const result = await api(`/users/${dataset.id}/ban`, { method: 'POST', body: { reason } });
        confirmation = result.pending ? `Заявка #${result.approvalId} ждёт подтверждения суперадминистратора` : 'Пользователь забанен';
      }
      if (action === 'unban') {
        const result = await api(`/users/${dataset.id}/unban`, { method: 'POST' });
        confirmation = `Аккаунт восстановлен. Временный пароль: ${result.temporaryPassword}`;
      }
      if (action === 'block-channel' || action === 'unblock-channel') {
        const blocked = action === 'block-channel';
        await api(`/channels/${dataset.kind}/${dataset.id}/block`, { method: 'PUT', body: { blocked, reason } });
        confirmation = blocked ? 'Доступ закрыт. История сохранена' : 'Блокировка снята';
      }
      if (action === 'delete-channel') {
        const result = await api(`/channels/${dataset.kind}/${dataset.id}`, { method: 'DELETE', body: { reason } });
        confirmation = result.pending ? `Заявка #${result.approvalId} ждёт подтверждения суперадминистратора` : 'Канал удалён безвозвратно';
      }
      if (action === 'approve') await api(`/approvals/${dataset.id}/approve`, { method: 'POST' });
      if (action === 'reject') await api(`/approvals/${dataset.id}/reject`, { method: 'POST', body: { resolution: reason || 'rejected' } });
      if (action === 'report-resolve') await api(`/reports/${dataset.id}/resolve`, { method: 'POST', body: { status: dataset.status, resolution: reason || '' } });
      if (action === 'appeal-resolve') await api(`/appeals/${dataset.id}/resolve`, { method: 'POST', body: { status: dataset.status, resolution: reason || '' } });
      if (action === 'revoke-role') await api(`/roles/${dataset.id}`, { method: 'DELETE' });
      await openTab(state.tab);
      toast(confirmation, action === 'unban' ? 12000 : undefined);
    } catch (error) { fail(error.message); }
  }

  window.refreshModerationAccess = refreshModerationAccess;
  window.openAdminTab = openAdminTab;

  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('#admin-tabs [data-admin-tab]').forEach((button) => {
      button.addEventListener('click', () => openTab(button.dataset.adminTab));
    });
    el('admin-content').addEventListener('click', async (event) => {
      const button = event.target.closest('[data-mod-action]');
      if (!button || button.disabled) return;
      button.disabled = true;
      try {
        await runAction(button.dataset.modAction, button.dataset);
      } finally {
        button.disabled = false;
      }
    });
    refreshModerationAccess();
    setTimeout(refreshModerationAccess, 1500);
  });
})();
