require('dotenv').config();
const path = require('path'), crypto = require('crypto');
const express = require('express'), helmet = require('helmet'), rateLimit = require('express-rate-limit'), cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs'), nodemailer = require('nodemailer'), Database = require('better-sqlite3');
const SEED = require('./seed');
const E = process.env, PROD = E.NODE_ENV === 'production';
if (!E.APP_SECRET || E.APP_SECRET.length < 32) { console.error('Задайте APP_SECRET (32+ символов) в файле .env'); process.exit(1); }
const OWNER = (E.OWNER_EMAIL || '').trim().toLowerCase();

/* ===== База данных (SQLite, все запросы параметризованы) ===== */
const db = new Database(E.DB_PATH || path.join(__dirname, 'data.db'));
db.pragma('journal_mode=WAL'); db.pragma('foreign_keys=ON');
db.exec(`
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,username TEXT UNIQUE COLLATE NOCASE NOT NULL,email TEXT UNIQUE COLLATE NOCASE NOT NULL,pass_hash TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'user',perms TEXT NOT NULL DEFAULT '',roblox TEXT NOT NULL DEFAULT '',created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS codes(kind TEXT NOT NULL,email TEXT NOT NULL COLLATE NOCASE,code_hash TEXT NOT NULL,expires INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,last_sent INTEGER NOT NULL,data TEXT,PRIMARY KEY(kind,email));
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS bans(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,reason TEXT NOT NULL,by_id INTEGER NOT NULL,created_at INTEGER NOT NULL,until INTEGER,lifted_at INTEGER,lifted_by INTEGER);
CREATE TABLE IF NOT EXISTS docs(id INTEGER PRIMARY KEY,section TEXT NOT NULL,cat_no INTEGER NOT NULL,cat_name TEXT NOT NULL,num TEXT NOT NULL,title TEXT NOT NULL,explain TEXT NOT NULL,punishment TEXT NOT NULL,updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS doc_history(id INTEGER PRIMARY KEY,doc_id INTEGER,action TEXT NOT NULL,snapshot TEXT NOT NULL,by_id INTEGER NOT NULL,at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS recruits(id INTEGER PRIMARY KEY,title TEXT NOT NULL,description TEXT NOT NULL,duties TEXT NOT NULL,requirements TEXT NOT NULL,opens_at INTEGER NOT NULL,closes_at INTEGER,status TEXT NOT NULL DEFAULT 'open',created_by INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS applications(id INTEGER PRIMARY KEY,recruit_id INTEGER NOT NULL REFERENCES recruits(id) ON DELETE CASCADE,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,name TEXT,age INTEGER,discord TEXT,hours TEXT,experience TEXT,about TEXT,why TEXT,status TEXT NOT NULL DEFAULT 'pending',note TEXT,reviewed_by INTEGER,reviewed_at INTEGER,created_at INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_app ON applications(recruit_id,user_id) WHERE status='pending';
CREATE TABLE IF NOT EXISTS posts(id INTEGER PRIMARY KEY,kind TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,author_id INTEGER NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS notifs(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,text TEXT NOT NULL,link TEXT,read INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,actor_id INTEGER,action TEXT NOT NULL,target TEXT,reason TEXT,at INTEGER NOT NULL);
`);
const now = () => Date.now();
if (!db.prepare('SELECT 1 FROM docs LIMIT 1').get()) {
  const ins = db.prepare('INSERT INTO docs(section,cat_no,cat_name,num,title,explain,punishment,updated_at) VALUES(@section,@cat_no,@cat_name,@num,@title,@explain,@punishment,@t)');
  db.transaction(() => SEED.forEach(r => ins.run({ ...r, t: now() })))();
}
if (!db.prepare('SELECT 1 FROM recruits LIMIT 1').get()) {
  const r = SEED.RECRUIT;
  db.prepare('INSERT INTO recruits(title,description,duties,requirements,opens_at,created_by) VALUES(?,?,?,?,?,0)').run(r.title, r.description, r.duties, r.requirements, now());
}
if (OWNER) db.prepare("UPDATE users SET role='owner' WHERE email=?").run(OWNER);

