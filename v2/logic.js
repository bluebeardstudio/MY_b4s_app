// Чиста логіка БЧС (без Firebase і DOM) — щоб легко тестувати і міняти правила.

export const STATUSES = [
  { id: 'Дистанційно', needsUntil: false, wa: 'Дистанційно', waNames: false },
  { id: 'ППД',         needsUntil: false, wa: 'ППД',         waNames: false },
  { id: 'Лікування',   needsUntil: true,  wa: 'Лікарняний',  waNames: true  },
  { id: 'Відрядження', needsUntil: true,  wa: 'Відрядження', waNames: true  },
  { id: 'Відпустка',   needsUntil: true,  wa: 'Відпустка',   waNames: true  },
];

// Порядок рядків у повідомленні WhatsApp (як було у v1)
export const WA_ORDER = ['Дистанційно', 'ППД', 'Лікування', 'Відпустка', 'Відрядження'];

// До цієї години вчорашній звіт ще вважається актуальним
export const DEADLINE_HOUR = 12;

export function statusInfo(id) {
  return STATUSES.find(s => s.id === id) || null;
}

export function needsUntil(id) {
  const s = statusInfo(id);
  return !!(s && s.needsUntil);
}

const pad = n => String(n).padStart(2, '0');

// 'YYYY-MM-DD' у локальному часі пристрою
export function dateKey(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// '2026-12-25' -> '25.12.2026'
export function formatUntil(key) {
  if (!key) return '';
  const [y, m, d] = key.split('-');
  return `${d}.${m}.${y}`;
}

// Date -> '17.12.2026, 09:45:00' (формат, який і раніше був у таблиці)
export function formatStamp(d) {
  if (!d) return '';
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}, ` +
         `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function taskForStatus(status, task, until) {
  return needsUntil(status) && until ? `${status} до ${formatUntil(until)}` : (task || '').trim();
}

// Звіт поданий "на сьогодні": до 12:00 рахується і вчорашній, після — тільки сьогоднішній
export function isFresh(submittedAt, now) {
  if (!submittedAt) return false;
  const sk = dateKey(submittedAt);
  if (sk === dateKey(now)) return true;
  if (now.getHours() < DEADLINE_HOUR) {
    const y = new Date(now); y.setDate(now.getDate() - 1);
    return sk === dateKey(y);
  }
  return false;
}

// Відпустка/лікування/відрядження діє до вказаної дати включно
export function isCoveredByPeriod(report, now) {
  return !!(report && needsUntil(report.status) && report.until && report.until >= dateKey(now));
}

/**
 * Класифікує одного бійця.
 * kind: 'fresh'    — подав вчасно
 *       'period'   — без звіту, але діє відпустка/лікування/відрядження
 *       'fallback' — не подав, береться попередній статус
 *       'expired'  — не подав, попередній статус мав дату і вона вже минула (все одно береться)
 *       'none'     — жодного звіту ніколи не було
 */
export function classify(member, report, now) {
  const base = { memberId: member.id, name: member.name, report: report || null };
  if (!report) return { ...base, kind: 'none', status: 'Не подано', task: '', until: null };
  const row = { ...base, status: report.status, task: report.task || '', until: report.until || null };
  if (isFresh(report.submittedAt, now)) return { ...row, kind: 'fresh' };
  if (isCoveredByPeriod(report, now)) return { ...row, kind: 'period' };
  if (needsUntil(report.status) && report.until) return { ...row, kind: 'expired' };
  return { ...row, kind: 'fallback' };
}

export function isFlagged(row) {
  return row.kind === 'fallback' || row.kind === 'expired' || row.kind === 'none';
}

export function buildSummary(members, reportsById, now) {
  const rows = members.map(m => classify(m, reportsById[m.id], now));
  const flagged = rows.filter(isFlagged);
  const ok = rows.length - flagged.length;
  return { rows, flagged, ok, total: rows.length };
}

export function flaggedLine(row) {
  if (row.kind === 'none') return `${row.name} — жодного звіту, у звіті: «Не подано»`;
  if (row.kind === 'expired') return `${row.name} — ${row.status} (термін до ${formatUntil(row.until)} минув), записано за попереднім`;
  return `${row.name} — записано за попереднім: ${row.status}`;
}

export function warningText(summary) {
  return `УВАГА! Не подали звіт: ${summary.flagged.length} з ${summary.total}.\n` +
         `Їх записано за попередніми статусами:\n\n` +
         summary.flagged.map(r => '• ' + flaggedLine(r)).join('\n');
}

export function whatsappText(summary, unitName) {
  const groups = {};
  WA_ORDER.forEach(id => { groups[id] = []; });
  summary.rows.forEach(r => { if (groups[r.status]) groups[r.status].push(r.name); });
  const lines = WA_ORDER.map(id => {
    const s = statusInfo(id);
    const list = groups[id];
    let line = `${s.wa} - ${list.length}`;
    if (s.waNames && list.length) line += ` (${list.join(', ')})`;
    return line;
  });
  return `Вітаю!\n${unitName}\n${lines.join('\n')}`;
}

export function sourceLabel(row) {
  switch (row.kind) {
    case 'fresh':
    case 'period':  return row.report && row.report.submittedBy === 'admin' ? 'адмін' : 'сам';
    case 'fallback': return 'авто: попередній статус';
    case 'expired':  return 'авто: попередній статус (термін минув)';
    default:         return 'не подано';
  }
}

// Рядок для резервної Google-таблиці
export function sheetRow(row) {
  return {
    name: row.name,
    status: row.status,
    task: row.kind === 'none' ? '' : taskForStatus(row.status, row.task, row.until),
    until: formatUntil(row.until),
    submittedAt: row.report ? formatStamp(row.report.submittedAt) : '',
    source: sourceLabel(row),
  };
}

// "сьогодні о 09:45" / "вчора о 21:10" / "15.12.2026 о 18:00"
export function whenText(d, now) {
  if (!d) return '';
  const y = new Date(now); y.setDate(now.getDate() - 1);
  const k = dateKey(d);
  const day = k === dateKey(now) ? 'сьогодні' : k === dateKey(y) ? 'вчора' : formatUntil(k);
  return `${day} о ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
