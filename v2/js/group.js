// 조 화면(일차별·조원별·전체표·진도표) + 체크 저장 대기열
(() => {
  'use strict';
  const TK = window.TK;
  const { $, esc, pct, sched, stats } = TK;

  // ------------------------------------------------------------ 저장 대기열
  // 체크는 화면에 먼저 반영하고, 모아서 서버로 보낸다. 실패하면 기기에 보관했다가 다시 보낸다.
  const saver = TK.saver = {
    pending: new Map(), inflight: false, status: 'ok', timer: null, retry: null, listeners: [],
    key() { return 'tk2_queue_' + ((TK.me && TK.me.login_id) || ''); },
    load() {
      this.pending.clear();
      try { for (const e of JSON.parse(TK.store.get(this.key()) || '[]')) this.pending.set(e.m + '_' + e.d, e); } catch (_) { /* 손상된 대기열은 버린다 */ }
      this.setStatus(this.pending.size ? 'saving' : 'ok');
      if (this.pending.size) this.schedule(200);
    },
    persist() { TK.store.set(this.key(), this.pending.size ? JSON.stringify(Array.from(this.pending.values())) : null); },
    setStatus(s) { this.status = s; this.listeners.forEach(f => f(s)); },
    push(m, d, v) { this.pending.set(m + '_' + d, { m, d, v }); this.persist(); this.setStatus('saving'); this.schedule(450); },
    schedule(ms) { clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), ms); },
    async flush() {
      if (this.inflight || !TK.token) return;
      if (!this.pending.size) { this.setStatus('ok'); return; }
      const sent = Array.from(this.pending.values()).slice(0, 500);
      this.inflight = true;
      try {
        await TK.api('tk_set_checks', { p_items: sent });
        for (const e of sent) { const cur = this.pending.get(e.m + '_' + e.d); if (cur && cur.v === e.v) this.pending.delete(e.m + '_' + e.d); }
        this.persist();
        this.inflight = false;
        this.lastAt = Date.now();
        if (this.pending.size) { this.setStatus('saving'); this.schedule(100); } else this.setStatus('ok');
      } catch (err) {
        this.inflight = false;
        if (err.offline || (err.status >= 500)) {
          this.setStatus('offline');
          clearTimeout(this.retry);
          this.retry = setTimeout(() => this.flush(), 6000);
        } else if (err.status === 401) {
          this.setStatus('offline');
        } else {
          // 권한·형식 오류: 다시 보내도 실패하므로 버리고 서버 상태로 되돌린다
          for (const e of sent) this.pending.delete(e.m + '_' + e.d);
          this.persist();
          this.setStatus(this.pending.size ? 'saving' : 'ok');
          TK.toast('저장하지 못했어요: ' + err.message);
          if (TK.currentView && TK.currentView.reload) TK.currentView.reload();
        }
      }
    },
    // 서버에서 새로 받은 조원 목록에 아직 저장 안 된 변경을 덧입힌다
    overlay(members) {
      if (!this.pending.size) return;
      const byId = new Map(members.map(m => [m.id, m]));
      for (const e of this.pending.values()) { const m = byId.get(e.m); if (m) setBit(m, e.d, e.v); }
    }
  };
  window.addEventListener('online', () => saver.flush());
  function setBit(m, d, v) { m.c = m.c.slice(0, d - 1) + (v ? '1' : '0') + m.c.slice(d); }

  // ------------------------------------------------------------ 카톡 문구(실명 없이 고유번호만)
  TK.kakaoGroup = (groupNo, members, day) => {
    const target = members.filter(stats.isTarget);
    const n = target.length;
    if (sched.isRest(day)) return groupNo + '조 ' + sched.mdK(day) + ' ' + day + '일차\n' + sched.text(day) + ' · 쉬는 날';
    const done = target.filter(m => stats.has(m, day));
    const not = target.filter(m => !stats.has(m, day));
    let out = groupNo + '조 ' + sched.mdK(day) + ' ' + day + '일차\n완료 ' + done.length + '/' + n + '(' + day + '일차 완독률' + pct(done.length, n) + '%)\n';
    out += done.map(m => m.code).join('\n') + (done.length ? '\n' : '') + '\n미완료 ' + not.length + '/' + n;
    if (not.length) out += '\n' + not.map(m => m.code).join('\n');
    if (day >= 2) {
      const cum = target.map(m => ({ m, miss: stats.missed(m, day) })).filter(x => x.miss.length);
      if (cum.length) {
        out += '\n\n누적 미완료(1~' + day + '일차, 쉬는 날 제외) ' + cum.length + '명\n' +
          cum.map(x => x.m.code + ' (-' + x.miss.length + '일: ' + TK.missText(x.miss) + ')').join('\n');
      }
    }
    return out;
  };

  // ------------------------------------------------------------ 조 화면
  const view = {
    s: null,
    async render(root, params) {
      const keep = this.s && this.s.partNo === params.partNo && this.s.groupNo === params.groupNo ? this.s : null;
      this.s = { partNo: params.partNo, groupNo: params.groupNo, members: keep ? keep.members : null, code: keep ? keep.code : '',
        day: keep ? keep.day : sched.today(), tab: keep ? keep.tab : 'day', filter: 'all', q: '', showDropped: false };
      this.root = root;
      if (!this.s.members) root.innerHTML = '<div class="card loading">불러오는 중…</div>'; else this.paint();
      await this.reload();
    },
    async reload() {
      const s = this.s;
      try {
        const data = await TK.api('tk_get_group', { p_part_no: s.partNo, p_group_no: s.groupNo, p_cohort_id: TK.cohortParam() });
        if (this.s !== s) return;
        s.members = data.group.members;
        s.code = data.group.code;
        saver.overlay(s.members);
        s.loadedAt = Date.now();
        this.paint();
      } catch (err) {
        if (this.s !== s || err.status === 401) return;
        if (!s.members) this.root.innerHTML = '<div class="card error">' + esc(err.message) + ' <button class="btn" data-act="reload">다시 시도</button></div>';
        else if (!err.offline) TK.toast(err.message);
      }
    },
    can(what) {
      const role = TK.me.role;
      if (!TK.cohort.active && role !== 'exec' && role !== 'super') return false;
      if (what === 'status') return role !== 'leader' || TK.cohort.leader_can_set_status;
      if (what === 'edit') return role !== 'leader';
      if (what === 'delete') return role === 'exec' || role === 'super';
      return true;
    },
    targets() { return this.s.members.filter(stats.isTarget); },

    paint() {
      const s = this.s, rest = sched.isRest(s.day);
      const t = this.targets();
      const done = t.filter(m => stats.has(m, s.day)).length;
      const R = sched.readingDay(Math.min(s.day, sched.today()));
      const gs = stats.groupStats(s.members, sched.readingDay(sched.today()));
      const unknown = s.members.filter(m => m.status === 'unknown').length;
      const tabs = [['day', '일차별'], ['member', '조원별'], ['matrix', '전체표'], ['plan', '진도표']];
      let h = '';
      h += '<section class="hero">' +
        (rest ? '<div class="hero-num"><b>쉬는 날</b></div><div class="hero-sub">' + s.day + '일차 · ' + esc(sched.text(s.day)) + '</div>'
          : '<div class="hero-num"><b>' + done + '</b><span> / ' + t.length + '명</span><em>' + pct(done, t.length) + '%</em></div>' +
            '<div class="hero-sub">' + s.day + '일차 체크 완료</div>' +
            '<div class="bar"><i style="width:' + pct(done, t.length) + '%"></i></div>') +
        '<div class="hero-foot"><span>참여자 통독률 ' + pct(gs.cum, gs.target * gs.rd) + '% (' + gs.cum + '/' + (gs.target * gs.rd) + '건)</span><span>대상 ' + gs.target + '명 · 포기 ' + gs.dropped + '명</span></div></section>';
      if (unknown && this.can('status')) {
        h += '<button class="notice" data-act="filter" data-v="unknown"><b>확인이 필요한 조원 ' + unknown + '명</b><span>참여 중인지, 중도 포기인지 정해 주세요 ›</span></button>';
      }
      h += '<nav class="tabs" role="tablist">' + tabs.map(x => '<button role="tab" aria-selected="' + (s.tab === x[0]) + '" class="' + (s.tab === x[0] ? 'on' : '') + '" data-act="tab" data-v="' + x[0] + '">' + x[1] + '</button>').join('') + '</nav>';
      h += '<section class="card" id="tabBody">' + this['tab_' + s.tab](R) + '</section>';
      this.root.innerHTML = h;
      TK.setHeader({
        title: TK.partName(s.partNo) + ' ' + s.groupNo + '조',
        sub: (s.code ? s.code + ' · ' : '') + '대상 ' + t.length + '명 · 1~' + sched.total + '일차',
        back: TK.me.role === 'leader' ? null : '#/p/' + s.partNo
      });
    },

    // ---------- 일차별
    tab_day() {
      const s = this.s, rest = sched.isRest(s.day), today = sched.today();
      const t = this.targets();
      const cum = t.map(m => ({ m, miss: stats.missed(m, s.day) }));
      const cumN = cum.filter(x => x.miss.length).length;
      const q = s.q.trim().toLowerCase();
      const counts = { all: t.length, todo: t.filter(m => !stats.has(m, s.day)).length, done: t.filter(m => stats.has(m, s.day)).length, cum: cumN, unknown: t.filter(m => m.status === 'unknown').length };
      let list = cum.filter(x => {
        const m = x.m;
        if (q && !(m.name.toLowerCase().includes(q) || m.code.includes(q))) return false;
        if (s.filter === 'todo') return !stats.has(m, s.day);
        if (s.filter === 'done') return stats.has(m, s.day);
        if (s.filter === 'cum') return x.miss.length > 0;
        if (s.filter === 'unknown') return m.status === 'unknown';
        return true;
      });
      const chips = [['all', '전체'], ['todo', '미완료'], ['done', '완료'], ['cum', '누적 미완료']];
      if (counts.unknown) chips.push(['unknown', '미확인']);
      let h = '<div class="daynav"><button class="btn sq" data-act="day" data-v="' + (s.day - 1) + '" ' + (s.day <= 1 ? 'disabled' : '') + ' aria-label="이전 일차">‹</button>' +
        '<button class="btn grow" data-act="daypick">' + s.day + '일차 ▾</button>' +
        '<button class="btn sq" data-act="day" data-v="' + (s.day + 1) + '" ' + (s.day >= sched.total ? 'disabled' : '') + ' aria-label="다음 일차">›</button></div>';
      h += '<div class="daybadge' + (rest ? ' rest' : '') + '"><div><span>' + sched.mdK(s.day) + '(' + sched.dow(s.day) + ')</span>' +
        (s.day === today && sched.started() ? '<span class="tag green">오늘</span>' : '<button class="link" data-act="day" data-v="' + today + '">오늘(' + today + '일차)로</button>') +
        '</div><b>' + esc(sched.text(s.day)) + '</b></div>';
      if (rest) {
        const prev = sched.readingDay(s.day);
        return h + '<p class="empty">쉬는 날에는 체크하지 않아요.</p><div class="row-btns">' +
          (prev !== s.day ? '<button class="btn" data-act="day" data-v="' + prev + '">직전 읽기일(' + prev + '일차)</button>' : '') +
          (s.day < sched.total ? '<button class="btn" data-act="day" data-v="' + (s.day + 1) + '">다음 일차</button>' : '') + '</div>' + this.droppedBlock();
      }
      h += '<div class="chips">' + chips.map(c => '<button class="chip' + (s.filter === c[0] ? ' on' : '') + '" data-act="filter" data-v="' + c[0] + '">' + c[1] + ' ' + counts[c[0]] + '</button>').join('') + '</div>';
      h += '<div class="toolbar"><input class="field" id="q" type="search" placeholder="이름 또는 고유번호 검색" value="' + esc(s.q) + '" autocomplete="off">' +
        '<button class="btn" data-act="kakao">카톡 복사</button></div>';
      if (this.can('check') && counts.todo && !q && s.filter === 'all') h += '<button class="link block" data-act="checkall">미완료 ' + counts.todo + '명 모두 체크</button>';
      if (!list.length) h += '<p class="empty">' + (t.length ? '해당하는 조원이 없어요.' : '등록된 조원이 없어요.') + '</p>';
      h += '<ul class="rows">' + list.map(x => this.row(x.m, x.miss)).join('') + '</ul>';
      return h + this.droppedBlock();
    },
    row(m, miss) {
      const s = this.s, on = stats.has(m, s.day);
      const rd = sched.readingCount(s.day);
      return '<li class="mrow' + (on ? ' on' : '') + '" data-id="' + m.id + '">' +
        '<button class="check" data-act="toggle" data-id="' + m.id + '" role="checkbox" aria-checked="' + on + '" aria-label="' + esc(m.name || m.code) + ' ' + s.day + '일차">' + (on ? '✓' : '') + '</button>' +
        '<button class="mmain" data-act="toggle" data-id="' + m.id + '" tabindex="-1"><span class="mname">' + (m.name ? esc(m.name) : '<i class="quiet">이름 없음</i>') +
        (m.leader ? '<span class="tag green">조장</span>' : '') + (m.status === 'unknown' ? '<span class="tag amber">미확인</span>' : '') + '</span>' +
        '<span class="mmeta">' + esc(m.code) + (miss.length ? ' · <span class="' + (miss.length >= 3 ? 'bad' : 'warn') + '">누적 -' + miss.length + '일 (' + TK.missText(miss) + ')</span>' : '') + '</span></button>' +
        '<span class="mcount">' + (rd - miss.length) + '/' + rd + '</span>' +
        '<button class="btn sq ghost" data-act="member" data-id="' + m.id + '" aria-label="' + esc(m.name || m.code) + ' 상세">⋯</button></li>';
    },
    droppedBlock() {
      const s = this.s, d = s.members.filter(m => m.status === 'dropped');
      if (!d.length) return '';
      return '<div class="dropped"><button class="link" data-act="toggledropped">중도 포기 ' + d.length + '명 ' + (s.showDropped ? '접기 ▴' : '보기 ▾') + '</button>' +
        (s.showDropped ? '<ul class="rows">' + d.map(m => '<li class="mrow off"><span class="mmain"><span class="mname">' + (esc(m.name) || '<i class="quiet">이름 없음</i>') + '<span class="tag gray">중도 포기</span></span>' +
          '<span class="mmeta">' + esc(m.code) + (m.dd ? ' · ' + m.dd + '일차부터' : '') + ' · 체크 ' + stats.ones(m, sched.total) + '건 보관</span></span>' +
          '<button class="btn sq ghost" data-act="member" data-id="' + m.id + '" aria-label="' + esc(m.name || m.code) + ' 상세">⋯</button></li>').join('') + '</ul>' : '') + '</div>';
    },

    // ---------- 조원별
    tab_member(R) {
      const t = this.targets(), rd = sched.readingCount(R);
      if (!t.length) return '<p class="empty">등록된 조원이 없어요.</p>' + this.droppedBlock();
      return '<p class="hint">' + R + '일차까지 읽기일 ' + rd + '일 기준입니다. 이름을 누르면 일차별로 체크할 수 있어요.</p><ul class="rows">' +
        t.map(m => {
          const o = stats.ones(m, R);
          return '<li class="mrow"><button class="mmain" data-act="member" data-id="' + m.id + '"><span class="mname">' + (esc(m.name) || '<i class="quiet">이름 없음</i>') +
            (m.leader ? '<span class="tag green">조장</span>' : '') + (m.status === 'unknown' ? '<span class="tag amber">미확인</span>' : '') + '</span>' +
            '<span class="mmeta">' + esc(m.code) + '</span><span class="bar thin"><i style="width:' + pct(o, rd) + '%"></i></span></button>' +
            '<span class="mcount">' + o + '/' + rd + '<small>' + pct(o, rd) + '%</small></span></li>';
        }).join('') + '</ul>' + this.droppedBlock();
    },

    // ---------- 전체표
    tab_matrix() {
      const s = this.s, t = this.targets(), today = sched.today();
      if (!t.length) return '<p class="empty">등록된 조원이 없어요.</p>';
      let h = '<p class="hint">칸을 누르면 체크됩니다. 옆으로 밀어 다른 일차를 볼 수 있어요.</p><div class="matrix-wrap" id="matrixWrap"><table class="matrix"><thead><tr><th class="sticky">조원</th>';
      for (let d = 1; d <= sched.total; d++) h += '<th class="' + (sched.isRest(d) ? 'rest' : '') + (d === today ? ' today' : '') + '" data-d="' + d + '">' + d + '<small>' + sched.md(d) + '</small></th>';
      h += '</tr></thead><tbody>';
      for (const m of t) {
        h += '<tr><th class="sticky">' + (esc(m.name) || esc(m.code)) + '</th>';
        for (let d = 1; d <= sched.total; d++) {
          h += sched.isRest(d) ? '<td class="rest"></td>' : '<td><button class="cell' + (stats.has(m, d) ? ' on' : '') + '" data-act="cell" data-id="' + m.id + '" data-d="' + d + '" aria-label="' + esc(m.name || m.code) + ' ' + d + '일차"></button></td>';
        }
        h += '</tr>';
      }
      return h + '</tbody></table></div>';
    },

    // ---------- 진도표
    tab_plan() {
      const t = this.targets(), today = sched.today();
      let h = '<ul class="plan">';
      for (let d = 1; d <= sched.total; d++) {
        const rest = sched.isRest(d);
        const n = rest ? 0 : t.filter(m => stats.has(m, d)).length;
        h += '<li><button class="planrow' + (rest ? ' rest' : '') + (d === today ? ' today' : '') + '" data-act="gotoday" data-v="' + d + '"><span class="pd">' + d + '</span>' +
          '<span class="pt"><small>' + sched.md(d) + ' (' + sched.dow(d) + ')</small>' + esc(sched.text(d)) + '</span>' +
          '<span class="pn">' + (rest ? '쉬는 날' : n + '/' + t.length) + '</span></button></li>';
      }
      return h + '</ul>';
    },

    // ---------- 동작
    toggle(id, d, force) {
      if (!this.can('check')) { TK.toast('지난 기수는 수정할 수 없어요'); return false; }
      if (sched.isRest(d)) return false;
      const m = this.s.members.find(x => x.id === id);
      if (!m || !stats.isTarget(m)) return false;
      const v = force == null ? !stats.has(m, d) : force;
      if (stats.has(m, d) === v) return false;
      setBit(m, d, v);
      saver.push(id, d, v);
      return true;
    },
    daySheet() {
      const s = this.s, t = this.targets(), today = sched.today();
      let h = '<h3>일차 선택</h3><div class="daygrid">';
      for (let d = 1; d <= sched.total; d++) {
        const rest = sched.isRest(d);
        h += '<button class="daytile' + (rest ? ' rest' : '') + (d === s.day ? ' on' : '') + (d === today ? ' today' : '') + '" data-act="gotoday" data-v="' + d + '"><b>' + d + '</b><small>' + sched.md(d) + '</small><em>' +
          (rest ? '쉼' : t.filter(m => stats.has(m, d)).length + '/' + t.length) + '</em></button>';
      }
      const el = TK.sheet(h + '</div>');
      const cur = el.querySelector('.daytile.on');
      if (cur) cur.scrollIntoView({ block: 'center' });
    },
    memberSheet(id) {
      const s = this.s, m = s.members.find(x => x.id === id);
      if (!m) return;
      const today = sched.today(), R = sched.readingDay(today), rd = sched.readingCount(R);
      const canStatus = this.can('status'), canEdit = this.can('edit');
      let h = '<h3>' + (esc(m.name) || '이름 없음') + (m.leader ? ' <span class="tag green">조장</span>' : '') + '</h3>' +
        '<p class="hint">' + esc(m.code) + ' · ' + R + '일차까지 ' + stats.ones(m, R) + '/' + rd + '일 완료</p>';
      h += '<div class="seg" role="radiogroup" aria-label="참여 상태">' + ['active', 'unknown', 'dropped'].map(k =>
        '<button role="radio" aria-checked="' + (m.status === k) + '" class="' + (m.status === k ? 'on' : '') + '" data-act="status" data-id="' + m.id + '" data-v="' + k + '" ' + (canStatus ? '' : 'disabled') + '>' + TK.STATUS[k] + '</button>').join('') + '</div>';
      if (!canStatus) h += '<p class="hint">참여 상태는 파트장·간부가 바꿀 수 있어요.</p>';
      else if (m.status === 'dropped') h += '<p class="hint">중도 포기로 표시하면 통독률 대상에서 빠지고, 체크 기록은 그대로 보관됩니다.' + (m.dd ? ' (' + m.dd + '일차부터)' : '') + '</p>';
      if (canEdit) h += '<div class="row-btns"><button class="btn" data-act="editmember" data-id="' + m.id + '">이름·조 수정</button>' +
        (this.can('delete') ? '<button class="btn danger" data-act="delmember" data-id="' + m.id + '">삭제</button>' : '') + '</div>';
      if (m.status !== 'dropped') {
        h += '<h4>일차별 체크</h4><div class="daygrid">';
        for (let d = 1; d <= sched.total; d++) {
          const rest = sched.isRest(d);
          h += '<button class="daytile' + (rest ? ' rest' : '') + (stats.has(m, d) ? ' done' : '') + (d === today ? ' today' : '') + '" ' + (rest ? 'disabled' : 'data-act="mcell" data-id="' + m.id + '" data-d="' + d + '"') +
            '><b>' + d + '</b><small>' + sched.md(d) + '</small><em>' + (rest ? '쉼' : stats.has(m, d) ? '✓' : '') + '</em></button>';
        }
        h += '</div>';
      }
      TK.sheet(h, { onClose: () => this.paint() });
    },
    editSheet(id) {
      const s = this.s, m = id ? s.members.find(x => x.id === id) : null;
      const part = TK.parts.find(p => p.no === s.partNo);
      const groups = part ? part.groups : [{ no: s.groupNo }];
      const el = TK.sheet('<h3>' + (m ? '조원 정보 수정' : '조원 추가') + '</h3><form id="memberForm" class="form">' +
        '<label>이름<input class="field" name="name" value="' + esc(m ? m.name : '') + '" autofocus autocomplete="off"></label>' +
        '<label>고유번호' + (m ? '' : ' <span class="quiet">(비우면 자동)</span>') + '<input class="field" name="code" value="' + esc(m ? m.code : '') + '" inputmode="numeric" autocomplete="off"></label>' +
        '<label>조<select class="field" name="group_no">' + groups.map(g => '<option value="' + g.no + '"' + (g.no === s.groupNo ? ' selected' : '') + '>' + g.no + '조</option>').join('') + '</select></label>' +
        '<label class="checkline"><input type="checkbox" name="leader"' + (m && m.leader ? ' checked' : '') + '> 조장</label>' +
        '<p class="form-err" id="memberErr" role="alert"></p>' +
        '<div class="row-btns"><button type="button" class="btn" data-act="sheet-close">취소</button><button class="btn key">저장</button></div></form>');
      $('#memberForm', el).addEventListener('submit', async ev => {
        ev.preventDefault();
        const f = ev.target, btn = f.querySelector('.key');
        const body = { part_no: s.partNo, group_no: Number(f.group_no.value), name: f.name.value.trim(), leader: f.leader.checked };
        if (m) body.id = m.id;
        if (f.code.value.trim()) body.code = f.code.value.trim();
        if (!m && TK.cohortParam()) body.cohort_id = TK.cohortParam();
        btn.disabled = true;
        try {
          await TK.api('tk_save_member', { p_member: body });
          TK.closeSheet();
          TK.toast(m ? '수정했어요' : '추가했어요');
          await this.reload();
        } catch (err) { $('#memberErr').textContent = err.message; btn.disabled = false; }
      });
    },

    async onAction(act, el) {
      const s = this.s, id = Number(el.dataset.id), v = el.dataset.v;
      if (act === 'tab') { s.tab = v; this.paint(); if (v === 'matrix') this.scrollMatrix(); }
      else if (act === 'day') { s.day = Math.min(Math.max(Number(v), 1), sched.total); this.paint(); }
      else if (act === 'gotoday') { s.day = Number(v); s.tab = 'day'; TK.closeSheet(); this.paint(); window.scrollTo(0, 0); }
      else if (act === 'daypick') this.daySheet();
      else if (act === 'filter') { s.filter = v; s.tab = 'day'; if (sched.isRest(s.day)) s.day = sched.readingDay(s.day); this.paint(); }
      else if (act === 'toggle') { if (this.toggle(id, s.day)) this.paint(); }
      else if (act === 'cell') { if (this.toggle(id, Number(el.dataset.d))) el.classList.toggle('on'); }
      else if (act === 'mcell') {
        const d = Number(el.dataset.d);
        if (this.toggle(id, d)) { const m = s.members.find(x => x.id === id); el.classList.toggle('done', stats.has(m, d)); el.querySelector('em').textContent = stats.has(m, d) ? '✓' : ''; }
      }
      else if (act === 'checkall') {
        const todo = this.targets().filter(m => !stats.has(m, s.day));
        if (await TK.confirm(s.day + '일차 미완료 ' + todo.length + '명을 모두 완료로 체크할까요?', '모두 체크')) { todo.forEach(m => this.toggle(m.id, s.day, true)); this.paint(); }
      }
      else if (act === 'kakao') TK.copy(TK.kakaoGroup(s.groupNo, s.members, s.day), '카톡 문구를 복사했어요');
      else if (act === 'member') this.memberSheet(id);
      else if (act === 'toggledropped') { s.showDropped = !s.showDropped; this.paint(); }
      else if (act === 'status') {
        const m = s.members.find(x => x.id === id);
        if (!m || m.status === v) return;
        try {
          await TK.api('tk_set_status', { p_member_id: id, p_status: v, p_dropped_day: v === 'dropped' ? sched.today() : null });
          m.status = v; m.dd = v === 'dropped' ? sched.today() : null;
          TK.toast((m.name || m.code) + ' → ' + TK.STATUS[v]);
          this.memberSheet(id);
        } catch (err) { TK.toast(err.message); }
      }
      else if (act === 'editmember') this.editSheet(id);
      else if (act === 'addmember') this.editSheet(null);
      else if (act === 'delmember') {
        const m = s.members.find(x => x.id === id);
        if (await TK.confirm((m.name || m.code) + ' 조원을 삭제할까요?\n체크 기록도 함께 사라지며 되돌릴 수 없습니다.\n중도 포기라면 삭제 대신 상태를 바꿔 주세요.', '삭제')) {
          try { await TK.api('tk_delete_member', { p_member_id: id }); TK.toast('삭제했어요'); await this.reload(); } catch (err) { TK.toast(err.message); }
        }
      }
      else if (act === 'reload') this.reload();
    },
    onInput(el) {
      if (el.id !== 'q') return;
      this.s.q = el.value;
      const body = $('#tabBody');
      body.innerHTML = this.tab_day();
      const q = $('#q', body);
      q.focus();
      q.setSelectionRange(q.value.length, q.value.length);
    },
    scrollMatrix() {
      const th = $('#matrixWrap th.today');
      if (th) th.scrollIntoView({ inline: 'center', block: 'nearest' });
    },
    // 화면이 다시 보이거나 주기적으로: 저장할 것이 없을 때만 조용히 새로 받는다
    tick() { if (!saver.pending.size && !saver.inflight && !$('.sheet-wrap') && document.activeElement.id !== 'q') this.reload(); }
  };
  TK.views = TK.views || {};
  TK.views.group = view;
})();
