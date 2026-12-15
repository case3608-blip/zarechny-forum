'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nl = s => esc(s).replace(/\n/g, '<br>');
const d = t => t ? new Date(t).toLocaleDateString('ru-RU') : '—', dt = t => new Date(t).toLocaleString('ru-RU');
let ME = null, ROLES = {}, mode = 'login', pend = '', ptab = '', uq = '', DC = {}, AC = {}, RC = {}, UC = {};
const has = p => !!ME && (ME.perms.includes('*') || ME.perms.includes(p));
const ptabs = () => [['apps', 'Заявки', has('apps.view')], ['users', 'Пользователи', has('staff.manage') || has('ban.manage')], ['audit', 'Журнал действий', has('audit.view')]].filter(t => t[2]);

async function api(m, u, b) {
  let j;
  try { const r = await fetch('/api' + u, { method: m, headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: m === 'GET' ? undefined : JSON.stringify(b || {}) }); j = await r.json(); }
  catch (e) { j = { ok: false, error: 'Нет связи с сервером' }; }
  if (!j.ok) throw new Error(j.error || 'Ошибка');
  return j;
}
let tt; function toast(m, bad) { const t = $('#toast'); t.textContent = m; t.className = 'on' + (bad ? ' bad' : ''); clearTimeout(tt); tt = setTimeout(() => t.className = '', 2600); }
const rk = r => { const x = ROLES[r] || ROLES.user || { n: '', c: '#999', i: '' }; return `<span class="rk" style="--c:${x.c}">${x.i} ${esc(x.n)}</span>`; };
const ST = { pending: ['На рассмотрении', 'wait'], approved: ['Одобрена', 'open'], rejected: ['Отклонена', 'closed'] };
const stag = s => `<span class="tag ${ST[s][1]}">${ST[s][0]}</span>`;
const head = (t, s, a) => `<div class="ph"><div><h2>${t}</h2>${s ? `<p>${s}</p>` : ''}</div><div class="acts">${a || ''}</div></div>`;
const btn = (a, id, t, c = '') => `<button class="btn s ${c}" data-a="${a}" data-id="${esc(id)}">${t}</button>`;
const empty = t => `<div class="empty">${t}</div>`;

/* ===== Модальные окна ===== */
const inp = (f, x) => f.t == 'area' ? `<textarea name="${f.k}" rows="${f.r || 4}" ${f.req ? 'required' : ''}>${esc(x)}</textarea>`
  : f.t == 'sel' ? `<select name="${f.k}">${f.o.map(o => `<option value="${esc(o[0])}" ${o[0] == x ? 'selected' : ''}>${esc(o[1])}</option>`).join('')}</select>`
  : f.t == 'chk' ? f.o.map(o => `<span class="ck"><input type="checkbox" name="${f.k}" value="${o[0]}" ${(x || []).includes(o[0]) ? 'checked' : ''}> ${esc(o[1])}</span>`).join('')
  : `<input name="${f.k}" type="${f.t || 'text'}" value="${esc(x)}" ${f.req ? 'required' : ''} ${f.min != null ? 'min="' + f.min + '"' : ''}>`;
function form(title, fields, v, cb, ok = 'Сохранить') {
  v = v || {}; const m = $('#modal');
  m.innerHTML = `<div class="mb"><h3>${esc(title)}</h3><form id="mf">${fields.map(f => `<label>${esc(f.l)}${inp(f, v[f.k])}</label>`).join('')}<div class="err" id="me"></div><div class="row"><button type="button" class="btn" data-a="close">Отмена</button><button class="btn g">${ok}</button></div></form></div>`;
  m.classList.add('on');
  $('#mf').onsubmit = async e => {
    e.preventDefault(); const fd = new FormData(e.target), o = {};
    fields.forEach(f => o[f.k] = f.t == 'chk' ? fd.getAll(f.k) : fd.get(f.k));
    try { await cb(o); m.classList.remove('on'); } catch (x) { $('#me').textContent = x.message; }
  };
}
let pendCb = null;
function ask(t, cb) { pendCb = cb; $('#modal').innerHTML = `<div class="mb"><h3>${esc(t)}</h3><div class="row"><button class="btn" data-a="close">Отмена</button><button class="btn g" data-a="yes">Подтвердить</button></div></div>`; $('#modal').classList.add('on'); }
function info(title, html) { $('#modal').innerHTML = `<div class="mb"><h3>${esc(title)}</h3>${html}<div class="row"><button class="btn g" data-a="close">Закрыть</button></div></div>`; $('#modal').classList.add('on'); }
const done = (msg) => { toast(msg); return render(); };

