// БЧС v2 — резервна Google-таблиця + PDF + нагадування (пуш або email).
// Основні дані тепер у Firebase; сюди застосунок дописує копію у фоні.
// 
// Аркуші:
// Team       — A: Ім'я, B: Пошта (пошта потрібна для нагадувань)
// Responses  — останній статус кожного: A Дата подачі | B Службовець | C Статус | D Задача | E До | F Джерело
// Log        — усі подачі підряд (історія)
// BCS_Log    — коли і як подавався звіт БЧС, хто був записаний автоматично
// Final_B4S  — ваш аркуш для PDF (не чіпається)
// Notification_Time — A2: час щоденного нагадування (напр. 18:00)
// Tokens     — пристрої з увімкненими пуш-сповіщеннями: A ім'я | B токен | C оновлено

var SS = SpreadsheetApp.getActiveSpreadsheet();
var TZ = Session.getScriptTimeZone(); // має бути Europe/Kiev (Project Settings → Time zone)
var RESP_HEADERS = ["Дата подачі", "Службовець", "Статус", "Задача", "До", "Джерело"];
var LONG_STATUSES = ["Відпустка", "Лікування", "Відрядження"];
var DEADLINE_HOUR = 12;
var FCM_PROJECT = "b4s-teleradio";
var APP_URL = "https://bluebeardstudio.github.io/MY_b4s_app/";

function json(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return json({ ok: true, service: "B4S backup v2" });
}