/* ===== Роли и права. Единственный источник правды — сервер ===== */
const ROLES = {
  user: { n: 'Пользователь', c: '#9aa0a8', i: '●', l: 0 },
  jr: { n: 'Младший модератор', c: '#7dd3c0', i: '◇', l: 1 },
  sr: { n: 'Старший модератор', c: '#7cb7f5', i: '◆', l: 2 },
  chief: { n: 'Главный модератор', c: '#b8a2f0', i: '★', l: 3 },
  curator: { n: 'Куратор', c: '#f0b85a', i: '✦', l: 4 },
  media: { n: 'Медиа-партнёр', c: '#f08fb8', i: '▶', l: 1 },
  owner: { n: 'Владелец', c: '#ffffff', i: '♛', l: 9 }
};
const DEF = {
  jr: ['post.announce'],
  sr: ['post.announce', 'apps.view'],
  chief: ['post.announce', 'apps.view', 'apps.review', 'recruit.manage', 'audit.view'],
  curator: ['post.announce', 'post.news', 'apps.view', 'apps.review', 'recruit.manage', 'audit.view', 'ban.manage', 'staff.manage'],
  media: ['post.news', 'post.announce'], owner: ['*']
};
const GRANTABLE = ['apps.view', 'apps.review', 'recruit.manage', 'post.announce', 'post.news', 'ban.manage', 'audit.view'];
const perms = u => u.role === 'owner' ? ['*'] : [...new Set([...(DEF[u.role] || []), ...(u.perms ? u.perms.split(',') : [])])];
const has = (u, p) => { const a = perms(u); return a.includes('*') || a.includes(p); };

/* ===== Утилиты ===== */
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const hmac = s => crypto.createHmac('sha256', E.APP_SECRET).update(s).digest('hex');
const bad = (s, m, c = 400) => s.status(c).json({ ok: false, error: m });
const fail = (status, msg) => ({ status, msg });
const wrap = f => (q, s) => Promise.resolve().then(() => f(q, s)).catch(e => e && e.status ? bad(s, e.msg, e.status) : (console.error(e), bad(s, 'Ошибка сервера', 500)));
const str = (v, a, b) => typeof v === 'string' && v.trim().length >= a && v.trim().length <= b ? v.trim() : null;
const mail = v => typeof v === 'string' && v.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim()) ? v.trim().toLowerCase() : null;
const audit = (actor, action, target, reason) => db.prepare('INSERT INTO audit(actor_id,action,target,reason,at) VALUES(?,?,?,?,?)').run(actor, action, target || null, reason || null, now());
const notify = (uid, text, link) => db.prepare('INSERT INTO notifs(user_id,text,link,created_at) VALUES(?,?,?,?)').run(uid, text, link || null, now());
const activeBan = uid => db.prepare('SELECT * FROM bans WHERE user_id=? AND lifted_at IS NULL AND (until IS NULL OR until>?) ORDER BY id DESC').get(uid, now());
const banMsg = b => 'Ваш аккаунт заблокирован: ' + b.reason + (b.until ? ' (до ' + new Date(b.until).toLocaleDateString('ru-RU') + ')' : ' (бессрочно)');

/* ===== Почта (настоящая отправка через SMTP) ===== */
const mailer = E.SMTP_HOST ? nodemailer.createTransport({ host: E.SMTP_HOST, port: +E.SMTP_PORT || 465, secure: +E.SMTP_PORT === 465, auth: { user: E.SMTP_USER, pass: E.SMTP_PASS } }) : null;
if (!mailer) console.warn('SMTP не настроен: регистрация и восстановление пароля будут недоступны.');
else mailer.verify().then(() => console.log('SMTP: соединение установлено')).catch(e => console.warn('SMTP: ошибка соединения:', e.message));
async function sendCode(kind, email, data) {
  if (!mailer) throw fail(503, 'Отправка почты не настроена на сервере');
  const row = db.prepare('SELECT * FROM codes WHERE kind=? AND email=?').get(kind, email);
  if (data == null && kind === 'reg' && !row) throw fail(400, 'Сначала заполните форму регистрации');
  const wait = row ? 60000 - (now() - row.last_sent) : 0;
  if (wait > 0) throw fail(429, 'Повторная отправка возможна через ' + Math.ceil(wait / 1000) + ' с');
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  try {
    await mailer.sendMail({ from: E.MAIL_FROM || E.SMTP_USER, to: email, subject: kind === 'reg' ? 'Заречный RP: подтверждение почты' : 'Заречный RP: восстановление пароля', text: `Ваш код: ${code}\n\nКод действует 10 минут. Если вы его не запрашивали, просто проигнорируйте письмо.` });
  } catch (e) { console.error('SMTP:', e.message); throw fail(502, 'Не удалось отправить письмо. Проверьте адрес или попробуйте позже'); }
  db.prepare('INSERT OR REPLACE INTO codes(kind,email,code_hash,expires,attempts,last_sent,data) VALUES(?,?,?,?,0,?,?)').run(kind, email, hmac(kind + email + code), now() + 600000, now(), data != null ? data : (row ? row.data : null));
}
function checkCode(kind, email, code) {
  const row = db.prepare('SELECT * FROM codes WHERE kind=? AND email=?').get(kind, email);
  if (!row || row.expires < now()) throw fail(400, 'Код недействителен или истёк. Запросите новый');
  if (row.attempts >= 5) { db.prepare('DELETE FROM codes WHERE kind=? AND email=?').run(kind, email); throw fail(429, 'Слишком много попыток. Запросите новый код'); }
  if (!crypto.timingSafeEqual(Buffer.from(hmac(kind + email + String(code).trim())), Buffer.from(row.code_hash))) {
    db.prepare('UPDATE codes SET attempts=attempts+1 WHERE kind=? AND email=?').run(kind, email); throw fail(400, 'Неверный код');
  }
  return row;
}

