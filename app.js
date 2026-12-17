import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import { getAuth, signInAnonymously, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, getDoc, getDocs, setDoc, deleteDoc, writeBatch, onSnapshot,
  serverTimestamp, Timestamp, query, limit,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';

import { firebaseConfig, SHEETS_URL, WHATSAPP_PHONE, UNIT_NAME, APP_VERSION, VAPID_KEY } from './config.js';
import * as L from './logic.js';

// ============ Firebase ============
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
});

// ============ Стан ============
const state = {
  uid: null,
  members: [],          // [{id, name}] відсортовані
  reports: {},          // memberId -> report (лише в адмінці)
  isAdmin: false,
  adminUnsub: null,
  selectedStatus: null,
};

const $ = (id) => document.getElementById(id);
const LS = { member: 'b4s_member_id', theme: 'b4s_theme', queue: 'b4s_sheet_queue', push: 'b4s_push' };

// ============ Утиліти ============
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null) node.setAttribute(k, v);
  }
  for (const c of children) node.append(c);
  return node;
}

function setMessage(text, type = 'info') {
  const m = $('statusMessage');
  m.textContent = text;
  m.className = 'status-message ' + type;
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise.then(() => 'server'),
    new Promise(res => setTimeout(() => res('local'), ms)),
  ]);
}

function toReport(snap) {
  const d = snap.data();
  if (!d) return null;
  return {
    ...d,
    submittedAt: d.submittedAt instanceof Timestamp ? d.submittedAt.toDate() : new Date(),
  };
}

function isPermissionError(e) {
  return e && (e.code === 'permission-denied' || String(e.message || '').includes('permission'));
}

// ============ Резервна Google-таблиця (у фоні) ============
async function sheetsCall(action, data = {}) {
  const res = await fetch(SHEETS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // без preflight, відповідь читається
    body: JSON.stringify({ action, ...data }),
  });
  const json = await res.json();
  if (!json.ok) throw new Error(json.error || 'Помилка таблиці');
  return json;
}

function readQueue() {
  try { return JSON.parse(localStorage.getItem(LS.queue) || '[]'); } catch { return []; }
}
function writeQueue(q) {
  try { localStorage.setItem(LS.queue, JSON.stringify(q.slice(-200))); } catch { /* ignore */ }
}

// Ставимо в чергу і пробуємо відправити — інтерфейс на це не чекає
function sheetsBackground(action, data) {
  const q = readQueue();
  q.push({ action, data, t: Date.now() });
  writeQueue(q);
  flushQueue();
}

let flushing = false;
async function flushQueue() {
  if (flushing || !navigator.onLine) return;
  flushing = true;
  try {
    let q = readQueue();
    while (q.length) {
      const item = q[0];
      try {
        await sheetsCall(item.action, item.data);
      } catch (e) {
        if (e instanceof TypeError) break; // мережа — спробуємо пізніше
        console.warn('Таблиця відхилила запис, пропускаю:', e); // логічна помилка — не блокуємо чергу
      }
      q = readQueue(); q.shift(); writeQueue(q);
    }
  } finally {
    flushing = false;
  }
}

// ============ Тема, версія, мережа ============
function initChrome() {
  const theme = localStorage.getItem(LS.theme) || 'theme-dark';
  document.body.className = theme;
  $('themeSelector').value = theme;
  $('themeSelector').addEventListener('change', (e) => {
    document.body.className = e.target.value;
    localStorage.setItem(LS.theme, e.target.value);
  });
  $('appVersion').textContent = APP_VERSION;
  const today = new Date().toLocaleDateString('uk-UA', { weekday: 'long', day: 'numeric', month: 'long' });
  $('subTitle').textContent = `${UNIT_NAME} · ${today}`;
  $('refreshBtn').addEventListener('click', async () => {
    const reg = await navigator.serviceWorker?.getRegistration();
    await reg?.update().catch(() => {});
    location.reload();
  });
  const updateOnline = () => { $('offlineBadge').hidden = navigator.onLine; if (navigator.onLine) flushQueue(); };
  window.addEventListener('online', updateOnline);
  window.addEventListener('offline', updateOnline);
  updateOnline();

  document.querySelectorAll('.accordion').forEach(btn =>
    btn.addEventListener('click', () => $(btn.dataset.target).classList.toggle('open')));

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
}