/* ===== Общие блоки ===== */
const needLogin = () => `<div class="af card"><h3>Нужен вход</h3><p>Войдите или зарегистрируйтесь, чтобы открыть этот раздел.</p><button class="btn g" data-a="mode" data-id="login">Войти</button></div>`;
const postList = (a, del) => a.length ? a.map(p => `<div class="item"><div><h4>${esc(p.title)}</h4><p>${nl(p.body)}</p><span class="meta">${dt(p.created_at)} · ${esc(p.username || 'Администрация')} ${p.role ? rk(p.role) : ''}</span></div>${del && ME && (ME.role === 'owner' || (p.author_id === ME.id && has(p.kind == 'news' ? 'post.news' : 'post.announce'))) ? `<div class="acts">${btn('post-del', p.id, 'Удалить', 'd')}</div>` : ''}</div>`).join('') : empty('Публикаций пока нет');
async function postsPage(kind, title, sub) {
  const j = await api('GET', '/posts?kind=' + kind);
  return head(title, sub, has(kind == 'news' ? 'post.news' : 'post.announce') ? `<button class="btn g" data-a="post-add" data-id="${kind}">+ Опубликовать</button>` : '') + postList(j.posts, true);
}
async function docPage(sec, title, sub, numbered) {
  const j = await api('GET', '/docs/' + sec); j.docs.forEach(x => DC[x.id] = x);
  const cats = []; j.docs.forEach(x => { let c = cats.find(c => c.no == x.cat_no); if (!c) cats.push(c = { no: x.cat_no, name: x.cat_name, items: [] }); c.items.push(x); });
  const own = ME && ME.role === 'owner', lab = c => numbered ? `${c.no}.0 — ${esc(c.name)}` : esc(c.name);
  return head(title, sub, own ? `<button class="btn g" data-a="doc-add" data-id="${sec}|">+ Добавить пункт</button>` : '') + (j.docs.length ? `<input id="q" placeholder="Поиск по тексту…" aria-label="Поиск"><div class="chips">${cats.map(c => `<button class="chip" data-a="scroll" data-id="${sec}${c.no}">${lab(c)}</button>`).join('')}</div>` +
    cats.map(c => `<section class="sec" id="${sec}${c.no}"><div class="sh"><h3>${lab(c)}</h3>${own ? btn('doc-add', sec + '|' + c.no, '+ Пункт') : ''}</div>${c.items.map(x => `<div class="item" data-s="${esc((x.num + ' ' + x.title + ' ' + x.explain + ' ' + x.punishment).toLowerCase())}"><div><h4>${esc(x.num)} — ${esc(x.title)}.</h4><p><b>Объяснение:</b> ${nl(x.explain)}</p><p><b>Наказание:</b> ${nl(x.punishment)}</p></div>${own ? `<div class="acts">${btn('doc-edit', x.id, 'Изменить')}${btn('doc-del', x.id, 'Удалить', 'd')}</div>` : ''}</div>`).join('')}</section>`).join('') : empty('Пунктов пока нет'));
}