/* ===== Приложение, защита, сессии ===== */
const app = express();
if (+E.TRUST_PROXY) app.set('trust proxy', +E.TRUST_PROXY);
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'], fontSrc: ['https://fonts.gstatic.com'], imgSrc: ["'self'", 'data:'], objectSrc: ["'none'"], frameAncestors: ["'none'"] } } }));
app.use(cookieParser());
app.use(express.json({ limit: '50kb' }));
app.use('/api', rateLimit({ windowMs: 60000, limit: 240, standardHeaders: true, legacyHeaders: false, message: { ok: false, error: 'Слишком много запросов' } }));
const authLim = rateLimit({ windowMs: 15 * 60000, limit: 25, standardHeaders: true, legacyHeaders: false, message: { ok: false, error: 'Слишком много попыток. Подождите 15 минут' } });
// Защита от CSRF: изменяющие запросы принимаются только как application/json (кросс-сайт так не отправить без CORS) + SameSite cookie
app.use('/api', (q, s, n) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(q.method) && !q.is('application/json') ? bad(s, 'Ожидается JSON', 415) : n());
function startSession(res, uid) {
  const t = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions(token_hash,user_id,expires) VALUES(?,?,?)').run(sha(t), uid, now() + 7 * 864e5);
  res.cookie('sid', t, { httpOnly: true, sameSite: 'lax', secure: PROD, maxAge: 7 * 864e5, path: '/' });
}
app.use('/api', (q, s, n) => {
  q.user = null; const t = q.cookies.sid;
  if (t) {
    const r = db.prepare('SELECT u.*,s.expires AS sx FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?').get(sha(t));
    if (r && r.sx > now()) q.user = r; else if (r) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha(t));
  }
  q.ban = q.user ? activeBan(q.user.id) : null;
  if (q.method !== 'GET' && q.ban && !q.path.startsWith('/auth/')) return bad(s, banMsg(q.ban), 403);
  n();
});
const need = fn => (q, s, n) => !q.user ? bad(s, 'Требуется вход', 401) : fn(q) ? n() : bad(s, 'Недостаточно прав', 403);
const auth = need(() => true), perm = p => need(q => has(q.user, p)), owner = need(q => q.user.role === 'owner');
const pub = u => ({ id: u.id, username: u.username, role: u.role, roblox: u.roblox, created_at: u.created_at });
const idp = q => parseInt(q.params.id, 10);