// ============ Поля статусу (спільні для бійця і адміна) ============
function renderDetails(container, status, values = {}, compact = false) {
  container.replaceChildren();
  const cls = compact ? 'compact' : '';
  if (!status) return;
  if (L.needsUntil(status)) {
    container.append(
      el('label', { for: container.id + '_until', class: compact ? 'small-label' : '' },
        `Дата закінчення (${status.toLowerCase()}), включно:`),
      el('input', { type: 'date', id: container.id + '_until', class: cls, required: '',
                    min: L.dateKey(new Date()), value: values.until || '' }),
    );
  } else {
    const ta = el('textarea', { id: container.id + '_task', rows: compact ? '2' : '3', class: cls,
                                placeholder: 'Що плануєте робити… (можна залишити порожнім)', maxlength: '500' });
    ta.value = values.task || '';
    container.append(
      el('label', { for: container.id + '_task', class: compact ? 'small-label' : '' }, el('span', {}, 'Задача на завтра '), el('span', { class: 'optional' }, 'необов\'язково')),
      ta,
    );
  }
}

function readDetails(container, status) {
  if (L.needsUntil(status)) {
    const until = $(container.id + '_until')?.value || '';
    if (!until) return { error: 'Вкажіть дату закінчення!' };
    if (until < L.dateKey(new Date())) return { error: 'Дата закінчення вже минула.' };
    return { until, task: L.taskForStatus(status, '', until) };
  }
  const task = ($(container.id + '_task')?.value || '').trim();
  return { until: null, task };
}

// ============ Запис звіту ============
async function saveReport(member, status, details, submittedBy) {
  const report = {
    memberId: member.id,
    name: member.name,
    status,
    task: details.task,
    until: details.until || null,
    submittedAt: serverTimestamp(),
    submittedBy,
  };
  const batch = writeBatch(db);
  batch.set(doc(db, 'reports', member.id), report);
  batch.set(doc(collection(db, 'history')), report);
  const result = await withTimeout(batch.commit(), 5000);

  const now = new Date();
  sheetsBackground('report', {
    row: L.sheetRow({ ...report, report: { ...report, submittedAt: now },
                      kind: 'fresh' }),
  });
  return result; // 'server' | 'local' (офлайн — досилається автоматично)
}

