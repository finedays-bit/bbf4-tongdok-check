// 간부 화면: 전체 현황(파트별 통독률·그래프) / 취합 현황 / 운영(기수·명단·계정·이전 데이터·기록)
(() => {
  'use strict';
  const TK = window.TK;
  const { $, esc, pct, sched, stats } = TK;

  const METRICS = { ref: '기준일 완료율', part: '참여자 통독률', all: '전체 대비 통독률', keep: '유지율' };

  // ------------------------------------------------------------ 표 붙여넣기/CSV 해석
  function parseTable(text) {
    text = text.replace(/\r\n?/g, '\n').replace(/^\ufeff/, '');
    const delim = text.includes('\t') ? '\t' : ',';
    const rows = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
      } else if (ch === '"' && cell === '') q = true;
      else if (ch === delim) { row.push(cell.trim()); cell = ''; }
      else if (ch === '\n') { row.push(cell.trim()); rows.push(row); row = []; cell = ''; }
      else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell.trim()); rows.push(row); }
    return rows.filter(r => r.some(c => c !== ''));
  }
  const FIELDS = [
    ['part', '파트', /파트|part/i], ['group', '조', /^(소속\s*)?조(\s*번호)?$|group/i], ['name', '이름', /이름|성명|name/i],
    ['code', '고유번호', /고유|code|조번|id/i], ['leader', '조장 여부', /조장|직분|직책|역할|구분|leader/i], ['status', '상태', /상태|status/i]
  ];
  const num = v => { const m = String(v || '').match(/\d+/); return m ? Number(m[0]) : null; };
  const isLeader = v => /조장|^(y|yes|o|○|●|v|1|true|예)$/i.test(String(v || '').trim());
  const toStatus = v => { v = String(v || ''); return /포기|중단|탈락|하차/.test(v) ? 'dropped' : /참여|확정|진행/.test(v) ? 'active' : /미확인/.test(v) ? 'unknown' : undefined; };

  const view = {
    s: null,
    async render(root, params) {
      this.s = this.s || { tab: 'over', ref: null, ov: null, metric: 'part', sort: 'no', cmp: '', imp: null, issued: null, accPart: '', accounts: null, logs: null };
      if (params.tab) this.s.tab = params.tab;
      this.root = root;
      if (!TK.cohort) this.s.tab = 'admin';
      if (this.s.ref == null && TK.cohort) this.s.ref = sched.readingDay(sched.today());
      this.paint();
      if (TK.cohort && this.s.tab !== 'admin') await this.reload();
    },
    async reload() {
      const s = this.s;
      if (!TK.cohort) return;
      try {
        const ov = await TK.api('tk_overview', { p_cohort_id: TK.cohortParam(), p_ref_day: s.ref });
        s.ov = ov;
        s.ref = ov.ref_day;
        if (s.tab !== 'admin') this.paint();
      } catch (err) {
        if (err.status === 401) return;
        if (!s.ov) $('#execBody').innerHTML = '<div class="card error">' + esc(err.message) + ' <button class="btn" data-act="reload">다시 시도</button></div>';
        else if (!err.offline) TK.toast(err.message);
      }
    },
    paint() {
      const s = this.s;
      const tabs = [['over', '전체 현황'], ['collect', '취합 현황'], ['admin', '운영']];
      let h = '<nav class="tabs" role="tablist">' + tabs.map(x => '<button role="tab" aria-selected="' + (s.tab === x[0]) + '" class="' + (s.tab === x[0] ? 'on' : '') + '" data-act="tab" data-v="' + x[0] + '">' + x[1] + '</button>').join('') + '</nav>';
      h += '<div id="execBody">' + (s.tab === 'admin' ? this.tab_admin() : !TK.cohort ? '<div class="card empty">먼저 운영 탭에서 기수를 만들어 주세요.</div>' : !s.ov ? '<div class="card loading">불러오는 중…</div>' : this['tab_' + s.tab]()) + '</div>';
      this.root.innerHTML = h;
      const n = TK.parts.length;
      TK.setHeader({ title: (TK.CFG.ORG_NAME || '') + ' 전체 대시보드', sub: TK.cohort ? TK.cohort.name + (TK.cohort.active ? '' : ' (지난 기수 보기)') + ' · ' + n + '개 파트' : '기수 없음', back: null });
      if (s.tab === 'over' && s.ov) this.drawTrend();
      if (s.tab === 'admin') this.afterAdmin();
    },

    // ---------- 집계
    calc() {
      const ov = this.s.ov, map = new Map();
      for (const g of ov.groups) {
        const st = { initial: g.initial, active: g.active, unknown: g.unknown, dropped: g.dropped, target: g.active + g.unknown, done_ref: g.done_ref, cum: g.cum, cum_all: g.cum_all, behind: g.behind, behind3: g.behind3, rd: ov.reading_days };
        if (!map.has(g.part)) map.set(g.part, { no: g.part, name: g.part_name, groups: 0, st: {} });
        const p = map.get(g.part);
        p.groups++;
        stats.addStats(p.st, st);
      }
      const parts = Array.from(map.values()).sort((a, b) => a.no - b.no);
      const total = parts.reduce((a, p) => stats.addStats(a, p.st), {});
      total.rd = ov.reading_days;
      parts.forEach(p => { p.r = stats.rates(p.st); });
      return { parts, total };
    },
    refBar() {
      const s = this.s, today = sched.readingDay(sched.today());
      return '<section class="card"><div class="daynav"><button class="btn sq" data-act="ref" data-v="-1" aria-label="이전 읽기일">‹</button>' +
        '<div class="refnow"><b>기준 ' + s.ref + '일차</b><span>' + sched.mdK(s.ref) + '(' + sched.dow(s.ref) + ') · ' + esc(sched.text(s.ref)) + '</span></div>' +
        '<button class="btn sq" data-act="ref" data-v="1" aria-label="다음 읽기일">›</button></div>' +
        (s.ref !== today ? '<button class="link block" data-act="reftoday">오늘 기준(' + today + '일차)으로</button>' : '') + '</section>';
    },

    // ---------- 전체 현황
    tab_over() {
      const s = this.s, { parts, total } = this.calc();
      if (!parts.length) return '<div class="card empty">아직 등록된 명단이 없어요. 운영 탭에서 명단을 올려 주세요.</div>';
      const tr = stats.rates(total);
      let h = this.refBar();
      h += '<section class="card"><h2>전체 요약</h2>' + TK.views.part.tiles(total) +
        '<p class="hint">대상 인원 = 참여 중 + 미확인(중도 포기 제외). 통독률은 1~' + s.ref + '일차 읽기일 ' + total.rd + '일 기준입니다.</p></section>';
      const sorted = parts.slice().sort((a, b) => (s.sort === 'high' ? b.r[s.metric] - a.r[s.metric] : s.sort === 'low' ? a.r[s.metric] - b.r[s.metric] : 0) || a.no - b.no);
      h += '<section class="card"><h2>파트별 비교</h2><div class="filters">' +
        '<select class="field sm" id="metric" aria-label="지표">' + Object.keys(METRICS).map(k => '<option value="' + k + '"' + (k === s.metric ? ' selected' : '') + '>' + METRICS[k] + '</option>').join('') + '</select>' +
        '<select class="field sm" id="sort" aria-label="정렬">' + [['no', '파트 번호순'], ['high', '높은 순'], ['low', '낮은 순']].map(o => '<option value="' + o[0] + '"' + (o[0] === s.sort ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select></div>' +
        TK.chart.bars(sorted.map(p => ({ key: p.no, label: p.name || p.no + '파트', value: p.r[s.metric], note: '대상 ' + p.st.target + '명' })), { avg: tr[s.metric], act: 'openpart' }) +
        '<p class="hint">막대를 누르면 그 파트의 대시보드로 이동합니다.</p></section>';
      h += '<section class="card"><h2>일자별 완료율 추이</h2><div class="filters"><select class="field sm" id="cmp" aria-label="비교할 파트"><option value="">전체만 보기</option>' +
        parts.map(p => '<option value="' + p.no + '"' + (String(p.no) === s.cmp ? ' selected' : '') + '>' + esc(p.name || p.no + '파트') + ' 비교</option>').join('') + '</select></div><div id="trend" class="chart"></div></section>';
      h += '<section class="card"><div class="cardhead"><h2>파트별 표</h2><div><button class="btn" data-act="exportparts">요약 CSV</button> <button class="btn" data-act="exportall">전체 명단 CSV</button></div></div>' +
        '<div class="table-wrap"><table class="data"><thead><tr><th>파트</th><th>조</th><th>시작</th><th>대상</th><th>미확인</th><th>포기</th><th>기준일</th><th>참여자</th><th>전체 대비</th><th>유지율</th><th>밀림</th></tr></thead><tbody>' +
        parts.map(p => '<tr><th><button class="link" data-act="openpart" data-v="' + p.no + '">' + esc(p.name || p.no + '파트') + '</button></th><td>' + p.groups + '</td><td>' + p.st.initial + '</td><td>' + p.st.target + '</td><td>' + p.st.unknown + '</td><td>' + p.st.dropped +
          '</td><td>' + p.r.ref + '%</td><td>' + p.r.part + '%</td><td>' + p.r.all + '%</td><td>' + p.r.keep + '%</td><td>' + p.st.behind + '</td></tr>').join('') +
        '</tbody><tfoot><tr><th>전체</th><td>' + this.s.ov.groups.length + '</td><td>' + total.initial + '</td><td>' + total.target + '</td><td>' + total.unknown + '</td><td>' + total.dropped +
        '</td><td>' + tr.ref + '%</td><td>' + tr.part + '%</td><td>' + tr.all + '%</td><td>' + tr.keep + '%</td><td>' + total.behind + '</td></tr></tfoot></table></div></section>';
      return h;
    },
    drawTrend() {
      const s = this.s, ov = s.ov, { parts, total } = this.calc();
      const el = $('#trend');
      if (!el) return;
      const days = sched.readingDays(ov.ref_day);
      const sum = d => Object.keys(ov.daily).reduce((n, k) => n + (ov.daily[k][d - 1] || 0), 0);
      const series = [{ name: '전체', cls: s.cmp ? 's0' : 's1', values: days.map(d => pct(sum(d), total.target)) }];
      const cp = parts.find(p => String(p.no) === s.cmp);
      if (cp) series.push({ name: cp.name || cp.no + '파트', cls: 's1', values: days.map(d => pct((ov.daily[cp.no] || [])[d - 1] || 0, cp.st.target)) });
      TK.chart.line(el, days, series, { label: '일자별 완료율 추이', dayLabel: d => sched.md(d) + '(' + sched.dow(d) + ')' });
    },

    // ---------- 취합 현황
    tab_collect() {
      const ov = this.s.ov, { parts, total } = this.calc();
      if (!parts.length) return '<div class="card empty">아직 등록된 명단이 없어요.</div>';
      const pending = ov.groups.filter(g => g.unknown > 0).sort((a, b) => b.unknown - a.unknown || a.part - b.part || a.group - b.group);
      const silent = ov.groups.filter(g => g.cum_all === 0 && g.initial > 0);
      const confirmed = total.initial - total.unknown;
      let h = '<section class="card"><h2>명단 확정 진행</h2><div class="tiles">' +
        '<div class="tile"><span>확정 완료</span><b>' + pct(confirmed, total.initial) + '%</b><small>' + confirmed + ' / ' + total.initial + '명</small></div>' +
        '<div class="tile"><span>미확인</span><b>' + total.unknown + '명</b><small>' + pending.length + '개 조에 남음</small></div>' +
        '<div class="tile"><span>중도 포기</span><b>' + total.dropped + '명</b><small>유지율 ' + pct(total.target, total.initial) + '%</small></div></div>' +
        '<p class="hint">조장이 조원마다 참여 중 / 중도 포기를 정하면 확정으로 집계됩니다.</p>' +
        TK.chart.bars(parts.map(p => ({ key: p.no, label: p.name || p.no + '파트', value: pct(p.st.initial - p.st.unknown, p.st.initial), note: '미확인 ' + p.st.unknown + '명' })), { act: 'openpart' }) + '</section>';
      h += '<section class="card"><h2>미확인이 남은 조 <small>' + pending.length + '개</small></h2>' + (pending.length ? '<ul class="rows">' + pending.slice(0, 100).map(g =>
        '<li class="mrow"><button class="mmain" data-act="opengroup" data-p="' + g.part + '" data-g="' + g.group + '"><span class="mname">' + esc(g.part_name || g.part + '파트') + ' ' + g.group + '조</span>' +
        '<span class="mmeta">시작 ' + g.initial + '명 · 포기 ' + g.dropped + '명</span></button><span class="tag amber">미확인 ' + g.unknown + '</span></li>').join('') + '</ul>' +
        (pending.length > 100 ? '<p class="hint">많은 순으로 100개 조만 표시했어요.</p>' : '') : '<p class="empty">모든 조가 확정을 마쳤어요.</p>') + '</section>';
      h += '<section class="card"><h2>아직 체크가 없는 조 <small>' + silent.length + '개</small></h2>' + (silent.length ? '<ul class="rows">' + silent.slice(0, 100).map(g =>
        '<li class="mrow"><button class="mmain" data-act="opengroup" data-p="' + g.part + '" data-g="' + g.group + '"><span class="mname">' + esc(g.part_name || g.part + '파트') + ' ' + g.group + '조</span>' +
        '<span class="mmeta">' + g.initial + '명</span></button><span class="tag gray">체크 0건</span></li>').join('') + '</ul>' : '<p class="empty">모든 조가 체크를 시작했어요.</p>') + '</section>';
      return h;
    },

    // ---------- 운영
    tab_admin() {
      const s = this.s, c = TK.cohort, isSuper = TK.me.role === 'super';
      const sec = (id, title, body, open) => '<details class="card acc" id="sec-' + id + '"' + (open ? ' open' : '') + '><summary><h2>' + title + '</h2></summary>' + body + '</details>';
      let h = '';
      // 기수
      let b = '<ul class="rows">' + (TK.cohorts.length ? TK.cohorts.map(x => '<li class="mrow"><span class="mmain"><span class="mname">' + esc(x.name) + (x.active ? '<span class="tag green">진행 중</span>' : '') +
        (c && c.id === x.id ? '<span class="tag plain">보는 중</span>' : '') + '</span><span class="mmeta">' + x.start_date + ' 시작 · ' + x.total_days + '일차</span></span>' +
        (c && c.id === x.id ? '' : '<button class="btn" data-act="viewcohort" data-v="' + x.id + '">보기</button>') +
        (x.active ? '' : '<button class="btn" data-act="activate" data-v="' + x.id + '" data-name="' + esc(x.name) + '">진행 기수로</button>') + '</li>').join('') : '<li class="empty">아직 기수가 없어요.</li>') + '</ul>';
      if (c) b += '<label class="checkline"><input type="checkbox" id="leaderStatus"' + (c.leader_can_set_status ? ' checked' : '') + '> 조장이 조원의 참여 상태(참여 중/중도 포기)를 직접 바꿀 수 있게 하기 <span class="quiet">(' + esc(c.name) + ')</span></label>';
      b += '<details class="sub"><summary>새 기수 만들기</summary><form id="cohortForm" class="form">' +
        '<label>기수 이름<input class="field" name="name" placeholder="예: 5기" required></label>' +
        '<label>고유번호 앞자리 <span class="quiet">(자동 고유번호: 앞자리+파트2자리+조2자리+번호2자리)</span><input class="field" name="prefix" placeholder="예: 5" maxlength="4"></label>' +
        '<label>통독 시작일<input class="field" type="date" name="start" required></label>' +
        '<label>진도표 <span class="quiet">(한 줄 = 하루, 시작일부터 순서대로. "주일" 또는 빈 줄은 쉬는 날)</span><textarea class="field" name="schedule" rows="8" placeholder="창세기 1-9&#10;창세기 10-18&#10;주일&#10;창세기 19-24"></textarea></label>' +
        (c ? '<button type="button" class="link" data-act="fillschedule">' + esc(c.name) + ' 본문을 시작일에 맞춰 채우기(일요일은 자동으로 쉬는 날)</button>' : '') +
        '<p class="form-err" id="cohortErr" role="alert"></p><div class="row-btns"><button class="btn key">기수 만들기</button></div></form></details>';
      h += sec('cohort', '기수', b, !c);
      if (!c) return h;

      // 명단
      b = '<p class="hint">엑셀·구글 시트에서 <b>제목 줄을 포함해</b> 범위를 복사해 붙여넣거나 CSV 파일을 고르세요. 이미 있는 조원의 체크는 유지되고, 새 사람 추가·이름 정정·조 이동만 반영됩니다. 명단에서 빠진 사람을 지우지는 않습니다.</p>' +
        '<textarea class="field" id="impText" rows="5" placeholder="파트&#9;조&#9;이름&#9;조장&#10;4&#9;1&#9;홍길동&#9;조장"></textarea>' +
        '<div class="row-btns"><label class="btn">CSV 파일 선택<input type="file" id="impFile" accept=".csv,.tsv,.txt,text/csv" hidden></label><button class="btn key" data-act="impparse">미리 보기</button></div><div id="impPreview"></div>';
      h += sec('roster', '명단 올리기 <small>' + esc(c.name) + '</small>', b);

      // 계정
      b = '<p class="hint">아이디는 자리에 묶입니다. 파트장 <span class="mono">p04</span>, 조장 <span class="mono">p04g01</span>(4파트 1조). 사람이 바뀌면 아이디는 그대로 두고 비밀번호만 초기화하세요.</p>' +
        '<div class="row-btns"><button class="btn key" data-act="genall">전체 파트 계정 일괄 발급(없는 것만)</button></div><div id="issued">' + this.issuedHtml() + '</div>' +
        '<h4>계정 목록</h4><div class="filters"><select class="field sm" id="accPart"><option value="">파트를 고르세요</option><option value="exec"' + (s.accPart === 'exec' ? ' selected' : '') + '>간부</option>' +
        TK.parts.map(p => '<option value="' + p.no + '"' + (String(p.no) === s.accPart ? ' selected' : '') + '>' + esc(p.name || p.no + '파트') + '</option>').join('') + '</select></div><div id="accList">' + this.accHtml() + '</div>' +
        '<details class="sub"><summary>계정 직접 만들기</summary><form id="accForm" class="form">' +
        '<label>역할<select class="field" name="role"><option value="leader">조장</option><option value="part">파트장</option>' + (isSuper ? '<option value="exec">간부</option><option value="super">최고 관리자</option>' : '') + '</select></label>' +
        '<label>아이디 <span class="quiet">(영문 소문자·숫자 3~30자)</span><input class="field" name="login" required autocomplete="off" autocapitalize="off"></label>' +
        '<label>이름(표시용)<input class="field" name="name" autocomplete="off"></label>' +
        '<div class="two"><label>파트 번호<input class="field" name="part" inputmode="numeric"></label><label>조 번호<input class="field" name="group" inputmode="numeric"></label></div>' +
        (isSuper ? '' : '<p class="hint">간부 계정은 최고 관리자만 만들 수 있어요.</p>') +
        '<p class="form-err" id="accErr" role="alert"></p><div class="row-btns"><button class="btn key">계정 만들기</button></div></form></details>';
      h += sec('accounts', '계정', b);

      // 이전 데이터
      b = '<p class="hint">기존 구글 시트(Apps Script) 체크를 옮깁니다. 웹 앱 주소를 넣고 불러오거나, 그 주소를 브라우저로 열어 나온 내용을 통째로 붙여넣으세요. 이미 있는 체크에 더하기만 하므로 여러 번 실행해도 안전합니다.</p>' +
        '<input class="field" id="legacyUrl" type="url" placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off">' +
        '<div class="row-btns"><button class="btn" data-act="legacyfetch">주소에서 불러오기</button></div>' +
        '<textarea class="field" id="legacyText" rows="4" placeholder=\'{"ok":true,"checks":{"4040600":[1,2,4]}}\'></textarea>' +
        '<label class="checkline"><input type="checkbox" id="legacyAdd" checked> 명단에 없는 고유번호는 이름 없이 자동 추가 <span class="quiet">(고유번호가 앞자리+파트2+조2+번호2 형식일 때)</span></label>' +
        '<div class="row-btns"><button class="btn key" data-act="legacyrun">가져오기</button></div><p id="legacyMsg" class="hint" role="status"></p>';
      h += sec('legacy', '이전 체크 가져오기', b);

      h += sec('logs', '최근 기록', '<div id="logList"><button class="btn" data-act="loadlogs">기록 불러오기</button></div>');
      return h;
    },
    afterAdmin() {
      const f = $('#cohortForm');
      if (f) f.addEventListener('submit', ev => { ev.preventDefault(); this.createCohort(ev.target); });
      const a = $('#accForm');
      if (a) a.addEventListener('submit', ev => { ev.preventDefault(); this.createAccount(ev.target); });
    },
    parseSchedule(text) {
      const lines = text.replace(/\r/g, '').split('\n');
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      return lines.map(l => { const t = l.trim(); const rest = !t || /^(주일|쉬는\s*날|휴식|쉼)$/.test(t); return { t: t || '쉬는 날', s: rest ? 1 : 0 }; });
    },
    async createCohort(f) {
      const schedule = this.parseSchedule(f.schedule.value);
      const err = $('#cohortErr');
      if (!schedule.length) { err.textContent = '진도표를 한 줄 이상 넣어 주세요'; return; }
      if (!(await TK.confirm(f.name.value.trim() + ' · ' + f.start.value + ' 시작 · ' + schedule.length + '일차(쉬는 날 ' + schedule.filter(x => x.s).length + '일)로 만들까요?', '만들기'))) return;
      try {
        const r = await TK.api('tk_cohort_save', { p_cohort: { name: f.name.value.trim(), code_prefix: f.prefix.value.trim(), start_date: f.start.value, schedule } });
        TK.toast('기수를 만들었어요');
        TK.viewCohortId = r.id;
        await TK.boot();
      } catch (e) { err.textContent = e.message; }
    },
    fillSchedule() {
      const f = $('#cohortForm');
      if (!f.start.value) { $('#cohortErr').textContent = '먼저 통독 시작일을 넣어 주세요'; return; }
      const texts = TK.cohort.schedule.filter(x => Number(x.s) !== 1).map(x => x.t);
      const start = new Date(f.start.value + 'T00:00:00Z');
      const out = [];
      for (let i = 0, k = 0; k < texts.length; i++) {
        const day = new Date(start.getTime() + i * 86400000).getUTCDay();
        out.push(day === 0 ? '주일' : texts[k++]);
      }
      f.schedule.value = out.join('\n');
      $('#cohortErr').textContent = '';
      TK.toast(out.length + '일차로 채웠어요');
    },

    // 명단 미리 보기
    impParse() {
      const text = $('#impText').value;
      const rows = parseTable(text);
      const box = $('#impPreview');
      if (!rows.length) { box.innerHTML = '<p class="form-err">붙여넣은 내용이 없어요.</p>'; return; }
      const hasHeader = rows[0].some(c => /이름|성명|name|파트|조장/i.test(c));
      const width = Math.max.apply(null, rows.map(r => r.length));
      const map = {};
      if (hasHeader) FIELDS.forEach(f => { const i = rows[0].findIndex(c => f[2].test(c.replace(/\s/g, ''))); if (i >= 0 && !Object.values(map).includes(i)) map[f[0]] = i; });
      this.s.imp = { rows, hasHeader, width, map, fixedPart: '' };
      this.impPaint();
    },
    impRows() {
      const im = this.s.imp, out = [], bad = [];
      const body = im.hasHeader ? im.rows.slice(1) : im.rows;
      const col = (r, k) => (im.map[k] == null ? '' : (r[im.map[k]] || ''));
      body.forEach((r, i) => {
        const part = im.map.part == null ? num(im.fixedPart) : num(col(r, 'part'));
        const group = num(col(r, 'group'));
        const name = col(r, 'name'), code = col(r, 'code').replace(/\s/g, '');
        if (!name && !code) return;
        if (!part || !group) { bad.push(i + (im.hasHeader ? 2 : 1)); return; }
        const row = { part, group, name };
        if (code) row.code = code;
        if (im.map.leader != null) row.leader = isLeader(col(r, 'leader'));
        const st = im.map.status != null ? toStatus(col(r, 'status')) : undefined;
        if (st) row.status = st;
        out.push(row);
      });
      return { out, bad };
    },
    impPaint() {
      const im = this.s.imp, box = $('#impPreview');
      const colName = i => (im.hasHeader ? (im.rows[0][i] || (i + 1) + '열') : (i + 1) + '열' + (im.rows[0][i] ? ' (' + im.rows[0][i].slice(0, 8) + ')' : ''));
      const sel = f => '<label>' + f[1] + '<select class="field sm" data-map="' + f[0] + '"><option value="">(없음)</option>' +
        Array.from({ length: im.width }, (_, i) => '<option value="' + i + '"' + (im.map[f[0]] === i ? ' selected' : '') + '>' + esc(colName(i)) + '</option>').join('') + '</select></label>';
      const { out, bad } = this.impRows();
      const byPart = {};
      out.forEach(r => { byPart[r.part] = (byPart[r.part] || 0) + 1; });
      const groups = new Set(out.map(r => r.part + '-' + r.group)).size;
      let h = '<h4>열 연결</h4><div class="mapgrid">' + FIELDS.map(sel).join('') + '</div>' +
        (im.map.part == null ? '<label>파트 열이 없으면 파트 번호를 직접 입력<input class="field sm" id="fixedPart" inputmode="numeric" value="' + esc(im.fixedPart) + '" placeholder="예: 4"></label>' : '') +
        '<label class="checkline"><input type="checkbox" id="impHeader"' + (im.hasHeader ? ' checked' : '') + '> 첫 줄은 제목</label>';
      h += '<h4>확인</h4><p><b>' + out.length + '명</b> · ' + Object.keys(byPart).length + '개 파트 · ' + groups + '개 조' + (im.map.leader != null ? ' · 조장 ' + out.filter(r => r.leader).length + '명' : '') + '</p>';
      if (bad.length) h += '<p class="form-err">파트·조 번호를 읽지 못해 건너뛰는 줄 ' + bad.length + '개: ' + bad.slice(0, 12).join(', ') + (bad.length > 12 ? ' …' : '') + '</p>';
      if (out.length) {
        h += '<div class="table-wrap"><table class="data"><thead><tr><th>파트</th><th>조</th><th>이름</th><th>고유번호</th><th>조장</th><th>상태</th></tr></thead><tbody>' +
          out.slice(0, 8).map(r => '<tr><td>' + r.part + '</td><td>' + r.group + '</td><td>' + esc(r.name) + '</td><td>' + esc(r.code || '(자동)') + '</td><td>' + (r.leader ? '조장' : '') + '</td><td>' + (r.status ? TK.STATUS[r.status] : '') + '</td></tr>').join('') +
          '</tbody></table></div>' + (out.length > 8 ? '<p class="hint">앞의 8명만 보여 드려요.</p>' : '') +
          '<div class="row-btns"><button class="btn key" data-act="imprun">' + out.length + '명 올리기</button></div>';
      }
      box.innerHTML = h + '<p id="impMsg" class="hint" role="status"></p>';
    },
    async impRun() {
      const { out } = this.impRows();
      if (!out.length) return;
      if (!(await TK.confirm(TK.cohort.name + '에 ' + out.length + '명을 올릴까요?\n기존 체크는 그대로 유지됩니다.', '올리기'))) return;
      const msg = $('#impMsg'), sum = { inserted: 0, updated: 0, moved: 0, unchanged: 0 };
      try {
        for (let i = 0; i < out.length; i += 500) {
          msg.textContent = '올리는 중… ' + Math.min(i + 500, out.length) + ' / ' + out.length;
          const r = await TK.api('tk_import_members', { p_cohort_id: TK.cohort.id, p_rows: out.slice(i, i + 500) });
          for (const k in sum) sum[k] += r[k] || 0;
        }
        await TK.boot(true);
        const m = $('#impMsg');
        const text = '완료: 새로 추가 ' + sum.inserted + '명 · 정보 수정 ' + sum.updated + '명 · 조 이동 ' + sum.moved + '명 · 변동 없음 ' + sum.unchanged + '명';
        if (m) m.textContent = text;
        TK.toast(text);
      } catch (e) { msg.textContent = '실패: ' + e.message + ' (이미 올라간 부분은 유지됩니다. 다시 올려도 중복되지 않아요.)'; }
    },

    // 계정
    issuedHtml() {
      const list = this.s.issued;
      if (!list) return '';
      if (!list.length) return '<p class="hint">새로 발급할 계정이 없어요(모든 자리에 계정이 이미 있습니다).</p>';
      return '<div class="issued"><p><b>새 계정 ' + list.length + '개</b> — 임시 비밀번호는 지금만 볼 수 있어요. 파일로 저장한 뒤 <b>파트별로 나눠 개별 전달</b>해 주세요(단체방 공유 금지).</p>' +
        '<div class="row-btns"><button class="btn key" data-act="issuedcsv">CSV 저장</button><button class="btn" data-act="issuedcopy">복사</button></div>' +
        '<div class="table-wrap"><table class="data"><thead><tr><th>파트</th><th>조</th><th>아이디</th><th>임시 비밀번호</th></tr></thead><tbody>' +
        list.slice(0, 400).map(a => '<tr><td>' + (a.part_no || '') + '</td><td>' + (a.group_no || (a.role === 'part' ? '파트장' : '')) + '</td><td class="mono">' + esc(a.login_id) + '</td><td class="mono">' + esc(a.password) + '</td></tr>').join('') +
        '</tbody></table></div></div>';
    },
    issuedRows() { return [['파트', '조', '역할', '아이디', '임시 비밀번호']].concat(this.s.issued.map(a => [a.part_no || '', a.group_no || '', TK.ROLE[a.role] || a.role, a.login_id, a.password])); },
    async genAll() {
      if (!TK.parts.length) { TK.toast('먼저 명단을 올려 주세요'); return; }
      if (!(await TK.confirm(TK.parts.length + '개 파트의 파트장·조장 계정을 발급할까요?\n이미 있는 계정은 그대로 두고 없는 자리만 만듭니다.', '발급'))) return;
      const box = $('#issued'), all = [];
      try {
        for (let i = 0; i < TK.parts.length; i++) {
          box.innerHTML = '<p class="hint">발급 중… ' + (i + 1) + ' / ' + TK.parts.length + '</p>';
          const r = await TK.api('tk_accounts_generate', { p_part_no: TK.parts[i].no });
          all.push.apply(all, r);
        }
      } catch (e) { TK.toast(e.message); }
      this.s.issued = all;
      box.innerHTML = this.issuedHtml();
    },
    accHtml() {
      const s = this.s;
      if (!s.accPart) return '';
      if (!s.accounts) return '<p class="loading">불러오는 중…</p>';
      const list = s.accounts.filter(a => (s.accPart === 'exec' ? a.role === 'exec' || a.role === 'super' : true));
      if (!list.length) return '<p class="empty">계정이 없어요.</p>';
      return '<ul class="rows">' + list.map(a => '<li class="mrow' + (a.active ? '' : ' off') + '"><span class="mmain"><span class="mname mono">' + esc(a.login_id) +
        '<span class="tag plain">' + (a.role === 'leader' ? a.group_no + '조장' : TK.ROLE[a.role]) + '</span>' + (a.must_change ? '<span class="tag amber">비밀번호 미변경</span>' : '') + (a.active ? '' : '<span class="tag gray">사용 중지</span>') + '</span>' +
        '<span class="mmeta">' + (a.name ? esc(a.name) + ' · ' : '') + '마지막 로그인 ' + TK.fmtTime(a.last_login_at) + '</span></span>' +
        (a.login_id === TK.me.login_id ? '' : '<button class="btn" data-act="resetpw" data-v="' + esc(a.login_id) + '">초기화</button><button class="btn" data-act="toggleacc" data-v="' + esc(a.login_id) + '" data-on="' + (a.active ? 1 : 0) + '">' + (a.active ? '중지' : '재개') + '</button>') + '</li>').join('') + '</ul>';
    },
    async loadAccounts() {
      const s = this.s;
      s.accounts = null;
      const box = $('#accList');
      if (box) box.innerHTML = this.accHtml();
      if (!s.accPart) return;
      try {
        s.accounts = await TK.api('tk_accounts', { p_part_no: s.accPart === 'exec' ? null : Number(s.accPart) });
        if ($('#accList')) $('#accList').innerHTML = this.accHtml();
      } catch (e) { TK.toast(e.message); }
    },
    async createAccount(f) {
      const err = $('#accErr');
      try {
        const r = await TK.api('tk_account_create', { p_login_id: f.login.value.trim(), p_role: f.role.value, p_name: f.name.value.trim(), p_part_no: num(f.part.value), p_group_no: num(f.group.value) });
        err.textContent = '';
        f.reset();
        TK.showPassword(r.login_id, r.password);
        if (this.s.accPart) this.loadAccounts();
      } catch (e) { err.textContent = e.message; }
    },

    // 이전 체크
    async legacyRun() {
      const msg = $('#legacyMsg');
      let data;
      try { data = JSON.parse($('#legacyText').value); } catch (_) { msg.textContent = '내용을 읽지 못했어요. 주소를 열어 나온 내용을 처음부터 끝까지 붙여넣어 주세요.'; return; }
      const checks = data && data.checks && typeof data.checks === 'object' ? data.checks : data;
      const codes = Object.keys(checks || {}).filter(k => Array.isArray(checks[k]));
      if (!codes.length) { msg.textContent = '가져올 체크가 없어요.'; return; }
      const total = codes.reduce((n, k) => n + checks[k].length, 0);
      if (!(await TK.confirm(TK.cohort.name + '에 ' + codes.length + '명 · 체크 ' + total + '건을 가져올까요?', '가져오기'))) return;
      const run = async list => {
        const sum = { members: 0, checks: 0, missing: [] };
        for (let i = 0; i < list.length; i += 300) {
          msg.textContent = '가져오는 중… ' + Math.min(i + 300, list.length) + ' / ' + list.length;
          const chunk = {};
          list.slice(i, i + 300).forEach(k => { chunk[k] = checks[k]; });
          const r = await TK.api('tk_import_checks', { p_cohort_id: TK.cohort.id, p_data: chunk });
          sum.members += r.members; sum.checks += r.checks; sum.missing.push.apply(sum.missing, r.missing);
        }
        return sum;
      };
      try {
        let sum = await run(codes), added = 0, still = sum.missing;
        if (sum.missing.length && $('#legacyAdd').checked) {
          const pre = TK.cohort.code_prefix || '';
          const rows = [];
          still = [];
          for (const code of sum.missing) {
            const rest = code.startsWith(pre) ? code.slice(pre.length) : '';
            if (/^\d{6}$/.test(rest)) rows.push({ part: Number(rest.slice(0, 2)), group: Number(rest.slice(2, 4)), name: '', code, leader: rest.slice(4) === '00' });
            else still.push(code);
          }
          for (let i = 0; i < rows.length; i += 500) await TK.api('tk_import_members', { p_cohort_id: TK.cohort.id, p_rows: rows.slice(i, i + 500) });
          added = rows.length;
          if (rows.length) { const again = await run(rows.map(r => r.code)); sum.members += again.members; sum.checks += again.checks; still = still.concat(again.missing); }
        }
        await TK.boot(true);
        const text = '완료: ' + sum.members + '명 · 체크 ' + sum.checks + '건 반영' + (added ? ' · 명단 자동 추가 ' + added + '명' : '') + (still.length ? ' · 명단에 없어 건너뜀 ' + still.length + '명(' + still.slice(0, 5).join(', ') + (still.length > 5 ? ' …' : '') + ')' : '');
        if ($('#legacyMsg')) $('#legacyMsg').textContent = text;
        TK.toast('가져오기를 마쳤어요');
      } catch (e) { msg.textContent = '실패: ' + e.message + ' (이미 반영된 부분은 유지됩니다. 다시 실행해도 중복되지 않아요.)'; }
    },
    async loadLogs() {
      const box = $('#logList');
      box.innerHTML = '<p class="loading">불러오는 중…</p>';
      const NAMES = { login: '로그인', check: '체크', status: '상태 변경', member_add: '조원 추가', member_edit: '조원 수정', member_delete: '조원 삭제', reset_password: '비밀번호 초기화', change_password: '비밀번호 변경',
        accounts_generate: '계정 일괄 발급', account_create: '계정 생성', account_update: '계정 수정', cohort_create: '기수 생성', cohort_update: '기수 수정', cohort_activate: '기수 전환', import_members: '명단 올리기', import_checks: '체크 가져오기' };
      try {
        const logs = await TK.api('tk_logs', { p_limit: 200 });
        box.innerHTML = '<div class="table-wrap"><table class="data"><thead><tr><th>시각</th><th>계정</th><th>작업</th><th>내용</th></tr></thead><tbody>' + logs.map(l => {
          const d = l.detail || {};
          const info = l.action === 'check' ? d.n + '건' : d.login_id || (d.part ? d.part + '파트' + (d.group ? ' ' + d.group + '조' : '') : '') || (d.to ? TK.STATUS[d.to] : '') || (d.inserted != null ? '추가 ' + d.inserted : '') || '';
          return '<tr><td>' + TK.fmtTime(l.at) + '</td><td class="mono">' + esc(l.login_id || '') + '</td><td>' + esc(NAMES[l.action] || l.action) + '</td><td>' + esc(info) + '</td></tr>';
        }).join('') + '</tbody></table></div><div class="row-btns"><button class="btn" data-act="loadlogs">새로고침</button></div>';
      } catch (e) { box.innerHTML = '<p class="form-err">' + esc(e.message) + '</p>'; }
    },
    async exportAll() {
      TK.toast('전체 명단을 모으는 중…');
      const R = sched.readingDay(sched.today()), rd = sched.readingCount(R), parts = [];
      try {
        for (const p of TK.parts) parts.push(await TK.api('tk_get_part', { p_part_no: p.no, p_cohort_id: TK.cohortParam() }));
        TK.download(TK.cohort.name + '_전체명단.csv', TK.csv(TK.rosterRows(parts, R, rd)));
      } catch (e) { TK.toast(e.message); }
    },

    async onAction(act, el) {
      const s = this.s, v = el.dataset.v;
      if (act === 'tab') { s.tab = v; this.paint(); if (v !== 'admin') this.reload(); }
      else if (act === 'ref') {
        let r = s.ref + Number(v);
        while (r >= 1 && r <= sched.total && sched.isRest(r)) r += Number(v);
        if (r >= 1 && r <= sched.total) { s.ref = r; this.paint(); this.reload(); }
      }
      else if (act === 'reftoday') { s.ref = sched.readingDay(sched.today()); this.paint(); this.reload(); }
      else if (act === 'openpart') location.hash = '#/p/' + v;
      else if (act === 'opengroup') location.hash = '#/g/' + el.dataset.p + '/' + el.dataset.g;
      else if (act === 'exportparts') {
        const { parts, total } = this.calc(), tr = stats.rates(total);
        const rows = [['파트', '조 수', '시작 인원', '대상 인원', '미확인', '중도 포기', '기준일 완료율(%)', '참여자 통독률(%)', '전체 대비 통독률(%)', '유지율(%)', '밀린 인원']]
          .concat(parts.map(p => [p.name || p.no + '파트', p.groups, p.st.initial, p.st.target, p.st.unknown, p.st.dropped, p.r.ref, p.r.part, p.r.all, p.r.keep, p.st.behind]))
          .concat([['전체', s.ov.groups.length, total.initial, total.target, total.unknown, total.dropped, tr.ref, tr.part, tr.all, tr.keep, total.behind]]);
        TK.download(TK.cohort.name + '_파트별요약_' + s.ref + '일차.csv', TK.csv(rows));
      }
      else if (act === 'exportall') this.exportAll();
      else if (act === 'viewcohort') { TK.viewCohortId = Number(v); s.ov = null; s.ref = null; await TK.boot(); }
      else if (act === 'activate') {
        if (await TK.confirm(el.dataset.name + '을(를) 진행 기수로 바꿀까요?\n조장·파트장 화면이 모두 이 기수로 바뀝니다.', '바꾸기')) {
          try { await TK.api('tk_cohort_activate', { p_cohort_id: Number(v) }); TK.viewCohortId = null; s.ov = null; s.ref = null; await TK.boot(); TK.toast('진행 기수를 바꿨어요'); } catch (e) { TK.toast(e.message); }
        }
      }
      else if (act === 'fillschedule') this.fillSchedule();
      else if (act === 'impparse') this.impParse();
      else if (act === 'imprun') this.impRun();
      else if (act === 'genall') this.genAll();
      else if (act === 'issuedcsv') TK.download(TK.cohort.name + '_계정_임시비밀번호.csv', TK.csv(this.issuedRows()));
      else if (act === 'issuedcopy') TK.copy(this.issuedRows().map(r => r.join('\t')).join('\n'), '계정 목록을 복사했어요');
      else if (act === 'resetpw') {
        if (!(await TK.confirm(v + ' 계정의 비밀번호를 초기화할까요?\n이 계정으로 로그인된 기기는 모두 로그아웃됩니다.', '초기화'))) return;
        try { const r = await TK.api('tk_reset_password', { p_login_id: v }); TK.showPassword(r.login_id, r.password); this.loadAccounts(); } catch (e) { TK.toast(e.message); }
      }
      else if (act === 'toggleacc') {
        const on = el.dataset.on === '1';
        if (!(await TK.confirm(v + ' 계정을 ' + (on ? '사용 중지할까요?\n로그인된 기기는 모두 로그아웃됩니다.' : '다시 사용하게 할까요?'), on ? '중지' : '재개'))) return;
        try { await TK.api('tk_account_update', { p_login_id: v, p_active: !on }); this.loadAccounts(); } catch (e) { TK.toast(e.message); }
      }
      else if (act === 'legacyfetch') {
        const url = $('#legacyUrl').value.trim(), msg = $('#legacyMsg');
        if (!/^https:\/\//.test(url)) { msg.textContent = 'https:// 로 시작하는 주소를 넣어 주세요.'; return; }
        msg.textContent = '불러오는 중…';
        try {
          const res = await fetch(url + (url.includes('?') ? '&' : '?') + '_ts=' + Date.now(), { redirect: 'follow', cache: 'no-store' });
          $('#legacyText').value = await res.text();
          msg.textContent = '불러왔어요. 내용을 확인하고 가져오기를 눌러 주세요.';
        } catch (_) { msg.textContent = '주소에서 불러오지 못했어요. 그 주소를 브라우저로 열어 나온 내용을 아래에 붙여넣어 주세요.'; }
      }
      else if (act === 'legacyrun') this.legacyRun();
      else if (act === 'loadlogs') this.loadLogs();
      else if (act === 'reload') this.reload();
    },
    async onChange(el) {
      const s = this.s;
      if (el.id === 'metric' || el.id === 'sort' || el.id === 'cmp') { s[el.id] = el.value; this.paint(); }
      else if (el.id === 'accPart') { s.accPart = el.value; this.loadAccounts(); }
      else if (el.id === 'leaderStatus') {
        try { await TK.api('tk_cohort_save', { p_cohort: { id: TK.cohort.id, leader_can_set_status: el.checked } }); TK.cohort.leader_can_set_status = el.checked; TK.toast('저장했어요'); }
        catch (e) { el.checked = !el.checked; TK.toast(e.message); }
      }
      else if (el.dataset.map) { const im = s.imp; if (el.value === '') delete im.map[el.dataset.map]; else im.map[el.dataset.map] = Number(el.value); this.impPaint(); }
      else if (el.id === 'impHeader') { s.imp.hasHeader = el.checked; this.impPaint(); }
      else if (el.id === 'fixedPart') { s.imp.fixedPart = el.value; this.impPaint(); }
      else if (el.id === 'impFile' && el.files[0]) {
        const buf = await el.files[0].arrayBuffer();
        let text = new TextDecoder('utf-8').decode(buf);
        if (text.includes('\ufffd')) { try { text = new TextDecoder('euc-kr').decode(buf); } catch (_) { /* 브라우저가 지원하지 않으면 그대로 */ } }
        $('#impText').value = text;
        this.impParse();
      }
    },
    onResize() { if (this.s && this.s.tab === 'over' && this.s.ov) this.drawTrend(); },
    tick() { if (this.s.tab !== 'admin' && !$('.sheet-wrap')) this.reload(); }
  };
  TK.views = TK.views || {};
  TK.views.exec = view;
})();
