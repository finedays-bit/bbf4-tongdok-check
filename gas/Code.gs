/**
 * BBF 4기 성경통독 실시간 체크 — Google Sheets(Apps Script) 백엔드
 * =====================================================================
 * 스프레드시트 「BBF 4기 성경통독 실시간 체크」의 [확장 프로그램 → Apps Script]에
 * 이 파일 전체를 붙여넣고 웹 앱으로 배포해 쓰는 코드입니다.
 *
 * 시트 탭: checks
 *   1행 헤더: key | group | code | ep | checked | updatedAt
 *   key = code + '_' + ep   (예: 4040600_1)
 *
 * 저장되는 것: 조번(code)·조(group)·일차(ep)·체크 여부(checked)·시각(updatedAt) 뿐입니다.
 *             이름·전화번호·이메일 같은 개인정보는 이 코드가 받지도, 저장하지도 않습니다.
 *
 * ── 설치 3단계 ──────────────────────────────────────────────────────
 *  1. 스프레드시트를 연 상태에서 [확장 프로그램] → [Apps Script] 를 엽니다.
 *  2. 편집기에 있던 내용을 모두 지우고, 이 파일(Code.gs) 전체를 붙여넣고 저장(Ctrl+S)합니다.
 *  3. 오른쪽 위 [배포] → [새 배포] → 유형 [웹 앱]
 *       · 실행 계정: 나
 *       · 액세스 권한: 모든 사용자
 *     → [배포] → 표시되는 웹 앱 URL(https://script.google.com/macros/s/…/exec)을 복사합니다.
 *
 * ── API ─────────────────────────────────────────────────────────────
 *  GET  <웹 앱 URL>               → { ok:true, updatedAt, checks:{ "4040600":[1,2,4], … } }
 *  GET  <웹 앱 URL>?action=ping   → { ok:true, pong:true, rows:N }
 *  POST <웹 앱 URL>  본문은 JSON 문자열 (Content-Type 은 무엇이든 됨, text/plain 권장 = CORS preflight 없음)
 *       { action:"toggle", group, code, ep, checked }
 *       { action:"bulk",   group, ep, items:[{ code, checked }, …] }
 *       { action:"batch",  entries:[{ group, code, ep, checked }, …] }
 *       → { ok:true, saved:N, updatedAt:"ISO 시각" }
 *
 * 동시성: LockService.getScriptLock() 을 최대 10초 기다려 잡고, 쓰는 동안 다른 요청을
 *        기다리게 합니다. 여러 조장이 같은 순간에 체크해도 행이 겹치거나 유실되지 않습니다.
 */

var SHEET_NAME = 'checks';
var HEADERS = ['key', 'group', 'code', 'ep', 'checked', 'updatedAt'];
var TOTAL_GROUPS = 11;
var TOTAL_EP = 151;
var MAX_ENTRIES = 5000;   // 한 요청에 담을 수 있는 최대 항목 수
var LOCK_WAIT_MS = 10000; // 잠금 대기 10초

/* ------------------------------------------------------------------ */
/* 1. 시트 준비                                                        */
/* ------------------------------------------------------------------ */

/**
 * Apps Script 편집기에서 한 번 수동 실행하면 checks 탭과 헤더를 준비합니다.
 * (웹 앱은 첫 요청 때도 자동으로 같은 준비를 합니다.)
 */
function setup() {
  var sh = getSheet_();
  var msg = '준비 완료 — 탭: ' + sh.getName() + ' / 헤더: ' + HEADERS.join(', ');
  Logger.log(msg);
  return msg;
}

function getSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('스프레드시트에 바인딩된 스크립트가 아닙니다. 시트의 [확장 프로그램 → Apps Script]에서 여세요.');
  var sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) sh = ss.insertSheet(SHEET_NAME);
  ensureHeader_(sh);
  return sh;
}

function ensureHeader_(sh) {
  var lastRow = sh.getLastRow();
  if (lastRow === 0) {
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    sh.setFrozenRows(1);
    return;
  }
  var first = sh.getRange(1, 1, 1, HEADERS.length).getValues()[0];
  var same = true;
  for (var i = 0; i < HEADERS.length; i++) {
    var cell = first[i] === null || first[i] === undefined ? '' : String(first[i]).trim();
    if (cell !== HEADERS[i]) { same = false; break; }
  }
  if (!same) {
    // 헤더가 없거나 다르면 맨 위에 헤더 행을 끼워 넣는다(기존 데이터는 아래로 밀려 보존).
    sh.insertRowBefore(1);
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    sh.setFrozenRows(1);
  }
}

/* ------------------------------------------------------------------ */
/* 2. 값 변환 도우미                                                   */
/* ------------------------------------------------------------------ */

function cellText_(v) {
  return v === null || v === undefined ? '' : String(v).trim();
}

function toIso_(v) {
  if (v instanceof Date) return v.toISOString();
  return cellText_(v);
}