// ============ Форма бійця ============
// Лінійні іконки статусів (стиль Lucide)
const ICONS = {
  'Дистанційно': '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M10 21v-6h4v6"/>',
  'ППД': '<path d="M4 21V5l8-2 8 2v16"/><path d="M9 21v-4h6v4"/><path d="M9 8h.01M15 8h.01M9 12h.01M15 12h.01"/>',
  'Лікування': '<path d="M11 2v2M5 2v2"/><path d="M5 3H4a2 2 0 0 0-2 2v4a6 6 0 0 0 12 0V5a2 2 0 0 0-2-2h-1"/><path d="M8 15a6 6 0 0 0 12 0v-3"/><circle cx="20" cy="10" r="2"/>',
  'Відрядження': '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M3 13h18"/>',
  'Відпустка': '<path d="M13 21c0-6 1-10 3-13"/><path d="M16 8c-2-3-6-3-8-1 3 0 5 1 8 1Z"/><path d="M16 8c1-3 5-4 7-2-3 0-5 1-7 2Z"/><path d="M3 21h18"/>',
};
function iconSvg(id) {
  const span = document.createElement('span');
  span.className = 'status-icon';
  span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[id] || ''}</svg>`;
  return span;
}

function initUserForm() {
  const grid = $('statusGrid');
  L.STATUSES.forEach((s, i) => {
    const btn = el('button', {
      type: 'button',
      class: 'status-btn' + (i === L.STATUSES.length - 1 && L.STATUSES.length % 2 ? ' full-width' : ''),
      'data-value': s.id,
      onclick: () => selectStatus(s.id),
    }, iconSvg(s.id), el('span', { class: 'status-label' }, s.id));
    if (s.needsUntil) btn.append(el('span', { class: 'date-mark' }, 'до дати'));
    grid.append(btn);
  });

  $('name').addEventListener('change', () => {
    localStorage.setItem(LS.member, $('name').value);
    loadMyReport();
    renderPushCard();
  });

  $('planForm').addEventListener('submit', onUserSubmit);
}

function selectStatus(status, values = {}) {
  state.selectedStatus = status;
  document.querySelectorAll('#statusGrid .status-btn')
    .forEach(b => b.classList.toggle('active', b.dataset.value === status));
  renderDetails($('userDetails'), status, values);
}

function renderMemberSelects() {
  const keep = $('name').value || localStorage.getItem(LS.member) || '';
  const fill = (select, placeholder, value) => {
    select.replaceChildren(el('option', { value: '', disabled: '', selected: '' }, placeholder));
    state.members.forEach(m => select.append(el('option', { value: m.id }, m.name)));
    if (value && state.members.some(m => m.id === value)) select.value = value;
  };
  fill($('name'), state.members.length ? 'Оберіть зі списку…' : 'Список порожній', keep);
  fill($('adminTargetName'), 'Оберіть бійця…', $('adminTargetName').value);
}

async function loadMyReport() {
  const id = $('name').value;
  const info = $('lastSubmitInfo');
  if (!id) { info.hidden = true; return; }
  let report = null;
  try { report = toReport(await getDoc(doc(db, 'reports', id))); } catch { /* офлайн без кешу */ }
  const now = new Date();
  info.hidden = false;
  if (report && (L.isFresh(report.submittedAt, now) || L.isCoveredByPeriod(report, now))) {
    info.classList.remove('warning');
    const extra = L.needsUntil(report.status) && report.until ? ` (${report.status.toLowerCase()} до ${L.formatUntil(report.until)})` : '';
    info.textContent = `📌 Останній звіт: ${L.whenText(report.submittedAt, now)}${extra}`;
  } else {
    info.classList.add('warning');
    info.textContent = report
      ? `⚠️ Ви ще не подали звіт на завтра. Останній: ${L.whenText(report.submittedAt, now)} — ${report.status}`
      : '⚠️ Ви ще не подали жодного звіту.';
  }
  // підставляємо попередній статус, щоб подати "як учора" одним натиском
  if (report && !state.selectedStatus) {
    const keepUntil = report.until && report.until >= L.dateKey(now) ? report.until : '';
    selectStatus(report.status, { task: L.needsUntil(report.status) ? '' : report.task, until: keepUntil });
  }
}

async function onUserSubmit(e) {
  e.preventDefault();
  const member = state.members.find(m => m.id === $('name').value);
  if (!member) return setMessage('Оберіть себе зі списку!', 'err');
  if (!state.selectedStatus) return setMessage('Оберіть статус!', 'err');
  const details = readDetails($('userDetails'), state.selectedStatus);
  if (details.error) return setMessage(details.error, 'err');

  const btn = $('submitBtn');
  btn.disabled = true; btn.textContent = 'Відправляємо…';
  try {
    const where = await saveReport(member, state.selectedStatus, details, 'self');
    setMessage(where === 'server'
      ? '✅ Звіт надіслано! Дякуємо.'
      : '💾 Збережено на пристрої — надішлеться, щойно з’явиться зв’язок.', 'ok');
    loadMyReport();
  } catch (err) {
    console.error(err);
    setMessage('❌ Помилка: ' + (isPermissionError(err) ? 'немає доступу (вас видалено зі складу?)' : err.message), 'err');
  } finally {
    btn.disabled = false; btn.textContent = 'Надіслати звіт';
  }
}

// ============ Склад (реальний час) ============
function subscribeMembers() {
  onSnapshot(collection(db, 'members'), (snap) => {
    state.members = snap.docs
      .map(d => ({ id: d.id, name: d.data().name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'uk'));
    renderMemberSelects();
    if (state.isAdmin) renderAdmin();
    if ($('name').value && $('lastSubmitInfo').hidden) { loadMyReport(); renderPushCard(); }
  }, (err) => {
    console.error(err);
    $('name').replaceChildren(el('option', { value: '', disabled: '', selected: '' }, 'Помилка завантаження'));
  });
}

// ============ Адмінка: вхід ============
async function onAdminToggle() {
  if (!$('adminPanel').hidden) return showAdmin(false);
  if (state.isAdmin) return showAdmin(true);
  if (await probeAdmin()) return showAdmin(true);
  openPin();
}

async function probeAdmin() {
  try {
    await getDocs(query(collection(db, 'reports'), limit(1)));
    return true;
  } catch { return false; }
}

function openPin() {
  $('pinError').textContent = '';
  $('pinInput').value = '';
  $('pinModal').hidden = false;
  setTimeout(() => $('pinInput').focus(), 50);
}

async function onPinSubmit(e) {
  e.preventDefault();
  const pin = $('pinInput').value.trim();
  $('pinError').textContent = 'Перевірка…';
  try {
    const where = await withTimeout(setDoc(doc(db, 'admins', state.uid), { pin, at: serverTimestamp() }), 6000);
    if (where === 'local') { $('pinError').textContent = 'Немає зв’язку з сервером'; return; }
    $('pinModal').hidden = true;
    showAdmin(true);
  } catch (err) {
    $('pinError').textContent = isPermissionError(err) ? 'Невірний PIN' : 'Помилка: ' + err.message;
  }
}

async function adminLogout() {
  if (!confirm('Вийти з адмінки на цьому пристрої?')) return;
  showAdmin(false);
  await deleteDoc(doc(db, 'admins', state.uid)).catch(() => {});
  setMessage('Адмін-доступ на цьому пристрої вимкнено.', 'info');
}

let adminTicker = null;
function showAdmin(on) {
  $('adminPanel').hidden = !on;
  $('planForm').hidden = on;
  $('adminToggleBtn').classList.toggle('active', on);
  $('formTitle').textContent = on ? 'Панель управління БЧС' : 'План на завтра';
  if (on && !state.adminUnsub) {
    state.isAdmin = true;
    $('adminReportList').classList.add('loading');
    state.adminUnsub = onSnapshot(collection(db, 'reports'), (snap) => {
      state.reports = {};
      snap.docs.forEach(d => { state.reports[d.id] = toReport(d); });
      $('adminReportList').classList.remove('loading');
      renderAdmin();
    }, (err) => {
      console.error(err);
      state.adminUnsub = null; state.isAdmin = false;
      showAdmin(false);
      if (isPermissionError(err)) openPin();
    });
    adminTicker = setInterval(renderAdmin, 60000); // межа 12:00 змінює статуси сама
  }
  if (!on) {
    state.adminUnsub?.(); state.adminUnsub = null;
    clearInterval(adminTicker);
  }
  if (on) renderAdmin();
}

// ============ Адмінка: відображення ============
function currentSummary() {
  return L.buildSummary(state.members, state.reports, new Date());
}

function renderAdmin() {
  if ($('adminPanel').hidden) return;
  const s = currentSummary();

  const counter = $('adminCounter');
  counter.textContent = `Подали: ${s.ok}/${s.total}`;
  counter.className = 'counter ' + (s.flagged.length ? 'has-missing' : 'all-ok');

  const warn = $('autoFillWarning');
  warn.hidden = !s.flagged.length;
  if (s.flagged.length) {
    warn.replaceChildren(
      el('b', {}, `⚠️ УВАГА! Не подали: ${s.flagged.length}. `),
      'У звіт їх буде записано за попередніми статусами:',
      el('ul', {}, ...s.flagged.map(r => el('li', {}, L.flaggedLine(r)))),
    );
  }

  const box = $('adminReportList');
  box.replaceChildren();
  if (!s.total) box.append(el('div', { class: 'muted-center' }, 'Склад порожній — додайте людей або імпортуйте з таблиці'));
  const order = { none: 0, expired: 1, fallback: 2, fresh: 3, period: 4 };
  [...s.rows].sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name, 'uk')).forEach(r => {
    const right = el('div', { class: 'right' });
    const label = L.needsUntil(r.status) && r.until ? `${r.status} до ${L.formatUntil(r.until)}` : r.status;
    if (L.isFlagged(r)) {
      right.append(
        el('span', { class: 'badge ' + (r.kind === 'none' ? 'none' : 'auto'), title: 'Не подав — за попереднім' },
           r.kind === 'none' ? 'Не подано' : 'авто: ' + label),
        el('span', { class: 'danger-dot', title: 'Не здано' }),
        el('button', { type: 'button', class: 'ping-btn', onclick: () => pingMembers([r.name]) }, 'Нагадати'),
      );
    } else {
      right.append(el('span', { class: 'badge ok', title: r.task }, label));
    }
    box.append(el('div', { class: 'report-row' }, el('span', { class: 'who', title: r.task }, r.name), right));
  });

  $('pingAllBtn').hidden = !s.flagged.length;

  const list = $('teamManageList');
  list.replaceChildren(...state.members.map(m => el('div', { class: 'team-item' },
    el('span', {}, m.name),
    el('button', { type: 'button', class: 'x-btn', title: 'Видалити', onclick: () => removeMember(m) }, '×'),
  )));
}

// ============ Адмінка: дії ============
async function pingMembers(names) {
  setMessage('Надсилаю нагадування…', 'info');
  try {
    const res = await sheetsCall('pingMany', { names });
    const failed = (res.results || []).filter(x => !x.ok);
    setMessage(failed.length
      ? `Надіслано: ${names.length - failed.length}. Без пошти в таблиці: ${failed.map(f => f.name).join(', ')}`
      : `🔔 Нагадування надіслано (${names.length})`, failed.length ? 'err' : 'ok');
  } catch (e) {
    setMessage('Не вдалося надіслати нагадування: ' + e.message, 'err');
  }
}

// id з імені: два адміни, що одночасно додають ту саму людину, пишуть в один документ (без дублів)
function memberIdFor(name) {
  return 'm_' + name.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').slice(0, 80);
}

async function addMember(e) {
  e.preventDefault();
  const name = $('newMemberName').value.trim().replace(/\s+/g, ' ');
  if (!name) return;
  if (state.members.some(m => m.name.toLowerCase() === name.toLowerCase())) return alert('Така людина вже є у складі.');
  try {
    // id з імені: два адміни, що одночасно додають ту саму людину, пишуть в один документ (без дублів)
    await withTimeout(setDoc(doc(db, 'members', memberIdFor(name)), { name, createdAt: serverTimestamp() }), 5000);
    $('newMemberName').value = '';
    sheetsBackground('addMember', { name });
  } catch (err) { alert('Помилка додавання: ' + err.message); }
}

async function removeMember(m) {
  if (!confirm(`Видалити «${m.name}» зі складу?\nІсторія звітів збережеться.`)) return;
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'members', m.id));
    batch.delete(doc(db, 'reports', m.id));
    await withTimeout(batch.commit(), 5000);
    sheetsBackground('removeMember', { name: m.name });
  } catch (err) { alert('Помилка видалення: ' + err.message); }
}

function initOtherForm() {
  const sel = $('adminTargetStatus');
  L.STATUSES.forEach(s => sel.append(el('option', { value: s.id }, s.id)));
  sel.value = 'ППД';
  const redraw = () => renderDetails($('adminDetails'), sel.value, {}, true);
  sel.addEventListener('change', redraw);
  redraw();
  $('otherForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const member = state.members.find(m => m.id === $('adminTargetName').value);
    if (!member) return alert('Оберіть бійця!');
    const details = readDetails($('adminDetails'), sel.value);
    if (details.error) return alert(details.error);
    try {
      await saveReport(member, sel.value, details, 'admin');
      setMessage(`✅ Звіт за ${member.name} записано`, 'ok');
      redraw();
    } catch (err) { alert('Помилка: ' + err.message); }
  });
}

// Повний звіт: хто не подав — за попереднім статусом
function confirmSummary() {
  const s = currentSummary();
  if (!s.total) { alert('Склад порожній.'); return null; }
  if (s.flagged.length && !confirm(L.warningText(s) + '\n\nСформувати звіт?')) return null;
  return s;
}

function archiveBcs(s, channel) {
  setDoc(doc(collection(db, 'bcsReports')), {
    createdAt: serverTimestamp(),
    channel,
    rows: s.rows.map(L.sheetRow),
    flagged: s.flagged.map(r => r.name),
  }).catch(err => console.warn('Архів БЧС:', err));
}

async function submitBcsSheet() {
  const s = confirmSummary();
  if (!s) return;
  // вікно відкриваємо одразу, інакше браузер заблокує його після очікування
  const win = window.open('', '_blank');
  if (win) win.document.write('<p style="font:16px sans-serif;padding:20px">Формую звіт БЧС…</p>');
  const btn = $('bcsSheetBtn');
  btn.disabled = true;
  setMessage('Записую повний звіт у таблицю…', 'info');
  try {
    const res = await sheetsCall('syncAll', { rows: s.rows.map(L.sheetRow), flagged: s.flagged.map(r => r.name), channel: 'pdf' });
    archiveBcs(s, 'pdf');
    if (win) win.location.href = res.pdfUrl; else location.href = res.pdfUrl;
    setMessage(s.flagged.length
      ? `✅ Звіт сформовано. ${s.flagged.length} особ. записано за попередніми статусами.`
      : '✅ Звіт БЧС сформовано та відкрито!', 'ok');
  } catch (e) {
    win?.close();
    setMessage('❌ Не вдалося сформувати звіт у таблиці: ' + e.message, 'err');
  } finally {
    btn.disabled = false;
  }
}

function submitBcsWhatsApp() {
  const s = confirmSummary();
  if (!s) return;
  const text = L.whatsappText(s, UNIT_NAME);
  window.open(`https://wa.me/${WHATSAPP_PHONE}?text=${encodeURIComponent(text)}`, '_blank');
  // таблицю теж оновлюємо повністю, але у фоні
  sheetsBackground('syncAll', { rows: s.rows.map(L.sheetRow), flagged: s.flagged.map(r => r.name), channel: 'whatsapp' });
  archiveBcs(s, 'whatsapp');
  if (s.flagged.length) setMessage(`⚠️ Надіслано. ${s.flagged.length} особ. записано за попередніми статусами.`, 'info');
}

