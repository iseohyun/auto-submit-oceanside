/*
 * 사이트 화면을 다루는 도구: 찾기 · 기다리기 · 누르기, 사이트 알림과 요청의 끝 받기(page-bridge.js), 강습 표까지 가는 길.
 *  - 기다리는 동안 서버에는 아무것도 묻지 않는다. 내 화면만 지켜보다가, 사이트가 받아 온 응답으로 화면이 바뀌는 순간 다음 단계로 간다.
 *  - 화면을 누르는 일(미리 열어 두기 · 신청 · 흐름 시험)은 한 번에 하나만 한다(flow). 밖에서 멈추게 하면 Stopped 로 끝난다.
 *  - 사람이 사이트를 직접 누르면 3분 동안 저절로 화면을 바꾸지 않는다(handsOn). 직접 입장했으면 더 오래 손대지 않는다(entering).
 */
(function (OSC) {
  // 기다리는 것은 서버 부담이 없으므로 넉넉히 기다린다(몰리는 날 응답이 늦어도 먼저 포기하지 않게)
  const WAIT_MS = 60 * 1000;
  const STEP_TRIES = 3;          // 그 단계에서 보낸 사이트 요청이 오류로 끝났을 때만 그 단계를 다시 누른다(최대 3번)
  const CLICK_LOCK_MS = 5000;    // 모집 분류 카드는 한 번 누르면 5초 동안 다시 눌러도 반응하지 않는다(사이트의 클릭 잠금)
  const HANDS_MS = 3 * 60 * 1000;
  const ENTERING_MS = 10 * 60 * 1000;
  const RELOAD_MS = 15 * 1000;

  const $ = (sel) => document.querySelector(sel);
  /** 화면에 그려져 있는가. 고정된 창(position:fixed, 예: 인증번호 창)은 열려 있어도 offsetParent 가 늘 null 이라 그것으로 보지 않는다 */
  const shown = (el) => !!el && el.getClientRects().length > 0;
  const val = (sel) => { const el = $(sel); return el ? el.value : ''; };
  const must = (v, what) => { if (!v) throw new Error(`${what}을(를) 찾지 못했습니다`); return v; };
  const signal = (name, detail) => document.dispatchEvent(new CustomEvent(name, { detail }));

  // ── 화면을 누르는 일(flow) ─────────────────────────────────
  // { title, total: 단계 수, pause: 단계마다 쉬는 시간, label: 안내 글, stop: 그만두는 까닭, times: 단계마다 누른 시각 }
  let flow = null;
  class Stopped extends Error { }

  function startFlow(f) {
    flow = { pause: 0, label: '', stop: '', times: [], ...f };
    alerts.length = 0;
    xhrEnds.length = 0;
    signal('os-flow', 'on');
    return flow;
  }
  function endFlow(f) {
    if (flow !== f) return;
    flow = null;
    signal('os-flow', 'off');
  }
  /** 감시가 늘 쓰는 안내 글. 화면을 누르는 일을 하는 동안에는 그 글을 덮지 않는다 */
  const routine = (text) => { if (!flow) OSC.banner(text); };
  /** 하던 일을 멈추게 한다. 기다리던 곳이나 다음에 누르려던 곳에서 Stopped 로 끝난다 */
  function stopFlow(f, why) {
    f.stop = why;
    signal('os-stop');
  }

  // ── 사이트 알림 ───────────────────────────────────────────
  const alerts = [];
  document.addEventListener('os-alert', (e) => {
    const text = String(e.detail);
    alerts.push(text);
    OSC.banner(`사이트 알림: ${text.replace(/\s+/g, ' ').slice(0, 120)}`);
  });
  const alertMark = () => alerts.length;
  /** mark 뒤에 온(없으면 이번 일을 시작한 뒤의) 알림 중 re 에 맞는 것 */
  const alerted = (re, mark = 0) => alerts.slice(mark).find((a) => re.test(a));
  /** 마지막 알림. mark 를 주면 그 뒤에 온 것 가운데서 */
  const lastAlert = (mark = 0) => alerts.slice(mark).pop() || '';

  // ── 사이트가 스스로 보내는 요청의 끝. 오류로 끝난 요청만 「다시 누를」 근거로 쓴다 ──
  const xhrEnds = [];   // { path, sent: 보낸 때, ok, status }
  document.addEventListener('os-xhr-end', (e) => {
    try { xhrEnds.push(JSON.parse(e.detail)); } catch { /* 무시 */ }
    if (xhrEnds.length > 200) xhrEnds.splice(0, 100);
  });
  /** 지금. 누르기 바로 전에 적어 두고, 그 뒤에 보낸 요청만 본다 */
  const xhrMark = () => Date.now();
  /** mark 뒤에 보낸 요청 가운데 끝난 것(path 를 주면 그 주소의 것만). 그 전에 보낸 요청이 늦게 끝난 것은 치지 않는다 —
   *  사이트는 화면을 읽을 때 공지 팝업 같은 것을 따로 묻는데, 그것이 늦게 오류로 끝났다고 지금 누른 단계를 다시 누르면 요청만 한 번 더 보낸다 */
  const xhrEnded = (mark = 0, path = '') => xhrEnds.find((x) => x.sent >= mark && x.path.includes(path));
  /** 그 가운데 오류로 끝난 것 */
  const xhrFailed = (mark = 0, path = '') => xhrEnds.find((x) => x.sent >= mark && !x.ok && x.path.includes(path));

  // ── 기다리기 ──────────────────────────────────────────────
  const WAKE_EVENTS = ['os-alert', 'os-xhr-end', 'os-otp', 'os-stop'];   // 바로 깨우는 것: 사이트 알림 · 사이트 요청 끝 · 텔레그램 답장 · 그만두기

  /** fn() 이 값을 돌려줄 때까지 기다린다(시간이 다 되면 null). 화면이 바뀌거나 WAKE_EVENTS 가 오면 곧바로 다시 본다(서버 요청 없음).
   *  keep: 그만두라고 해도 끝까지 기다린다(예약 저장의 답을 기다릴 때) */
  function waitFor(fn, timeout = WAIT_MS, { keep = false } = {}) {
    const f = flow;
    return new Promise((resolve, reject) => {
      let obs = null, tick = null, limit = null, done = false;
      const finish = (settle, v) => {
        if (done) return;
        done = true;
        if (obs) obs.disconnect();
        clearInterval(tick);
        clearTimeout(limit);
        WAKE_EVENTS.forEach((n) => document.removeEventListener(n, check));
        settle(v);
      };
      function check() {
        if (done) return;
        if (f && f.stop && !keep) { finish(reject, new Stopped(f.stop)); return; }
        let v = null;
        try { v = fn(); } catch { v = null; }
        if (v) finish(resolve, v);
      }
      check();
      if (done) return;
      obs = new MutationObserver(check);
      obs.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'disabled'] });
      WAKE_EVENTS.forEach((n) => document.addEventListener(n, check));
      tick = setInterval(check, 500);   // 화면 변화로 잡히지 않는 것(로딩 상태 등)을 위한 느린 확인
      limit = setTimeout(() => finish(resolve, null), timeout);
    });
  }

  // ── 누르기 ────────────────────────────────────────────────
  /** 단계 하나: 안내 글에 n/전체를 띄우고, 누를 곳으로 화면을 옮겨 빨간 테두리로 잠깐 표시한다. 누르는 것은 부르는 쪽이 한다 */
  async function step(n, what, el) {
    const f = flow;
    if (f.stop) throw new Stopped(f.stop);
    f.times.push({ n, what: what.replace(/ 「.*$/, ''), t: Date.now() });
    OSC.banner(`${f.title} ${n}/${f.total} · ${what}\n${f.label}`);
    if (el) {
      el.scrollIntoView({ block: 'center' });
      const { outline, outlineOffset } = el.style;
      el.style.outline = '3px solid #ff3b30';
      el.style.outlineOffset = '2px';
      setTimeout(() => { el.style.outline = outline; el.style.outlineOffset = outlineOffset; }, Math.max(1500, f.pause + 500));
    }
    if (f.pause) await OSC.sleep(f.pause);   // 흐름 시험만 눈으로 보도록 쉰다. 신청은 쉬지 않고 바로 누른다
    if (f.stop) throw new Stopped(f.stop);
    return el;
  }

  /** target() 을 눌러 next() 가 나타나기를 기다린다. 나오면 바로 돌아간다.
   *  누른 뒤에 보낸 사이트 요청이 오류로 끝났을 때만 그 단계만 다시 누른다(처음부터 다시 하지 않음). lock: 다시 누르기까지 둘 시간, press: 누르는 방법 */
  async function advance(n, what, target, next, { lock = 0, press = (el) => el.click() } = {}) {
    for (let k = 1; ; k++) {
      const el = await step(n, k > 1 ? `${what} (다시 누름 ${k}번째)` : what, must(await waitFor(target), what));
      const mark = xhrMark();   // 누르기 바로 전: 이 뒤에 보낸 요청만 이 단계의 것으로 본다
      press(el);
      const pressedAt = Date.now();
      const r = await waitFor(() => next() || (xhrFailed(mark) ? 'FAILED' : null));
      if (r && r !== 'FAILED') return r;
      if (!r) throw new Error(`「${what}」 뒤 화면이 ${WAIT_MS / 1000}초 안에 바뀌지 않았습니다${lastAlert() ? `: ${lastAlert()}` : ''}`);
      const bad = xhrFailed(mark);
      if (k >= STEP_TRIES) throw new Error(`「${what}」 요청이 ${k}번 오류로 끝났습니다(${bad.status || '연결 오류'})`);
      OSC.banner(`${flow.title} ${n}/${flow.total} · 「${what}」 요청이 오류로 끝나(${bad.status || '연결 오류'}) 그 단계만 다시 누릅니다.\n${flow.label}`);
      await waitFor(() => false, Math.max(0, Math.max(lock, 1500) - (Date.now() - pressedAt)));
    }
  }

  /** 칸에 값을 넣는다. what: 그 칸의 이름(없을 때 알릴 글) */
  function setValue(sel, value, what) {
    const el = must($(sel), what);
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /** 걸린 시간 글: 「3.2초 (1 예약하기 0.4 · 2 모집 분류 0.6 …)」 — 각 단계는 그 단계를 누른 때부터 다음 단계를 누를 때까지 */
  function timing(f, t0) {
    const end = Date.now();
    const sec = (ms) => (ms / 1000).toFixed(1);
    const parts = f.times.map((s, i) => `${s.n} ${s.what} ${sec((f.times[i + 1] ? f.times[i + 1].t : end) - s.t)}`);
    const first = f.times.length ? f.times[0].t - t0 : 0;
    return `${sec(end - t0)}초${parts.length ? ` (${first >= 100 ? `시작 ${sec(first)} · ` : ''}${parts.join(' · ')})` : ''}`;
  }

  // ── 강습 표까지 가는 길(신청 · 미리 열어 두기 · 흐름 시험이 함께 쓴다) ──
  const TABLE = '#productSubCardListArea';
  const tableRows = () => [...document.querySelectorAll(`${TABLE} tr`)].filter((tr) => OS.rowInfo(tr));
  /** 열어 둔 표를 받아 온 응답으로 바꾼다(서버 요청 없음) */
  const fillTable = (html) => signal('os-fill-table', html);
  /** 표만 새로 받아 넣는다(요청 1번). 그만두라고 하면 답을 기다리지 않고 끝낸다 */
  async function refill(n, group, productCode) {
    await step(n, '강습 표 새로 받기');
    const stopped = waitFor(() => false, 2 * WAIT_MS);   // 요청의 시간 제한(WAIT_MS)이 먼저 온다
    stopped.catch(() => {});   // 표를 먼저 받은 뒤에 그만두게 되면 이 기다림만 거절로 끝난다(받는 곳이 없는 거절로 남지 않게)
    fillTable(await Promise.race([OS.classesHtml(group, productCode, WAIT_MS), stopped]));
  }
  /** 지금 화면에서 고른 것이 그 모집 · 상품분류인가 */
  const isOn = (group, productCode) => val('#productGroupCode') === group.code && val('#productCode') === productCode;
  /** 그 상품분류의 강습 표가 열려 있고 강습은 아직 고르지 않았는가. 사이트는 다른 강습을 골라도 이름 · 연락처 칸을 닫지 않으므로,
   *  그 칸이 열린 채면(사람이 입장만 해 두고 떠남) 새로 입장한 것과 가를 수 없어 처음부터 다시 연다 */
  const tableOpen = (group, productCode) => {
    const agree = $('#agreeCheckBox2');
    return !!agree && agree.checked && shown($(TABLE)) && isOn(group, productCode) && !shown($('#resInfoArea'));
  };

  function closePopups() {
    document.querySelectorAll('[id^="swxnpNoticePopup_"] button').forEach((b) => {
      if (shown(b) && /확인|×/.test(b.textContent)) b.click();
    });
  }

  const startBtn = () => [...document.querySelectorAll('a,button')].find((b) => /startRes/.test(b.getAttribute('onclick') || ''));
  /** 예약 화면이 열려 있는가. 사이트의 오류 화면이거나, 크롬이 탭을 재워 빈 화면만 남았으면(주소는 그대로이고 이 스크립트도 돈다) false */
  const onSite = () => !!startBtn();

  /** 예약하기 → 모집 분류 → 상품분류 → 동의를 눌러 강습 표가 열릴 때까지 */
  async function openTable(group, productCode) {
    // 사이트 스크립트까지 다 읽힌 뒤에 시작한다(버튼이 부르는 함수가 준비된 상태)
    must(await waitFor(() => document.readyState === 'complete'), '페이지 로딩 완료');
    // 앞서 열던 것의 자취를 지운다: 아직 답이 오지 않은 목록 요청은 끊고, 전에 받은 카드는 비운다(옛 카드를 누르지 않게)
    signal('os-abort');
    document.querySelectorAll('#productGroupCardListArea, #productCardListArea').forEach((el) => { el.textContent = ''; });
    closePopups();
    window.scrollTo(0, 0);
    // 코드는 사이트에서 받아 저장해 둔 값이다. 따옴표 같은 글자가 섞여도 고르는 식이 깨지지 않게 한다
    const groupCard = () => $(`[onclick*="productGroupCard"][onclick*="'${CSS.escape(group.code)}'"]`);
    const productCard = () => $(`[onclick*="productCard"][onclick*="'${CSS.escape(productCode)}'"]`);
    const agreeBox = () => { const c = $('#agreeCheckBox2'); return shown(c) && c; };
    await advance(1, '예약하기', startBtn, groupCard);
    await advance(2, '모집 분류', groupCard, productCard, { lock: CLICK_LOCK_MS });
    const agree = await advance(3, '상품분류', productCard, agreeBox);
    await step(4, '개인정보 동의', agree);
    const mark = xhrMark();
    if (!agree.checked) agree.click();
    await waitFor(() => tableRows().length || xhrFailed(mark));
    if (!tableRows().length && xhrFailed(mark)) await refill(4, group, productCode);   // 표 요청만 오류로 끝났으면 표만 다시 받는다
    if (!tableRows().length) throw new Error(lastAlert() || '강습 표가 열리지 않았습니다');
  }

  // ── 사람이 직접 누를 때 ───────────────────────────────────
  let touchedAt = 0;
  ['pointerdown', 'keydown'].forEach((name) => document.addEventListener(name, (e) => {
    if (!e.isTrusted || OSC.ours(e.target)) return;   // 우리가 누른 것 · 서랍 손잡이는 아님
    touchedAt = Date.now();
    signal('os-hand');
  }, true));
  const handsOn = () => Date.now() - touchedAt < HANDS_MS;
  /** 사람이 직접 강습을 골라 입장해 있는가(이름 · 연락처 칸이나 인증번호 창이 열려 있음). 10분 동안 손대지 않으면 그만둔 것으로 본다 */
  const entering = () => !flow && Date.now() - touchedAt < ENTERING_MS && (shown($('#resInfoArea')) || shown($('#authModal')));

  // ── 새로고침 ──────────────────────────────────────────────
  let reloadAt = 0;
  /** 이 탭을 새로고침한다. 새로 읽히면 새 스크립트가 이어받는다. 사이트가 답하지 않아 15초가 지나도 그대로면 하던 일로 돌아간다 */
  async function reload(text) {
    if (text) OSC.banner(text);
    reloadAt = Date.now();
    location.reload();
    await OSC.sleep(RELOAD_MS);
  }
  /** 사이트가 스스로 처음 화면으로 넘어가기 시작했다(정원 초과 알림 바로 뒤). 새로고침한 것과 같이 다룬다 */
  const leaving = () => { reloadAt = Date.now(); };
  const reloading = () => Date.now() - reloadAt < WAIT_MS;
  /** 아직 끝나지 않은 새로고침을 거둔다(신청하는 도중에 화면이 바뀌지 않게) */
  function keepPage() {
    if (!reloadAt) return;
    reloadAt = 0;
    window.stop();
  }

  Object.assign(OSC, {
    $, shown, must, setValue, waitFor, step, advance, timing, Stopped,
    flow: () => flow, startFlow, endFlow, stopFlow, routine,
    alerts, alertMark, alerted, lastAlert, xhrMark, xhrEnded, xhrFailed,
    onSite, isOn, openTable, tableOpen, tableRows, fillTable, refill,
    handsOn, entering, reload, leaving, reloading, keepPage,
  });
})(OSC);