/* ===== Аутентификация ===== */
const DUMMY = bcrypt.hashSync('dummy-password', 12);
const pwOk = (p, p2) => { if (typeof p !== 'string' || p.length < 8 || p.length > 72) throw fail(400, 'Пароль: от 8 до 72 символов'); if (p !== p2) throw fail(400, 'Пароли не совпадают'); };
app.get('/api/roles', (q, s) => s.json({ ok: true, roles: ROLES }));
app.get('/api/me', (q, s) => {
  if (!q.user) return s.json({ ok: true, user: null });
  const un = db.prepare('SELECT COUNT(*) c FROM notifs WHERE user_id=? AND read=0').get(q.user.id).c;
  s.json({ ok: true, user: { ...pub(q.user), email: q.user.email, perms: perms(q.user), unread: un, ban: q.ban ? { reason: q.ban.reason, until: q.ban.until } : null } });
});
app.post('/api/auth/register', authLim, wrap(async (q, s) => {
  const { username, email, password, password2 } = q.body;
  if (typeof username !== 'string' || !/^[A-Za-z0-9_А-Яа-яЁё]{3,20}$/.test(username)) return bad(s, 'Имя: 3–20 символов (буквы, цифры, _)');
  const em = mail(email); if (!em) return bad(s, 'Введите корректную почту');
  pwOk(password, password2);
  if (db.prepare('SELECT 1 FROM users WHERE email=? OR username=?').get(em, username)) return bad(s, 'Эта почта или имя уже заняты', 409);
  await sendCode('reg', em, JSON.stringify({ u: username, h: await bcrypt.hash(password, 12) }));
  s.json({ ok: true });
}));
app.post('/api/auth/resend', authLim, wrap(async (q, s) => { const em = mail(q.body.email); if (!em) return bad(s, 'Некорректная почта'); await sendCode('reg', em, null); s.json({ ok: true }); }));
app.post('/api/auth/verify', authLim, wrap((q, s) => {
  const em = mail(q.body.email); if (!em) return bad(s, 'Некорректная почта');
  const row = checkCode('reg', em, q.body.code), dd = JSON.parse(row.data);
  let id;
  try { id = db.prepare('INSERT INTO users(username,email,pass_hash,role,created_at) VALUES(?,?,?,?,?)').run(dd.u, em, dd.h, em === OWNER ? 'owner' : 'user', now()).lastInsertRowid; }
  catch (e) { if (/UNIQUE/.test(e.message)) return bad(s, 'Эта почта или имя уже заняты', 409); throw e; }
  db.prepare("DELETE FROM codes WHERE kind='reg' AND email=?").run(em);
  startSession(s, id); audit(id, 'Регистрация', dd.u);
  s.json({ ok: true });
}));
app.post('/api/auth/login', authLim, wrap(async (q, s) => {
  const l = String(q.body.login || '').trim().slice(0, 120);
  const row = db.prepare('SELECT * FROM users WHERE email=? OR username=?').get(l, l);
  const good = await bcrypt.compare(String(q.body.password || '').slice(0, 72), row ? row.pass_hash : DUMMY);
  if (!row || !good) return bad(s, 'Неверный логин или пароль', 401);
  if (OWNER && row.email === OWNER && row.role !== 'owner') db.prepare("UPDATE users SET role='owner' WHERE id=?").run(row.id);
  startSession(s, row.id); s.json({ ok: true });
}));
app.post('/api/auth/logout', (q, s) => { if (q.cookies.sid) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha(q.cookies.sid)); s.clearCookie('sid'); s.json({ ok: true }); });
app.post('/api/auth/forgot', authLim, wrap(async (q, s) => {
  const em = mail(q.body.email); if (!em) return bad(s, 'Введите корректную почту');
  if (!mailer) return bad(s, 'Отправка почты не настроена на сервере', 503);
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(em)) { try { await sendCode('reset', em, null); } catch (e) { if (e.status === 502) throw e; } }
  s.json({ ok: true }); // одинаковый ответ, чтобы нельзя было узнать, есть ли такая почта
}));
app.post('/api/auth/reset', authLim, wrap(async (q, s) => {
  const em = mail(q.body.email); if (!em) return bad(s, 'Некорректная почта');
  pwOk(q.body.password, q.body.password2);
  checkCode('reset', em, q.body.code);
  const u = db.prepare('SELECT id FROM users WHERE email=?').get(em); if (!u) return bad(s, 'Аккаунт не найден', 404);
  db.prepare('UPDATE users SET pass_hash=? WHERE id=?').run(await bcrypt.hash(q.body.password, 12), u.id);
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id); db.prepare("DELETE FROM codes WHERE kind='reset' AND email=?").run(em);
  audit(u.id, 'Сброс пароля', em); s.json({ ok: true });
}));
app.patch('/api/me', auth, (q, s) => {
  const r = String(q.body.roblox ?? '').trim(); if (r && !/^[A-Za-z0-9_]{3,20}$/.test(r)) return bad(s, 'Ник Roblox: 3–20 символов (латиница, цифры, _)');
  db.prepare('UPDATE users SET roblox=? WHERE id=?').run(r, q.user.id); s.json({ ok: true });
});