// Одноразовий перенос даних із v1 (аркуші Team і Responses)
async function importFromSheets() {
  if (!confirm('Імпортувати склад і останні статуси з Google-таблиці?\nНаявні люди не дублюватимуться; статуси, подані вже в новій версії, не перезаписуються.')) return;
  setMessage('Імпорт…', 'info');
  try {
    const res = await sheetsCall('exportAll');
    const byName = new Map(state.members.map(m => [m.name.trim().toLowerCase(), m]));
    let batch = writeBatch(db), ops = 0, addedM = 0, addedR = 0;
    // у пакеті правила можуть перевірити не більше 20 документів → звіти пишемо по 15
    let maxOps = 400;
    const commitIfFull = async () => { if (ops >= maxOps) { await batch.commit(); batch = writeBatch(db); ops = 0; } };

    for (const raw of res.team) {
      const name = String(raw).trim().replace(/\s+/g, ' ');
      if (!name || byName.has(name.toLowerCase())) continue;
      const ref = doc(db, 'members', memberIdFor(name));
      batch.set(ref, { name, createdAt: serverTimestamp() }); ops++; addedM++;
      byName.set(name.toLowerCase(), { id: ref.id, name });
      await commitIfFull();
    }
    // люди мають існувати на сервері до запису їхніх звітів (цього вимагають правила)
    if (ops) { await batch.commit(); batch = writeBatch(db); ops = 0; }
    maxOps = 15;
    for (const r of res.responses) {
      const m = byName.get(String(r.name).trim().toLowerCase());
      if (!m || !L.statusInfo(r.status)) continue;
      const existing = state.reports[m.id];
      if (existing && existing.submittedBy !== 'import') continue;
      // час подачі невідомий (у v1 для відпусток писалась дата закінчення) — вважаємо звіт старим
      const when = r.submittedAt ? new Date(r.submittedAt) : new Date(Date.now() - 3 * 864e5);
      const until = L.needsUntil(r.status) ? (r.until || null) : null;
      batch.set(doc(db, 'reports', m.id), {
        memberId: m.id, name: m.name, status: r.status,
        task: L.needsUntil(r.status) && until ? L.taskForStatus(r.status, '', until) : String(r.task || '').slice(0, 500),
        until, submittedAt: Timestamp.fromDate(when > new Date() ? new Date() : when), submittedBy: 'import',
      }); ops++; addedR++;
      await commitIfFull();
    }
    if (ops) await batch.commit();
    setMessage(`✅ Імпортовано: людей ${addedM}, статусів ${addedR}`, 'ok');
  } catch (e) {
    console.error(e);
    setMessage('❌ Імпорт не вдався: ' + e.message, 'err');
  }
}