function doPost(e) {
  var data;
  try { data = JSON.parse(e.postData.contents); }
  catch (err) { return json({ ok: false, error: "bad json" }); }

  var lock = LockService.getScriptLock();
  try { lock.waitLock(20000); }
  catch (err) { return json({ ok: false, error: "busy" }); }

  try {
    switch (data.action) {
      case "report":
        upsertResponse(data.row);
        appendLog(data.row);
        return json({ ok: true });

      case "addMember":
        addTeamMember(String(data.name || ""));
        return json({ ok: true });

      case "removeMember":
        removeTeamMember(String(data.name || ""));
        return json({ ok: true });

      case "syncAll":
        rewriteResponses(data.rows || []);
        logBcs(data);
        SpreadsheetApp.flush();
        return json({ ok: true, pdfUrl: pdfUrl(), fileName: pdfFileName() });

      case "pingMany":
        var names = data.names || [];
        return json({ ok: true, results: names.map(function (n) { return pingByName(String(n)); }) });

      case "pushToken":
        savePushToken(String(data.name || ""), String(data.token || ""));
        return json({ ok: true });

      case "exportAll":
        return json({ ok: true, team: teamNames(), responses: exportResponses() });
    }
    return json({ ok: false, error: "unknown action: " + data.action });
  } catch (err) {
    return json({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

// ---------- Аркуші ----------

function teamSheet() {
  var sh = SS.getSheetByName("Team");
  if (!sh) { sh = SS.insertSheet("Team"); sh.appendRow(["Ім'я співробітника", "Пошта"]); }
  return sh;
}

function responsesSheet() {
  var sh = SS.getSheetByName("Responses");
  if (!sh) sh = SS.insertSheet("Responses");
  sh.getRange(1, 1, 1, RESP_HEADERS.length).setValues([RESP_HEADERS]);
  // текстовий формат, щоб Sheets не перетворював дати і не ламав їх
  sh.getRange("A:A").setNumberFormat("@");
  sh.getRange("E:E").setNumberFormat("@");
  return sh;
}

function logSheet(name, headers) {
  var sh = SS.getSheetByName(name);
  if (!sh) { sh = SS.insertSheet(name); sh.appendRow(headers); }
  return sh;
}

function rowValues(r) {
  return [r.submittedAt || "", r.name || "", r.status || "", r.task || "", r.until || "", r.source || ""];
}

function upsertResponse(r) {
  if (!r || !r.name) return;
  var sh = responsesSheet();
  var last = sh.getLastRow();
  var target = -1;
  if (last > 1) {
    var names = sh.getRange(2, 2, last - 1, 1).getValues();
    for (var i = 0; i < names.length; i++) {
      if (String(names[i][0]).trim() === r.name) { target = i + 2; break; }
    }
  }
  if (target === -1) target = last + 1;
  sh.getRange(target, 1, 1, RESP_HEADERS.length).setValues([rowValues(r)]);
}

function appendLog(r) {
  var sh = logSheet("Log", ["Записано", "Дата подачі", "Службовець", "Статус", "Задача", "До", "Джерело"]);
  sh.appendRow([Utilities.formatDate(new Date(), TZ, "dd.MM.yyyy HH:mm:ss")].concat(rowValues(r)));
}

// Повний звіт: усі бійці, включно з тими, кого записано за попереднім статусом
function rewriteResponses(rows) {
  var sh = responsesSheet();
  var last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, RESP_HEADERS.length).clearContent();
  if (rows.length) sh.getRange(2, 1, rows.length, RESP_HEADERS.length).setValues(rows.map(rowValues));
}

function logBcs(data) {
  var sh = logSheet("BCS_Log", ["Коли", "Канал", "Всього", "Записано автоматично"]);
  sh.appendRow([
    Utilities.formatDate(new Date(), TZ, "dd.MM.yyyy HH:mm:ss"),
    data.channel || "",
    (data.rows || []).length,
    (data.flagged || []).join(", "),
  ]);
}

function teamNames() {
  var sh = teamSheet();
  if (sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues()
    .map(function (r) { return String(r[0]).trim(); }).filter(String);
}

function addTeamMember(name) {
  name = name.trim();
  if (!name || teamNames().indexOf(name) > -1) return;
  teamSheet().appendRow([name, ""]);
}

function removeTeamMember(name) {
  name = name.trim();
  var sh = teamSheet();
  var vals = sh.getDataRange().getValues();
  for (var i = 1; i < vals.length; i++) {
    if (String(vals[i][0]).trim() === name) { sh.deleteRow(i + 1); return; }
  }
}

// ---------- PDF ----------

function pdfFileName() {
  var now = new Date();
  var part = Number(Utilities.formatDate(now, TZ, "H")) < 14 ? "ранок" : "вечір";
  return "Телерадіовідділ_БЧС_" + Utilities.formatDate(now, TZ, "dd.MM.yyyy") + "_" + part + ".pdf";
}

function pdfUrl() {
  var finalSheet = SS.getSheetByName("Final_B4S");
  var gid = finalSheet ? finalSheet.getSheetId() : 0;
  return "https://docs.google.com/spreadsheets/d/" + SS.getId() + "/export?exportFormat=pdf&format=pdf" +
    "&size=7&portrait=false&fitw=true&sheetnames=false&printtitle=false&pagenum=CENTER&gridlines=false" +
    "&gid=" + gid;
}

// ---------- Нагадування ----------

function emailFor(name) {
  var sh = teamSheet();
  if (sh.getLastRow() < 2) return "";
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0]).trim() === name.trim()) return String(vals[i][1] || "").trim();
  }
  return "";
}

function sendReminder(name, email) {
  MailApp.sendEmail({
    to: email,
    subject: "⚡️ Нагадування БЧС: подайте план",
    htmlBody: "<b>" + name.replace(/[<>&]/g, "") + "</b>, терміново подайте план на завтра у застосунку БЧС!<br><a href=\"" + APP_URL + "\">Відкрити БЧС</a>",
  });
}

// Спершу пуш на всі пристрої людини; якщо жодного немає або не дійшло — лист
function notify(name) {
  var pushed = 0;
  try { pushed = sendPush(name, "⚡️ БЧС: подайте план", name + ", подайте план на завтра"); }
  catch (err) { Logger.log("push " + name + ": " + err); }
  if (pushed > 0) return { name: name, ok: true, via: "push" };
  var email = emailFor(name);
  if (email.indexOf("@") === -1) return { name: name, ok: false, error: "немає ні сповіщень, ні пошти" };
  try { sendReminder(name, email); return { name: name, ok: true, via: "email" }; }
  catch (err) { return { name: name, ok: false, error: String(err) }; }
}