/* ===== Страницы ===== */
const V = {
  async home() {
    const [r, n, a] = await Promise.all([api('GET', '/recruits'), api('GET', '/posts?kind=news'), api('GET', '/posts?kind=announce')]);
    return `<section class="hero"><div><h1>Заречный RP</h1><p>Официальный форум проекта: правила, регламенты администрации, набор в игровую модерацию, новости и объявления.</p><div class="acts"><a class="btn g" href="#recruit">Набор на модерацию</a><a class="btn" href="#rules">Правила проекта</a></div></div>
<div class="board"><h3>Наборы</h3>${r.recruits.length ? r.recruits.slice(0, 4).map(x => `<div class="bl"><span>${esc(x.title)}</span><span class="tag ${x.open ? 'open' : 'closed'}">${x.open ? 'Открыт' : 'Закрыт'}</span></div>`).join('') : '<div class="meta">Наборов пока нет</div>'}</div></section>
<h2>Последние новости</h2>${postList(n.posts.slice(0, 3))}<h2>Объявления администрации</h2>${postList(a.posts.slice(0, 3))}`;
  },
  rules: () => docPage('rules', 'Правила проекта', 'Категории 1.0–7.0. Незнание правил не освобождает от ответственности.', true),
  forum: () => docPage('forum', 'Регламент модерации форума', 'Обязанности и ответственность сотрудников форума.'),
  game: () => docPage('game', 'Регламент модерации проекта', 'Правила для администрации в игре Roblox (административная система Adonis).'),
  news: () => postsPage('news', 'Новости проекта', 'Что происходит в проекте.'),
  announce: () => postsPage('announce', 'Объявления администрации', 'Важные сообщения от администрации.'),
  async recruit() {
    const j = await api('GET', '/recruits'); j.recruits.forEach(r => RC[r.id] = r); const mg = has('recruit.manage');
    const list = t => String(t).split('\n').filter(x => x.trim()).map(x => `<li>${esc(x)}</li>`).join('');
    return head('Набор на игровую модерацию', 'Выберите открытый набор, проверьте требования и подайте заявку.', mg ? '<button class="btn g" data-a="rec-add">+ Создать набор</button>' : '') +
      (j.recruits.length ? j.recruits.map(r => `<div class="card" style="margin-bottom:14px"><div class="ph" style="margin-bottom:6px"><h3 style="font-size:18px">${esc(r.title)}</h3><span class="tag ${r.open ? 'open' : 'closed'}">${r.open ? 'Открыт' : 'Закрыт'}</span></div>
<div class="meta">Открыт: ${d(r.opens_at)} · Закрытие: ${r.closes_at ? d(r.closes_at) : 'не указано'} · Заявок подано: ${r.apps}</div>
<p>${nl(r.description)}</p><b style="color:#fff">Обязанности игрового модератора</b><ul class="req">${list(r.duties)}</ul><b style="color:#fff">Требования к кандидатам</b><ul class="req">${list(r.requirements)}</ul>
<div class="acts">${r.mine ? `<span>Ваша заявка: ${stag(r.mine)}</span>` : ''}${r.open && !ME ? '<button class="btn g" data-a="mode" data-id="login">Войдите, чтобы подать заявку</button>' : ''}${r.open && ME && !['pending', 'approved'].includes(r.mine) ? btn('apply', r.id, 'Подать заявку', 'g') : ''}
${mg ? btn('rec-edit', r.id, 'Редактировать') + btn('rec-status', r.id + '|' + (r.open ? 'closed' : 'open'), r.open ? 'Закрыть набор' : 'Открыть набор') : ''}</div></div>`).join('') : empty('Наборов пока нет'));
  },
  async staff() {
    const j = await api('GET', '/staff');
    return head('Администрация', 'Действующие сотрудники проекта.') + (j.staff.length ? `<div class="grid">${j.staff.map(u => `<div class="card" style="border-top:3px solid ${(ROLES[u.role] || {}).c}"><h3 style="font-size:16px">${esc(u.username)}</h3><div style="margin:8px 0">${rk(u.role)}</div><span class="meta">Roblox: ${u.roblox ? esc(u.roblox) : 'не указан'}</span></div>`).join('')}</div>` : empty('Сотрудников пока нет'));
  },
  async changes() {
    const j = await api('GET', '/doc-history'), act = { create: 'добавлен', update: 'изменён', delete: 'удалён' }, sn = { rules: 'Правила', forum: 'Регламент форума', game: 'Регламент проекта' };
    return head('История изменений правил', 'Кто и когда менял правила и регламенты.') + (j.items.length ? j.items.map(h => { const x = h.snapshot.after || h.snapshot.before; return `<div class="item"><div><h4>${sn[x.section]}: пункт ${esc(x.num)} — ${esc(x.title)} ${act[h.action]}</h4><span class="meta">${dt(h.at)} · ${esc(h.username || 'владелец')}</span></div></div>`; }).join('') : empty('Изменений пока не было'));
  },
  auth() {
    if (ME) { location.hash = 'profile'; return ''; }
    const f = (k, l, t = 'text', x = '') => `<label>${l}<input name="${k}" type="${t}" ${x} required></label>`;
    const M = {
      login: ['Вход', `<form data-f="login">${f('login', 'Имя или почта', 'text', 'autocomplete="username"')}${f('password', 'Пароль', 'password', 'autocomplete="current-password"')}<button class="btn g">Войти</button></form><p class="meta"><button class="lnk" data-a="mode" data-id="forgot">Забыли пароль?</button> · <button class="lnk" data-a="mode" data-id="register">Регистрация</button></p>`],
      register: ['Регистрация', `<form data-f="register">${f('username', 'Имя пользователя', 'text', 'maxlength="20" autocomplete="username"')}${f('email', 'Электронная почта', 'email', 'autocomplete="email"')}${f('password', 'Пароль (от 8 символов)', 'password', 'minlength="8" autocomplete="new-password"')}${f('password2', 'Повторите пароль', 'password', 'autocomplete="new-password"')}<button class="btn g">Получить код на почту</button></form><p class="meta">Уже есть аккаунт? <button class="lnk" data-a="mode" data-id="login">Войти</button></p>`],
      verify: ['Подтверждение почты', `<p>Мы отправили 6-значный код на <b style="color:#fff">${esc(pend)}</b>. Он действует 10 минут.</p><form data-f="verify">${f('code', 'Код из письма', 'text', 'inputmode="numeric" maxlength="6" pattern="[0-9]{6}" autocomplete="one-time-code"')}<button class="btn g">Подтвердить</button></form><p class="meta"><button class="lnk" data-a="resend">Отправить код ещё раз</button> · <button class="lnk" data-a="mode" data-id="register">Изменить данные</button></p>`],
      forgot: ['Восстановление пароля', `<form data-f="forgot">${f('email', 'Электронная почта', 'email')}<button class="btn g">Отправить код</button></form><p class="meta"><button class="lnk" data-a="mode" data-id="login">Назад ко входу</button></p>`],
      reset: ['Новый пароль', `<p>Если аккаунт с адресом <b style="color:#fff">${esc(pend)}</b> существует, мы отправили на него код.</p><form data-f="reset">${f('code', 'Код из письма', 'text', 'inputmode="numeric" maxlength="6"')}${f('password', 'Новый пароль (от 8 символов)', 'password', 'minlength="8" autocomplete="new-password"')}${f('password2', 'Повторите пароль', 'password', 'autocomplete="new-password"')}<button class="btn g">Сменить пароль</button></form>`]
    }[mode];
    return `<div class="af card"><h3 style="margin-bottom:14px">${M[0]}</h3>${M[1]}</div>`;
  },
  async profile() {
    if (!ME) return needLogin();
    const [a, n] = await Promise.all([api('GET', '/applications/mine'), api('GET', '/notifications')]);
    return head('Профиль') + (ME.ban ? `<div class="warn">Ваш аккаунт заблокирован: ${esc(ME.ban.reason)} (${ME.ban.until ? 'до ' + d(ME.ban.until) : 'бессрочно'}). Подача заявок и публикации недоступны.</div>` : '') +
      `<div class="card" style="margin-bottom:16px"><h3>${esc(ME.username)} ${rk(ME.role)}</h3><p class="meta">${esc(ME.email)} · с нами с ${d(ME.created_at)}</p><form data-f="roblox" class="inl"><label>Игровой ник Roblox<input name="roblox" value="${esc(ME.roblox)}" maxlength="20" placeholder="Не указан"></label><div class="acts"><button class="btn g">Сохранить ник</button><button type="button" class="btn" data-a="logout">Выйти</button></div></form></div>
<div class="ph"><h2>Мои заявки</h2></div>${a.apps.length ? a.apps.map(x => `<div class="item"><div><h4>${esc(x.title)}</h4><span class="meta">Подана ${d(x.created_at)}${x.reviewed_at ? ' · рассмотрена ' + d(x.reviewed_at) : ''}</span>${x.note ? `<p>Комментарий: ${esc(x.note)}</p>` : ''}</div>${stag(x.status)}</div>`).join('') : empty('Вы ещё не подавали заявок')}
<div class="ph"><h2>Уведомления</h2>${n.items.some(x => !x.read) ? '<button class="btn s" data-a="notif-read">Отметить прочитанными</button>' : ''}</div>${n.items.length ? n.items.map(x => `<div class="item" style="${x.read ? 'opacity:.6' : ''}"><div>${esc(x.text)}<br><span class="meta">${dt(x.created_at)}</span></div></div>`).join('') : empty('Уведомлений пока нет')}`;
  },
  async panel() {
    if (!ME) return needLogin(); const tabs = ptabs();
    if (!tabs.length) return head('Панель управления') + empty('Для вашей роли нет разделов управления. Публикации доступны на страницах «Новости» и «Объявления».');
    if (!tabs.find(t => t[0] == ptab)) ptab = tabs[0][0];
    return head('Панель управления', 'Ваша роль: ' + rk(ME.role)) + `<div class="tabs">${tabs.map(t => `<button class="chip ${ptab == t[0] ? 'on' : ''}" data-a="ptab" data-id="${t[0]}">${t[1]}</button>`).join('')}</div>` + await P[ptab]();
  }
};
const P = {
  async apps() {
    const j = await api('GET', '/applications'); j.apps.forEach(a => AC[a.id] = a);
    return j.apps.length ? `<div class="tw"><table><tr><th>Кандидат</th><th>Набор</th><th>Подана</th><th>Статус</th><th></th></tr>${j.apps.map(a => `<tr><td>${esc(a.username)}<br><span class="meta">${esc(a.name)}, ${a.age} л.</span></td><td>${esc(a.recruit)}</td><td>${d(a.created_at)}</td><td>${stag(a.status)}${a.reviewer ? `<br><span class="meta">${esc(a.reviewer)}</span>` : ''}</td><td class="acts">${btn('app-view', a.id, 'Открыть')}${a.status == 'pending' && has('apps.review') ? btn('app-review', a.id, 'Рассмотреть', 'g') : ''}</td></tr>`).join('')}</table></div>` : empty('Заявок пока нет');
  },
  async users() {
    const j = await api('GET', '/users?q=' + encodeURIComponent(uq)); j.users.forEach(u => UC[u.id] = u);
    const opts = ME.role === 'owner' ? Object.keys(ROLES).filter(r => r != 'owner') : ['user', 'jr', 'sr'], low = ['user', 'jr', 'sr'];
    return `<form data-f="usearch" class="acts" style="margin-bottom:12px"><input name="q" value="${esc(uq)}" placeholder="Поиск по имени" style="max-width:260px"><button class="btn">Найти</button></form><div class="tw"><table><tr><th>Пользователь</th><th>Роль</th><th>Статус</th><th></th></tr>${j.users.map(u => {
      const me = u.id === ME.id, ow = u.role === 'owner', canRole = has('staff.manage') && !me && !ow && (ME.role === 'owner' || low.includes(u.role)), canBan = has('ban.manage') && !me && !ow && (ROLES[u.role].l < ROLES[ME.role].l);
      return `<tr><td>${esc(u.username)}${u.email ? `<br><span class="meta">${esc(u.email)}</span>` : ''}</td><td>${canRole ? `<select data-c="usr-role" data-id="${u.id}">${opts.map(r => `<option value="${r}" ${u.role == r ? 'selected' : ''}>${esc(ROLES[r].n)}</option>`).join('')}</select>` : rk(u.role)}</td><td>${u.banned ? '<span class="tag closed">Заблокирован</span>' : '<span class="tag open">Активен</span>'}</td><td class="acts">${canBan ? (u.banned ? btn('usr-unban', u.id, 'Разблокировать') : btn('usr-ban', u.id, 'Заблокировать', 'd')) : ''}${has('ban.manage') ? btn('usr-bans', u.id, 'История банов') : ''}${ME.role === 'owner' && !ow ? btn('usr-perms', u.id, 'Разрешения') : ''}</td></tr>`;
    }).join('')}</table></div>`;
  },
  async audit() {
    const j = await api('GET', '/audit');
    return j.items.length ? `<div class="tw"><table><tr><th>Время</th><th>Кто</th><th>Действие</th><th>Над кем / чем</th><th>Причина</th></tr>${j.items.map(x => `<tr><td>${dt(x.at)}</td><td>${esc(x.actor || '—')}</td><td>${esc(x.action)}</td><td>${esc(x.target || '')}</td><td>${esc(x.reason || '')}</td></tr>`).join('')}</table></div>` : empty('Действий пока нет');
  }
};

