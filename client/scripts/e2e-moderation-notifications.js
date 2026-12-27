// Moderator notification navigation and reporter feedback; uses disposable accounts only.
const { SERVER, api, register, js, waitFor, sleep, openClient, runTest } = require('./e2e-lib');
const crypto = require('node:crypto');

function totp(secret, ahead = 0) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret].map((char) => alphabet.indexOf(char).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + ahead));
  const hmac = crypto.createHmac('sha1', key).update(counter).digest();
  const offset = hmac[19] & 15;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

async function loginAdmin() {
  const username = process.env.E2E_ADMIN_USERNAME;
  const password = process.env.E2E_ADMIN_PASSWORD;
  const secret = process.env.E2E_ADMIN_TOTP_SECRET;
  if (!username || !password || !secret)
    throw new Error('Set E2E_ADMIN_USERNAME, E2E_ADMIN_PASSWORD and E2E_ADMIN_TOTP_SECRET');
  const response = await fetch(`${SERVER}/api/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Device-Key': process.env.SOZVON_E2E_DEVICE_KEY || 'e2e-device-key',
      'X-Client-Version': '3.7.0'
    },
    body: JSON.stringify({ username, password, totpCode: totp(secret, 1) })
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `admin login ${response.status}`);
  return result;
}

runTest(async () => {
  const admin = await loginAdmin();
  const access = await api('GET', '/moderation/me', null, admin.token);
  if (!access.isSuper) throw new Error('E2E admin account is not a super admin');

  const reporter = await register(`modreporter${Date.now().toString(36)}`, 'Автор жалобы');
  const target = await register(`modtarget${Date.now().toString(36)}`, 'Цель жалобы');
  const resolution = 'Проверили жалобу и приняли меры';
  const report = await api(
    'POST',
    '/reports',
    {
      targetType: 'user',
      targetId: target.user.id,
      category: 'abuse',
      reason: `e2e moderation report ${Date.now()}`
    },
    reporter.token
  );

  const adminWin = await openClient('moderation-admin', admin, undefined, { skipE2EE: true });
  await waitFor(
    adminWin,
    `bellNotifs().some((item) => item.open?.moderationReport === ${report.id})`,
    'уведомление модератору'
  );
  await js(
    adminWin,
    `window.__e2eAdminUserTabRequests = 0; window.__e2eApiRequest = Api.request.bind(Api); Api.request = async (method, path, body, retry) => { if (method === 'GET' && path.startsWith('/moderation/users')) window.__e2eAdminUserTabRequests++; return window.__e2eApiRequest(method, path, body, retry); }; true`
  );

  // Жалоба осталась открытой, но более свежие обращения сдвинули её за первую страницу.
  await js(adminWin, `(() => {
    const request = Api.request;
    Api.request = async (...args) => {
      if (args[1].startsWith('/moderation/reports?')) {
        Api.request = request;
        return { reports: [], total: 101, page: 1, limit: 100 };
      }
      return request(...args);
    };
    return true;
  })()`);

  const notificationIndex = await js(
    adminWin,
    `bellNotifs().findIndex((item) => item.open?.moderationReport === ${report.id})`
  );
  await js(adminWin, `document.getElementById('notif-btn').click(); true`);
  await waitFor(
    adminWin,
    `!document.getElementById('notif-panel').classList.contains('hidden')`,
    'центр уведомлений модератора'
  );
  await js(adminWin, `document.querySelectorAll('#notif-list .notif-item')[${notificationIndex}]?.click(); true`);
  await waitFor(
    adminWin,
    `Boolean(document.querySelector('#admin-tabs [data-admin-tab="reports"].active')) && Boolean(document.querySelector('#mod-reports-list [data-report-id="${report.id}"]'))`,
    'нужная жалоба открыта из уведомления'
  );
  await sleep(2100);
  const routeState = JSON.parse(
    await js(
      adminWin,
      `JSON.stringify({ activeReports: document.querySelector('#admin-tabs [data-admin-tab="reports"]')?.classList.contains('active'), reportRow: Boolean(document.querySelector('#mod-reports-list [data-report-id="${report.id}"]')), usersLoads: window.__e2eAdminUserTabRequests })`
    )
  );
  if (!routeState.activeReports || !routeState.reportRow || routeState.usersLoads !== 0)
    throw new Error(`Переход по жалобе перезаписан: ${JSON.stringify(routeState)}`);

  await js(
    adminWin,
    `document.querySelector('#mod-reports-list [data-report-id="${report.id}"] [data-mod-action="report-resolve"][data-status="resolved"]')?.click(); true`
  );
  await waitFor(adminWin, 'Boolean(document.querySelector(".ask-text-card .ask-text-input"))', 'форма ответа автору');
  await js(
    adminWin,
    `document.querySelector('.ask-text-card .ask-text-input').value = ${JSON.stringify(resolution)}; document.querySelector('.ask-text-card [data-ok]').click(); true`
  );
  await waitFor(
    adminWin,
    `!document.querySelector('#mod-reports-list [data-report-id="${report.id}"]')`,
    'решённая жалоба убрана из открытых'
  );

  const reporterWin = await openClient('moderation-reporter', reporter, undefined, { skipE2EE: true });
  await waitFor(
    reporterWin,
    `bellNotifs().some((item) => item.body.includes(${JSON.stringify(resolution)}))`,
    'автор получил уведомление о решении'
  );
  const decisionIndex = await js(
    reporterWin,
    `bellNotifs().findIndex((item) => item.body.includes(${JSON.stringify(resolution)}))`
  );
  await js(reporterWin, `document.getElementById('notif-btn').click(); true`);
  await waitFor(
    reporterWin,
    `!document.getElementById('notif-panel').classList.contains('hidden')`,
    'центр уведомлений автора'
  );
  await js(reporterWin, `document.querySelectorAll('#notif-list .notif-item')[${decisionIndex}]?.click(); true`);
  await waitFor(
    reporterWin,
    `document.getElementById('toast').textContent.includes(${JSON.stringify(resolution)})`,
    'решение показано автору'
  );
  console.log('✔ уведомление модератору, переход к жалобе, решение и обратное уведомление прошли');

  // Проверка навигации на синтетических списках без массового создания аккаунтов.
  await js(adminWin, `(() => {
    const request = Api.request;
    Api.request = async (...args) => {
      const url = new URL(args[1], Api.base);
      const kind = url.pathname.split('/').pop();
      if (args[0] !== 'GET' || !['users','channels','reports'].includes(kind)) return request(...args);
      const page = Number(url.searchParams.get('page'));
      const limit = Number(url.searchParams.get('limit'));
      const total = 2501;
      const rows = Array.from({length: Math.min(limit, total - (page - 1) * limit)}, (_, index) => {
        const ID = total - (page - 1) * limit - index;
        return { ID, Name:'Канал ' + ID, Username:'test' + ID, DisplayName:'Участник ' + ID,
          Kind:'hub', Reason:'Обращение ' + ID, Category:'abuse', TargetType:'user', TargetID:ID };
      });
      return { [kind]:rows, page, total, limit };
    };
    return true;
  })()`);
  adminWin.setContentSize(960, 620);
  for (const kind of ['users', 'channels', 'reports']) {
    await js(adminWin, `openAdminTab('${kind}')`);
    const list = `#mod-${kind}-list`;
    const count = `document.querySelectorAll('${list} tbody tr').length`;
    const pager = `document.querySelector('${list} .mod-pages')`;
    await waitFor(adminWin, `${count} === 100 && ${pager}?.firstChild.disabled`, 'первая страница ' + kind);
    await js(adminWin, `${pager}.lastChild.click(); true`);
    await waitFor(adminWin, `${count} === 1 && ${pager}?.lastChild.disabled && ${pager}.textContent.includes('26 из 26')`, 'последняя страница ' + kind);
    await js(adminWin, `${pager}.firstChild.click(); true`);
    await waitFor(adminWin, `${count} === 100 && ${pager}?.firstChild.disabled`, 'возврат в начало ' + kind);
  }
  console.log('✔ по 2501 записи в пользователях, каналах и жалобах, переход к последней странице и обратно');
});