function pingByName(name) { return notify(name); }

// ---------- Пуш (Firebase Cloud Messaging) ----------

function tokensSheet() {
  var sh = SS.getSheetByName("Tokens");
  if (!sh) { sh = SS.insertSheet("Tokens"); sh.appendRow(["Name", "FCM-Token", "Оновлено"]); }
  return sh;
}

function savePushToken(name, token) {
  name = name.trim();
  if (!name || token.length < 20 || token.charAt(0) === "{") return;
  var sh = tokensSheet();
  var stamp = Utilities.formatDate(new Date(), TZ, "dd.MM.yyyy HH:mm:ss");
  var last = sh.getLastRow();
  if (last > 1) {
    var vals = sh.getRange(2, 1, last - 1, 2).getValues();
    for (var i = 0; i < vals.length; i++) {
      if (String(vals[i][1]) === token) { sh.getRange(i + 2, 1, 1, 3).setValues([[name, token, stamp]]); return; }
    }
  }
  sh.appendRow([name, token, stamp]);
}

function sendPush(name, title, body) {
  var sh = tokensSheet();
  var last = sh.getLastRow();
  if (last < 2) return 0;
  var vals = sh.getRange(2, 1, last - 1, 2).getValues();
  var sent = 0, dead = [];
  for (var i = 0; i < vals.length; i++) {
    var token = String(vals[i][1] || "");
    if (String(vals[i][0]).trim() !== name.trim() || token.length < 20 || token.charAt(0) === "{") continue;
    var res = UrlFetchApp.fetch("https://fcm.googleapis.com/v1/projects/" + FCM_PROJECT + "/messages:send", {
      method: "post",
      contentType: "application/json",
      headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken(), "x-goog-user-project": FCM_PROJECT },
      muteHttpExceptions: true,
      payload: JSON.stringify({ message: {
        token: token,
        data: { title: title, body: body, link: APP_URL },
        webpush: { headers: { Urgency: "high", TTL: "43200" } },
      } }),
    });
    var code = res.getResponseCode();
    if (code === 200) sent++;
    else if (code === 404 || /UNREGISTERED/.test(res.getContentText())) dead.push(i + 2);
    else Logger.log("FCM " + code + ": " + res.getContentText());
  }
  dead.sort(function (a, b) { return b - a; }).forEach(function (r) { sh.deleteRow(r); });
  return sent;
}

// Ручна перевірка з редактора: пуш собі
function testPushToMe() {
  Logger.log("надіслано: " + sendPush("Власенко В.", "БЧС: тест", "Пуш-нагадування працюють ✅"));
}

// Нагадування всім, хто ще не подав (викликається з checkAndSendScheduledReminders)
function sendRemindersToMissingMembers() {
  var sh = SS.getSheetByName("Responses");
  var latest = {};
  if (sh && sh.getLastRow() > 1) {
    sh.getRange(2, 1, sh.getLastRow() - 1, RESP_HEADERS.length).getValues().forEach(function (r) {
      latest[String(r[1]).trim()] = r;
    });
  }
  var now = new Date();
  teamNames().forEach(function (name) {
    var r = latest[name];
    if (r && (isFresh(r[0], now) || isCovered(r[2], r[3], r[4], now))) return;
    var res = notify(name);
    if (!res.ok) Logger.log(name + ": " + res.error);
  });
}

// ---------- Дати ----------

