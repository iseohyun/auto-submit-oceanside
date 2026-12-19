/*
 * 잔여석 현황: 지금 빈 자리(글), 최근 기록 한 줄, 기록을 쌓은 막대그래프와 범례 표.
 *  - 막대 = 그 시간 안의 최고 잔여를 강습마다 색을 달리해 쌓은 것. 기록은 값이 바뀐 때만 쌓이므로 감시한 동안만 직전 값을 이어 그린다.
 *  - 범례 표: 줄 = 특징, 칸 = 시간, 숫자 = 맨 오른쪽 막대(최근 그 시간 안의 최고 잔여). 막대나 칸을 누르면 그 강습만 본다.
 */
(function (OSU) {
  const { $, esc, uniq, num, state, paint } = OSU;
  const MIN = 60 * 1000;
  const HOUR = 60 * MIN;

  // 막대 하나의 폭(ms)과 막대 수. 「잔여석 현황」의 단추로 바꾸고 settings.chartBucket 에 남긴다
  const CHART_MODES = {
    '5s': { ms: 5 * 1000, n: 144, label: '5초' },       // 최근 12분
    '10m': { ms: 10 * MIN, n: 144, label: '10분' },     // 최근 24시간
    '1h': { ms: HOUR, n: 72, label: '1시간' },          // 최근 3일
    '3h': { ms: 3 * HOUR, n: 56, label: '3시간' },      // 최근 7일
    '12h': { ms: 12 * HOUR, n: 28, label: '12시간' },   // 최근 14일
    '24h': { ms: 24 * HOUR, n: 30, label: '24시간' },   // 최근 30일
    all: { ms: 0, n: 144, label: '전체' },              // 첫 기록부터 지금까지(폭은 기록 길이에 맞춤)
  };
  // 감시 기록은 길어야 두 바퀴(약 10초)에 한 번 오므로, 감시 구간이 끝난 뒤 30초까지는 같은 값으로 본다
  // (체크만 한 표는 여러 바퀴에 한 번 보지만, 돌아가며 보는 동안은 감시 구간이 이어져 있다)
  const SEEN_GRACE_MS = 30 * 1000;
  const NEAR_MS = 2 * MIN;           // 감시한 구간의 앞뒤 2분 안에 든 기록은 그 구간의 것으로 본다
  const OLD_GAP_MS = HOUR;           // 감시한 구간이 남아 있지 않은 기록(예전 것 · 불러온 것)은 1시간 넘게 비면 그 사이를 보지 않은 것으로 친다

  let pick = null;   // 그래프에서 고른 강습의 열쇠. 고르면 그 강습만 그린다

  // ── 기록 읽기: 처음에만 전부, 그 뒤로는 새로 쌓인 것만 ─────────
  const emptyLog = () => ({ rows: [], last: undefined, classes: new Map(), spans: [] });
  let log = emptyLog();

  function addRows(rows) {
    if (!rows.length) return;
    rows.sort((a, b) => a.t - b.t);
    const late = log.rows.length && rows[0].t < log.rows[log.rows.length - 1].t;   // 불러온 옛 기록
    log.rows.push(...rows);
    if (late) log.rows.sort((a, b) => a.t - b.t);
    const touched = new Set();
    rows.forEach((r) => {
      if (typeof r.left !== 'number') return;
      const key = `${r.group}|${r.product}|${r.name}`;
      let c = log.classes.get(key);
      if (!c) log.classes.set(key, c = { key, group: r.group, product: r.product, name: r.name, ...OS.splitName(r.name), recs: [], max: 0 });
      c.recs.push(r);
      c.max = Math.max(c.max, r.left);
      touched.add(c);
    });
    if (late) touched.forEach((c) => c.recs.sort((a, b) => a.t - b.t));
  }

  async function readLog() {
    const site = OSU.site;
    if (log.site !== site) log = { ...emptyLog(), site };   // 보는 사이트를 바꿨다 → 그 사이트의 기록을 처음부터
    let got = await OSDB.after(site, log.last);
    if (log.rows.length + got.rows.length !== got.count) {   // 그 사이에 지웠다 → 처음부터
      log = { ...emptyLog(), site };
      got = await OSDB.after(site);
    }
    const spans = await OSDB.spans(site);
    if (log.site !== site || OSU.site !== site) return;   // 읽는 사이에 또 바꿨다(다음 바퀴에 그 사이트 것을 읽는다)
    log.last = got.last;
    addRows(got.rows);
    log.spans = spans;
  }

  // ── 감시한 구간 ───────────────────────────────────────────
  /** [처음, 끝] 들을 시각 순으로, gap 안에서 이어지면 하나로 */
  function join(list, gap) {
    const out = [];
    [...list].sort((a, b) => a[0] - b[0]).forEach(([from, to]) => {
      const last = out[out.length - 1];
      if (last && from - last[1] <= gap) last[1] = Math.max(last[1], to); else out.push([from, to]);
    });
    return out;
  }
  /** 「모집|상품분류」 → 그 강습 표를 보고 있던 구간들. 구간이 남아 있지 않은 기록은 기록끼리 이어 구간으로 친다 */
  function watchedSpans() {
    const by = new Map();
    const add = (key, span) => { if (by.has(key)) by.get(key).push(span); else by.set(key, [span]); };
    log.spans.forEach((s) => add(s.key, [s.from, s.to]));
    Object.entries(state.watching || {}).forEach(([key, span]) => add(key, span));
    const known = join([...by.values()].flat().map(([from, to]) => [from - NEAR_MS, to + NEAR_MS]), 0);
    let i = 0;
    const loose = log.rows.filter((r) => {   // 어느 구간에도 들지 않는 기록(둘 다 시각 순)
      while (i < known.length && known[i][1] < r.t) i++;
      return !(i < known.length && known[i][0] <= r.t);
    });
    const old = join(loose.map((r) => [r.t, r.t]), OLD_GAP_MS);
    return (key) => join([...(by.get(key) || []), ...old], 0);
  }

  // ── 막대 값 ───────────────────────────────────────────────
  /** 그래프 틀 { mode, ms, n, start }. 칸 경계는 이 컴퓨터 시각 기준(12시간 · 24시간 막대가 자정 · 정오에 맞게) */
  function chartFrame(now) {
    const mode = CHART_MODES[state.settings.chartBucket] ? state.settings.chartBucket : '10m';
    const { n } = CHART_MODES[mode];
    let { ms } = CHART_MODES[mode];
    if (mode === 'all') {   // 첫 기록부터 지금까지가 막대 수에 들어가도록 폭을 정한다(5초 단위로 올림)
      const span = log.rows.length ? now - log.rows[0].t : 24 * HOUR;
      ms = Math.max(5000, Math.ceil(span / (n - 1) / 5000) * 5000);
    }
    const tz = new Date(now).getTimezoneOffset() * MIN;
    const end = Math.floor((now - tz) / ms) * ms + tz;
    return { mode, ms, n, start: end - (n - 1) * ms };
  }

  /** 강습 하나의 막대들: 그 시간 안의 최고 잔여. 보지 않은 시간은 null */
  function barsOf(recs, spans, { ms, n, start }) {
    const bars = new Array(n).fill(null);
    const put = (from, to, left) => {   // [from, to] 동안 잔여가 left 였다
      const end = Math.min(n - 1, Math.floor((to - start) / ms));
      for (let k = Math.max(0, Math.floor((from - start) / ms)); k <= end; k++) bars[k] = bars[k] === null ? left : Math.max(bars[k], left);
    };
    let j = 0;
    recs.forEach((r, i) => {
      const until = i + 1 < recs.length ? recs[i + 1].t - 1 : Infinity;   // 이 값은 다음 기록까지
      if (until < start) return;
      put(r.t, r.t, r.left);
      while (j < spans.length && spans[j][1] + SEEN_GRACE_MS < r.t) j++;
      for (let k = j; k < spans.length && spans[k][0] <= until; k++) put(Math.max(r.t, spans[k][0]), Math.min(until, spans[k][1] + SEEN_GRACE_MS), r.left);
    });
    return bars;
  }

  const tidy = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  // 색: 난이도는 초급 → 고급으로 갈수록 파랑 → 초록 → 노랑 → 빨강, 같은 난이도 안에서는 이른 시간일수록 짙게
  const LEVELS = [/초급/, /중급/, /고급|상급/, /연수/, /마스터/];
  /** 난이도 순서. 아쿠아 · 자수처럼 난이도가 없는 것은 -1(회색) */
  const levelRank = (level) => LEVELS.findLastIndex((re) => re.test(String(level || '')));
  function colorOf(c, times) {
    const k = times.length > 1 ? times.indexOf(c.time) / (times.length - 1) : 0;
    const light = Math.round(30 + k * 38);
    const fg = light > 55 ? '#1d2433' : '#fff';
    const r = levelRank(c.level);
    if (r < 0) return { bg: `hsl(220 8% ${light}%)`, fg };
    const p = r / (LEVELS.length - 1);   // 0 파랑(220) → 1/3 초록(130) → 2/3 노랑(50) → 1 빨강(0)
    const hue = p < 1 / 3 ? 220 - 90 * (p * 3) : p < 2 / 3 ? 130 - 80 * ((p - 1 / 3) * 3) : 50 - 50 * ((p - 2 / 3) * 3);
    return { bg: `hsl(${Math.round(hue)} 75% ${light}%)`, fg };
  }

  /** 그릴 강습들: 잔여석이 난 적이 있는 것만, 아래에서부터 초급 → 고급 · 같은 난이도는 이른 시간부터.
   *  사이트에서 없어진 모집의 강습은 그래프에 보이는 동안에 본 것이 있을 때만 */
  function seriesOf(frame) {
    const spansOf = watchedSpans();
    const open = new Set(((state.catalog && state.catalog.groups) || []).map((g) => tidy(g.name)));
    const order = (c) => { const r = levelRank(c.level); return r < 0 ? LEVELS.length : r; };
    const list = [...log.classes.values()].filter((c) => c.max > 0)
      .map((c) => ({ ...c, bars: barsOf(c.recs, spansOf(`${c.group}|${c.product}`), frame) }))
      .filter((c) => open.has(tidy(c.group)) || c.bars.some((v) => v !== null))
      .sort((a, b) => order(a) - order(b) || a.level.localeCompare(b.level) || a.time.localeCompare(b.time));
    const times = uniq(list.map((c) => c.time)).sort();
    list.forEach((c) => { c.color = colorOf(c, times); });
    return { list, times };
  }

  // ── 그래프 ────────────────────────────────────────────────
  /** 한 그래프에 강습을 쌓는다: 칸마다 강습별 최고 잔여를 색을 달리해 위로(높이 = 그 칸의 합) */
  function stackedSvg(list, { ms, n, start }) {
    // 폭은 패널에 맞춘다(글씨 크기는 그대로, 막대만 늘고 줄어듦). 아직 안 보이면 600
    const W = Math.max(240, Math.round(($('seatCharts').clientWidth || 618) - 18));
    const H = 170;
    const padL = 26;
    const padB = 18;
    /** 눈금 글: 24시간 안이면 시:분, 넘으면 월/일 시:분 */
    const tick = (k) => (ms * n > 24 * HOUR ? OSU.mdhm : OSU.hhmm)(start + k * ms);
    const sums = new Array(n).fill(0);
    list.forEach((c) => c.bars.forEach((v, k) => { sums[k] += Math.max(0, v || 0); }));
    const top = Math.max(1, ...sums);
    const bw = (W - padL) / n;
    const h = (v) => (v / top) * (H - padB - 8);
    const base = new Array(n).fill(H - padB);
    const rects = list.map((c) => c.bars.map((v, k) => {
      if (!(v > 0)) return '';
      base[k] -= h(v);
      return `<rect x="${(padL + k * bw).toFixed(2)}" y="${base[k].toFixed(1)}" width="${Math.max(bw - 0.4, 0.6).toFixed(2)}" height="${h(v).toFixed(1)}" fill="${c.color.bg}" data-key="${esc(c.key)}"><title>${esc(c.product)} ${esc(c.name)} · ${tick(k)}~ 최고 ${v}석</title></rect>`;
    }).join('')).join('');
    const ticks = (W < 420 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1]).map((f) => Math.round(f * (n - 1)))   // 좁으면 눈금 셋
      .map((k) => `<text x="${padL + k * bw}" y="${H - 4}" text-anchor="${k === 0 ? 'start' : k === n - 1 ? 'end' : 'middle'}">${tick(k)}</text>`).join('');
    return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="강습별 최고 잔여석 그래프">
      <line class="axis" x1="${padL}" y1="${H - padB}" x2="${W}" y2="${H - padB}"/>
      <text x="${padL - 4}" y="12" text-anchor="end">${top}</text><text x="${padL - 4}" y="${H - padB}" text-anchor="end">0</text>
      ${rects}${ticks}</svg>`;
  }

  /** 범례 표. 칸 색 = 그래프 색, 빈 칸 = 그 시간 안에 보지 않음. 모집이 여럿이면 모집마다 제목 줄을 둔다 */
  function legendHtml(list, times, { mode, n }) {
    const codes = new Map(((state.latest && state.latest.rows) || []).map((r) => [r.groupName, r.groupCode]));
    const applying = (c) => state.wishes.some((w) => OS.isWaiting(w) && w.productName === c.product && w.className === c.name
      && (!codes.has(c.group) || codes.get(c.group) === w.groupCode));
    const span = mode === 'all' ? '마지막 막대' : `최근 ${CHART_MODES[mode].label}`;
    const cell = (c) => {
      const on = applying(c);
      const cls = [on ? 'applying' : '', pick === c.key ? 'picked' : pick ? 'faded' : ''].join(' ').trim();
      return `<td class="${cls}" data-key="${esc(c.key)}" style="background:${c.color.bg};color:${c.color.fg}" title="${esc(c.product)} · ${esc(c.name)}${on ? ' · 신청 중' : ''} — ${span} 안 잔여 · 누르면 이 강습만">${c.bars[n - 1] ?? ''}</td>`;
    };
    const groups = uniq(list.map((c) => c.group));
    const body = groups.map((g) => {
      const mine = list.filter((c) => c.group === g);
      const labels = new Map(mine.map((c) => [c, OSU.labelIn(c.group, c.product, c.level)
        || OSU.rowLabel(c.level, c.product, mine.some((x) => x.level === c.level && x.product !== c.product))]));
      const rows = uniq([...labels.values()]).map((lb) => `<tr><th>${esc(lb)}</th>${times.map((t) => {
        const c = mine.find((x) => x.time === t && labels.get(x) === lb);
        return c ? cell(c) : '<td class="none"></td>';
      }).join('')}</tr>`).join('');
      return (groups.length > 1 ? `<tr class="group"><th colspan="${times.length + 1}">${esc(OS.shortGroup(g))}</th></tr>` : '') + rows;
    }).join('');
    return `<div class="table-wrap"><table class="watch legend"><thead><tr><th></th>${times.map(OSU.timeTh).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
  }

  function drawCharts() {
    const frame = chartFrame(Date.now());
    const { list, times } = seriesOf(frame);
    const picked = list.find((c) => c.key === pick);
    if (!picked) pick = null;
    const seg = `<div class="seg" role="group" aria-label="막대 폭">${Object.entries(CHART_MODES).map(([k, m]) =>
      `<button type="button" data-bucket="${k}" data-f="bucket:${k}" class="${k === frame.mode ? 'on' : ''}" aria-pressed="${k === frame.mode}">${m.label}</button>`).join('')}</div>`;
    const note = picked ? `<p class="pick-note">${esc(picked.product)} · ${esc(picked.name)}만 보는 중 <button type="button" data-key="" data-f="all">전체 보기</button></p>` : '';
    const html = list.length
      ? `<figure class="chart">${seg}${note}${stackedSvg(picked ? [picked] : list, frame)}${legendHtml(list, times, frame)}</figure>`
      : `<figure class="chart empty">${seg}<figcaption>잔여석이 난 강습이 아직 없습니다.</figcaption>${stackedSvg([], frame)}</figure>`;
    if (paint($('seatCharts'), html)) OSU.fitTables();
  }

  // ── 글 ────────────────────────────────────────────────────
  /** 최근 기록 한 줄과 전체 줄 수 */
  function drawLogLine() {
    const r = log.rows[log.rows.length - 1];
    $('logStatus').textContent = `기록 ${num(log.rows.length)}줄${r ? ` · 최근 ${OSU.stamp(r.t)} · ${r.source || '감시'} · ${OS.shortGroup(r.group)} ${r.product} ${r.name} · 잔여 ${r.prevLeft ?? '-'} → ${r.left ?? '-'}${r.live ? ` · 확인 ${r.live}` : ''}` : ''}`;
  }

  /** 빈 자리: 최근 10분 안에 본 것만 「지금」이라고 한다. 감시를 쉬고 있으면 마지막으로 본 때의 것을 그렇게 적는다 */
  function drawSeatNow() {
    const rows = (state.latest && state.latest.rows) || [];
    const at = Math.max(0, ...rows.map((r) => r.t || 0));
    if (!at) { paint($('seatNow'), '지금 빈 자리: 아직 감시 기록이 없습니다.'); return; }
    const now = OSU.isFresh({ t: at });
    const base = now ? Date.now() : at;
    const code = state.catalog && state.catalog.group && state.catalog.group.code;
    const free = rows.filter((r) => OS.hasSeat(r) && OSU.isFresh(r, base))
      .sort((a, b) => String(a.product).localeCompare(String(b.product)) || String(a.name).localeCompare(String(b.name)));
    const head = now ? `지금 빈 자리 (${OSU.hhmm(at)} 기준)` : `마지막으로 본 빈 자리 (${OSU.mdhm(at)} · 지금은 알 수 없음)`;
    const item = (r) => `<li>${r.groupCode !== code ? `${esc(OS.shortGroup(r.groupName))} · ` : ''}${esc(r.product)} · <b>${esc(r.name)}</b> — ${r.left === null ? '자리 있음' : `${r.left}석`}${r.live ? ` · 신청 확인 ${esc(r.live)}` : ''}</li>`;
    paint($('seatNow'), `<b>${head}</b>: ${free.length ? `${free.length}개 강습<ul>${free.map(item).join('')}</ul>` : '없음'}`);
  }

  // ── 그리기 ────────────────────────────────────────────────
  let busy = false;
  let again = false;
  async function draw() {
    if (OSU.isFolded($('seatCharts'))) return;   // 펼칠 때 다시 부른다
    drawSeatNow();
    if (busy) { again = true; return; }
    busy = true;
    try {
      do {
        again = false;
        await readLog();
        drawLogLine();
        drawCharts();
      } while (again);
    } catch (e) {
      $('logStatus').textContent = `기록을 읽지 못했습니다: ${e.message || e}`;
    } finally {
      busy = false;
    }
  }
  OSU.views.push(draw);

  // 막대 폭 단추, 막대 · 범례 칸을 누르면 그 강습만(다시 누르면 전체)
  $('seatCharts').addEventListener('click', (e) => {
    const b = e.target.closest('[data-bucket]');
    if (b) { OSU.saved(OSS.settings({ chartBucket: b.dataset.bucket })); return; }
    const k = e.target.closest('[data-key]');
    if (!k) return;
    pick = !k.dataset.key || pick === k.dataset.key ? null : k.dataset.key;
    drawCharts();
  });

  // 패널 폭이 바뀌면(서랍 끌기 · 창 크기 · 접힌 항목 펼치기) 그래프를 그 폭으로 다시 그리고 표 머리칸을 다시 줄인다
  const widths = new WeakMap();
  const ro = new ResizeObserver((entries) => {
    const wider = entries.map((e) => e.target).filter((el) => widths.get(el) !== el.clientWidth);   // 높이만 바뀐 것은 무시(다시 그려서 생기는 되풀이 막기)
    wider.forEach((el) => widths.set(el, el.clientWidth));
    if (wider.includes($('seatCharts')) && log.last !== undefined) drawCharts();
    if (wider.length) OSU.fitTables();
  });
  ro.observe($('seatCharts'));
  ro.observe($('watchTable').closest('.table-wrap'));
})(OSU);
