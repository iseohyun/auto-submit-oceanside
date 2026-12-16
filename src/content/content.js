/*
 * 예약 사이트 탭에서 도는 본체.
 *  0) 서랍: 사이트 왼쪽에 대시보드를 서랍으로 연다(사이트는 오른쪽으로 비켜 나란히 보인다). 손잡이로 열고 닫는다.
 *  1) 감시: 정해 둔 간격(기본 5초, ±1초 흔들림)마다 잔여석을 모아 서비스 워커에 넘긴다(기록).
 *     두 과정을 번갈아 한다 — ① 강습 표(모든 모집 분류 · 상품분류, 「모든 강습 잔여석 기록」을 끄면 희망 강습만)
 *     ② 신청 확인(희망 강습 중 자리가 있는 줄을 사이트가 신청 직전에 묻는 요청으로 다시 확인 — 신청 중인 사람까지 셈한 값).
 *     물어볼 줄이 없으면 ①만 한다. 사이트 화면에서 직접 검색해 나온 표 · 신청 확인 응답도 함께 기록한다(page-bridge.js).
 *     감시는 사이트 화면을 누르지 않고 요청만 보낸다(화면은 그대로). 지금 어느 표를 보는지는 화면 아래 안내 글에 나온다.
 *  2) 신청: 수강신청 목록(한 줄 = 강습 + 신청인, 위가 우선)을 위에서부터 보고, 자리가 난 첫 줄을 사이트 화면 그대로 진행한다.
 *     팝업 닫기 → 예약하기 → 모집 분류 → 상품분류 → 동의 → 강습 선택 → 이름·연락처 → 인증번호(텔레그램) → 예약
 *     누르는 곳마다 화면을 그 자리로 옮기고 빨간 테두리로 잠깐 표시한다(단계 n/8 은 대시보드 「감시」 아래에도).
 *  2-1) 흐름 시험(대시보드 단추): 팝업 닫기 → 예약하기 → 모집 분류 → 상품분류 → 동의 → 강습 표가 열리는 데까지만
 *     신청과 같은 클릭 코드로 천천히 눌러 보이고 멈춘다. 강습 선택 · 신청은 하지 않고, 10초 뒤 페이지를 다시 읽어 처음 화면으로 돌린다.
 *     입장(이름 · 연락처 칸이 열림)한 뒤에는 새로고침하거나 처음부터 다시 하지 않는다. 인증번호 창이 3분 만료로 닫히면
 *     같은 화면에서 인증번호를 다시 받는다(최대 5번). 그래도 안 되면 화면을 그대로 두고 직접 인증하기를 기다린다.
 *  3) 한 신청인이 하나를 잡으면 목록에서 그 사람의 나머지 줄은 「대기」로 돌린다.
 * 같은 사이트 탭이 여러 개면 서비스 워커가 정한 한 탭(러너)만 감시 · 신청한다. 서랍 · 화면 기록은 탭마다 돈다.
 */