function parseAnyDate(v) {
  if (!v) return null;
  if (v instanceof Date) return v;
  var s = String(v).trim();
  var m = s.match(/(\d{2})\.(\d{2})\.(\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) return new Date(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  if (s.indexOf("/") > -1) {
    var p = s.split(",")[0].split("/");
    if (p.length === 3) return +p[0] > 12 ? new Date(+p[2], +p[1] - 1, +p[0]) : new Date(+p[2], +p[0] - 1, +p[1]);
  }
  var d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

function dayKey(d) { return Utilities.formatDate(d, TZ, "yyyy-MM-dd"); }

function isFresh(dateVal, now) {
  var d = parseAnyDate(dateVal);
  if (!d) return false;
  if (dayKey(d) === dayKey(now)) return true;
  if (Number(Utilities.formatDate(now, TZ, "H")) < DEADLINE_HOUR) {
    var y = new Date(now.getTime() - 24 * 3600 * 1000);
    return dayKey(d) === dayKey(y);
  }
  return false;
}

// дата "до" — з колонки E або (старі записи) з тексту задачі
function untilOf(status, task, untilVal) {
  if (LONG_STATUSES.indexOf(status) === -1 && !/Відпустка|Лікування|Відрядження/.test(String(task))) return null;
  return parseAnyDate(untilVal) || parseAnyDate((String(task).match(/\d{2}\.\d{2}\.\d{4}/) || [])[0]);
}

function isCovered(status, task, untilVal, now) {
  var u = untilOf(status, task, untilVal);
  return !!u && dayKey(u) >= dayKey(now);
}

// Для одноразового імпорту у Firebase (підтримує і старий формат v1)
function exportResponses() {
  var sh = SS.getSheetByName("Responses");
  if (!sh || sh.getLastRow() < 2) return [];
  var width = Math.min(sh.getLastColumn(), RESP_HEADERS.length);
  return sh.getRange(2, 1, sh.getLastRow() - 1, width).getValues().map(function (r) {
    var status = String(r[2] || "").trim();
    var task = String(r[3] || "");
    var isLong = LONG_STATUSES.indexOf(status) > -1;
    // у v1 для відпустки/лікування в колонку A писалась дата закінчення (без часу) — це не час подачі
    var a = r[0];
    var aDateOnly = (a instanceof Date) ? (a.getHours() === 0 && a.getMinutes() === 0) : /^\s*\d{2}\.\d{2}\.\d{4}\s*$/.test(String(a));
    var until = isLong ? (parseAnyDate(r[4]) || parseAnyDate((task.match(/\d{2}\.\d{2}\.\d{4}/) || [])[0]) || (aDateOnly ? parseAnyDate(a) : null)) : null;
    var submitted = (isLong && aDateOnly) ? null : parseAnyDate(a);
    return {
      name: String(r[1] || "").trim(),
      status: status,
      task: task,
      until: until ? dayKey(until) : null,
      submittedAt: submitted ? Utilities.formatDate(submitted, TZ, "yyyy-MM-dd'T'HH:mm:ss") : null,
    };
  }).filter(function (x) { return x.name && x.status; });
}

// Годинний тригер (Triggers → checkAndSendScheduledReminders, щогодини).
// Раз на день, щойно настав час з аркуша Notification_Time!A2 (напр. 18:00),
// шле пуш (або лист) тим, хто ще не подав звіт. Помилки ловляться — тригер не падає.
function checkAndSendScheduledReminders() {
  try {
    var now = new Date();
    var today = dayKey(now);
    var props = PropertiesService.getScriptProperties();
    if (props.getProperty("REMINDER_DAY") === today) return;
    var hm = reminderTime();
    var nowMin = Number(Utilities.formatDate(now, TZ, "H")) * 60 + Number(Utilities.formatDate(now, TZ, "m"));
    if (nowMin < hm) return;
    props.setProperty("REMINDER_DAY", today);
    sendRemindersToMissingMembers();
  } catch (err) {
    Logger.log("checkAndSendScheduledReminders: " + err);
  }
}

// Час нагадування у хвилинах від півночі; за замовчуванням 18:00
function reminderTime() {
  var sh = SS.getSheetByName("Notification_Time");
  var txt = sh ? String(sh.getRange("A2").getDisplayValue() || "") : "";
  var m = txt.match(/(\d{1,2})[:.](\d{2})/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : 18 * 60;
}
