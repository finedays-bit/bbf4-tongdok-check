// 앱 뼈대: 로그인·비밀번호 변경·머리말·화면 전환·공통 이벤트
(() => {
  'use strict';
  const TK = window.TK;
  const { $, esc, sched } = TK;
  const view = () => $('#view');

  TK.me = null; TK.cohort = null; TK.cohorts = []; TK.parts = []; TK.viewCohortId = null; TK.currentView = null;
  TK.cohortParam = () => TK.viewCohortId || null;
  TK.partName = no => { const p = TK.parts.find(x => x.no === no); return (p && p.name) || no + '파트'; };
  const isExec = () => TK.me && (TK.me.role === 'exec' || TK.me.role === 'super');

  // ------------------------------------------------------------ 머리말
  TK.setHeader = h => {
    $('#hTitle').textContent = h.title || '';
    $('#hSub').textContent = h.sub || '';
    const back = $('#hBack');
    back.hidden = !h.back;
    if (h.back) back.setAttribute('href', h.back);
    document.title = (h.title ? h.title + ' · ' : '') + (TK.CFG.APP_NAME || '성경통독 체크표');
  };
  function paintSync(status) {
    const el = $('#sync');
    if (!el) return;
    const n = TK.saver.pending.size;
    el.className = 'sync ' + status;
    $('#syncText').textContent = status === 'ok' ? '저장됨' : status === 'saving' ? '저장 중…' : '연결 안 됨 · ' + n + '건은 이 기기에 보관 중';
  }
  TK.saver.listeners.push(paintSync);

  // ------------------------------------------------------------ 로그인
  function showShell(on) { $('#top').hidden = !on; $('#syncbar').hidden = !on; }
  function loginScreen(msg) {
    TK.currentView = null;
    // 이전 사용자의 화면 상태·데이터가 다음 로그인에 남지 않게 비운다
    Object.keys(TK.views).forEach(k => { TK.views[k].s = null; });
    TK.cohort = null; TK.cohorts = []; TK.parts = [];
    showShell(false);
    document.title = TK.CFG.APP_NAME || '성경통독 체크표';
    if (!TK.configured()) {
      view().innerHTML = '<section class="card login"><h1>' + esc(TK.CFG.APP_NAME || '성경통독 체크표') + '</h1><p class="form-err">아직 서버 연결 설정이 없어요.</p>' +
        '<p class="hint"><span class="mono">v2/config.js</span> 파일에 Supabase 주소와 anon 키를 넣어 주세요. 자세한 순서는 <span class="mono">v2/README.md</span>에 있습니다.</p></section>';
      return;
    }
    view().innerHTML = '<section class="card login"><h1>' + esc(TK.CFG.APP_NAME || '성경통독 체크표') + '</h1><p class="hint">조장·파트장·간부 전용입니다. 받은 아이디와 비밀번호로 로그인해 주세요.</p>' +
      '<form id="loginForm" class="form"><label>아이디<input class="field" name="id" autocomplete="username" autocapitalize="off" spellcheck="false" required autofocus></label>' +
      '<label>비밀번호<input class="field" name="pw" type="password" autocomplete="current-password" required></label>' +
      '<p class="form-err" id="loginErr" role="alert">' + esc(msg || '') + '</p><button class="btn key wide">로그인</button></form>' +
      '<p class="hint">비밀번호를 잊었다면 조장은 파트장에게, 파트장은 간부에게 초기화를 요청해 주세요.</p></section>';
    $('#loginForm').addEventListener('submit', async ev => {
      ev.preventDefault();
      const f = ev.target, btn = f.querySelector('button'), err = $('#loginErr');
      btn.disabled = true; err.textContent = '';
      try {
        const r = await TK.api('tk_login', { p_login_id: f.id.value, p_password: f.pw.value }, true);
        if (!r.ok) { err.textContent = r.error; btn.disabled = false; f.pw.select(); return; }
        TK.setToken(r.token);
        TK.tempPw = r.me.must_change ? f.pw.value : null;
        await TK.boot();
      } catch (e) { err.textContent = e.message; btn.disabled = false; }
    });
  }
  TK.onAuthLost = msg => { TK.me = null; TK.closeSheet(); loginScreen(msg); };

  function passwordScreen(forced) {
    TK.currentView = null;
    showShell(!forced);
    if (!forced) TK.setHeader({ title: '비밀번호 변경', sub: TK.me.login_id, back: '#/' });
    view().innerHTML = '<section class="card login">' + (forced ? '<h1>새 비밀번호 정하기</h1><p class="hint">임시 비밀번호로 로그인했어요. 계속하려면 본인만 아는 새 비밀번호를 정해 주세요.</p>' : '') +
      '<form id="pwForm" class="form">' + (forced && TK.tempPw ? '' : '<label>현재 비밀번호<input class="field" name="old" type="password" autocomplete="current-password" required></label>') +
      '<input type="text" name="username" autocomplete="username" value="' + esc(TK.me.login_id) + '" hidden>' +
      '<label>새 비밀번호 <span class="quiet">(8자 이상)</span><input class="field" name="pw" type="password" autocomplete="new-password" minlength="8" required autofocus></label>' +
      '<label>새 비밀번호 확인<input class="field" name="pw2" type="password" autocomplete="new-password" minlength="8" required></label>' +
      '<p class="form-err" id="pwErr" role="alert"></p><button class="btn key wide">비밀번호 저장</button></form>' +
      (forced ? '<button class="link block" data-act="logout">다른 계정으로 로그인</button>' : '') + '</section>';
    $('#pwForm').addEventListener('submit', async ev => {
      ev.preventDefault();
      const f = ev.target, err = $('#pwErr'), btn = f.querySelector('button');
      if (f.pw.value !== f.pw2.value) { err.textContent = '새 비밀번호 두 칸이 서로 달라요'; return; }
      btn.disabled = true;
      try {
        await TK.api('tk_change_password', { p_old: f.old ? f.old.value : TK.tempPw, p_new: f.pw.value });
        TK.tempPw = null;
        TK.toast('비밀번호를 바꿨어요');
        // 임시 비밀번호 상태에서는 서버가 기수·파트 정보를 주지 않으므로 다시 받아 온다
        if (location.hash === '#/pw') history.replaceState(null, '', location.pathname + location.search);
        await TK.boot();
      } catch (e) { err.textContent = e.message; btn.disabled = false; }
    });
  }

  // ------------------------------------------------------------ 시작·화면 전환
  // silent=true 면 내 정보·파트 목록만 새로 받고 화면은 다시 그리지 않는다
  TK.boot = async silent => {
    if (!TK.token || !TK.configured()) { loginScreen(); return; }
    if (!TK.me) view().innerHTML = '<div class="card loading">불러오는 중…</div>';
    let data;
    try {
      data = await TK.api('tk_me', { p_cohort_id: TK.cohortParam() });
    } catch (e) {
      if (e.status === 401) return;
      showShell(false);
      view().innerHTML = '<section class="card login"><h1>' + esc(TK.CFG.APP_NAME || '') + '</h1><p class="form-err">' + esc(e.message) + '</p>' +
        '<div class="row-btns"><button class="btn key" data-act="retryboot">다시 시도</button><button class="btn" data-act="logout">로그아웃</button></div></section>';
      return;
    }
    const first = !TK.me;
    TK.me = data.me; TK.cohort = data.cohort; TK.cohorts = data.cohorts || []; TK.parts = data.parts || [];
    sched.set(TK.cohort);
    if (first) TK.saver.load();
    if (!silent) route();
  };

  function home() {
    const me = TK.me;
    if (me.role === 'leader') return '#/g/' + me.part_no + '/' + me.group_no;
    if (me.role === 'part') return '#/p/' + me.part_no;
    return '#/x';
  }
  function route() {
    if (!TK.me) return;
    if (TK.me.must_change) { passwordScreen(true); return; }
    const parts = (location.hash || '').replace(/^#\/?/, '').split('/').filter(Boolean);
    const me = TK.me;
    TK.closeSheet();
    window.scrollTo(0, 0);
    if (parts[0] === 'pw') { passwordScreen(false); return; }
    showShell(true);
    paintSync(TK.saver.status);
    let v = null, params = null;
    if (parts[0] === 'g' && TK.cohort) {
      const p = Number(parts[1]), g = Number(parts[2]);
      if (isExec() || (me.role === 'part' && me.part_no === p) || (me.role === 'leader' && me.part_no === p && me.group_no === g)) { v = TK.views.group; params = { partNo: p, groupNo: g }; }
    } else if (parts[0] === 'p' && TK.cohort) {
      const p = Number(parts[1]);
      if (isExec() || (me.role === 'part' && me.part_no === p)) { v = TK.views.part; params = { partNo: p }; }
    } else if (parts[0] === 'x' && isExec()) { v = TK.views.exec; params = {}; }
    if (!v) {
      if (!TK.cohort && !isExec()) {
        TK.setHeader({ title: TK.CFG.APP_NAME || '', sub: '' });
        view().innerHTML = '<div class="card empty">진행 중인 기수가 없어요. 간부에게 문의해 주세요.</div>';
        return;
      }
      if (location.hash !== home()) { location.replace(home()); return; }
      view().innerHTML = '<div class="card empty">볼 수 있는 화면이 없어요.</div>';
      return;
    }
    TK.currentView = v;
    v.render(view(), params);
  }
  window.addEventListener('hashchange', route);

  function menuSheet() {
    const me = TK.me;
    TK.sheet('<h3>' + esc(me.name || me.login_id) + '</h3><p class="hint"><span class="mono">' + esc(me.login_id) + '</span> · ' + TK.ROLE[me.role] +
      (me.part_no ? ' · ' + me.part_no + '파트' + (me.group_no ? ' ' + me.group_no + '조' : '') : '') + (TK.cohort ? ' · ' + esc(TK.cohort.name) : '') + '</p>' +
      '<div class="menu">' + (isExec() ? '<a class="btn" href="#/x" data-act="sheet-close">전체 대시보드</a>' : '') +
      '<a class="btn" href="#/pw" data-act="sheet-close">비밀번호 변경</a><button class="btn" data-act="logout">로그아웃</button></div>');
  }
  async function logout() {
    const pending = TK.saver.pending.size;
    if (pending && !(await TK.confirm('아직 서버에 저장되지 않은 체크가 ' + pending + '건 있어요.\n로그아웃해도 이 기기에 보관되며, 같은 계정으로 다시 로그인하면 이어서 저장됩니다.', '로그아웃'))) return;
    try { await TK.api('tk_logout', {}); } catch (_) { /* 서버에 닿지 않아도 기기에서는 로그아웃 */ }
    TK.setToken(''); TK.me = null; TK.viewCohortId = null;
    TK.closeSheet();
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    loginScreen();
  }

  // ------------------------------------------------------------ 공통 이벤트
  document.addEventListener('click', ev => {
    const el = ev.target.closest('[data-act]');
    if (!el || el.disabled) return;
    const act = el.dataset.act;
    if (act === 'sheet-close') { TK.closeSheet(); return; }
    if (act === 'copy') { TK.copy(el.dataset.text); return; }
    if (act === 'menu') { menuSheet(); return; }
    if (act === 'logout') { logout(); return; }
    if (act === 'retryboot') { TK.boot(); return; }
    if (act === 'refresh') {
      TK.saver.flush();
      if (TK.currentView && TK.currentView.reload) { TK.currentView.reload().then(() => TK.toast('새로 받았어요')); }
      return;
    }
    if (TK.currentView && TK.currentView.onAction) TK.currentView.onAction(act, el, ev);
  });
  document.addEventListener('input', ev => { if (TK.currentView && TK.currentView.onInput) TK.currentView.onInput(ev.target); });
  document.addEventListener('change', ev => { if (TK.currentView && TK.currentView.onChange) TK.currentView.onChange(ev.target); });
  document.addEventListener('keydown', ev => { if (ev.key === 'Escape') TK.closeSheet(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !TK.me) return;
    TK.saver.flush();
    if (TK.currentView && TK.currentView.tick) TK.currentView.tick();
  });
  setInterval(() => { if (document.visibilityState === 'visible' && TK.me && TK.currentView && TK.currentView.tick) TK.currentView.tick(); }, 60000);
  let rz = null;
  window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (TK.currentView && TK.currentView.onResize) TK.currentView.onResize(); }, 150); });

  TK.boot();
})();
