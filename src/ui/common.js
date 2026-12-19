/*
 * 대시보드가 함께 쓰는 것: 요소 찾기 · 글 다듬기 · 아이콘 · 접기, 보는 사이트(OSU.site), 저장된 값(state)과 그리기.
 * 대시보드의 파일은 common → catalog → wishes → seats → csv → telegram → relay → dashboard 차례로 읽히고(dashboard.html), OSU 로 서로 이어진다.
 * 모든 값은 이 컴퓨터의 chrome.storage.local에만 저장된다(성명 · 연락처 · 봇 토큰 포함). 고치는 것은 store.js(OSS)로 한다.
 * 한 번에 한 사이트를 본다: 서랍은 그 탭의 사이트(?site=)로 열리고, 새 탭은 마지막으로 고른 사이트(settings.site)로 열린다.
 * state 는 함께 쓰는 값(신청인 · 텔레그램 …)과 보는 사이트의 값(감시 켜기 · 강습 목록 · 수강신청 목록 · 상태 …)을 합친 것이다.
 * 다른 페이지 안의 틀(iframe)로 열렸을 때는 예약 화면이 바로 품은 서랍일 때만 그린다(아래 「틀 안에 열렸을 때」).
 */
var OSU = globalThis.OSU || (globalThis.OSU = {});
(function (OSU) {
  // ── 틀 안에 열렸을 때 ─────────────────────────────────────
  // 이 화면은 예약 사이트와 같은 주소(origin)의 어느 페이지든 틀에 넣을 수 있다(manifest 의 web_accessible_resources 는 경로까지 좁힐 수 없다).
  // 예약 화면이 아닌 그 사이트의 다른 페이지나 그 안의 다른 틀이 이 화면을 품어 놓고 누르게 꾸미지 못하게, 예약 화면이 바로 품은 서랍일 때만 그린다.
  // 확인이 끝날 때까지는(OSU.start) 아무것도 보이지 않고 눌리지도 않는다
  const framed = window.top !== window;
  if (framed) document.documentElement.style.setProperty('display', 'none', 'important');

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');
  const uniq = (arr) => [...new Set(arr)];
  const num = (n) => Number(n || 0).toLocaleString('ko-KR');

  // ── 시각 ──────────────────────────────────────────────────
  /** HH:mm */
  const hhmm = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  /** 12/16 14:03 */
  const mdhm = (t) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${hhmm(t)}`; };
  /** YYYY.MM.DD HH:mm:ss */
  const stamp = (t) => { if (!t) return '-'; const d = new Date(t); return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${hhmm(t)}:${pad(d.getSeconds())}`; };
  /** 강습 시간 「0530」 → 「05:30」 */
  const timeLabel = (t) => (t ? `${t.slice(0, 2)}:${t.slice(2)}` : '시간 없음');

  // ── 아이콘 ────────────────────────────────────────────────
  // 선형 아이콘(stroke 만, 24칸). 단추는 data-icon 으로 고르고 글은 title · aria-label 로 둔다
  const ICON_PATHS = {
    play: '<path d="M7 4.5v15l12-7.5z"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6"/><path d="M12 17.2v.1"/>',
    upload: '<path d="M12 15V3.5"/><path d="M7 8l5-5 5 5"/><path d="M4 15v4.5h16V15"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="1.5"/>',
    refresh: '<path d="M20 12a8 8 0 1 1-2.6-5.9L20 8.5"/><path d="M20 3.5v5h-5"/>',
    external: '<path d="M14 4h6v6"/><path d="M10 14 20 4"/><path d="M19 14v6H4V5h6"/>',
    test: '<path d="M9 3h6"/><path d="M10 3v6l-5.5 10a1.3 1.3 0 0 0 1.2 2h12.6a1.3 1.3 0 0 0 1.2-2L14 9V3"/><path d="M7.5 15h9"/>',
    userPlus: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M19 8v6"/><path d="M16 11h6"/>',
    plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
    save: '<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4"/><path d="M8 20v-6h8v6"/>',
    send: '<path d="M21 3 10 14"/><path d="M21 3l-6.5 18-4.5-7-7-4.5z"/>',
    download: '<path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/>',
    trash: '<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/>',
    close: '<path d="M6 6l12 12"/><path d="M18 6 6 18"/>',
    undo: '<path d="M4 12a8 8 0 1 0 2.6-5.9L4 8.5"/><path d="M4 3.5v5h5"/>',
  };
  const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON_PATHS[name] || ''}</svg>`;
  function setIcon(btn, name, label) {
    btn.dataset.icon = name;
    btn.innerHTML = icon(name);
    if (label) btn.title = label;
    btn.setAttribute('aria-label', btn.title);
    btn.classList.add('icon');
  }
  document.querySelectorAll('button[data-icon]').forEach((b) => setIcon(b, b.dataset.icon));
  const iconBtn = (name, label, attrs = '') => `<button type="button" class="icon small" title="${label}" aria-label="${label}" ${attrs}>${icon(name)}</button>`;
  const options = (list, selected) => list.map(([v, label]) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(label)}</option>`).join('');

  // ── 접기 · 펼치기: 제목(단추)이나 제목줄을 누르면 그 항목의 fold-body 를 접는다. 상태는 이 확장의 localStorage 에(서랍 · 새 탭 같이 씀) ──
  const FOLD_KEY = 'os.folds';
  const FOLD_DEFAULT = { monitor: true, catalog: true };   // 처음엔 감시 · 강습 목록을 접어 둔다
  function readFolds() { try { return { ...FOLD_DEFAULT, ...JSON.parse(localStorage.getItem(FOLD_KEY) || '{}') }; } catch { return { ...FOLD_DEFAULT }; } }
  function applyFold(sec, closed) {
    sec.classList.toggle('closed', closed);
    const btn = sec.querySelector('.fold-btn');
    btn.setAttribute('aria-expanded', String(!closed));
    btn.querySelector('.fold-icon').innerHTML = icon(closed ? 'plus' : 'minus');
  }
  function fold(sec, closed) {
    try { localStorage.setItem(FOLD_KEY, JSON.stringify({ ...readFolds(), [sec.dataset.fold]: closed })); } catch { /* 기억하지 못해도 접고 펼치기는 된다 */ }
    applyFold(sec, closed);
    if (!closed) OSU.render();   // 접힌 동안 미뤄 둔 그림을 그린다
  }
  const isFolded = (el) => !!el.closest('section.fold.closed');
  document.querySelectorAll('section.fold').forEach((sec) => {
    const head = sec.querySelector('.head');
    const h2 = head.querySelector('h2');
    h2.innerHTML = `<button type="button" class="fold-btn" title="눌러서 접기 / 펼치기">${h2.innerHTML}<span class="fold-icon"></span></button>`;
    applyFold(sec, !!readFolds()[sec.dataset.fold]);
    head.addEventListener('click', (e) => {
      if (!e.target.closest('.actions')) fold(sec, !sec.classList.contains('closed'));   // 제목줄의 단추 · 고르기 칸은 접기와 상관없이
    });
  });

  // ── 그리기 ────────────────────────────────────────────────
  // 감시 중에는 저장된 값이 몇 초마다 바뀐다. 바뀐 글만 그려 초점 · 스크롤 · 열어 둔 고르기 칸을 지킨다
  const painted = new WeakMap();   // 요소 → 마지막으로 그린 html
  let openSelect = null;           // 펼쳐져 있을 수 있는 고르기 칸(펼쳤는지 알려 주는 것이 없어, 누른 뒤 고르거나 손을 떼기 전까지로 본다)
  let late = false;                // 그 칸 때문에 미뤄 둔 그리기가 있는가
  /** el 안을 html 로 그린다(같으면 그대로 둔다). 다시 그리면 초점을 같은 data-f 로 돌려준다.
   *  그 안의 고르기 칸을 펼쳐 둔 중이면 손을 뗄 때까지 미룬다. force: 사용자가 방금 바꾼 것을 저장했을 때처럼 바로 그린다 */
  function paint(el, html, force) {
    if (painted.get(el) === html) return false;
    const a = document.activeElement;
    const inside = !!a && a !== el && el.contains(a);
    if (inside && !force && a === openSelect) { late = true; return false; }
    const key = inside && a.dataset.f;
    el.innerHTML = html;
    painted.set(el, html);
    const back = key && el.querySelector(`[data-f="${CSS.escape(key)}"]`);
    if (back) back.focus({ preventScroll: true });
    return true;
  }
  document.addEventListener('pointerdown', (e) => { openSelect = e.target.closest('select'); }, true);
  document.addEventListener('keydown', (e) => { if (e.key !== 'Tab') openSelect = e.target.closest('select'); }, true);
  ['change', 'focusout'].forEach((type) => document.addEventListener(type, () => {
    openSelect = null;
    if (late) { late = false; setTimeout(() => OSU.render()); }
  }, true));

  // ── 보는 사이트 ───────────────────────────────────────────
  const params = new URLSearchParams(location.search);
  OSU.inDrawer = params.has('drawer');
  OSU.site = OS.isSite(params.get('site')) ? params.get('site') : null;   // 서랍이면 그 탭의 사이트. 아니면 start 에서 정한다
  OSU.siteChanged = [];   // 보는 사이트를 바꾸면 부를 함수들(사이트마다 쌓아 둔 것을 비운다)
  /** 보는 사이트의 정보(sites.js) */
  OSU.siteInfo = () => OS.SITES[OSU.site];

  // ── 저장된 값 ─────────────────────────────────────────────
  const SHARED = ['settings', 'applicants', 'tgError', 'relayError', 'bookings'];   // bookings: 서비스 워커가 적는 신청 탭(모든 사이트)
  const PER_SITE = ['settings', 'wishes', 'catalog', 'latest', 'status', 'progress', 'stall', 'watching'];
  const KEYS = [...SHARED, ...OS.SITE_KEYS.flatMap((site) => PER_SITE.map((n) => OS.k(site, n)))];
  const SESSION = ['otpWaits'];   // 서비스 워커가 적는 답장 대기(모든 사이트, 브라우저를 끄면 사라짐)
  const raw = {};
  const state = { settings: {}, applicants: [], wishes: [], catalog: null, status: {}, bookings: [], otpWaits: [] };
  OSU.views = [];   // 저장된 값이 바뀌면 부를 그리기 함수들. force 를 받는다
  /** 화면이 가려져 있으면(다른 탭 · 최소화) 그리지 않고, 다시 보일 때 그린다 */
  OSU.render = (force = false) => { if (!document.hidden) OSU.views.forEach((view) => view(force)); };
  document.addEventListener('visibilitychange', () => OSU.render());

  /** 그 사이트의 저장 값 하나(보는 사이트가 아니어도) */
  OSU.siteValue = (site, name) => raw[OS.k(site, name)];
  /** 그 사이트의 수강신청 목록(보는 사이트가 아니어도) */
  OSU.wishesOf = (site) => OS.wishesFrom(raw.applicants, raw[OS.k(site, 'wishes')], raw[OS.k(site, 'catalog')]).wishes;

  function take(values) {
    KEYS.forEach((k) => { if (k in values) raw[k] = values[k]; });
    SESSION.forEach((k) => { if (k in values) state[k] = values[k] || []; });
    if ('bookings' in values) state.bookings = values.bookings || [];
    if (!OSU.site) return;
    const mine = (n) => raw[OS.k(OSU.site, n)];
    Object.assign(state, {
      settings: { ...raw.settings, ...mine('settings') },
      tgError: raw.tgError,
      relayError: raw.relayError,
      catalog: mine('catalog') || null,
      latest: mine('latest'),
      status: mine('status') || {},
      progress: mine('progress'),
      stall: mine('stall'),
      watching: mine('watching'),
    }, OS.wishesFrom(raw.applicants, mine('wishes'), mine('catalog')));
  }

  /** 보는 사이트를 바꾼다. remember: 다음에 새 탭으로 열 때도 이 사이트로(서랍은 그 탭의 사이트로 열리므로 적지 않는다) */
  OSU.setSite = function (site, remember) {
    if (!OS.isSite(site) || site === OSU.site) return;
    OSU.site = site;
    OS.useSite(site);
    document.body.dataset.site = site;
    take({});
    OSU.siteChanged.forEach((fn) => fn());
    OSU.render(true);
    if (remember) OSS.settings({ site }).catch(() => {});
  };

  /** 틀 안에 열렸을 때: 이 틀을 품은 것이 보는 사이트의 예약 화면(그 탭의 맨 위 페이지)인가 */
  async function inOwnDrawer() {
    if (window.parent !== window.top || !OSU.site) return false;   // 틀 안의 틀이거나, 어느 사이트의 서랍인지 모름
    const tab = await chrome.tabs.getCurrent().catch(() => null);   // 이 틀이 들어 있는 탭
    return !!tab && OS.siteOfUrl(tab.url) === OSU.site;
  }

  let soon = null;
  OSU.start = async () => {
    if (framed) {
      const ok = await inOwnDrawer();
      if (!ok) {   // 그리지도 듣지도 않는다. 단추가 사라지므로 눌릴 것도 없다
        OSU.views.length = 0;
        document.body.className = 'framed-out';
        document.body.textContent = '이 화면은 예약 사이트 탭의 서랍에서만 열립니다.';
      }
      document.documentElement.style.removeProperty('display');
      if (!ok) return;
    }
    chrome.storage.onChanged.addListener((ch, area) => {
      if (!Object.keys(ch).some((k) => (area === 'local' ? KEYS : area === 'session' ? SESSION : []).includes(k))) return;
      take(Object.fromEntries(Object.entries(ch).map(([k, v]) => [k, v.newValue])));
      if (!soon) soon = setTimeout(() => { soon = null; OSU.render(); }, 30);   // 잇따른 저장은 한 번에
    });
    const got = { ...await chrome.storage.local.get(KEYS), ...await chrome.storage.session.get(SESSION).catch(() => ({})) };
    const first = OSU.site || (OS.isSite((got.settings || {}).site) ? got.settings.site : OS.DEFAULT_SITE);
    OSU.site = null;
    take(got);
    OSU.setSite(first);
    setInterval(() => OSU.render(), 30 * 1000);   // 저장이 없어도 시간이 지나면 달라지는 것(오래된 잔여석 · 그래프 시각)
  };
  /** 사용자가 바꾼 것을 저장하고 바로 그린다. work: OSS 로 고치는 약속 */
  OSU.saved = async (work) => {
    take(await work || {});
    OSU.render(true);
  };

  // ── 서비스 워커 · 사이트 탭에 묻기 ──────────────────────────
  const OLD_WORKER = '모르는 요청';
  /** 서비스 워커에 부탁한다. 안 되면 까닭을 담은 오류를 낸다 */
  OSU.call = async (msg) => {
    const r = await chrome.runtime.sendMessage(msg);
    if (r && r.ok) return r;
    throw new Error(r && r.error === OLD_WORKER ? '확장을 아직 새로 읽지 않았습니다. chrome://extensions 에서 이 확장의 ↻ 를 눌러 주세요.' : (r && r.error) || '');
  };
  /** 그 사이트(기본: 보는 사이트)의 감시하는 탭(없으면 열려 있는 그 사이트 탭). 없으면 undefined */
  OSU.siteTab = async (site = OSU.site) => {
    const tabs = (await chrome.tabs.query({ url: `${OS.SITES[site].base}*` })).filter((t) => OS.siteOfUrl(t.url) === site);
    const status = OSU.siteValue(site, 'status') || {};
    return tabs.find((t) => t.id === status.runnerTab) || tabs[0];
  };
  /** 자리를 잡고 답장을 기다리는 신청 탭들(서비스 워커가 적어 둠) [{ tabId, site, wishId, who, label, place, at }] */
  OSU.bookingTabs = async () => ((await chrome.storage.local.get('bookings')).bookings || []);
  /** 그 사이트에서 지금 신청 중인 것들 [{ wishId, label, entered }]: 자리를 잡은 신청 탭들과, 감시 탭이 막 시작한 신청 */
  OSU.bookings = async (site = OSU.site) => {
    const list = (await OSU.bookingTabs()).filter((b) => b.site === site).map(({ wishId, label }) => ({ wishId, label, entered: true }));
    const tab = await OSU.siteTab(site);
    if (!tab) return list;
    const wait = new Promise((r) => setTimeout(r, 1500));
    const pong = await Promise.race([chrome.tabs.sendMessage(tab.id, { type: 'ping' }).catch(() => null), wait]);
    if (pong && pong.booking && !list.some((b) => b.wishId === pong.wishId)) list.push(pong);
    return list;
  };
  /** 신청 중인 줄에 닿는 일이면 그만두게 된다고 알리고 물어본다. 해도 되면 true. ids 가 없으면 어느 줄이든. sites: 살필 사이트들 */
  OSU.mayStop = async (ids, what, sites = [OSU.site]) => {
    for (const site of sites) {
      const hit = (await OSU.bookings(site)).filter((b) => !ids || ids.includes(b.wishId));
      if (!hit.length) continue;
      const where = sites.length > 1 || site !== OSU.site ? `${OS.SITES[site].name}에서 ` : '';
      const names = hit.map((b) => `「${b.label || '수강신청 목록의 한 줄'}」`).join(', ');
      const held = hit.some((b) => b.entered);
      if (!confirm(`지금 ${where}${names}을(를) 신청하고 있습니다.\n${what} 신청을 그만두고${held ? ' 잡은 자리를 놓습니다' : ' 감시로 돌아갑니다'}. 계속할까요?`)) return false;
    }
    return true;
  };

  // ── 잔여석 ────────────────────────────────────────────────
  const FRESH_MS = 10 * 60 * 1000;   // 이 안에 본 값만 「지금」 값으로 보여 준다
  OSU.isFresh = (r, now = Date.now()) => !!r && now - (r.t || 0) < FRESH_MS;
  OSU.seat = (groupCode, productCode, name) => ((state.latest && state.latest.rows) || [])
    .find((r) => r.groupCode === groupCode && r.productCode === productCode && r.name === name);
  /** 강습을 고르는 표 줄 이름은 세 글자까지: 「골드초급」 → 「골드초」.
   *  같은 특징이 두 상품분류에 있으면, 특징 이름에 상품분류 이름이 들어 있는 쪽(성인강습(초급)의 골드초급)은 상품분류를 앞에 둔다 → 「초급골」 */
  OSU.rowLabel = function (level, productName, dup) {
    const lv = OS.shortLevel(level);
    const ps = OS.shortProduct(productName);
    if (dup && ps && lv !== ps && lv.includes(ps)) return (ps + lv.replace(ps, '')).slice(0, 3);
    return lv.slice(0, 3);
  };

  // ── 시간별 표: 머리칸(시간)은 data-t 에 원래 값을 두고, 표가 패널보다 넓으면 05:30 → 530 → 5 로 줄인다 ──
  const TIME_SHORT = [timeLabel, (t) => `${+t.slice(0, 2)}${t.slice(2)}`, (t) => `${+t.slice(0, 2)}`];
  OSU.timeTh = (t) => (t ? `<th data-t="${esc(t)}" title="${timeLabel(t)}">${timeLabel(t)}</th>` : '<th>Any</th>');
  function fitTable(table) {
    const wrap = table.closest('.table-wrap');
    if (!wrap || !wrap.clientWidth) return;
    const ths = [...table.querySelectorAll('th[data-t]')];
    for (let lv = 0; lv < TIME_SHORT.length; lv++) {
      ths.forEach((th) => { th.textContent = TIME_SHORT[lv](th.dataset.t); });
      table.classList.toggle('tight', lv > 0);
      if (table.scrollWidth <= wrap.clientWidth) break;
    }
  }
  OSU.fitTables = () => document.querySelectorAll('.table-wrap > table.watch').forEach(fitTable);

  Object.assign(OSU, { $, esc, uniq, num, hhmm, mdhm, stamp, timeLabel, setIcon, iconBtn, options, fold, isFolded, paint, state });
})(OSU);
