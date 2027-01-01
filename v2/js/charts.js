// 그래프: 가로 막대(순위/비교)와 추이 선 그래프. 외부 라이브러리 없이 HTML/SVG 로 그린다.
(() => {
  'use strict';
  const TK = window.TK;
  const { esc } = TK;

  // 가로 막대. items = [{ key, label, value(0~100), note }]  opts = { avg, act }
  //   값은 막대 오른쪽에 항상 글자로 표시하고, 평균은 세로 기준선으로 표시한다.
  function bars(items, opts) {
    opts = opts || {};
    if (!items.length) return '<p class="empty">표시할 데이터가 없어요.</p>';
    const avg = opts.avg;
    let h = '<div class="hbars" role="list">';
    for (const it of items) {
      const tag = opts.act ? 'button' : 'div';
      h += '<' + tag + ' class="hbar" role="listitem"' + (opts.act ? ' data-act="' + opts.act + '" data-v="' + esc(it.key) + '"' : '') +
        ' title="' + esc(it.label + ' ' + it.value + '%' + (it.note ? ' · ' + it.note : '')) + '">' +
        '<span class="hbar-label">' + esc(it.label) + '</span>' +
        '<span class="hbar-track"><i style="width:' + Math.max(0, Math.min(100, it.value)) + '%"></i>' +
        (avg != null ? '<u style="left:' + avg + '%"></u>' : '') + '</span>' +
        '<span class="hbar-val">' + it.value + '%</span>' +
        (it.note ? '<span class="hbar-note">' + esc(it.note) + '</span>' : '') + '</' + tag + '>';
    }
    h += '</div>';
    if (avg != null) h += '<p class="chart-note"><span class="avgmark"></span> 세로선: 전체 ' + avg + '%</p>';
    return h;
  }

  // 추이 선 그래프. days = [일차...], series = [{ name, cls, values:[%...] }] (최대 2개)
  //   el 에 그리고, 가로선 위를 움직이면 해당 일차의 값을 보여 준다.
  function line(el, days, series, opts) {
    opts = opts || {};
    if (!el) return;
    if (!days.length) { el.innerHTML = '<p class="empty">아직 지난 읽기일이 없어요.</p>'; return; }
    const W = Math.max(280, el.clientWidth || 320), H = 200;
    const m = { l: 34, r: series.length > 1 ? 14 : 14, t: 12, b: 26 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const n = days.length;
    const x = i => m.l + (n === 1 ? iw / 2 : (i / (n - 1)) * iw);
    const y = v => m.t + ih - (v / 100) * ih;
    let s = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" height="' + H + '" role="img" aria-label="' + esc(opts.label || '추이 그래프') + '">';
    for (const g of [0, 25, 50, 75, 100]) {
      s += '<line class="grid" x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + y(g) + '" y2="' + y(g) + '"/>' +
        '<text class="axis" x="' + (m.l - 6) + '" y="' + (y(g) + 4) + '" text-anchor="end">' + g + '</text>';
    }
    const ticks = Math.min(n, W < 420 ? 4 : 7);
    for (let k = 0; k < ticks; k++) {
      const i = ticks === 1 ? 0 : Math.round((k / (ticks - 1)) * (n - 1));
      s += '<text class="axis" x="' + x(i) + '" y="' + (H - 8) + '" text-anchor="' + (k === 0 && ticks > 1 ? 'start' : k === ticks - 1 && ticks > 1 ? 'end' : 'middle') + '">' + days[i] + '일차</text>';
    }
    series.forEach(sr => {
      const pts = sr.values.map((v, i) => x(i).toFixed(1) + ',' + y(v).toFixed(1));
      if (n === 1) s += '<circle class="dot ' + sr.cls + '" cx="' + x(0) + '" cy="' + y(sr.values[0]) + '" r="4"/>';
      else s += '<polyline class="ln ' + sr.cls + '" points="' + pts.join(' ') + '"/>';
    });
    s += '<line class="cross" id="cx" x1="0" x2="0" y1="' + m.t + '" y2="' + (m.t + ih) + '" style="display:none"/>';
    series.forEach((sr, k) => { s += '<circle class="dot ring ' + sr.cls + '" id="cd' + k + '" r="4.5" style="display:none"/>'; });
    s += '<rect class="hit" x="' + m.l + '" y="' + m.t + '" width="' + iw + '" height="' + ih + '" fill="transparent"/></svg>';
    let legend = '';
    if (series.length > 1) legend = '<div class="legend">' + series.map(sr => '<span><i class="sw ' + sr.cls + '"></i>' + esc(sr.name) + '</span>').join('') + '</div>';
    el.innerHTML = legend + '<div class="chart-box">' + s + '<div class="tip" style="display:none"></div></div>';

    const svg = el.querySelector('svg'), tip = el.querySelector('.tip'), cx = el.querySelector('#cx');
    const show = clientX => {
      const r = svg.getBoundingClientRect();
      const px = ((clientX - r.left) / r.width) * W;
      const i = Math.max(0, Math.min(n - 1, Math.round(n === 1 ? 0 : ((px - m.l) / iw) * (n - 1))));
      cx.setAttribute('x1', x(i)); cx.setAttribute('x2', x(i)); cx.style.display = '';
      series.forEach((sr, k) => { const c = el.querySelector('#cd' + k); c.setAttribute('cx', x(i)); c.setAttribute('cy', y(sr.values[i])); c.style.display = ''; });
      tip.innerHTML = '<b>' + days[i] + '일차' + (opts.dayLabel ? ' · ' + esc(opts.dayLabel(days[i])) : '') + '</b>' +
        series.map(sr => '<div><i class="sw ' + sr.cls + '"></i>' + esc(sr.name) + ' <strong>' + sr.values[i] + '%</strong></div>').join('');
      tip.style.display = '';
      const left = (x(i) / W) * r.width;
      tip.style.left = Math.max(4, Math.min(r.width - tip.offsetWidth - 4, left - tip.offsetWidth / 2)) + 'px';
    };
    const hide = () => { tip.style.display = 'none'; cx.style.display = 'none'; series.forEach((_, k) => { el.querySelector('#cd' + k).style.display = 'none'; }); };
    svg.addEventListener('pointermove', e => show(e.clientX));
    svg.addEventListener('pointerdown', e => show(e.clientX));
    svg.addEventListener('pointerleave', hide);
  }

  TK.chart = { bars, line };
})();