// ============ Пуш-нагадування ============
// Токен пристрою прив'язується до обраного імені і йде в аркуш Tokens;
// нагадування (о 18:00 і кнопка «Нагадати») шле Apps Script через Firebase Cloud Messaging.
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let messagingMod = null;

async function pushSupported() {
  if (!('serviceWorker' in navigator) || !('Notification' in window) || !('PushManager' in window)) return false;
  try {
    messagingMod = messagingMod || await import('https://www.gstatic.com/firebasejs/13.5.1/firebase-messaging.js');
    return await messagingMod.isSupported();
  } catch { return false; }
}

async function registerPush(interactive) {
  const member = state.members.find(m => m.id === $('name').value);
  if (!member) return false;
  if (interactive && Notification.permission === 'default') {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { renderPushCard(); return false; }
  }
  if (Notification.permission !== 'granted') return false;
  const reg = await navigator.serviceWorker.ready;
  const token = await messagingMod.getToken(messagingMod.getMessaging(app), {
    vapidKey: VAPID_KEY, serviceWorkerRegistration: reg,
  });
  if (!token) return false;
  const key = member.name + '|' + token;
  const prev = JSON.parse(localStorage.getItem(LS.push) || '{}');
  // повторно шлемо раз на тиждень або якщо змінились ім'я/токен
  if (prev.key !== key || Date.now() - (prev.t || 0) > 7 * 864e5) {
    sheetsBackground('pushToken', { name: member.name, token });
    localStorage.setItem(LS.push, JSON.stringify({ key, t: Date.now() }));
  }
  return true;
}