/* ===== Правила и регламенты (редактирует только владелец) ===== */
const SECT = ['rules', 'forum', 'game'];
const docIn = b => { const section = SECT.includes(b.section) ? b.section : null, cat_no = parseInt(b.cat_no, 10), title = str(b.title, 2, 160), explain = str(b.explain, 2, 2000), punishment = str(b.punishment, 2, 500), cat_name = str(b.cat_name, 2, 100), num = str(b.num, 1, 10); return section && cat_no >= 1 && cat_no <= 99 && title && explain && punishment && cat_name && num ? { section, cat_no, cat_name, num, title, explain, punishment } : null; };
const hist = (doc_id, action, snap, by) => db.prepare('INSERT INTO doc_history(doc_id,action,snapshot,by_id,at) VALUES(?,?,?,?,?)').run(doc_id, action, JSON.stringify(snap), by, now());
app.get('/api/docs/:s', (q, s) => SECT.includes(q.params.s) ? s.json({ ok: true, docs: db.prepare('SELECT * FROM docs WHERE section=? ORDER BY cat_no,id').all(q.params.s) }) : bad(s, 'Нет такого раздела', 404));
app.post('/api/docs', owner, (q, s) => {
  const d = docIn(q.body); if (!d) return bad(s, 'Заполните все поля корректно');
  const id = db.prepare('INSERT INTO docs(section,cat_no,cat_name,num,title,explain,punishment,updated_at) VALUES(@section,@cat_no,@cat_name,@num,@title,@explain,@punishment,@t)').run({ ...d, t: now() }).lastInsertRowid;
  hist(id, 'create', { after: d }, q.user.id); audit(q.user.id, 'Добавлен пункт', d.section + ' ' + d.num + ' ' + d.title); s.json({ ok: true });
});
app.put('/api/docs/:id', owner, (q, s) => {
  const old = db.prepare('SELECT * FROM docs WHERE id=?').get(idp(q)), d = docIn(q.body); if (!old) return bad(s, 'Не найдено', 404); if (!d) return bad(s, 'Заполните все поля корректно');
  db.prepare('UPDATE docs SET section=@section,cat_no=@cat_no,cat_name=@cat_name,num=@num,title=@title,explain=@explain,punishment=@punishment,updated_at=@t WHERE id=@id').run({ ...d, t: now(), id: old.id });
  hist(old.id, 'update', { before: old, after: d }, q.user.id); audit(q.user.id, 'Изменён пункт', d.section + ' ' + d.num + ' ' + d.title); s.json({ ok: true });
});
app.delete('/api/docs/:id', owner, (q, s) => {
  const old = db.prepare('SELECT * FROM docs WHERE id=?').get(idp(q)); if (!old) return bad(s, 'Не найдено', 404);
  db.prepare('DELETE FROM docs WHERE id=?').run(old.id); hist(old.id, 'delete', { before: old }, q.user.id); audit(q.user.id, 'Удалён пункт', old.section + ' ' + old.num + ' ' + old.title); s.json({ ok: true });
});
app.get('/api/doc-history', (q, s) => s.json({ ok: true, items: db.prepare('SELECT h.id,h.action,h.snapshot,h.at,u.username FROM doc_history h LEFT JOIN users u ON u.id=h.by_id ORDER BY h.id DESC LIMIT 100').all().map(h => ({ ...h, snapshot: JSON.parse(h.snapshot) })) }));