(function () {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (sel) => document.querySelector(sel);
  const shown = (el) => !!el && getComputedStyle(el).display !== 'none' && el.offsetParent !== null;
  // 확장을 새로 읽으면(chrome://extensions 의 ↻) 이 탭에 남은 옛 스크립트는 확장과 끊긴다(Extension context invalidated)
  const alive = () => { try { return !!chrome.runtime.id; } catch { return false; } };
  const send = (msg) => {
    if (!alive()) return Promise.resolve(null);
    try { return chrome.runtime.sendMessage(msg).catch(() => null); } catch { return Promise.resolve(null); }
  };
  /** 끊긴 옛 스크립트를 멈춘다. 신청 중이 아니면 탭을 새로고침해 새 스크립트가 이어받게 하고,
   *  신청 중(입장해 인증을 기다리는 중 등)이면 화면을 건드리지 않고 알리기만 한다 */
  let retired = false;
  function retire() {
    if (retired) return;
    retired = true;
    if (!busy) { location.reload(); return; }
    banner('확장이 새로 읽혔습니다. 지금 진행 중인 화면은 그대로 두었습니다. 끝나면 이 탭을 새로고침해 주세요.');
  }
  window.addEventListener('unhandledrejection', (e) => {
    if (/Extension context invalidated/.test(String((e.reason && e.reason.message) || e.reason))) { e.preventDefault(); retire(); }
  });

  const FAIL_PAUSE_MS = 60 * 1000;
  const LIVE_FRESH_MS = 30 * 1000;      // 신청 확인 N(신청 중인 사람으로 꽉 참)을 믿는 시간 — 그동안은 신청을 시작하지 않는다
  const CONTEST_MS = 15 * 60 * 1000;    // 「정원 초과」로 막힌 강습은 이 동안 쉬지 않고 매 바퀴 신청 확인을 물어, Y가 나오면 바로 다시 들어간다
  const OVER_RE = /정원을 초과/;
  const GONE_RE = /그 사이 자리가 찼습니다/;   // 화면의 최신 표에서 그 강습을 고를 수 없게 된 경우
  const DRAWER_W = 440;          // 서랍 처음 폭. 오른쪽 끝을 끌어 바꾸면 settings.drawerWidth 에 남긴다
  const DRAWER_MIN = 300;
  let drawerW = DRAWER_W;

  let busy = false;
  let backoff = 1;

  // ── 사이트 alert / confirm 받기(page-bridge.js) ─────────────
  const alerts = [];
  let bookingWish = null;   // 지금 신청 중인 줄 { id, label }
  document.addEventListener('os-alert', (e) => {
    alerts.push(String(e.detail));
    banner(`사이트 알림: ${String(e.detail).replace(/\s+/g, ' ').slice(0, 120)}`);
    // 「정원 초과」 뒤에는 사이트가 곧바로 처음 화면으로 넘어가므로, 알림을 받는 즉시 「바로 다시 노림」으로 적어 둔다
    if (bookingWish && OVER_RE.test(String(e.detail))) {
      const { id, label } = bookingWish;
      bookingWish = null;
      patchWish(id, { pausedUntil: 0, contestedAt: Date.now(), note: '정원 초과(신청 진행 중인 사람 있음) · 자리가 풀리면 바로 다시' });
      send({ type: 'notify', text: `🔁 ${label}\n정원 초과(다른 사람이 신청 진행 중)로 막혔습니다. 쉬지 않고 신청 확인을 계속 물어 자리가 풀리면 바로 다시 들어갑니다.` });
    }
  });
  const alertFound = (re) => alerts.some((a) => re.test(a));
  const lastAlert = () => alerts[alerts.length - 1] || '';
  const setFlow = (on) => document.dispatchEvent(new CustomEvent('os-flow', { detail: on ? 'on' : 'off' }));

  // ── 화면 위 진행 표시 (대시보드 「감시」 아래에도 같은 글) ─────────
  let bannerEl = null;
  let drawerOpen = false;
  function placeBanner() {
    if (bannerEl) bannerEl.style.left = `${(drawerOpen ? drawerW : 0) + 8}px`;
  }
  function banner(textValue) {
    if (!bannerEl) {
      bannerEl = document.createElement('div');
      bannerEl.style.cssText = 'position:fixed;left:8px;right:8px;bottom:8px;z-index:2147483646;' +
        'background:#002555;color:#fff;font:14px/1.5 sans-serif;padding:8px 12px;border-radius:8px;' +
        'box-shadow:0 4px 16px rgba(0,0,0,.3);white-space:pre-wrap';
      document.documentElement.appendChild(bannerEl);
      placeBanner();
    }
    bannerEl.textContent = `[수강신청 도우미] ${textValue}`;
    if (runner && alive()) chrome.storage.local.set({ progress: { t: Date.now(), text: textValue } }).catch(() => {});
  }

  // ── 서랍: 사이트 왼쪽에 대시보드 ──────────────────────────
  // 열면 사이트 본문을 오른쪽으로 밀어 둘이 나란히 보이게 한다(사이트의 고정 요소는 서랍 아래로 가릴 수 있음)
  function setupDrawer() {
    if (window.top !== window) return;
    const css = document.createElement('style');
    document.documentElement.appendChild(css);
    const clampW = (w) => Math.round(Math.max(DRAWER_MIN, Math.min(window.innerWidth * 0.85, Number(w) || DRAWER_W)));

    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;top:0;bottom:0;left:0;z-index:2147483647;' +
      'background:#f4f6f9;box-shadow:2px 0 12px rgba(0,0,0,.25);transition:transform .2s;';
    const frame = document.createElement('iframe');
    frame.src = chrome.runtime.getURL('src/ui/dashboard.html?drawer=1');
    frame.title = '수강신청 도우미 대시보드';
    frame.style.cssText = 'border:0;width:100%;height:100%;display:block;';
    box.appendChild(frame);

    // 오른쪽 끝을 끌어 폭을 바꾼다(끄는 동안은 서랍 안 화면이 마우스를 가져가지 않게 막는다)
    const grip = document.createElement('div');
    grip.title = '끌어서 서랍 폭 바꾸기';
    grip.style.cssText = 'position:absolute;top:0;right:-4px;width:8px;height:100%;cursor:ew-resize;z-index:1;';
    box.appendChild(grip);

    const handle = document.createElement('button');
    handle.type = 'button';
    handle.title = '수강신청 도우미 서랍 열기 / 닫기';
    handle.style.cssText = 'position:fixed;top:40%;z-index:2147483647;width:28px;padding:12px 0;border:0;' +
      'border-radius:0 8px 8px 0;background:#002555;color:#fff;font:bold 13px/1.3 sans-serif;cursor:pointer;' +
      'writing-mode:vertical-rl;letter-spacing:2px;box-shadow:2px 2px 8px rgba(0,0,0,.25);transition:left .2s;';
    handle.onclick = async () => {
      const { settings = {} } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, drawerOpen: !drawerOpen } });
    };

    const layout = () => {
      box.style.width = `${drawerW}px`;
      box.style.transform = drawerOpen ? 'none' : `translateX(-${drawerW + 16}px)`;
      handle.style.left = `${drawerOpen ? drawerW : 0}px`;
      handle.textContent = drawerOpen ? '◀ 닫기' : '도우미 ▶';
      css.textContent = `html.os-drawer-open { padding-left: ${drawerW}px !important; box-sizing: border-box !important; }`;
      document.documentElement.classList.toggle('os-drawer-open', drawerOpen);
      placeBanner();
    };
    const apply = (settings) => {
      drawerOpen = settings.drawerOpen !== false;
      if (!dragging) drawerW = clampW(settings.drawerWidth);
      layout();
    };

    let dragging = false;
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      dragging = true;
      grip.setPointerCapture(e.pointerId);
      frame.style.pointerEvents = 'none';
      box.style.transition = handle.style.transition = 'none';
    });
    grip.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      drawerW = clampW(e.clientX);
      layout();
    });
    const endDrag = async () => {
      if (!dragging) return;
      dragging = false;
      frame.style.pointerEvents = '';
      box.style.transition = 'transform .2s';
      handle.style.transition = 'left .2s';
      if (!alive()) return;
      const { settings = {} } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, drawerWidth: drawerW } });
    };
    grip.addEventListener('pointerup', endDrag);
    grip.addEventListener('pointercancel', endDrag);
    window.addEventListener('resize', () => { drawerW = clampW(drawerW); layout(); });

    document.documentElement.append(box, handle);
    chrome.storage.local.get('settings').then(({ settings = {} }) => apply(settings));
    chrome.storage.onChanged.addListener((ch) => {
      if (ch.settings) apply(ch.settings.newValue || {});
    });
  }

  // ── 잔여석 모으기: 마지막으로 본 줄들(모집|상품|강습명 → 줄) ───────────
  const seen = new Map();
  const keyOf = (groupCode, productCode, name) => `${groupCode}|${productCode}|${name}`;
  function remember(rows) {
    rows.forEach((r) => seen.set(keyOf(r.groupCode, r.productCode, r.name), { ...seen.get(keyOf(r.groupCode, r.productCode, r.name)), ...r }));
  }
  const strip = ({ groupCode, groupName, productCode, product, kind, name, time, level, capacity, left, open, sub }) =>
    ({ groupCode, groupName, productCode, product, kind, name, time, level, capacity, left, open, sub });

  /** 사이트 화면에서 나온 강습 표 · 신청 확인 응답(page-bridge.js)도 기록한다 */
  document.addEventListener('os-xhr', (e) => {
    let d;
    try { d = JSON.parse(e.detail); } catch { return; }
    const q = new URLSearchParams(d.params || '');
    const groupCode = q.get('productGroupCode') || '';
    const productCode = q.get('productCode') || '';
    if (d.kind === 'selectSubProductListForClassLimit') {
      const rows = OS.parseClasses(d.text).map((r) => ({ ...r, groupCode, productCode }));
      if (!rows.length) return;
      remember(rows);
      send({ type: 'snapshot', snap: { t: Date.now(), source: 'screen', rows: rows.map(strip) } });
    } else {
      let yn = null;
      try { yn = JSON.parse(d.text).availableYN; } catch { return; }
      const sub = q.get('subProductCode') || '';
      const row = [...seen.values()].find((r) => r.groupCode === groupCode && r.productCode === productCode && r.sub === sub);
      if (!row || (yn !== 'Y' && yn !== 'N')) return;
      Object.assign(row, { live: yn, liveAt: Date.now() });
      send({ type: 'live', t: Date.now(), source: 'screen', row: strip(row), live: yn });
    }
  });

  // ── 인증번호(텔레그램) · 입장한 자리 붙잡기 ───────────────────
  // 입장(이름 · 연락처 칸이 열림)한 뒤에는 새로고침하지도, 처음부터 다시 하지도 않는다.
  // 인증번호 창이 3분 만료로 닫히면 같은 화면에서 「예약하기(현장결제)」를 다시 눌러 새 인증번호를 받는다.
  const RESULT_RE = /\[SUCCESS\]|같은 권종|1인 최대|예약 등록에 실패/;   // 마지막 예약 요청의 결과 알림
  const MAX_OTP_SENDS = 5;                                               // 인증번호 문자는 한 번 입장에 최대 5번(약 15분)
  const alertsSince = (mark, re) => alerts.slice(mark).some((a) => re.test(a));

  let otpCode = null;
  chrome.runtime.onMessage.addListener((m) => {
    if (m.type === 'otp') otpCode = m.code;
  });

  /** 텔레그램에 인증번호를 물어 둔다(답장이 오면 otpCode 에 들어온다) */
  async function askOtp(label, why) {
    otpCode = null;
    const res = await send({ type: 'waitOtp', label: why ? `${label}\n${why}` : label });
    banner(res && res.telegram
      ? `${label}\n자리를 붙잡고 인증번호를 기다립니다. 텔레그램으로 답장하거나 이 화면에 직접 넣어도 됩니다.`
      : `${label}\n자리를 붙잡고 인증번호를 기다립니다. 텔레그램이 설정되지 않았으니 이 화면에 직접 넣어 주세요.`);
  }

  /** 인증번호 창 하나(3분)를 지킨다. 결과 알림이 나오면 true, 결과 없이 창이 닫히면(만료) false */
  async function otpRound(label, n) {
    await askOtp(label, n > 1 ? `인증번호를 다시 보냈습니다(${n}번째). 새로 온 번호를 답장해 주세요.` : '');
    for (;;) {
      if (alertFound(RESULT_RE)) { send({ type: 'cancelOtp' }); return true; }
      if (!shown($('#authModal'))) {
        // 인증이 끝났으면(직접 넣은 경우 포함) 예약 저장 응답을 끝까지 기다린다(몰리면 늦을 수 있음).
        // 인증 완료 없이 닫혔으면 3분 만료 — 8초 안에 결과가 없으면 만료로 본다
        const closedAt = Date.now();
        const r = await waitFor(() => alertFound(RESULT_RE)
          || (!alertFound(/인증이 완료/) && Date.now() - closedAt > 8000 && 'EXPIRED'), 10 * 60 * 1000);
        send({ type: 'cancelOtp' });
        return !!r && r !== 'EXPIRED';
      }
      if (otpCode) {
        const code = otpCode;
        otpCode = null;
        const mark = alerts.length;
        setValue('#authNumber', code);
        must($('#authModal button[onclick*="verify"]'), '인증하기 버튼').click();
        await waitFor(() => alerts.length > mark, 5000, 200);
        if (alertsSince(mark, /일치하지/)) await askOtp(label, '인증번호가 맞지 않습니다. 다시 답장해 주세요.');
        continue;
      }
      await sleep(300);
    }
  }

  /** 입장한 뒤: 인증번호를 받아 예약이 끝날 때까지 이 화면에서 붙잡는다. 결과 알림이 나오면 true */
  async function holdUntilResult(label) {
    let sends = 0;
    for (;;) {
      if (alertFound(RESULT_RE)) return true;
      if (sends >= MAX_OTP_SENDS) {
        const text = `${label}\n인증번호를 ${sends}번 보냈지만 인증하지 못했습니다. 자리는 그대로 붙잡고 있습니다.\n화면의 「예약하기(현장결제)」를 직접 눌러 인증해 주세요.`;
        banner(text);
        send({ type: 'notify', text: `⏸ ${text}` });
        return !!(await waitFor(() => alertFound(RESULT_RE), 6 * 60 * 60 * 1000, 1000));
      }
      const mark = alerts.length;
      const xmark = xhrMark();
      (await step(7, sends ? `인증번호 다시 받기 (${sends + 1}번째)` : '예약하기(현장결제)', must($('#nextBtnForPayment2'), '예약하기(현장결제) 버튼'))).click();
      sends++;
      await waitFor(() => shown($('#authModal')) || alertsSince(mark, /실패|입력하세요|입력해주시기/) || xhrFailedSince(xmark));
      if (!shown($('#authModal'))) {
        banner(`${label}\n인증번호 창이 열리지 않았습니다: ${lastAlert() || '응답 없음'}\n자리는 그대로 두고 10초 뒤 다시 누릅니다.`);
        await sleep(10000);
        continue;
      }
      await step(8, '인증번호', $('#authModal'));
      if (await otpRound(label, sends)) return true;
      if (sends < MAX_OTP_SENDS) send({ type: 'notify', text: `⏳ ${label}\n인증 시간(3분)이 지났습니다. 자리는 그대로 두고 인증번호를 다시 보냅니다.` });
    }
  }

  // ── 저장 ──────────────────────────────────────────────────
  async function load() {
    const got = await chrome.storage.local.get(['settings', 'applicants', 'wishes', 'catalog']);
    const m = OS.wishesFrom(got.applicants, got.wishes);
    if (m.migrated) await chrome.storage.local.set({ applicants: m.applicants, wishes: m.wishes });
    return { ...got, applicants: m.applicants, wishes: m.wishes };
  }

  /** 수강신청 목록의 한 줄을 고친다. others 가 있으면 같은 신청인의 기다리는 다른 줄에도 적용 */
  async function patchWish(wishId, patch, others) {
    const { wishes = [] } = await chrome.storage.local.get('wishes');
    const w = wishes.find((x) => x.id === wishId);
    if (!w) return;
    wishes.forEach((x) => {
      if (x.id === wishId) Object.assign(x, patch);
      else if (others && x.applicantId === w.applicantId && x.status === 'pending') Object.assign(x, others);
    });
    await chrome.storage.local.set({ wishes });
  }

  // ── 감시 ──────────────────────────────────────────────────
  let runner = false;
  let phase = 0;

  /** 기다리는 줄: 상태가 기다림이고 신청인이 있는 것 (목록 순서 그대로) */
  const pendingItems = (applicants, wishes) => {
    const on = new Set(applicants.map((a) => a.id));
    return wishes.filter((w) => w.status === 'pending' && w.enabled !== false && on.has(w.applicantId)).map((item) => ({ item }));
  };

  /** ① 강습 표로 볼 곳: 희망 강습의 상품분류를 먼저, 이어서 강습 목록에서 체크한(감시할) 상품분류 */
  async function tableTargets(settings, applicants, wishes, catalog) {
    const group = catalog.group;
    const nameOf = (code) => ((catalog.products || []).find((p) => p.code === code) || {}).name || code;
    const wished = [...new Set(pendingItems(applicants, wishes).map(({ item }) => item.productCode))];
    const codes = [...new Set([...wished, ...OS.watchedProducts(catalog, settings)])];
    return codes.map((productCode) => ({ group, productCode, productName: nameOf(productCode) }));
  }

  const shortGroup = (g) => String(g.name || '').replace(/\s*회원모집$/, '').replace(/^\d{4}년\s*/, '');

  async function pollTables(settings, applicants, wishes, catalog) {
    const rows = [];
    const list0 = await tableTargets(settings, applicants, wishes, catalog);
    for (const [i, t] of list0.entries()) {
      banner(`강습 표 확인 ${i + 1}/${list0.length} · ${shortGroup(t.group)} · ${t.productName || t.productCode}`);
      const html = await OS.classesHtml(t.group, t.productCode);
      const list = OS.parseClasses(html);
      if (!busy && stagedFor(t.group, t.productCode)) fillTable(html);   // 열어 둔 표도 같은 응답으로 최신으로
      list.forEach((r) => rows.push({ ...r, groupCode: t.group.code, groupName: r.groupName || t.group.name, productCode: t.productCode }));
      await sleep(250);
    }
    remember(rows);
    await send({ type: 'snapshot', snap: { t: Date.now(), source: 'poll', rows: rows.map(strip) } });
    return `강습 표 ${rows.length}줄`;
  }

  /** ② 신청 확인으로 볼 곳: 희망 강습 중 표에 자리가 있고 권종코드가 있는 줄 */
  function liveTargets(applicants, wishes, catalog) {
    const now = Date.now();
    return pendingItems(applicants, wishes)
      .filter(({ item }) => !(item.pausedUntil > now))
      .map(({ item }) => seen.get(keyOf(catalog.group.code, item.productCode, item.className)))
      .filter((r, i, arr) => r && r.sub && OS.hasSeat(r) && arr.indexOf(r) === i);
  }

  async function pollLive(rows, group) {
    for (const [i, row] of rows.entries()) {
      banner(`신청 확인 ${i + 1}/${rows.length} · ${row.product} ${row.name}`);
      const yn = await OS.liveAvailable(group, row.productCode, row.sub);
      if (yn) {
        Object.assign(row, { live: yn, liveAt: Date.now() });
        await send({ type: 'live', t: Date.now(), source: 'poll', row: strip(row), live: yn });
      }
      await sleep(250);
    }
    return `신청 확인 ${rows.length}줄`;
  }

  const contested = (w) => w && w.contestedAt && Date.now() - w.contestedAt < CONTEST_MS;

  /** 지금 신청을 시작해도 되는 자리인가: 표에 자리가 있고, 최근 신청 확인이 N이 아닐 것.
   *  「정원 초과」로 막혔던 줄은 그 뒤에 받은 신청 확인이 Y일 때만(헛걸음으로 새로고침을 되풀이하지 않게) */
  function bookable(row, w) {
    if (!OS.hasSeat(row)) return false;
    if (contested(w)) return row.live === 'Y' && row.liveAt > w.contestedAt && Date.now() - row.liveAt < LIVE_FRESH_MS;
    return !(row.live === 'N' && Date.now() - (row.liveAt || 0) < LIVE_FRESH_MS);
  }

  /** 「정원 초과」로 막혔던 줄의 표 줄(매 바퀴 신청 확인을 물을 곳) */
  function contestedRows(applicants, wishes, catalog) {
    return pendingItems(applicants, wishes)
      .filter(({ item }) => contested(item))
      .map(({ item }) => seen.get(keyOf(catalog.group.code, item.productCode, item.className)))
      .filter((r, i, arr) => r && r.sub && OS.hasSeat(r) && arr.indexOf(r) === i);
  }

  // ── 미리 열어 두기 ──────────────────────────────────────
  // 1지망(목록 맨 위의 신청할 수 있는 줄)의 상품분류 강습 표까지 미리 열어 두고(동의 체크까지), 감시가 받은 표로 계속 최신으로 바꿔 둔다.
  // 그 상품분류의 강습에 자리가 나면 1~4단계 없이 바로 강습을 고른다. 다른 상품분류면 처음부터 이동해 신청한다.
  // 오래 열어 두면 사이트 세션이 끊길 수 있으므로 일정 시간마다 새로 연다.
  const STAGE_TTL_MS = 20 * 60 * 1000;
  const STAGE_RETRY_MS = 60 * 1000;
  let stagedAt = 0;
  let stageFailAt = 0;
  const val = (sel) => { const e = $(sel); return e ? e.value : ''; };
  function stagedFor(group, productCode) {
    const agree = $('#agreeCheckBox2');
    return !!(stagedAt && agree && agree.checked && shown($('#productSubCardListArea'))
      && val('#productGroupCode') === group.code && val('#productCode') === productCode);
  }
  const fillTable = (html) => document.dispatchEvent(new CustomEvent('os-fill-table', { detail: html }));

  /** 미리 열어 둘 상품분류: 이름 · 연락처가 있는 신청인의, 쉬지 않는 기다림 줄 중 맨 위 */
  function stageTarget(applicants, wishes) {
    const now = Date.now();
    const apps = new Map(applicants.map((a) => [a.id, a]));
    const w = wishes.find((x) => x.status === 'pending' && x.enabled !== false && !(x.pausedUntil > now)
      && apps.get(x.applicantId) && apps.get(x.applicantId).name && apps.get(x.applicantId).phone);
    return w ? w.productCode : null;
  }

  async function ensureStaged(group, productCode) {
    if (busy) return;
    if (stagedFor(group, productCode)) {
      if (Date.now() - stagedAt < STAGE_TTL_MS) return;
      banner('미리 열어 둔 화면이 오래되어 새로 엽니다.');
      location.reload();
      return new Promise(() => {});   // 새로 읽히면 새 스크립트가 이어받는다
    }
    if (stagedAt) {   // 1지망이 바뀌었거나 화면이 달라졌다 → 처음 화면에서 다시 연다
      stagedAt = 0;
      location.reload();
      return new Promise(() => {});
    }
    if (Date.now() - stageFailAt < STAGE_RETRY_MS) return;
    busy = true;
    alerts.length = 0;
    setFlow(true);
    stepMode = { title: '미리 열어 두기', total: 4, pause: 0 };
    stepLabel = '1지망 강습 표까지 열어 두고 기다립니다(신청하지 않음)';
    try {
      const agree = await openUntilAgree(group, productCode);
      if (!agree.checked) agree.click();
      const rows = await waitFor(() => document.querySelectorAll('#productSubCardListArea tr').length);
      if (!rows) throw new Error(lastAlert() || '강습 표가 열리지 않았습니다');
      stagedAt = Date.now();
    } catch (e) {
      stageFailAt = Date.now();
      banner(`미리 열어 두기 실패: ${e.message || e}\n자리가 나면 처음부터 이동해 신청합니다. 1분 뒤 다시 엽니다.`);
    } finally {
      setFlow(false);
      stepMode = { title: '신청 진행', total: STEPS, pause: 0 };
      busy = false;
    }
  }

  async function cycle(settings, applicants, wishes, catalog) {
    const group = catalog && catalog.group;
    if (!group) { banner('대시보드에서 「강습 목록 불러오기」를 먼저 해 주세요.'); return; }
    const first = stageTarget(applicants, wishes);
    if (first) await ensureStaged(group, first);
    // 두 과정을 번갈아: 짝수 차례는 강습 표, 홀수 차례는 신청 확인(물어볼 줄이 없으면 강습 표)
    const live = phase++ % 2 === 1 ? liveTargets(applicants, wishes, catalog) : [];
    let did = live.length ? await pollLive(live, group) : await pollTables(settings, applicants, wishes, catalog);
    // 「정원 초과」로 막혔던 줄은 강습 표 차례에도 신청 확인을 물어 매 바퀴(5초) 본다
    const hot = live.length ? [] : contestedRows(applicants, wishes, catalog);
    if (hot.length) did += ` · ${await pollLive(hot, group)}(정원 초과 다시 노림)`;

    // 목록 위에서부터: 신청인의 이름 · 연락처가 있으며 자리가 난 첫 줄
    const now = Date.now();
    const apps = new Map(applicants.map((a) => [a.id, a]));
    for (const w of wishes) {
      const app = apps.get(w.applicantId);
      if (!app || !app.name || !app.phone) continue;
      if (w.status !== 'pending' || w.enabled === false || w.pausedUntil > now) continue;  // 체크를 푼 줄은 신청하지 않는다
      if (bookable(seen.get(keyOf(group.code, w.productCode, w.className)), w)) {
        await book(group, app, w);
        return; // 한 바퀴에 하나만. 페이지가 다시 읽힐 수도 있다.
      }
    }
    banner(`감시 중 · ${new Date().toLocaleTimeString()} · ${did} 확인 · 기다리는 줄 ${pendingItems(applicants, wishes).length}개`);
  }

  async function loop() {
    for (;;) {
      if (!alive()) { retire(); return; }
      const { settings = {}, applicants = [], wishes = [], catalog = null } = await load();
      if (!settings.monitoring) {
        if (bannerEl) banner('감시 꺼짐');
        await sleep(2000);
        continue;
      }
      const r = await send({ type: 'isRunner' });
      runner = !!(r && r.runner);
      if (!runner) { banner('다른 탭에서 감시 중입니다.'); await sleep(5000); continue; }
      if (!busy) {
        try {
          await cycle(settings, applicants, wishes, catalog);
          backoff = 1;
        } catch (e) {
          backoff = Math.min(backoff * 2, 12);
          send({ type: 'pollError', error: String(e.message || e) });
          banner(`오류: ${e.message || e} · ${5 * backoff}초 뒤 다시`);
        }
      }
      const base = Math.max(3, Number(settings.intervalSec) || 5) * 1000 * backoff;
      await sleep(base + (Math.random() * 2 - 1) * 1000);
    }
  }

  // ── 신청 진행 ─────────────────────────────────────────────
  // 기다리는 동안 서버에는 아무것도 묻지 않는다. 내 화면만 지켜보다가, 사이트가 받아 온 응답으로 화면이 바뀌는 순간 다음 단계로 간다.
  // 기다리는 것은 서버 부담이 없으므로 넉넉히 기다린다(몰리는 날 응답이 늦어도 먼저 포기하지 않게).
  const WAIT_MS = 60 * 1000;
  const STEP_TRIES = 3;          // 사이트 요청이 오류로 끝났을 때만 그 단계를 다시 누른다(최대 3번)
  const CLICK_LOCK_MS = 5000;    // 모집 분류 카드는 한 번 누르면 5초 동안 다시 눌러도 반응하지 않는다(사이트의 클릭 잠금)

  /** fn() 이 값을 돌려줄 때까지 기다린다. 화면이 바뀌거나 사이트 알림 · 요청이 끝나면 곧바로 다시 본다(서버 요청 없음) */
  function waitFor(fn, timeout = WAIT_MS, fallback = 500) {
    return new Promise((resolve) => {
      let done = false;
      let obs = null, tick = null, limit = null;
      const finish = (v) => {
        if (done) return;
        done = true;
        obs && obs.disconnect();
        clearInterval(tick);
        clearTimeout(limit);
        document.removeEventListener('os-alert', check);
        document.removeEventListener('os-xhr-end', check);
        resolve(v);
      };
      function check() {
        if (done) return;
        let v = null;
        try { v = fn(); } catch { v = null; }
        if (v) finish(v);
      }
      check();
      if (done) return;
      obs = new MutationObserver(check);
      obs.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'disabled'] });
      document.addEventListener('os-alert', check);
      document.addEventListener('os-xhr-end', check);
      tick = setInterval(check, fallback);   // 화면 변화로 잡히지 않는 것(로딩 상태 등)을 위한 느린 확인
      limit = setTimeout(() => finish(null), timeout);
    });
  }

  // 사이트가 스스로 보내는 요청의 끝(page-bridge.js 가 알려 줌). 오류로 끝난 요청만 「다시 누를」 근거로 쓴다
  const xhrEnds = [];
  document.addEventListener('os-xhr-end', (e) => {
    try { xhrEnds.push(JSON.parse(e.detail)); } catch { /* 무시 */ }
    if (xhrEnds.length > 200) xhrEnds.splice(0, 100);
  });
  const xhrMark = () => xhrEnds.length;
  const xhrFailedSince = (mark) => xhrEnds.slice(mark).find((x) => !x.ok);

  /** 한 단계: target() 을 눌러 next() 가 나타나기를 기다린다.
   *  다음 화면이 나오면 바로 다음 단계로. 사이트 요청이 오류로 끝났을 때만 그 단계만 다시 누른다(처음부터 다시 하지 않음) */
  async function advance(n, what, target, next, { lock = 0, tries = STEP_TRIES } = {}) {
    for (let k = 1; ; k++) {
      const el = must(await waitFor(target), what);
      const mark = xhrMark();
      (await step(n, k > 1 ? `${what} (다시 누름 ${k}번째)` : what, el)).click();
      const pressedAt = Date.now();
      const r = await waitFor(() => next() || (xhrFailedSince(mark) ? 'FAILED' : null));
      if (r && r !== 'FAILED') return r;
      if (!r) throw new Error(`「${what}」 뒤 화면이 ${WAIT_MS / 1000}초 안에 바뀌지 않았습니다`);
      const bad = xhrFailedSince(mark);
      if (k >= tries) throw new Error(`「${what}」 요청이 ${k}번 오류로 끝났습니다(${bad.status || '연결 오류'})`);
      banner(`${stepMode.title} ${n}/${stepMode.total} · 「${what}」 요청이 오류로 끝나(${bad.status || '연결 오류'}) 그 단계만 다시 누릅니다.\n${stepLabel}`);
      await sleep(Math.max(0, Math.max(lock, 1500) - (Date.now() - pressedAt)));
    }
  }

  function setValue(sel, value) {
    const el = $(sel);
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function closePopups() {
    document.querySelectorAll('[id^="swxnpNoticePopup_"] button').forEach((b) => {
      if (shown(b) && /확인|×/.test(b.textContent)) b.click();
    });
  }

  /** 신청 진행 단계: 안내 글에 n/8 을 띄우고, 누를 곳으로 화면을 옮겨 빨간 테두리로 잠깐 표시한 뒤 누른다.
   *  흐름 시험은 같은 함수를 쓰되 단계 수 · 머리말 · 멈춤을 바꾼다(stepMode) */
  const STEPS = 8;
  let stepLabel = '';
  // 신청은 쉬지 않고 바로 누른다(빨간 테두리는 그대로 1.5초 남는다). 흐름 시험만 눈으로 보도록 1.2초씩 쉰다
  let stepMode = { title: '신청 진행', total: STEPS, pause: 0 };
  // 신청할 때 단계마다 누른 시각(걸린 시간 기록용)
  let stepTimes = [];
  /** 걸린 시간 글: 「3.2초 (1 예약하기 0.4 · 2 모집 분류 0.6 …)」 — 각 단계는 그 단계를 누른 때부터 다음 단계를 누를 때까지 */
  function timingText(t0, tEnd = Date.now()) {
    const sec = (ms) => (ms / 1000).toFixed(1);
    const parts = stepTimes.map((s, i) => `${s.n} ${s.what} ${sec((stepTimes[i + 1] ? stepTimes[i + 1].t : tEnd) - s.t)}`);
    const first = stepTimes.length ? stepTimes[0].t - t0 : 0;
    return `${sec(tEnd - t0)}초 (${first >= 100 ? `시작 ${sec(first)} · ` : ''}${parts.join(' · ')})`;
  }
  async function step(n, what, el) {
    stepTimes.push({ n, what: what.replace(/ 「.*$/, ''), t: Date.now() });
    banner(`${stepMode.title} ${n}/${stepMode.total} · ${what}\n${stepLabel}`);
    if (!el) return el;
    el.scrollIntoView({ block: 'center' });
    const { outline, outlineOffset } = el.style;
    el.style.outline = '3px solid #ff3b30';
    el.style.outlineOffset = '2px';
    setTimeout(() => { el.style.outline = outline; el.style.outlineOffset = outlineOffset; }, Math.max(1500, stepMode.pause + 500));
    await sleep(stepMode.pause);
    return el;
  }

  /** 예약하기 → 모집 분류 → 상품분류 → 동의 체크박스까지(신청과 흐름 시험이 함께 쓴다). 동의 체크박스를 돌려준다 */
  async function openUntilAgree(group, productCode) {
    // 사이트 스크립트까지 다 읽힌 뒤에 시작한다(버튼이 부르는 함수가 준비된 상태)
    must(await waitFor(() => document.readyState === 'complete'), '페이지 로딩 완료');
    closePopups();
    window.scrollTo(0, 0);
    const groupCard = () => $(`[onclick*="productGroupCard"][onclick*="'${group.code}'"]`);
    const productCard = () => $(`[onclick*="productCard"][onclick*="'${productCode}'"]`);
    const agreeBox = () => { const c = $('#agreeCheckBox2'); return shown(c) && c; };
    await advance(1, '예약하기', () => [...document.querySelectorAll('a,button')].find((b) => /startRes/.test(b.getAttribute('onclick') || '')), groupCard);
    await advance(2, '모집 분류', groupCard, productCard, { lock: CLICK_LOCK_MS });
    await advance(3, '상품분류', productCard, agreeBox);
    return step(4, '개인정보 동의', must(await waitFor(agreeBox), '동의 체크박스'));
  }

  /** 흐름 시험: 강습 표가 열리는 데까지 눌러 보이고 멈춘다. 신청하지 않는다 */
  async function flowTest(group, product) {
    if (busy) return;
    busy = true;
    alerts.length = 0;
    setFlow(true);
    stepMode = { title: '흐름 시험', total: 5, pause: 1200 };
    stepLabel = `${product.name || product.code} — 강습 선택 · 신청은 하지 않습니다`;
    try {
      const agree = await openUntilAgree(group, product.code);
      if (!agree.checked) agree.click();
      const rows = await waitFor(() => {
        const list = [...document.querySelectorAll('#productSubCardListArea tr')].filter((tr) => OS.rowInfo(tr));
        return list.length && list;
      });
      if (!rows) throw new Error(lastAlert() || '강습 표가 열리지 않았습니다');
      await step(5, '강습 표', $('#productSubCardListArea'));
      const free = rows.filter((tr) => OS.hasSeat(OS.rowInfo(tr))).length;
      banner(`흐름 시험 끝: 강습 표 ${rows.length}줄이 열렸습니다(자리 있는 줄 ${free}개). 신청은 하지 않았습니다.\n10초 뒤 처음 화면으로 돌아갑니다.`);
    } catch (e) {
      banner(`흐름 시험 실패: ${e.message || e}\n10초 뒤 처음 화면으로 돌아갑니다.`);
    } finally {
      setFlow(false);
      stepMode = { title: '신청 진행', total: STEPS, pause: 0 };
      stagedAt = 0;
    }
    await sleep(10000);
    location.reload();
  }

  chrome.runtime.onMessage.addListener((m, _sender, reply) => {
    if (m.type !== 'flowTest') return;
    if (busy) { reply({ ok: false, error: '지금 다른 진행 중입니다. 잠시 뒤 다시 눌러 주세요.' }); return; }
    reply({ ok: true });
    flowTest(m.group, m.product);
  });

  function must(v, what) {
    if (!v) throw new Error(`${what}을(를) 찾지 못했습니다`);
    return v;
  }

  async function book(group, app, item) {
    busy = true;
    alerts.length = 0;
    setFlow(true);
    const label = `${app.name} · ${item.productName} ${item.className}`;
    send({ type: 'notify', text: `🟢 자리 발견: ${label}\n신청을 시작합니다.` });
    stepLabel = label;
    const t0 = Date.now();
    stepTimes = [];
    bookingWish = { id: item.id, label };
    banner(`자리 발견: ${label} — 신청 진행 중`);
    try {
      const pre = stagedFor(group, item.productCode);
      if (!pre) {
        const agree = await openUntilAgree(group, item.productCode);
        if (!agree.checked) agree.click();
      }

      const findRow = () => [...document.querySelectorAll('#productSubCardListArea tr')]
        .find((tr) => { const i = OS.rowInfo(tr); return i && i.name === item.className; });
      const openRadio = () => { const r = findRow(); return r && r.querySelector('input[type="radio"]:not([disabled])'); };
      if (pre && !openRadio()) {
        // 열어 둔 표가 자리가 나기 전 것이면 표만 새로 받아 넣는다(요청 1번)
        await step(4, '열어 둔 강습 표 새로 받기');
        fillTable(await OS.classesHtml(group, item.productCode));
        await waitFor(openRadio, 5000);
      }
      const row = must(await waitFor(findRow), `강습 「${item.className}」`);
      if (!OS.hasSeat(OS.rowInfo(row))) throw new Error('그 사이 자리가 찼습니다');
      // 라디오를 누르면 사이트가 정원 확인을 묻고, 통과하면 이름 · 연락처 칸을 연다(입장)
      await advance(5, `강습 선택 「${item.className}」${pre ? ' (열어 둔 표에서 바로)' : ''}`, openRadio,
        () => shown($('#resInfoArea')) || alertFound(/정원을 초과|선택하시기/));
      if (!shown($('#resInfoArea'))) throw new Error(lastAlert() || '예약자 정보 칸이 열리지 않았습니다');

      const took = timingText(t0);   // 자리 발견부터 이름 · 연락처 칸이 열릴 때까지(입장)
      console.info('[오션사이드] 입장까지', took);
      await step(6, '이름 · 연락처', $('#resInfoArea'));
      setValue('#userName', app.name);
      setValue('#userPhoneNumber', String(app.phone).replace(/\D/g, ''));
      send({ type: 'notify', text: `🎫 입장: ${label}\n자리를 잡았습니다. 이름 · 연락처를 넣고 인증번호를 기다립니다.\n⏱ 입장까지 ${took}` });

      const done = await holdUntilResult(label);
      const msg = alerts.join('\n');
      if (/\[SUCCESS\]/.test(msg)) {
        await patchWish(item.id, { status: 'done', note: `신청 완료 ${new Date().toLocaleString()}` },
          { status: 'hold', note: '다른 희망 강습이 신청되어 대기' });
        send({ type: 'notify', text: `✅ 신청 완료: ${label}\n현장 방문 결제를 잊지 마세요.` });
        banner(`신청 완료: ${label}`);
      } else if (/같은 권종|이미 \[/.test(msg)) {
        await patchWish(item.id, { status: 'done', note: '이미 예약되어 있음' });
        send({ type: 'notify', text: `ℹ️ ${label}\n이미 예약되어 있다고 합니다.` });
      } else if (/최대/.test(msg)) {
        await patchWish(item.id, { status: 'hold', note: '1인 최대 강습 수 초과' }, { status: 'hold', note: '1인 최대 강습 수 초과' });
        send({ type: 'notify', text: `⛔ ${label}\n1인 최대 강습 수를 넘어 신청할 수 없습니다.` });
      } else {
        await patchWish(item.id, { pausedUntil: Date.now() + FAIL_PAUSE_MS, note: (done ? lastAlert() : '결과 알림 없음').slice(0, 80) });
        send({ type: 'notify', text: `⚠️ ${label}\n신청이 끝나지 않았습니다: ${(lastAlert() || '결과 알림 없음').slice(0, 200)}` });
      }
    } catch (e) {
      if (GONE_RE.test(String(e.message || e))) {
        // 받아 온 표로는 자리가 있었는데 화면에서 고를 수 없다 = 그 사이 다른 사람이 가져갔다. 쉬지 않고 곧바로 다시 지켜본다
        banner(`${label}\n그 사이 자리가 찼습니다. 쉬지 않고 계속 지켜봅니다. ⏱ ${timingText(t0)}`);
      } else if (OVER_RE.test(String(e.message || e))) {
        banner(`정원 초과: ${label}\n자리가 풀리면 바로 다시 들어갑니다. ⏱ ${timingText(t0)}`);   // 기록 · 알림은 알림을 받은 때 이미 했다
      } else {
        await patchWish(item.id, { pausedUntil: Date.now() + FAIL_PAUSE_MS, note: String(e.message || e).slice(0, 80) });
        send({ type: 'notify', text: `⚠️ ${label}\n${e.message || e}\n⏱ 멈춘 때까지 ${timingText(t0)}` });
        banner(`신청 실패: ${e.message || e}`);
      }
    } finally {
      stagedAt = 0;   // 신청을 거친 화면은 다시 열어 둔다
      bookingWish = null;
      setFlow(false);
      busy = false;
    }
  }

  setupDrawer();
  loop();
})();