async function renderPushCard() {
  const card = $('pushCard');
  card.replaceChildren();
  card.hidden = true;
  if (!$('name').value) return;
  if (!(await pushSupported())) {
    if (isIOS && !isStandalone) {
      card.hidden = false;
      card.append(el('div', {}, '🔔 Щоб отримувати нагадування на iPhone: натисніть «Поділитися» → «На початковий екран» і відкривайте БЧС з іконки.'));
    }
    return;
  }
  if (Notification.permission === 'granted') {
    registerPush(false).catch(e => console.warn('push', e));
    const member = state.members.find(m => m.id === $('name').value);
    card.hidden = false;
    card.classList.add('on');
    card.append(
      el('div', {}, '🔔 Нагадування на цьому пристрої увімкнено'),
      el('button', { type: 'button', class: 'push-btn ghost', onclick: async (e) => {
        e.target.disabled = true;
        try {
          await registerPush(false);
          const res = await sheetsCall('pingMany', { names: [member.name] });
          const r = (res.results || [])[0] || {};
          setMessage(r.via === 'push' ? '✅ Тестове сповіщення надіслано — перевірте телефон.'
            : r.ok ? 'Пристрій ще не зареєстровано, надіслано лист. Спробуйте за хвилину.'
            : 'Не вдалося: ' + (r.error || 'невідома помилка'), r.ok ? 'ok' : 'err');
        } catch (err) { setMessage('Не вдалося: ' + err.message, 'err'); }
        e.target.disabled = false;
      } }, 'Тест'),
    );
    return;
  }
  card.classList.remove('on');
  card.hidden = false;
  if (Notification.permission === 'denied') {
    card.append(el('div', {}, '🔕 Сповіщення заблоковані. Дозвольте їх у налаштуваннях браузера для цього сайту.'));
    return;
  }
  card.append(
    el('div', {}, 'Отримувати нагадування, якщо забули подати звіт?'),
    el('button', { type: 'button', class: 'push-btn', onclick: async (e) => {
      e.target.disabled = true;
      try {
        const ok = await registerPush(true);
        setMessage(ok ? '🔔 Нагадування увімкнено на цьому пристрої.' : 'Сповіщення не дозволено.', ok ? 'ok' : 'err');
      } catch (err) {
        console.error(err);
        setMessage('Не вдалося увімкнути сповіщення: ' + err.message, 'err');
      }
      renderPushCard();
    } }, '🔔 Увімкнути'),
  );
}

// ============ Старт ============
function initAdminUI() {
  $('adminToggleBtn').addEventListener('click', onAdminToggle);
  $('pinForm').addEventListener('submit', onPinSubmit);
  $('pinCancel').addEventListener('click', () => { $('pinModal').hidden = true; });
  $('adminLogoutBtn').addEventListener('click', adminLogout);
  $('bcsSheetBtn').addEventListener('click', submitBcsSheet);
  $('bcsWhatsAppBtn').addEventListener('click', submitBcsWhatsApp);
  $('pingAllBtn').addEventListener('click', () => pingMembers(currentSummary().flagged.map(r => r.name)));
  $('addMemberForm').addEventListener('submit', addMember);
  $('importBtn').addEventListener('click', importFromSheets);
  initOtherForm();
}

initChrome();
initUserForm();
initAdminUI();

onAuthStateChanged(auth, (user) => {
  if (!user) {
    signInAnonymously(auth).catch(err => {
      console.error(err);
      setMessage('Не вдалося підключитися до сервера. Перевірте інтернет і натисніть «Оновити».', 'err');
    });
    return;
  }
  if (state.uid) return;
  state.uid = user.uid;
  subscribeMembers();
  flushQueue();
});