/* ===== Наборы и заявки ===== */
const isOpen = r => r.status === 'open' && (!r.closes_at || r.closes_at > now());
const recIn = b => { const title = str(b.title, 3, 120), description = str(b.description, 5, 2000), duties = str(b.duties, 5, 2000), requirements = str(b.requirements, 5, 2000); let c = null; if (b.closes) { c = Date.parse(b.closes + 'T23:59:59'); if (isNaN(c) || c < now()) return null; } return title && description && duties && requirements ? { title, description, duties, requirements, closes_at: c } : null; };
app.get('/api/recruits', (q, s) => s.json({
  ok: true, recruits: db.prepare('SELECT * FROM recruits ORDER BY id DESC').all().map(r => ({
    ...r, open: isOpen(r), apps: db.prepare('SELECT COUNT(*) c FROM applications WHERE recruit_id=?').get(r.id).c,
    mine: q.user ? (db.prepare('SELECT status FROM applications WHERE recruit_id=? AND user_id=? ORDER BY id DESC').get(r.id, q.user.id) || {}).status || null : null
  }))
}));
app.post('/api/recruits', perm('recruit.manage'), (q, s) => {
  const r = recIn(q.body); if (!r) return bad(s, 'Заполните все поля, дата закрытия должна быть в будущем');
  db.prepare('INSERT INTO recruits(title,description,duties,requirements,opens_at,closes_at,created_by) VALUES(?,?,?,?,?,?,?)').run(r.title, r.description, r.duties, r.requirements, now(), r.closes_at, q.user.id);
  audit(q.user.id, 'Создан набор', r.title); s.json({ ok: true });
});
app.put('/api/recruits/:id', perm('recruit.manage'), (q, s) => {
  const o = db.prepare('SELECT * FROM recruits WHERE id=?').get(idp(q)), r = recIn(q.body); if (!o) return bad(s, 'Не найдено', 404); if (!r) return bad(s, 'Заполните все поля, дата закрытия должна быть в будущем');
  db.prepare('UPDATE recruits SET title=?,description=?,duties=?,requirements=?,closes_at=? WHERE id=?').run(r.title, r.description, r.duties, r.requirements, r.closes_at, o.id);
  audit(q.user.id, 'Изменён набор', r.title); s.json({ ok: true });
});
app.post('/api/recruits/:id/status', perm('recruit.manage'), (q, s) => {
  const o = db.prepare('SELECT * FROM recruits WHERE id=?').get(idp(q)), st = q.body.status === 'open' ? 'open' : q.body.status === 'closed' ? 'closed' : null; if (!o || !st) return bad(s, 'Недопустимый запрос');
  db.prepare('UPDATE recruits SET status=?,closes_at=CASE WHEN ?=\'open\' AND closes_at<? THEN NULL ELSE closes_at END WHERE id=?').run(st, st, now(), o.id);
  audit(q.user.id, st === 'open' ? 'Открыт набор' : 'Закрыт набор', o.title); s.json({ ok: true });
});
app.post('/api/recruits/:id/apply', auth, (q, s) => {
  const r = db.prepare('SELECT * FROM recruits WHERE id=?').get(idp(q)); if (!r || !isOpen(r)) return bad(s, 'Набор закрыт');
  const b = q.body, name = str(b.name, 2, 60), age = parseInt(b.age, 10), discord = str(b.discord, 2, 60), hours = str(b.hours, 1, 100), experience = str(b.experience, 1, 1000), about = str(b.about, 10, 2000), why = str(b.why, 10, 2000);
  if (!(name && age >= 12 && age <= 99 && discord && hours && experience && about && why)) return bad(s, 'Заполните все поля (возраст от 12 лет, тексты не короче 10 символов)');
  if (db.prepare("SELECT 1 FROM applications WHERE recruit_id=? AND user_id=? AND status IN ('pending','approved')").get(r.id, q.user.id)) return bad(s, 'У вас уже есть активная заявка на этот набор', 409);
  try { db.prepare('INSERT INTO applications(recruit_id,user_id,name,age,discord,hours,experience,about,why,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(r.id, q.user.id, name, age, discord, hours, experience, about, why, now()); }
  catch (e) { if (/UNIQUE/.test(e.message)) return bad(s, 'У вас уже есть активная заявка на этот набор', 409); throw e; }
  notify(q.user.id, 'Заявка в набор «' + r.title + '» отправлена и ожидает рассмотрения', 'profile'); s.json({ ok: true });
});
app.get('/api/applications/mine', auth, (q, s) => s.json({ ok: true, apps: db.prepare('SELECT a.id,a.status,a.note,a.created_at,a.reviewed_at,r.title FROM applications a JOIN recruits r ON r.id=a.recruit_id WHERE a.user_id=? ORDER BY a.id DESC').all(q.user.id) }));
app.get('/api/applications', perm('apps.view'), (q, s) => s.json({ ok: true, apps: db.prepare('SELECT a.*,u.username,u.roblox,r.title AS recruit,rv.username AS reviewer FROM applications a JOIN users u ON u.id=a.user_id JOIN recruits r ON r.id=a.recruit_id LEFT JOIN users rv ON rv.id=a.reviewed_by ORDER BY (a.status=\'pending\') DESC,a.id DESC LIMIT 300').all() }));
app.post('/api/applications/:id/review', perm('apps.review'), (q, s) => {
  const a = db.prepare('SELECT * FROM applications WHERE id=?').get(idp(q)), st = ['approved', 'rejected'].includes(q.body.status) ? q.body.status : null, note = String(q.body.note || '').trim().slice(0, 500);
  if (!a || !st) return bad(s, 'Недопустимый запрос'); if (a.status !== 'pending') return bad(s, 'Заявка уже рассмотрена', 409);
  if (a.user_id === q.user.id) return bad(s, 'Нельзя рассматривать собственную заявку', 403);
  db.prepare('UPDATE applications SET status=?,note=?,reviewed_by=?,reviewed_at=? WHERE id=?').run(st, note, q.user.id, now(), a.id);
  const t = db.prepare('SELECT username FROM users WHERE id=?').get(a.user_id);
  notify(a.user_id, 'Ваша заявка ' + (st === 'approved' ? 'одобрена' : 'отклонена') + (note ? ': ' + note : ''), 'profile');
  audit(q.user.id, st === 'approved' ? 'Заявка одобрена' : 'Заявка отклонена', t && t.username, note); s.json({ ok: true });
});

/* ===== Новости и объявления ===== */
const kindPerm = k => k === 'news' ? 'post.news' : 'post.announce';
app.get('/api/posts', (q, s) => {
  const k = ['news', 'announce'].includes(q.query.kind) ? q.query.kind : null;
  s.json({ ok: true, posts: db.prepare('SELECT p.*,u.username,u.role FROM posts p LEFT JOIN users u ON u.id=p.author_id WHERE (? IS NULL OR p.kind=?) ORDER BY p.id DESC LIMIT 50').all(k, k) });
});
app.post('/api/posts', auth, (q, s) => {
  const k = ['news', 'announce'].includes(q.body.kind) ? q.body.kind : null, title = str(q.body.title, 3, 150), body = str(q.body.body, 3, 4000);
  if (!k || !title || !body) return bad(s, 'Заполните заголовок и текст'); if (!has(q.user, kindPerm(k))) return bad(s, 'Недостаточно прав', 403);
  db.prepare('INSERT INTO posts(kind,title,body,author_id,created_at) VALUES(?,?,?,?,?)').run(k, title, body, q.user.id, now());
  db.prepare('INSERT INTO notifs(user_id,text,link,created_at) SELECT id,?,?,? FROM users WHERE id!=?').run((k === 'news' ? 'Новость: ' : 'Объявление: ') + title, k === 'news' ? 'news' : 'announce', now(), q.user.id);
  audit(q.user.id, k === 'news' ? 'Опубликована новость' : 'Опубликовано объявление', title); s.json({ ok: true });
});
app.delete('/api/posts/:id', auth, (q, s) => {
  const p = db.prepare('SELECT * FROM posts WHERE id=?').get(idp(q)); if (!p) return bad(s, 'Не найдено', 404);
  if (!(q.user.role === 'owner' || (p.author_id === q.user.id && has(q.user, kindPerm(p.kind))))) return bad(s, 'Недостаточно прав', 403);
  db.prepare('DELETE FROM posts WHERE id=?').run(p.id); audit(q.user.id, 'Удалена публикация', p.title); s.json({ ok: true });
});

/* ===== Сотрудники, пользователи, баны ===== */
app.get('/api/staff', (q, s) => s.json({ ok: true, staff: db.prepare("SELECT id,username,role,roblox FROM users WHERE role!='user'").all().filter(u => !activeBan(u.id)).sort((a, b) => ROLES[b.role].l - ROLES[a.role].l || (b.role === 'media') - (a.role === 'media')) }));
app.get('/api/users', need(q => has(q.user, 'staff.manage') || has(q.user, 'ban.manage')), (q, s) => {
  const like = '%' + String(q.query.q || '').replace(/[%_]/g, '').slice(0, 30) + '%';
  const rows = db.prepare('SELECT id,username,email,role,perms,created_at FROM users WHERE username LIKE ? ORDER BY id DESC LIMIT 60').all(like).map(u => ({ ...u, banned: !!activeBan(u.id), email: q.user.role === 'owner' ? u.email : undefined, perms: u.perms ? u.perms.split(',') : [] }));
  s.json({ ok: true, users: rows });
});
app.patch('/api/users/:id/role', perm('staff.manage'), (q, s) => {
  const t = db.prepare('SELECT * FROM users WHERE id=?').get(idp(q)), r = q.body.role;
  if (!t) return bad(s, 'Не найден', 404);
  if (t.role === 'owner' || t.id === q.user.id || r === 'owner' || !ROLES[r]) return bad(s, 'Недопустимое изменение', 403);
  const low = ['user', 'jr', 'sr'];
  if (q.user.role !== 'owner' && !(low.includes(t.role) && low.includes(r))) return bad(s, 'Ваших полномочий недостаточно для этого ранга', 403);
  db.prepare("UPDATE users SET role=?,perms=CASE WHEN ?='user' THEN '' ELSE perms END WHERE id=?").run(r, r, t.id);
  notify(t.id, 'Ваша роль изменена: ' + ROLES[r].n, 'profile'); audit(q.user.id, 'Изменена роль на «' + ROLES[r].n + '»', t.username); s.json({ ok: true });
});
app.patch('/api/users/:id/perms', owner, (q, s) => {
  const t = db.prepare('SELECT * FROM users WHERE id=?').get(idp(q)); if (!t || t.role === 'owner') return bad(s, 'Недопустимое изменение', 403);
  const p = (Array.isArray(q.body.perms) ? q.body.perms : []).filter(x => GRANTABLE.includes(x));
  db.prepare('UPDATE users SET perms=? WHERE id=?').run([...new Set(p)].join(','), t.id); audit(q.user.id, 'Изменены разрешения', t.username, p.join(', ')); s.json({ ok: true });
});
app.post('/api/users/:id/ban', perm('ban.manage'), (q, s) => {
  const t = db.prepare('SELECT * FROM users WHERE id=?').get(idp(q)), reason = str(q.body.reason, 3, 300);
  const days = q.body.days === '' || q.body.days == null ? null : parseInt(q.body.days, 10);
  if (!t) return bad(s, 'Не найден', 404); if (!reason) return bad(s, 'Укажите причину (от 3 символов)');
  if (days !== null && !(days >= 1 && days <= 3650)) return bad(s, 'Срок: от 1 до 3650 дней, пусто — бессрочно');
  if (t.id === q.user.id || ROLES[t.role].l >= ROLES[q.user.role].l) return bad(s, 'Нельзя заблокировать этого пользователя', 403);
  if (activeBan(t.id)) return bad(s, 'Пользователь уже заблокирован', 409);
  db.prepare('INSERT INTO bans(user_id,reason,by_id,created_at,until) VALUES(?,?,?,?,?)').run(t.id, reason, q.user.id, now(), days ? now() + days * 864e5 : null);
  audit(q.user.id, 'Блокировка' + (days ? ' на ' + days + ' дн.' : ' бессрочно'), t.username, reason); s.json({ ok: true });
});
app.post('/api/users/:id/unban', perm('ban.manage'), (q, s) => {
  const t = db.prepare('SELECT * FROM users WHERE id=?').get(idp(q)); if (!t) return bad(s, 'Не найден', 404);
  const r = db.prepare('UPDATE bans SET lifted_at=?,lifted_by=? WHERE user_id=? AND lifted_at IS NULL').run(now(), q.user.id, t.id);
  if (!r.changes) return bad(s, 'Нет активной блокировки', 409); audit(q.user.id, 'Снята блокировка', t.username); s.json({ ok: true });
});
app.get('/api/users/:id/bans', perm('ban.manage'), (q, s) => s.json({ ok: true, bans: db.prepare('SELECT b.*,u.username AS by_name,l.username AS lifted_name FROM bans b LEFT JOIN users u ON u.id=b.by_id LEFT JOIN users l ON l.id=b.lifted_by WHERE b.user_id=? ORDER BY b.id DESC').all(idp(q)) }));

/* ===== Уведомления и журнал (журнал только для чтения) ===== */
app.get('/api/notifications', auth, (q, s) => s.json({ ok: true, items: db.prepare('SELECT * FROM notifs WHERE user_id=? ORDER BY id DESC LIMIT 30').all(q.user.id) }));
app.post('/api/notifications/read', auth, (q, s) => { db.prepare('UPDATE notifs SET read=1 WHERE user_id=?').run(q.user.id); s.json({ ok: true }); });
app.get('/api/audit', perm('audit.view'), (q, s) => s.json({ ok: true, items: db.prepare('SELECT a.*,u.username AS actor FROM audit a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.id DESC LIMIT 200').all() }));

app.use('/api', (q, s) => bad(s, 'Не найдено', 404));
app.use(express.static(path.join(__dirname, 'public')));
setInterval(() => { db.prepare('DELETE FROM sessions WHERE expires<?').run(now()); db.prepare('DELETE FROM codes WHERE expires<?').run(now() - 3600000); }, 3600000).unref();
app.listen(+E.PORT || 3000, () => console.log('Заречный RP: http://localhost:' + (+E.PORT || 3000)));
