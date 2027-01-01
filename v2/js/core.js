// 공통: 설정·API 호출·상태·진도표 계산·통계·작은 UI 도구
(() => {
  'use strict';
  const CFG = window.TK_CONFIG || {};
  const TK = window.TK = { CFG };

  // ------------------------------------------------------------ 작은 도구
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : 0);
  const pad2 = n => String(n).padStart(2, '0');
  Object.assign(TK, { $, $$, esc, pct, pad2 });

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
    set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (_) { /* 저장소 사용 불가 */ } }
  };
  TK.store = store;

  // ------------------------------------------------------------ API
  const TOKEN_KEY = 'tk2_token';
  TK.token = store.get(TOKEN_KEY) || '';
  TK.setToken = t => { TK.token = t || ''; store.set(TOKEN_KEY, t || null); };

  TK.configured = () => !!(CFG.API_BASE || (CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY));

  // 로그인 토큰이 필요 없는 호출은 raw=true
  TK.api = async (fn, args, raw) => {
    const base = CFG.API_BASE ? CFG.API_BASE.replace(/\/$/, '') + '/rpc/' : CFG.SUPABASE_URL.replace(/\/$/, '') + '/rest/v1/rpc/';
    const headers = { 'Content-Type': 'application/json' };
    if (CFG.SUPABASE_ANON_KEY) { headers.apikey = CFG.SUPABASE_ANON_KEY; headers.Authorization = 'Bearer ' + CFG.SUPABASE_ANON_KEY; }
    const body = raw ? (args || {}) : Object.assign({ p_token: TK.token }, args || {});
    let res;
    try {
      res = await fetch(base + fn, { method: 'POST', headers, body: JSON.stringify(body), cache: 'no-store' });
    } catch (e) {
      const err = new Error('인터넷 연결을 확인해 주세요');
      err.offline = true;
      throw err;
    }
    let data = null;
    try { data = await res.json(); } catch (_) { /* 본문 없음 */ }
    if (!res.ok) {
      const err = new Error((data && data.message) || ('서버 오류 (' + res.status + ')'));
      err.status = res.status;
      if (res.status === 401 && !raw) { TK.setToken(''); TK.onAuthLost && TK.onAuthLost(err.message); }
      throw err;
    }
    return data;
  };

  // ------------------------------------------------------------ 진도표
  // cohort.schedule = [{ t: '창세기 1-9', s: 0|1 }, ...]  (s=1 쉬는 날)
  const DOW = ['일', '월', '화', '수', '목', '금', '토'];
  const sched = {
    cohort: null,
    set(c) { this.cohort = c; this._start = c ? Date.UTC(+c.start_date.slice(0, 4), +c.start_date.slice(5, 7) - 1, +c.start_date.slice(8, 10)) : 0; },
    get total() { return this.cohort ? this.cohort.total_days : 0; },
    isRest(d) { const x = this.cohort.schedule[d - 1]; return !!(x && Number(x.s) === 1); },
    text(d) { const x = this.cohort.schedule[d - 1]; return x ? x.t : ''; },
    date(d) { return new Date(this._start + (d - 1) * 86400000); },
    md(d) { const t = this.date(d); return (t.getUTCMonth() + 1) + '/' + t.getUTCDate(); },
    mdK(d) { const t = this.date(d); return (t.getUTCMonth() + 1) + '월' + t.getUTCDate() + '일'; },
    dow(d) { return DOW[this.date(d).getUTCDay()]; },
    // 한국 시간 기준 오늘이 몇 일차인지(범위 밖이면 1 또는 마지막 날)
    today() {
      const now = new Date(Date.now() + 9 * 3600000);
      const t = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
      const d = Math.floor((t - this._start) / 86400000) + 1;
      return Math.min(Math.max(d, 1), this.total);
    },
    started() { return Date.now() + 9 * 3600000 >= this._start; },
    // 쉬는 날이면 직전 읽기일
    readingDay(d) { let r = Math.min(Math.max(d, 1), this.total); while (r > 1 && this.isRest(r)) r--; return r; },
    // 1~d 사이 읽기일 수
    readingCount(d) { let n = 0; for (let i = 1; i <= d; i++) if (!this.isRest(i)) n++; return n; },
    readingDays(d) { const a = []; for (let i = 1; i <= d; i++) if (!this.isRest(i)) a.push(i); return a; }
  };
  TK.sched = sched;

  // ------------------------------------------------------------ 통계 (서버 tk_overview 와 같은 정의)
  //   대상 인원 = 참여 중 + 미확인 (중도 포기 제외)
  const isTarget = m => m.status !== 'dropped';
  const has = (m, d) => m.c.charCodeAt(d - 1) === 49;
  const ones = (m, R) => { let n = 0; for (let i = 0; i < R; i++) if (m.c.charCodeAt(i) === 49) n++; return n; };
  const missed = (m, R) => { const a = []; for (let d = 1; d <= R; d++) if (!sched.isRest(d) && !has(m, d)) a.push(d); return a; };
  function groupStats(members, R) {
    const rd = sched.readingCount(R);
    const s = { initial: members.length, active: 0, unknown: 0, dropped: 0, target: 0, done_ref: 0, cum: 0, cum_all: 0, behind: 0, behind3: 0, rd };
    for (const m of members) {
      const o = ones(m, R);
      s.cum_all += o;
      s[m.status]++;
      if (!isTarget(m)) continue;
      s.target++;
      s.cum += o;
      if (has(m, R)) s.done_ref++;
      if (o < rd) s.behind++;
      if (o <= rd - 3) s.behind3++;
    }
    return s;
  }
  function addStats(a, b) {
    for (const k of ['initial', 'active', 'unknown', 'dropped', 'target', 'done_ref', 'cum', 'cum_all', 'behind', 'behind3']) a[k] = (a[k] || 0) + (b[k] || 0);
    a.rd = b.rd;
    return a;
  }
  // 지표 4종(%)
  const rates = s => ({
    ref: pct(s.done_ref, s.target),                       // 기준일 완료율
    part: pct(s.cum, s.target * s.rd),                    // 참여자 통독률
    all: pct(s.cum_all, s.initial * s.rd),                // 전체 대비 통독률
    keep: pct(s.target, s.initial)                        // 유지율
  });
  TK.stats = { isTarget, has, ones, missed, groupStats, addStats, rates };

  TK.STATUS = { active: '참여 중', unknown: '미확인', dropped: '중도 포기' };
  TK.ROLE = { leader: '조장', part: '파트장', exec: '간부', super: '최고 관리자' };

  // 빠진 일차 요약: "1,2,4일차" / 6개 이상이면 "1,2,4,5,6일차 외 2일"
  TK.missText = a => (a.length <= 5 ? a.join(',') + '일차' : a.slice(0, 5).join(',') + '일차 외 ' + (a.length - 5) + '일');

  // ------------------------------------------------------------ 토스트·시트·복사
  let toastTimer = null;
  TK.toast = msg => {
    let el = $('#toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  };

  // 아래에서 올라오는 시트. html 을 넣고, 닫을 때 onClose 호출
  TK.sheet = (html, opts) => {
    TK.closeSheet();
    const wrap = document.createElement('div');
    wrap.className = 'sheet-wrap';
    wrap.innerHTML = '<div class="sheet-dim" data-act="sheet-close"></div><div class="sheet' + (opts && opts.wide ? ' wide' : '') + '" role="dialog" aria-modal="true">' +
      '<button class="sheet-x" data-act="sheet-close" aria-label="닫기">✕</button>' + html + '</div>';
    document.body.appendChild(wrap);
    document.body.classList.add('no-scroll');
    wrap._onClose = opts && opts.onClose;
    const first = wrap.querySelector('[autofocus]');
    if (first) setTimeout(() => first.focus(), 30);
    return wrap.querySelector('.sheet');
  };
  TK.closeSheet = () => {
    const w = $('.sheet-wrap');
    if (!w) return;
    const cb = w._onClose;
    w.remove();
    document.body.classList.remove('no-scroll');
    if (cb) cb();
  };

  TK.copy = async (text, okMsg) => {
    try {
      await navigator.clipboard.writeText(text);
      TK.toast(okMsg || '복사했어요');
    } catch (_) {
      // 클립보드 권한이 없으면 직접 복사할 수 있게 보여 준다
      TK.sheet('<h3>복사할 내용</h3><p class="hint">아래 내용을 길게 눌러 전체 선택 후 복사해 주세요.</p><textarea class="copy-area" readonly>' + esc(text) + '</textarea>');
      const ta = $('.copy-area');
      if (ta) { ta.focus(); ta.select(); }
    }
  };

  TK.download = (filename, text, mime) => {
    const blob = new Blob(['\ufeff' + text], { type: (mime || 'text/csv') + ';charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  };
  TK.csv = rows => rows.map(r => r.map(v => {
    let s = String(v == null ? '' : v);
    // 엑셀이 수식으로 실행하지 않도록 =,+,-,@ 로 시작하는 글자는 앞에 ' 를 붙인다(숫자는 그대로)
    if (/^[=+\-@]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }).join(',')).join('\r\n');

  TK.confirm = (msg, okLabel) => new Promise(resolve => {
    let done = false;
    const el = TK.sheet('<h3>확인</h3><p class="confirm-msg">' + esc(msg).replace(/\n/g, '<br>') + '</p>' +
      '<div class="row-btns"><button class="btn" data-act="sheet-close">취소</button><button class="btn key" id="confirmOk">' + esc(okLabel || '확인') + '</button></div>',
      { onClose: () => { if (!done) resolve(false); } });
    $('#confirmOk', el).addEventListener('click', () => { done = true; TK.closeSheet(); resolve(true); });
  });

  // 임시 비밀번호 안내
  TK.showPassword = (loginId, password, note) => {
    TK.sheet('<h3>임시 비밀번호</h3><p class="hint">' + esc(note || '이 창을 닫으면 다시 볼 수 없어요. 본인에게만 개별로 전달해 주세요.') + '</p>' +
      '<div class="pw-box"><div><span class="quiet">아이디</span><b>' + esc(loginId) + '</b></div><div><span class="quiet">임시 비밀번호</span><b class="mono">' + esc(password) + '</b></div></div>' +
      '<div class="row-btns"><button class="btn key" data-act="copy" data-text="' + esc('아이디: ' + loginId + '\n임시 비밀번호: ' + password + '\n(첫 로그인 때 새 비밀번호로 바꿔 주세요)') + '">전달용 문구 복사</button></div>');
  };

  TK.fmtTime = iso => {
    if (!iso) return '-';
    const d = new Date(iso);
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  };
})();