function isTrue_(v) {
  if (v === true || v === 1) return true;
  var s = cellText_(v).toUpperCase();
  return s === 'TRUE' || s === '1' || s === 'Y' || s === 'YES';
}

/** 요청 항목 하나를 검증해 { key, group, code, ep, checked } 로 정리합니다. 잘못되면 null. */
function normalizeEntry_(raw) {
  if (!raw || typeof raw !== 'object') return null;
  var code = cellText_(raw.code);
  if (!/^404\d{4}$/.test(code)) return null;          // 404 + 조 2자리 + 번호 2자리 = 7자리 고유번호
  var group = parseInt(code.slice(3, 5), 10);          // 조 번호는 고유번호에서 읽는다
  if (!(group >= 1 && group <= TOTAL_GROUPS)) return null;
  var ep = parseInt(raw.ep, 10);
  if (!(ep >= 1 && ep <= TOTAL_EP)) return null;
  return { key: code + '_' + ep, group: group, code: code, ep: ep, checked: isTrue_(raw.checked) };
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * checks 탭을 한 번 읽어 key → 행 정보 맵으로 돌려줍니다.
 * 반환: { map: { "4040600_1": {row, group, code, ep, checked, updatedAt} }, maxUpdated, lastRow }
 */
function readAll_(sh) {
  var lastRow = sh.getLastRow();
  var map = {};
  var maxUpdated = '';
  if (lastRow < 2) return { map: map, maxUpdated: maxUpdated, lastRow: lastRow };
  var values = sh.getRange(2, 1, lastRow - 1, HEADERS.length).getValues();
  for (var i = 0; i < values.length; i++) {
    var r = values[i];
    var code = cellText_(r[2]);
    var ep = parseInt(r[3], 10);
    if (!code || !(ep >= 1)) continue;
    var iso = toIso_(r[5]);
    map[code + '_' + ep] = {
      row: i + 2,
      group: parseInt(r[1], 10) || parseInt(code.slice(3, 5), 10),
      code: code,
      ep: ep,
      checked: isTrue_(r[4]),
      updatedAt: iso
    };
    if (iso && iso > maxUpdated) maxUpdated = iso;
  }
  return { map: map, maxUpdated: maxUpdated, lastRow: lastRow };
}

/* ------------------------------------------------------------------ */
/* 3. GET — 전체 체크 현황 읽기                                        */
/* ------------------------------------------------------------------ */

function doGet(e) {
  try {
    var params = (e && e.parameter) || {};
    var action = cellText_(params.action).toLowerCase();
    var sh = getSheet_();
    var info = readAll_(sh);

    if (action === 'ping') {
      var n = 0;
      for (var k in info.map) if (info.map[k].checked) n++;
      return json_({ ok: true, pong: true, rows: n, updatedAt: info.maxUpdated || new Date().toISOString() });
    }

    // checked 가 TRUE 인 행만 모아 { "4040600": [1, 2, 4], … } (조번별 일차 오름차순)
    var checks = {};
    for (var key in info.map) {
      var it = info.map[key];
      if (!it.checked) continue;
      if (!checks[it.code]) checks[it.code] = [];
      checks[it.code].push(it.ep);
    }
    for (var c in checks) checks[c].sort(function (a, b) { return a - b; });

    return json_({
      ok: true,
      updatedAt: info.maxUpdated || new Date().toISOString(),
      codes: Object.keys(checks).length,
      checks: checks
    });
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

/* ------------------------------------------------------------------ */
/* 4. POST — 체크 저장 (toggle / bulk / batch)                         */
/* ------------------------------------------------------------------ */

function doPost(e) {
  var lock = null;
  var locked = false;
  try {
    // 본문 파싱 — Content-Type 이 text/plain 이어도, application/json 이어도 같은 방식으로 읽힌다.
    var body = {};
    var rawText = '';
    if (e && e.postData && e.postData.contents) rawText = String(e.postData.contents).trim();
    if (!rawText && e && e.parameter && e.parameter.payload) rawText = String(e.parameter.payload).trim();
    if (!rawText) return json_({ ok: false, error: 'empty body' });
    try { body = JSON.parse(rawText); } catch (_) { return json_({ ok: false, error: 'body is not valid JSON' }); }
    if (!body || typeof body !== 'object') return json_({ ok: false, error: 'body must be a JSON object' });

    var action = cellText_(body.action).toLowerCase();
    var rawEntries;
    if (action === 'toggle') {
      rawEntries = [body];
    } else if (action === 'bulk') {
      var items = body.items;
      if (!items || typeof items.length !== 'number') return json_({ ok: false, error: 'bulk: items 배열이 필요합니다' });
      rawEntries = [];
      for (var i = 0; i < items.length; i++) {
        var it = items[i] || {};
        rawEntries.push({ group: body.group, code: it.code, ep: body.ep, checked: it.checked });
      }
    } else if (action === 'batch') {
      rawEntries = body.entries;
      if (!rawEntries || typeof rawEntries.length !== 'number') return json_({ ok: false, error: 'batch: entries 배열이 필요합니다' });
    } else {
      return json_({ ok: false, error: 'unknown action: ' + action });
    }

    if (rawEntries.length > MAX_ENTRIES) {
      return json_({ ok: false, error: 'too many entries (max ' + MAX_ENTRIES + ')' });
    }

    var entries = [];
    var skipped = 0;
    for (var j = 0; j < rawEntries.length; j++) {
      var en = normalizeEntry_(rawEntries[j]);
      if (en) entries.push(en); else skipped++;
    }
    if (!entries.length) return json_({ ok: false, error: 'no valid entries', skipped: skipped });

    // 잠금 — 여러 조장이 동시에 저장해도 차례대로 처리 (최대 10초 대기)
    lock = LockService.getScriptLock();
    locked = lock.tryLock(LOCK_WAIT_MS);
    if (!locked) return json_({ ok: false, error: 'busy', message: '다른 저장이 진행 중입니다. 잠시 후 다시 시도해 주세요.' });

    var sh = getSheet_();
    var nowIso = new Date().toISOString();
    var info = readAll_(sh);
    var map = info.map;

    var appends = [];        // [key, group, code, ep, checked, updatedAt] 새 행
    var appendIdx = {};      // key → appends 안의 위치
    var updated = [];        // { row, checked } 기존 행 갱신 (같은 행은 마지막 값으로)
    var updatedIdx = {};     // row → updated 안의 위치
    var saved = 0;

    for (var m = 0; m < entries.length; m++) {
      var ent = entries[m];
      var cur = map[ent.key];

      if (cur) {
        // 이미 행이 있는 항목 → 바뀐 경우에만 갱신
        if (cur.checked !== ent.checked) {
          cur.checked = ent.checked;
          if (updatedIdx.hasOwnProperty(cur.row)) updated[updatedIdx[cur.row]].checked = ent.checked;
          else { updatedIdx[cur.row] = updated.length; updated.push({ row: cur.row, checked: ent.checked }); }
        }
        saved++;
      } else if (appendIdx.hasOwnProperty(ent.key)) {
        // 같은 요청 안에서 새 행이 두 번 나오면 마지막 값으로
        appends[appendIdx[ent.key]][4] = ent.checked;
        appends[appendIdx[ent.key]][5] = nowIso;
        saved++;
      } else if (ent.checked) {
        appendIdx[ent.key] = appends.length;
        appends.push([ent.key, ent.group, ent.code, ent.ep, true, nowIso]);
        saved++;
      } else {
        // 행이 없고 해제 상태 → 이미 해제된 상태이므로 새 행을 만들지 않는다
        saved++;
      }
    }

    // ── 기존 행 갱신: 연속된 행끼리 묶어 한 번에 쓰고, 흩어진 대량 갱신은 블록으로 한 번에 쓴다
    if (updated.length) {
      updated.sort(function (a, b) { return a.row - b.row; });
      var runs = [];
      var start = 0;
      for (var u = 1; u <= updated.length; u++) {
        if (u === updated.length || updated[u].row !== updated[u - 1].row + 1) {
          runs.push(updated.slice(start, u));
          start = u;
        }
      }
      if (runs.length > 20) {
        var minRow = updated[0].row;
        var maxRow = updated[updated.length - 1].row;
        var block = sh.getRange(minRow, 5, maxRow - minRow + 1, 2).getValues();
        for (var t = 0; t < updated.length; t++) {
          block[updated[t].row - minRow][0] = updated[t].checked;
          block[updated[t].row - minRow][1] = nowIso;
        }
        sh.getRange(minRow, 5, maxRow - minRow + 1, 2).setValues(block);
      } else {
        for (var r = 0; r < runs.length; r++) {
          var run = runs[r];
          var vals = [];
          for (var q = 0; q < run.length; q++) vals.push([run[q].checked, nowIso]);
          sh.getRange(run[0].row, 5, run.length, 2).setValues(vals);
        }
      }
    }

    // ── 새 행 추가: 시트 격자(기본 1,000행)가 모자라면 먼저 늘린다
    if (appends.length) {
      var startRow = Math.max(info.lastRow, sh.getLastRow()) + 1;
      var needRows = startRow + appends.length - 1;
      if (needRows > sh.getMaxRows()) {
        sh.insertRowsAfter(sh.getMaxRows(), needRows - sh.getMaxRows() + 200);
      }
      sh.getRange(startRow, 1, appends.length, HEADERS.length).setValues(appends);
    }

    return json_({
      ok: true,
      saved: saved,
      skipped: skipped,
      appended: appends.length,
      updated: updated.length,
      updatedAt: nowIso
    });
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  } finally {
    if (locked && lock) { try { lock.releaseLock(); } catch (_) {} }
  }
}