/* ===== Формы и действия ===== */
const docF = [{ k: 'cat_no', l: 'Номер категории', t: 'number', min: 1, req: 1 }, { k: 'cat_name', l: 'Название категории', req: 1 }, { k: 'num', l: 'Номер пункта (например 1.1)', req: 1 }, { k: 'title', l: 'Название нарушения', req: 1 }, { k: 'explain', l: 'Объяснение', t: 'area', r: 4, req: 1 }, { k: 'punishment', l: 'Наказание', t: 'area', r: 2, req: 1 }];
const recF = [{ k: 'title', l: 'Название набора', req: 1 }, { k: 'description', l: 'Описание должности', t: 'area', req: 1 }, { k: 'duties', l: 'Обязанности (каждая с новой строки)', t: 'area', req: 1 }, { k: 'requirements', l: 'Требования (каждое с новой строки)', t: 'area', r: 5, req: 1 }, { k: 'closes', l: 'Дата закрытия (необязательно)', t: 'date' }];
const appF = [{ k: 'name', l: 'Имя', req: 1 }, { k: 'age', l: 'Возраст', t: 'number', min: 12, req: 1 }, { k: 'discord', l: 'Discord-пинг', req: 1 }, { k: 'hours', l: 'Сколько времени готовы уделять проекту ежедневно?', req: 1 }, { k: 'experience', l: 'Есть ли опыт администрирования?', t: 'area', r: 2, req: 1 }, { k: 'about', l: 'Расскажите о себе', t: 'area', req: 1 }, { k: 'why', l: 'Почему мы должны выбрать именно вас?', t: 'area', req: 1 }];
const A = {
  close() { $('#modal').classList.remove('on'); },
  yes() { const f = pendCb; pendCb = null; A.close(); f && f(); },
  scroll(id) { document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' }); },
  ptab(id) { ptab = id; render(); },
  mode(id) { mode = id; if (location.hash == '#auth') render(); else location.hash = 'auth'; },
  async logout() { await api('POST', '/auth/logout'); ME = null; location.hash = 'home'; await load(); render(); },
  async resend() { await api('POST', '/auth/resend', { email: pend }); toast('Код отправлен повторно'); },
  async 'notif-read'() { await api('POST', '/notifications/read'); await load(); render(); },
  'doc-add'(x) { const [sec, no] = x.split('|'); const same = Object.values(DC).filter(r => r.section == sec && r.cat_no == no); const v = same.length ? { cat_no: no, cat_name: same[0].cat_name } : {}; form('Новый пункт', docF, v, async o => { await api('POST', '/docs', { ...o, section: sec }); await done('Пункт добавлен'); }); },
  'doc-edit'(id) { const r = DC[id]; form('Редактирование пункта', docF, r, async o => { await api('PUT', '/docs/' + id, { ...o, section: r.section }); await done('Сохранено'); }); },
  'doc-del'(id) { ask('Удалить пункт ' + DC[id].num + ' — ' + DC[id].title + '?', async () => { try { await api('DELETE', '/docs/' + id); await done('Удалено'); } catch (e) { toast(e.message, 1); } }); },
  'post-add'(kind) { form(kind == 'news' ? 'Новая новость' : 'Новое объявление', [{ k: 'title', l: 'Заголовок', req: 1 }, { k: 'body', l: 'Текст', t: 'area', r: 6, req: 1 }], {}, async o => { await api('POST', '/posts', { ...o, kind }); await done('Опубликовано'); }); },
  'post-del'(id) { ask('Удалить публикацию?', async () => { try { await api('DELETE', '/posts/' + id); await done('Удалено'); } catch (e) { toast(e.message, 1); } }); },
  'rec-add'() { form('Новый набор', recF, { requirements: 'Возраст от 12 лет\nНаличие ПК (возможны исключения)\nХорошее знание правил проекта\nАдекватность и ответственность\nУмение общаться с игроками' }, async o => { await api('POST', '/recruits', o); await done('Набор создан'); }, 'Создать'); },
  'rec-edit'(id) { const r = RC[id]; form('Редактирование набора', recF, { ...r, closes: r.closes_at ? new Date(r.closes_at).toISOString().slice(0, 10) : '' }, async o => { await api('PUT', '/recruits/' + id, o); await done('Сохранено'); }); },
  async 'rec-status'(x) { const [id, st] = x.split('|'); await api('POST', '/recruits/' + id + '/status', { status: st }); await done(st == 'open' ? 'Набор открыт' : 'Набор закрыт'); },
  apply(id) { form('Заявка: ' + RC[id].title, appF, {}, async o => { await api('POST', '/recruits/' + id + '/apply', o); await done('Заявка отправлена'); }, 'Отправить заявку'); },
  'app-view'(id) { const a = AC[id]; info('Заявка №' + a.id, `<p><b style="color:#fff">${esc(a.username)}</b> · Roblox: ${esc(a.roblox || 'не указан')} · ${stag(a.status)}</p><p>Имя: ${esc(a.name)}, возраст ${a.age}<br>Discord: ${esc(a.discord)}<br>Время в день: ${esc(a.hours)}</p><p><b style="color:#fff">Опыт:</b><br>${nl(a.experience)}</p><p><b style="color:#fff">О себе:</b><br>${nl(a.about)}</p><p><b style="color:#fff">Почему вы:</b><br>${nl(a.why)}</p>${a.note ? `<p>Комментарий: ${esc(a.note)}</p>` : ''}`); },
  'app-review'(id) { form('Рассмотрение заявки', [{ k: 'status', l: 'Решение', t: 'sel', o: [['approved', 'Одобрить'], ['rejected', 'Отклонить']] }, { k: 'note', l: 'Комментарий кандидату', t: 'area', r: 3 }], {}, async o => { await api('POST', '/applications/' + id + '/review', o); await done('Решение сохранено'); }); },
  'usr-ban'(id) { form('Блокировка: ' + UC[id].username, [{ k: 'reason', l: 'Причина', t: 'area', r: 3, req: 1 }, { k: 'days', l: 'Срок в днях (пусто — бессрочно)', t: 'number', min: 1 }], {}, async o => { await api('POST', '/users/' + id + '/ban', o); await done('Пользователь заблокирован'); }, 'Заблокировать'); },
  'usr-unban'(id) { ask('Снять блокировку с ' + UC[id].username + '?', async () => { try { await api('POST', '/users/' + id + '/unban'); await done('Блокировка снята'); } catch (e) { toast(e.message, 1); } }); },
  async 'usr-bans'(id) { const j = await api('GET', '/users/' + id + '/bans'); info('История блокировок: ' + UC[id].username, j.bans.length ? j.bans.map(b => `<div class="item"><div><b>${esc(b.reason)}</b><br><span class="meta">${dt(b.created_at)} · выдал ${esc(b.by_name || '—')} · ${b.until ? 'до ' + d(b.until) : 'бессрочно'}${b.lifted_at ? ' · снята ' + d(b.lifted_at) + ' (' + esc(b.lifted_name || '') + ')' : ''}</span></div></div>`).join('') : empty('Блокировок не было')); },
  'usr-perms'(id) { const u = UC[id]; form('Разрешения: ' + u.username, [{ k: 'perms', l: 'Дополнительные разрешения к рангу', t: 'chk', o: [['apps.view', 'Просмотр заявок'], ['apps.review', 'Рассмотрение заявок'], ['recruit.manage', 'Управление наборами'], ['post.announce', 'Объявления'], ['post.news', 'Новости'], ['ban.manage', 'Блокировки'], ['audit.view', 'Просмотр журнала']] }], u, async o => { await api('PATCH', '/users/' + id + '/perms', o); await done('Разрешения сохранены'); }); }
};
const H = {
  async login(o) { await api('POST', '/auth/login', o); await load(); location.hash = 'home'; render(); },
  async register(o) { await api('POST', '/auth/register', o); pend = o.email.trim().toLowerCase(); mode = 'verify'; render(); toast('Код отправлен на почту'); },
  async verify(o) { await api('POST', '/auth/verify', { email: pend, code: o.code }); await load(); mode = 'login'; location.hash = 'profile'; render(); toast('Почта подтверждена, добро пожаловать!'); },
  async forgot(o) { await api('POST', '/auth/forgot', o); pend = o.email.trim().toLowerCase(); mode = 'reset'; render(); },
  async reset(o) { await api('POST', '/auth/reset', { ...o, email: pend }); mode = 'login'; render(); toast('Пароль изменён, войдите с новым'); },
  async roblox(o) { await api('PATCH', '/me', o); await load(); toast('Ник сохранён'); },
  async usearch(o) { uq = o.q || ''; render(); }
};
const run = p => Promise.resolve(p).catch(e => toast(e.message, 1));
document.addEventListener('click', e => { const b = e.target.closest('[data-a]'); if (b && A[b.dataset.a]) run(A[b.dataset.a](b.dataset.id)); else if (e.target.id == 'modal') A.close(); });
document.addEventListener('submit', e => { const f = e.target.dataset && e.target.dataset.f; if (!f || !H[f]) return; e.preventDefault(); run(H[f](Object.fromEntries(new FormData(e.target)))); });
document.addEventListener('change', e => { const s = e.target.closest('[data-c="usr-role"]'); if (s) run(api('PATCH', '/users/' + s.dataset.id + '/role', { role: s.value }).then(() => done('Роль изменена'), x => { toast(x.message, 1); render(); })); });
document.addEventListener('input', e => { if (e.target.id != 'q') return; const v = e.target.value.toLowerCase().trim(); document.querySelectorAll('.item[data-s]').forEach(i => i.classList.toggle('hidden', !i.dataset.s.includes(v))); document.querySelectorAll('.sec').forEach(s => s.classList.toggle('hidden', !s.querySelector('.item:not(.hidden)'))); });

/* ===== Каркас ===== */
const NAV = [['home', 'Главная'], ['rules', 'Правила'], ['forum', 'Регламент форума'], ['game', 'Регламент проекта'], ['recruit', 'Набор'], ['news', 'Новости'], ['announce', 'Объявления'], ['staff', 'Администрация'], ['changes', 'История правил']];
const page = () => { const p = location.hash.slice(1); return V[p] ? p : 'home'; };
async function load() { try { ME = (await api('GET', '/me')).user; } catch (e) { ME = null; } }
async function render() {
  const p = page(), nav = NAV.concat(ME && ME.role != 'user' ? [['panel', 'Панель']] : []);
  $('#nav').innerHTML = nav.map(n => `<a href="#${n[0]}" class="${n[0] == p ? 'on' : ''}">${n[1]}</a>`).join('');
  $('#auth').innerHTML = ME ? `<a class="btn s" href="#profile">${esc(ME.username)}${ME.unread ? `<span class="bell">${ME.unread}</span>` : ''}</a>` : `<button class="btn s" data-a="mode" data-id="login">Войти</button><button class="btn s g" data-a="mode" data-id="register">Регистрация</button>`;
  const m = $('#app');
  try { m.innerHTML = await V[p](); } catch (e) { m.innerHTML = empty(esc(e.message)); }
  m.style.animation = 'none'; m.offsetHeight; m.style.animation = '';
  document.title = 'Заречный RP — ' + ((nav.find(n => n[0] == p) || [0, 'форум'])[1]);
}
window.addEventListener('hashchange', async () => { await load(); render(); window.scrollTo(0, 0); });
(async () => { try { ROLES = (await api('GET', '/roles')).roles; } catch (e) { } await load(); render(); })();
