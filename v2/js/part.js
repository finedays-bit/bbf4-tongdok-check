// 파트 화면(파트장·간부): 현황 대시보드 / 명단 관리 / 조장 계정
(() => {
  'use strict';
  const TK = window.TK;
  const { $, esc, pct, sched, stats } = TK;

  const view = {
    s: null,
    async render(root, params) {
      const keep = this.s && this.s.partNo === params.partNo ? this.s : null;
      this.s = keep || { partNo: params.partNo, data: null, tab: 'dash', ref: sched.readingDay(sched.today()), lg: 'all', lf: 'behind', ls: 'behind', q: '', accounts: null };
      if (params.tab) this.s.tab = params.tab;
      this.root = root;
      if (!this.s.data) root.innerHTML = '<div class="card loading">불러오는 중…</div>'; else this.paint();
      await this.reload();
    },
    async reload() {
      const s = this.s;
      try {
        const data = await TK.api('tk_get_part', { p_part_no: s.partNo, p_cohort_id: TK.cohortParam() });
        if (this.s !== s) return;
        data.groups.forEach(g => TK.saver.overlay(g.members));
        s.data = data;
        this.paint();
      } catch (err) {
        if (this.s !== s || err.status === 401) return;
        if (!s.data) this.root.innerHTML = '<div class="card error">' + esc(err.message) + ' <button class="btn" data-act="reload">다시 시도</button></div>';
        else if (!err.offline) TK.toast(err.message);
      }
    },
    isExec() { return TK.me.role === 'exec' || TK.me.role === 'super'; },

    paint() {
      const s = this.s, d = s.data;
      const tabs = [['dash', '현황'], ['roster', '명단'], ['accounts', '조장 계정']];
      let h = '<nav class="tabs" role="tablist">' + tabs.map(x => '<button role="tab" aria-selected="' + (s.tab === x[0]) + '" class="' + (s.tab === x[0] ? 'on' : '') + '" data-act="tab" data-v="' + x[0] + '">' + x[1] + '</button>').join('') + '</nav>';
      h += '<div id="partBody">' + this['tab_' + s.tab]() + '</div>';
      this.root.innerHTML = h;
      const all = d.groups.reduce((n, g) => n + g.members.length, 0);
      TK.setHeader({ title: (d.name || s.partNo + '파트') + ' 대시보드', sub: TK.cohort.name + ' · ' + d.groups.length + '개 조 · ' + all + '명', back: this.isExec() ? '#/x' : null });
      if (s.tab === 'dash') this.drawTrend();
      if (s.tab === 'accounts' && !s.accounts) this.loadAccounts();
    },

    // ---------- 현황
    calc() {
      const s = this.s, R = s.ref;
      const groups = s.data.groups.map(g => ({ g, st: stats.groupStats(g.members, R) }));
      const total = groups.reduce((a, x) => stats.addStats(a, x.st), {});
      total.rd = sched.readingCount(R);
      return { groups, total, R };
    },
    refBar() {
      const s = this.s, today = sched.readingDay(sched.today());
      return '<section class="card"><div class="daynav"><button class="btn sq" data-act="ref" data-v="-1" aria-label="이전 읽기일">‹</button>' +
        '<div class="refnow"><b>기준 ' + s.ref + '일차</b><span>' + sched.mdK(s.ref) + '(' + sched.dow(s.ref) + ') · ' + esc(sched.text(s.ref)) + '</span></div>' +
        '<button class="btn sq" data-act="ref" data-v="1" aria-label="다음 읽기일">›</button></div>' +
        (s.ref !== today ? '<button class="link block" data-act="reftoday">오늘 기준(' + today + '일차)으로</button>' : '') + '</section>';
    },
    tiles(t) {
      const r = stats.rates(t);
      const tile = (label, big, small) => '<div class="tile"><span>' + label + '</span><b>' + big + '</b><small>' + small + '</small></div>';
      return '<div class="tiles">' +
        tile('기준일 완료', r.ref + '%', t.done_ref + ' / ' + t.target + '명') +
        tile('참여자 통독률', r.part + '%', t.cum + ' / ' + (t.target * t.rd) + '건') +
        tile('전체 대비 통독률', r.all + '%', '시작 인원 ' + t.initial + '명 기준') +
        tile('유지율', r.keep + '%', '대상 ' + t.target + ' / 시작 ' + t.initial + '명') +
        tile('밀린 인원', t.behind + '명', '그중 3일 이상 ' + t.behind3 + '명') +
        tile('미확인', t.unknown + '명', '포기 ' + t.dropped + '명 · 참여 ' + t.active + '명') + '</div>';
    },
    tab_dash() {
      const s = this.s, { groups, total, R } = this.calc();
      let h = this.refBar();
      h += '<section class="card"><h2>전체 요약</h2>' + this.tiles(total) +
        '<p class="hint">대상 인원 = 참여 중 + 미확인(중도 포기 제외). 통독률은 1~' + R + '일차 읽기일 ' + total.rd + '일 기준입니다.</p>' +
        '<div class="row-btns"><button class="btn" data-act="kakaoall">전체 조 요약 카톡 복사</button></div></section>';
      h += '<section class="card"><h2>일자별 완료율 추이</h2><div id="trend" class="chart"></div></section>';
      h += '<section class="card"><h2>조별 현황</h2><ul class="grouplist">' + groups.map(x => {
        const st = x.st, r = stats.rates(st);
        return '<li><button class="grow-main" data-act="opengroup" data-v="' + x.g.no + '"><span class="gname">' + x.g.no + '조</span>' +
          '<span class="gbar"><span class="bar"><i style="width:' + r.ref + '%"></i></span><small>' + st.done_ref + '/' + st.target + '명 (' + r.ref + '%) · 통독률 ' + r.part + '% · 밀림 ' + st.behind + '명' +
          (st.unknown ? ' · <span class="warn">미확인 ' + st.unknown + '</span>' : '') + (st.dropped ? ' · 포기 ' + st.dropped : '') + '</small></span></button>' +
          '<button class="btn" data-act="kakaogroup" data-v="' + x.g.no + '">카톡</button></li>';
      }).join('') + '</ul></section>';
      h += '<section class="card"><h2>미완료·밀린 명단</h2>' + this.behindList() + '</section>';
      return h;
    },
    behindList() {
      const s = this.s, R = s.ref;
      let rows = [];
      for (const g of s.data.groups) {
        if (s.lg !== 'all' && String(g.no) !== s.lg) continue;
        for (const m of g.members) {
          if (!stats.isTarget(m)) continue;
          const miss = stats.missed(m, R);
          if (s.lf === 'behind' && !miss.length) continue;
          if (s.lf === 'todo' && stats.has(m, R)) continue;
          rows.push({ g: g.no, m, miss });
        }
      }
      rows.sort((a, b) => (s.ls === 'behind' ? b.miss.length - a.miss.length : 0) || a.g - b.g || a.m.seq - b.m.seq);
      const sel = (id, cur, opts) => '<select class="field sm" id="' + id + '">' + opts.map(o => '<option value="' + o[0] + '"' + (String(cur) === String(o[0]) ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select>';
      let h = '<div class="filters">' +
        sel('lg', s.lg, [['all', '전체 조']].concat(s.data.groups.map(g => [g.no, g.no + '조']))) +
        sel('lf', s.lf, [['behind', '밀린 사람만'], ['todo', '기준일 미완료'], ['all', '전체']]) +
        sel('ls', s.ls, [['behind', '밀린 일수 많은순'], ['code', '조·번호순']]) + '</div>';
      if (!rows.length) return h + '<p class="empty">해당하는 조원이 없어요.</p>';
      const shown = rows.slice(0, s.limit || 30);
      h += '<ul class="rows">' + shown.map(x => '<li class="mrow"><span class="mmain"><span class="mname">' + (esc(x.m.name) || '<i class="quiet">이름 없음</i>') +
        (x.m.status === 'unknown' ? '<span class="tag amber">미확인</span>' : '') + '</span><span class="mmeta">' + x.g + '조 · ' + esc(x.m.code) +
        (x.miss.length ? ' · 빠진 일차: ' + TK.missText(x.miss) : '') + '</span></span>' +
        '<span class="tag ' + (x.miss.length >= 3 ? 'red' : x.miss.length ? 'amber' : 'green') + '">' + (x.miss.length ? '-' + x.miss.length + '일' : '완료') + '</span></li>').join('') + '</ul>';
      if (rows.length > shown.length) h += '<button class="link block" data-act="morerows">' + rows.length + '명 중 ' + shown.length + '명 표시 · 더 보기</button>';
      return h;
    },
    drawTrend() {
      const s = this.s, days = sched.readingDays(s.ref);
      const target = [];
      s.data.groups.forEach(g => g.members.forEach(m => { if (stats.isTarget(m)) target.push(m); }));
      const values = days.map(d => pct(target.filter(m => stats.has(m, d)).length, target.length));
      TK.chart.line($('#trend'), days, [{ name: '완료율', cls: 's1', values }], { label: '일자별 완료율 추이', dayLabel: d => sched.md(d) + '(' + sched.dow(d) + ')' });
    },
    kakaoAll() {
      const { groups, total, R } = this.calc();
      let out = TK.cohort.name + ' ' + (this.s.data.name || this.s.partNo + '파트') + ' 현황 (' + sched.mdK(R) + ' ' + R + '일차 기준)\n전체 완독 ' + total.done_ref + '/' + total.target + '명 (' + pct(total.done_ref, total.target) + '%)\n';
      for (const x of groups) out += '\n' + x.g.no + '조 ' + x.st.done_ref + '/' + x.st.target + ' (' + pct(x.st.done_ref, x.st.target) + '%) · 누적미완료 ' + x.st.behind + '명';
      return out;
    },

    // ---------- 명단
    tab_roster() {
      const s = this.s, q = s.q.trim().toLowerCase();
      const R = sched.readingDay(sched.today()), rd = sched.readingCount(R);
      const cnt = { active: 0, unknown: 0, dropped: 0 };
      s.data.groups.forEach(g => g.members.forEach(m => cnt[m.status]++));
      let h = '<section class="card"><div class="toolbar"><input class="field" id="rq" type="search" placeholder="이름 또는 고유번호 검색" value="' + esc(s.q) + '" autocomplete="off">' +
        '<button class="btn" data-act="exportpart">CSV 저장</button></div>' +
        '<p class="hint">참여 ' + cnt.active + '명 · 미확인 ' + cnt.unknown + '명 · 중도 포기 ' + cnt.dropped + '명. 조원을 누르면 이름·조·상태를 바꿀 수 있어요.</p></section>';
      for (const g of s.data.groups) {
        const list = g.members.filter(m => !q || m.name.toLowerCase().includes(q) || m.code.includes(q));
        if (q && !list.length) continue;
        h += '<section class="card"><div class="cardhead"><h2>' + g.no + '조 <small>' + g.members.length + '명</small></h2><button class="btn" data-act="addto" data-v="' + g.no + '">+ 조원 추가</button></div><ul class="rows">' +
          (list.length ? list.map(m => '<li class="mrow' + (m.status === 'dropped' ? ' off' : '') + '"><button class="mmain" data-act="edit" data-id="' + m.id + '" data-g="' + g.no + '"><span class="mname">' +
            (esc(m.name) || '<i class="quiet">이름 없음</i>') + (m.leader ? '<span class="tag green">조장</span>' : '') +
            '<span class="tag ' + (m.status === 'active' ? 'plain' : m.status === 'unknown' ? 'amber' : 'gray') + '">' + TK.STATUS[m.status] + '</span></span>' +
            '<span class="mmeta">' + esc(m.code) + '</span></button><span class="mcount">' + stats.ones(m, R) + '/' + rd + '</span></li>').join('') : '<li class="empty">조원이 없어요.</li>') + '</ul></section>';
      }
      return h;
    },
    editSheet(groupNo, id) {
      const s = this.s, g = s.data.groups.find(x => x.no === groupNo);
      const m = id ? g.members.find(x => x.id === id) : null;
      const st = m ? m.status : 'unknown';
      const el = TK.sheet('<h3>' + (m ? '조원 정보 수정' : groupNo + '조에 조원 추가') + '</h3><form id="pmForm" class="form">' +
        '<label>이름<input class="field" name="name" value="' + esc(m ? m.name : '') + '" autofocus autocomplete="off"></label>' +
        '<label>고유번호' + (m ? '' : ' <span class="quiet">(비우면 자동)</span>') + '<input class="field" name="code" value="' + esc(m ? m.code : '') + '" inputmode="numeric" autocomplete="off"></label>' +
        '<label>조<select class="field" name="group_no">' + s.data.groups.map(x => '<option value="' + x.no + '"' + (x.no === groupNo ? ' selected' : '') + '>' + x.no + '조</option>').join('') + '</select></label>' +
        '<label>참여 상태<select class="field" name="status">' + ['active', 'unknown', 'dropped'].map(k => '<option value="' + k + '"' + (k === st ? ' selected' : '') + '>' + TK.STATUS[k] + '</option>').join('') + '</select></label>' +
        '<label class="checkline"><input type="checkbox" name="leader"' + (m && m.leader ? ' checked' : '') + '> 조장</label>' +
        '<p class="form-err" id="pmErr" role="alert"></p>' +
        '<div class="row-btns">' + (m && this.isExec() ? '<button type="button" class="btn danger" data-act="del" data-id="' + m.id + '">삭제</button>' : '') +
        '<button type="button" class="btn" data-act="sheet-close">취소</button><button class="btn key">저장</button></div></form>');
      $('#pmForm', el).addEventListener('submit', async ev => {
        ev.preventDefault();
        const f = ev.target, btn = f.querySelector('.key');
        const body = { part_no: s.partNo, group_no: Number(f.group_no.value), name: f.name.value.trim(), leader: f.leader.checked, status: f.status.value };
        if (body.status === 'dropped' && (!m || m.status !== 'dropped')) body.dropped_day = sched.today();
        if (m) body.id = m.id;
        if (f.code.value.trim()) body.code = f.code.value.trim();
        if (!m && TK.cohortParam()) body.cohort_id = TK.cohortParam();
        btn.disabled = true;
        try {
          await TK.api('tk_save_member', { p_member: body });
          TK.closeSheet();
          TK.toast(m ? '수정했어요' : '추가했어요');
          await this.reload();
        } catch (err) { $('#pmErr').textContent = err.message; btn.disabled = false; }
      });
    },
    exportCsv() {
      const s = this.s, R = sched.readingDay(sched.today()), rd = sched.readingCount(R);
      TK.download(TK.cohort.name + '_' + s.partNo + '파트_명단.csv', TK.csv(TK.rosterRows([s.data], R, rd)));
    },

    // ---------- 조장 계정
    tab_accounts() {
      const s = this.s;
      let h = '<section class="card"><h2>조장 계정</h2><p class="hint">조장이 바뀌거나 비밀번호를 잊었을 때 <b>초기화</b>를 누르면 임시 비밀번호가 새로 나옵니다. 기존 로그인은 모두 끊기고, 첫 로그인 때 새 비밀번호를 정하게 됩니다.</p>';
      if (!s.accounts) return h + '<p class="loading">불러오는 중…</p></section>';
      const list = s.accounts.filter(a => a.role === 'leader' || this.isExec());
      if (!list.length) return h + '<p class="empty">아직 발급된 계정이 없어요.' + (this.isExec() ? ' 운영 화면에서 일괄 발급해 주세요.' : ' 간부에게 발급을 요청해 주세요.') + '</p></section>';
      h += '<ul class="rows">' + list.map(a => '<li class="mrow' + (a.active ? '' : ' off') + '"><span class="mmain"><span class="mname mono">' + esc(a.login_id) +
        '<span class="tag plain">' + (a.role === 'leader' ? a.group_no + '조장' : TK.ROLE[a.role]) + '</span>' +
        (a.must_change ? '<span class="tag amber">비밀번호 미변경</span>' : '') + (a.active ? '' : '<span class="tag gray">사용 중지</span>') + '</span>' +
        '<span class="mmeta">마지막 로그인 ' + TK.fmtTime(a.last_login_at) + '</span></span>' +
        (a.login_id !== TK.me.login_id ? '<button class="btn" data-act="resetpw" data-v="' + esc(a.login_id) + '">초기화</button>' : '') + '</li>').join('') + '</ul></section>';
      return h;
    },
    async loadAccounts() {
      const s = this.s;
      try {
        s.accounts = await TK.api('tk_accounts', { p_part_no: s.partNo });
        if (this.s === s && s.tab === 'accounts') $('#partBody').innerHTML = this.tab_accounts();
      } catch (err) { TK.toast(err.message); }
    },

    async onAction(act, el) {
      const s = this.s, v = el.dataset.v;
      if (act === 'tab') { s.tab = v; this.paint(); }
      else if (act === 'ref') {
        let r = s.ref + Number(v);
        while (r >= 1 && r <= sched.total && sched.isRest(r)) r += Number(v);
        if (r >= 1 && r <= sched.total) { s.ref = r; this.paint(); }
      }
      else if (act === 'morerows') { s.limit = (s.limit || 30) + 50; this.paint(); }
      else if (act === 'reftoday') { s.ref = sched.readingDay(sched.today()); this.paint(); }
      else if (act === 'opengroup') location.hash = '#/g/' + s.partNo + '/' + v;
      else if (act === 'kakaoall') TK.copy(this.kakaoAll(), '전체 조 요약을 복사했어요');
      else if (act === 'kakaogroup') { const g = s.data.groups.find(x => String(x.no) === v); TK.copy(TK.kakaoGroup(g.no, g.members, s.ref), g.no + '조 카톡 문구를 복사했어요'); }
      else if (act === 'edit') this.editSheet(Number(el.dataset.g), Number(el.dataset.id));
      else if (act === 'addto') this.editSheet(Number(v), null);
      else if (act === 'del') {
        if (await TK.confirm('이 조원을 삭제할까요?\n체크 기록도 함께 사라지며 되돌릴 수 없습니다.', '삭제')) {
          try { await TK.api('tk_delete_member', { p_member_id: Number(el.dataset.id) }); TK.toast('삭제했어요'); await this.reload(); } catch (err) { TK.toast(err.message); }
        }
      }
      else if (act === 'exportpart') this.exportCsv();
      else if (act === 'resetpw') {
        if (!(await TK.confirm(v + ' 계정의 비밀번호를 초기화할까요?\n이 계정으로 로그인된 기기는 모두 로그아웃됩니다.', '초기화'))) return;
        try {
          const r = await TK.api('tk_reset_password', { p_login_id: v });
          TK.showPassword(r.login_id, r.password);
          s.accounts = null; this.loadAccounts();
        } catch (err) { TK.toast(err.message); }
      }
      else if (act === 'reload') this.reload();
    },
    onInput(el) {
      const s = this.s;
      if (el.id === 'rq') {
        s.q = el.value;
        $('#partBody').innerHTML = this.tab_roster();
        const q = $('#rq'); q.focus(); q.setSelectionRange(q.value.length, q.value.length);
      }
    },
    onChange(el) {
      const s = this.s;
      if (['lg', 'lf', 'ls'].includes(el.id)) { s[el.id] = el.value; s.limit = 30; this.paint(); }
    },
    onResize() { if (this.s && this.s.tab === 'dash' && this.s.data) this.drawTrend(); },
    tick() { if (!$('.sheet-wrap') && !['rq'].includes(document.activeElement.id)) this.reload(); }
  };
  TK.views = TK.views || {};
  TK.views.part = view;

  // 명단 CSV 행(파트 여러 개 가능)
  TK.rosterRows = (parts, R, rd) => {
    const rows = [['파트', '조', '고유번호', '이름', '조장', '상태', '포기 일차', '완료 일수', '읽기일 수', '통독률(%)', '빠진 일차', '체크 기록(1일차부터, 1=완료)']];
    for (const p of parts) for (const g of p.groups) for (const m of g.members) {
      const o = stats.ones(m, R);
      rows.push([p.no, g.no, m.code, m.name, m.leader ? '조장' : '', TK.STATUS[m.status], m.dd || '', o, rd, pct(o, rd), stats.missed(m, R).join(' '), "'" + m.c]);
    }
    return rows;
  };
})();
