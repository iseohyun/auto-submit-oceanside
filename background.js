/*
 * 서비스 워커. 사이트(sites.js)마다 따로 한다.
 *  - 사이트마다 감시를 맡을 사이트 탭(러너)을 하나만 정한다(탭이 여러 개여도 요청은 한 탭에서만). 그 탭이 닫히거나 다른 주소로 가거나
 *    잠들면 남은 그 사이트 탭이 이어받는다.
 *  - 감시가 켜져 있는데 돌지 않으면 깨워 보고, 그래도 안 되면 대시보드 제목줄과 텔레그램으로 알린다(1분마다 확인).
 *    예약 화면이 열려 있지 않은 탭(사이트의 오류 화면 등)도 새로 연다.
 *  - 잔여석을 받아 바뀐 줄만 IndexedDB에 기록한다(그래프 · 엑셀 내보내기용). 출처: 감시(강습 표) · 화면(사이트에서 직접 검색) ·
 *    신청 확인(신청 직전 확인 요청의 Y/N). 표를 이어서 받은 구간도 함께 남긴다(보지 않은 시간을 그래프에서 비우려고).
 *  - 텔레그램: 알림을 보내고(앞에 [오션] · [반다비], 못 보내면 대시보드에 까닭), 인증번호 답장을 기다려 사이트 탭에 넘긴다.
 *    크롬이 워커를 껐다 켜도 이어서 듣는다.
 *  - 카톡 중계(켰을 때): 신청인이 운영자 카톡으로 보낸 인증번호를 이 컴퓨터의 중계 프로그램(relay/host.mjs, 크롬 네이티브 메시징)에
 *    물어 받아, 텔레그램 답장과 같은 길로 사이트 탭에 넘긴다. 중계 프로그램은 myLore 자료를 읽기만 한다.
 *  - 사이트 탭의 부탁을 받아 수강신청 목록 · 서랍 상태를 고친다(store.js). 어느 사이트인지는 보낸 탭의 주소로 안다.
 *  - 확장 아이콘: 대시보드에서 마지막으로 고른 사이트의 예약 탭을 열고(없으면 새로) 왼쪽 서랍에 대시보드를 연다.
 *  - 켜질 때 예전 저장(사이트가 하나뿐이던 때)을 오션사이드 자리로 옮긴다(OSS.migrate). 다른 일은 그 뒤에 한다.
 * 저장(chrome.storage.local) — 함께 쓰는 것: settings(간격 · 답장 대기 · 텔레그램 · 카톡 중계 · 고른 사이트 …), drawer, applicants(카톡 이름 포함), tgError(텔레그램으로 보내거나 듣지 못한 까닭),
 *   relayError(카톡 중계 프로그램에 묻지 못한 까닭),
 *   bookings(자리를 잡고 답장을 기다리는 신청 탭들. 확장을 새로 읽어도 남게 여기 둔다)
 *   사이트마다(OS.k(사이트, 이름)): settings(감시 켜기 · 볼 줄), catalog, wishes, progress(사이트 탭이 남기는 진행 글),
 *   status(맡은 탭 · 마지막 확인 · 횟수 · 마지막 오류), latest(모집|상품|강습명마다 마지막 값), lastSeen(마지막으로 기록한 값),
 *   watching(지금 이어지는 감시 구간), stall(감시가 멈춘 까닭)
 * 저장(chrome.storage.session, 브라우저를 끄거나 확장을 새로 읽으면 사라짐): otpWaits(답장을 기다리는 신청들), tgOffset(답장을 어디까지 읽었는가),
 *   openedTabs(감시를 넘겨받으려고 확장이 연 탭),
 *   tgSentBy(신청 탭을 대신해 보낸 메시지 id → 탭, 답장을 어느 신청에 줄지 가르는 데 씀), relaySeen(카톡 중계로 이미 가른 글),
 *   사이트마다 misses(감시가 돌지 않은 것을 이어서 본 횟수)
 */
importScripts('src/shared/sites.js', 'src/shared/site.js', 'src/shared/store.js', 'src/shared/db.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const local = chrome.storage.local;
const session = chrome.storage.session;
const K = OS.k;

// 예전 저장을 옮긴 뒤에 저장을 읽는다(옮기다 실패해도 일은 한다)
const migrated = OSS.migrate().catch((e) => console.warn('[수강신청 도우미] 예전 저장을 옮기지 못했습니다', e));

/** 그 사이트의 탭들. 같은 주소 모양의 다른 사이트(BANDABI2 등)는 뺀다 */
async function siteTabs(site) {
  const tabs = await chrome.tabs.query({ url: `${OS.SITES[site].base}*` });
  return tabs.filter((t) => OS.siteOfUrl(t.url) === site);
}
/** 그 사이트의 값 하나 */
const siteGet = async (site, name) => (await local.get(K(site, name)))[K(site, name)];
/** 그 사이트의 설정(함께 쓰는 것 + 그 사이트 것) */
async function siteSettings(site) {
  const got = await local.get(['settings', K(site, 'settings')]);
  return { ...got.settings, ...got[K(site, 'settings')] };
}

chrome.action.onClicked.addListener(async () => {
  await migrated;
  await setDrawer({ open: true });
  const { settings = {} } = await local.get('settings');
  const site = OS.SITES[settings.site] ? settings.site : OS.DEFAULT_SITE;
  const tabs = await siteTabs(site);
  const status = (await siteGet(site, 'status')) || {};
  const tab = tabs.find((t) => t.id === status.runnerTab) || tabs[0];
  if (!tab) { await chrome.tabs.create({ url: OS.SITES[site].url }); return; }
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
});

const setDrawer = (patch) => OSS.update('drawer', ({ drawer = {} }) => ({ drawer: { ...drawer, ...patch } }));

// ── 러너 탭 ────────────────────────────────────────────────
// 크롬이 메모리 · 전원을 아끼려고 재운 탭(안의 스크립트가 돌지 않음). 재운 뒤에도 discarded 는 false 이고 status 만 unloaded 인 때가 있다
const asleep = (t) => !!(t.discarded || t.frozen || t.status === 'unloaded');

/** 그 탭이 아직 그 사이트를 열고 깨어 있는가 */
async function tabAlive(site, id) {
  try { const t = await chrome.tabs.get(id); return OS.siteOfUrl(t.url) === site && !asleep(t); } catch { return false; }
}

/** 사이트 탭에 묻고 답을 받는다. 탭이 없거나 5초 안에 답하지 않으면 null */
async function askTab(tabId, msg) {
  try { return (await Promise.race([chrome.tabs.sendMessage(tabId, msg), sleep(5000)])) || null; } catch { return null; }
}

const keptTabs = new Set();   // 크롬이 메모리를 아끼려고 재우지 않게 해 둔 탭

async function isRunner(site, tabId) {
  if (bookings.delete(tabId)) await saveTabs();   // 신청 탭이 다시 묻는다 = 신청이 끝났거나 탭이 새로 읽혔다
  const status = (await siteGet(site, 'status')) || {};
  if (status.runnerTab !== tabId) {
    if (status.runnerTab && !bookings.has(status.runnerTab) && await tabAlive(site, status.runnerTab)) return false;
    await patchStatus(site, { runnerTab: tabId });
  }
  if (!keptTabs.has(tabId)) {
    keptTabs.add(tabId);
    chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => {});
  }
  if (!opened.has(tabId)) closeSpare(site, tabId);   // 사용자가 연 탭이 감시하면, 확장이 열어 놓고 쉬는 탭은 닫는다(기다리지 않음)
  return true;
}

/** 사이트의 status 는 워커만 고친다. 늘 serial 줄 안에서 부른다 */
async function patchStatus(site, patch) {
  const status = (await siteGet(site, 'status')) || {};
  await local.set({ [K(site, 'status')]: { ...status, ...patch } });
}

// ── 신청 탭 ────────────────────────────────────────────────
// 자리를 잡은(입장한) 탭은 신청 탭이 되어 그 자리에서 답장을 기다리고, 감시는 같은 사이트의 다른 탭이 이어받는다(없으면 옆에 뒤로 새로 연다).
// 미리 열어 둔 표에서 바로 고르는 것이 가장 빠르므로 신청은 감시하던 탭에서 시작하고, 자리를 잡은 뒤에 감시를 넘긴다.
// 감시 탭은 바퀴마다 이 목록을 받아 신청 중인 신청인 · 강습은 고르지 않고, 사이트마다 OS.BOOK_MAX 개까지만 함께 신청한다(watch.js).
// 신청이 끝나면: 확장이 연 탭은 10초 뒤 닫는다(실패로 끝났으면 화면을 볼 수 있게 남기고, 그 뒤로는 사용자가 연 탭처럼 둔다).
// 사용자가 연 탭은 감시를 돌려받고, 확장이 열어 감시하던 탭이나 쉬던 탭은 닫는다(신청 중이거나 사람이 보는 중이면 둔다).
// 신청 탭 목록은 storage.local 에 둔다: 확장을 새로 읽어도 옛 스크립트로 자리를 붙잡고 있는 탭의 신청인을 새 감시 탭이 다시 신청하지 않게.
// 그 탭이 닫히거나 새로 읽히거나(hello) 다시 감시를 맡거나(isRunner), 워커가 켜질 때 그 탭이 없거나 브라우저를 새로 켜면 지운다
const bookings = new Map();   // 탭 → { tabId, site, wishId, who: 신청인, label, place: 모집|상품분류|강습명, at }
const opened = new Set();     // 확장이 연 사이트 탭(쉬게 되면 닫아도 되는 것). storage.session
const closing = new Set();    // 결과를 보여 주고 닫을 탭(그동안은 감시하지 않으므로 감시를 넘길 탭으로 고르지 않는다)
const saveTabs = () => Promise.all([local.set({ bookings: [...bookings.values()] }), session.set({ openedTabs: [...opened] })]);
/** 워커가 켜질 때: 지금 열려 있는 사이트 탭의 신청만 되살린다(브라우저를 다시 켜면 탭 번호가 바뀐다) */
const tabsReady = Promise.all([local.get('bookings'), session.get('openedTabs')]).then(async ([l, s]) => {
  const live = new Set((await Promise.all(OS.SITE_KEYS.map(siteTabs))).flat().map((t) => t.id));
  const kept = (l.bookings || []).filter((b) => OS.SITES[b.site] && live.has(b.tabId));
  kept.forEach((b) => bookings.set(b.tabId, b));
  (s.openedTabs || []).forEach((id) => opened.add(id));
  if (kept.length !== (l.bookings || []).length) await local.set({ bookings: kept });
}).catch((e) => console.warn('[수강신청 도우미] 신청 탭 목록을 읽지 못했습니다', e));
/** 감시 탭에 알려 줄 것: 그 사이트의 다른 탭에서 진행 중인 신청 */
const othersOf = (site, tabId) => [...bookings.values()].filter((b) => b.site === site && b.tabId !== tabId)
  .map(({ wishId, who, place }) => ({ wishId, who, place }));

/** 입장: 이 탭은 신청 탭이 된다. 감시를 같은 사이트의 다른 탭에 넘기고(깨워서 바로 이어받게), 넘길 탭이 없으면 옆에 새로 연다 */
async function entered(site, tab, { wishId, who, label, place }) {
  bookings.set(tab.id, { tabId: tab.id, site, wishId, who, label, place, at: Date.now() });
  await saveTabs();
  await serial(async () => {
    const status = (await siteGet(site, 'status')) || {};
    if (status.runnerTab === tab.id) await patchStatus(site, { runnerTab: null });
  });
  const tabs = await siteTabs(site);
  // 결과를 보여 주고 닫힐 탭(closing)은 빼고 고른다. 깨워도 감시하지 않아 그동안 감시가 비고, 다른 감시 탭이 없어 닫히지도 않고 남는다
  const spare = tabs.filter((t) => t.id !== tab.id && !bookings.has(t.id) && !closing.has(t.id) && !asleep(t));
  const woke = await Promise.all(spare.map((t) => askTab(t.id, { type: 'wake' })));
  if (woke.some(Boolean)) return;
  if (tabs.filter((t) => opened.has(t.id)).length > OS.BOOK_MAX) return;   // 잘못돼도 탭이 끝없이 늘지 않게
  const t = await chrome.tabs.create({ url: OS.SITES[site].url, active: false, windowId: tab.windowId, index: tab.index + 1 }).catch(() => null);
  if (!t) return;
  opened.add(t.id);
  await saveTabs();
}

/** 감시를 이어받은 다른 탭(깨어 있는 것)이 있는가 */
async function otherRunner(site, tabId) {
  const { runnerTab } = (await siteGet(site, 'status')) || {};
  return runnerTab && runnerTab !== tabId && !bookings.has(runnerTab) && await tabAlive(site, runnerTab) ? runnerTab : null;
}

async function closeOurs(tabId) {
  opened.delete(tabId);
  await saveTabs();
  await chrome.tabs.remove(tabId).catch(() => {});
}

/** 확장이 열어 놓고 쉬는 탭(신청 중도 감시 중도 아니고, 사람이 보거나 쓰는 중도 아닌 것)을 닫는다 */
async function closeSpare(site, runner) {
  const idle = (await siteTabs(site)).filter((t) => opened.has(t.id) && t.id !== runner && !bookings.has(t.id) && !t.active);
  for (const t of idle) {
    const pong = await askTab(t.id, { type: 'ping' });
    if (pong && !pong.booking && !pong.busy) await closeOurs(t.id);
  }
}

/** 신청이 끝남. keep: 실패로 끝나 화면을 남긴다, busy: 사람이 그 탭(화면 · 서랍)을 쓰는 중.
 *  닫아도 되면 { close: true } — 탭이 10초 동안 알리고 closeTab 으로 부탁한다 */
async function bookEnd(site, tab, { keep, busy }) {
  if (bookings.delete(tab.id)) await saveTabs();
  // 감시를 이어받은 탭이 없으면 이 탭이 다시 감시한다(묻고 바꾸는 사이에 다른 탭이 맡지 않게 한 줄에서)
  const runner = await serial(async () => {
    const other = await otherRunner(site, tab.id);
    if (!other) await patchStatus(site, { runnerTab: tab.id });
    return other;
  });
  if (!runner) return { close: false };
  if (opened.has(tab.id)) {
    opened.delete(tab.id);   // 닫거나, 실패로 남기면 그 뒤로는 사용자가 연 탭처럼 둔다
    await saveTabs();
    if (keep || busy) return { close: false };
    closing.add(tab.id);
    return { close: true };
  }
  if (opened.has(runner)) {   // 사용자가 연 탭이 감시를 돌려받고, 확장이 연 감시 탭은 닫는다
    const pong = await askTab(runner, { type: 'ping' });
    const back = pong && !pong.booking && !pong.busy && await serial(async () => {
      const { runnerTab } = (await siteGet(site, 'status')) || {};
      if (runnerTab !== runner) return false;
      await patchStatus(site, { runnerTab: tab.id });
      return true;
    });
    if (back) await closeOurs(runner);
  }
  return { close: false };
}

// ── 예약 화면이 없는 탭 ────────────────────────────────────
// 사이트의 오류 화면이거나, 크롬이 재워 빈 화면만 남은 탭. 감시는 이어지지만 신청할 수 없으므로 사이트 탭이 바퀴마다 부탁하고 여기서 새로 연다.
// 탭이 스스로 새로고침하지 않는 까닭: 재웠던 탭은 그러면 화면이 열려도 워커의 말(답장 등)이 닿지 않는다
const LOST_LONG_MS = 5 * 60 * 1000;
const lostBy = {};   // 사이트마다 { since: 없어진 때, askedAt: 마지막 부탁, at: 마지막으로 새로 연 때, told: 알린 것 }

/** seat: 자리가 난 줄(없으면 ''). 새로 여는 간격은 1분(5분이 지나면 10분), 자리가 났으면 15초(5분이 지나면 1분) */
async function reopen(site, tabId, seat) {
  const now = Date.now();
  const lost = lostBy[site] || (lostBy[site] = { since: 0, askedAt: 0, at: 0, told: '' });
  if (now - lost.askedAt > 2 * 60 * 1000) Object.assign(lost, { since: now, at: 0, told: '' });   // 그 사이에는 열려 있었다
  lost.askedAt = now;
  const long = now - lost.since > LOST_LONG_MS;
  if (seat && lost.at && lost.told !== 'seat') {   // 한 번 새로 열어 봐도 그대로일 때만 알린다
    lost.told = 'seat';
    tgSend(`${OS.tagOf(site)}🟢 자리 발견: ${seat}\n예약 화면이 열리지 않아 아직 신청하지 못했습니다. 계속 새로 열어 보고, 열리면 바로 신청합니다. 급하면 직접 신청해 주세요.`);
  } else if (long && !lost.told) {
    lost.told = 'long';
    tgSend(`${OS.tagOf(site)}⚠️ 예약 화면이 5분 넘게 열리지 않습니다.\n감시는 이어지지만 자리가 나도 신청할 수 없습니다. 예약 사이트를 확인해 주세요.`);
  }
  if (now - lost.at < (seat ? (long ? 60 : 15) : (long ? 600 : 60)) * 1000) return;
  lost.at = now;
  await chrome.tabs.reload(tabId);
}

// ── 감시가 멈췄는지 살피기 ─────────────────────────────────
// 감시가 켜져 있는 동안 1분마다 본다. 크롬이 재웠거나 크롬의 오류 화면이 뜬 탭은 바로 새로 열어 본다. 강습 표를 받지 못하고 신청 중도 아닌
// 상태가 3번 이어지면 stall 에 까닭을 남기고 텔레그램으로 한 번 알린다. 강습 표를 다시 받으면 지운다(recordSnapshot).
const WATCH_ALARM = 'watch';
const STALL_CHECKS = 3;
/** 강습 표를 이만큼 받지 못하면 감시가 이어지지 않은 것으로 본다(오류로 간격이 늘어도 기본 최대 60초라 넘지 않는다) */
const gapLimit = (settings) => Math.max(90, (Number(settings.intervalSec) || 5) * 3) * 1000;

/** 감시가 켜진 사이트들 */
async function monitoredSites() {
  const got = await local.get(OS.SITE_KEYS.map((s) => K(s, 'settings')));
  return OS.SITE_KEYS.filter((s) => (got[K(s, 'settings')] || {}).monitoring);
}

/** 확인 알람은 어느 사이트든 감시가 켜져 있거나 텔레그램 답장을 기다리는 동안에만 둔다(꺼진 워커를 다시 켜는 일도 한다) */
async function syncWatch() {
  await migrated;
  await otpReady;
  const on = await monitoredSites();
  const alarm = await chrome.alarms.get(WATCH_ALARM);
  if (on.length || waits.size) {
    if (!alarm) await chrome.alarms.create(WATCH_ALARM, { periodInMinutes: 1 });
  } else if (alarm) await chrome.alarms.clear(WATCH_ALARM);
  for (const site of OS.SITE_KEYS.filter((s) => !on.includes(s))) {
    await session.remove(K(site, 'misses'));
    if (await siteGet(site, 'stall')) await local.set({ [K(site, 'stall')]: null });
  }
}

async function checkWatch(site) {
  const settings = await siteSettings(site);
  if (!settings.monitoring) return;
  const n = (name) => K(site, name);
  const got = await local.get([n('status'), n('stall'), n('catalog')]);
  const status = got[n('status')] || {};
  const stall = got[n('stall')];
  const catalog = got[n('catalog')];
  const misses = (await session.get(n('misses')))[n('misses')] || 0;
  const fresh = Date.now() - (status.lastPoll || 0) < gapLimit(settings);
  const tabs = fresh ? [] : await siteTabs(site);
  await tabsReady;
  const tab = tabs.find((t) => t.id === status.runnerTab) || tabs.find((t) => !bookings.has(t.id)) || tabs[0];   // 맡은 탭이 없으면 열려 있는 사이트 탭의 상태를 본다
  const pong = tab && !asleep(tab) ? await askTab(tab.id, { type: 'ping' }) : null;
  if (fresh || (pong && pong.booking)) {
    if (misses) await session.set({ [n('misses')]: 0 });
    return;
  }
  const broken = !!tab && tab.title === new URL(OS.SITES[site].url).host;   // 사이트에 연결하지 못한 크롬의 오류 화면(제목이 주소뿐이고 스크립트가 돌지 않는다)
  // 답장을 기다리며 자리를 붙잡은 탭이 얼기만 했으면 새로 열지 않고 알리기만 한다(누르면 이어진다. 새로 열면 자리를 놓는다)
  await otpReady;
  const held = !!tab && tab.frozen && !tab.discarded && tab.status !== 'unloaded' && waits.has(tab.id);
  if (tab && !held && (asleep(tab) || broken)) await chrome.tabs.reload(tab.id).catch(() => {});
  await session.set({ [n('misses')]: misses + 1 });
  if (misses + 1 < STALL_CHECKS) return;
  const why = !tab ? '예약 사이트 탭이 닫혔거나 다른 주소로 갔습니다. 확장 아이콘을 누르면 다시 열립니다.'
    : asleep(tab) ? '크롬이 예약 사이트 탭을 재웠습니다. 그 탭을 한 번 눌러 주세요.'
    : broken ? '예약 사이트에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요. 탭은 1분마다 저절로 다시 엽니다.'
    : !pong ? '예약 사이트 탭이 응답하지 않습니다. 떠 있는 창이 있으면 닫고 그 탭을 새로고침해 주세요.'
    : !(catalog && catalog.group) ? '강습 목록이 없습니다. 대시보드에서 「강습 목록 불러오기」를 눌러 주세요.'
    : (status.lastErrorAt || 0) > (status.lastPoll || 0) ? `사이트 요청이 계속 실패합니다. 저절로 다시 해 봅니다.\n${status.lastError}`
    : '강습 표를 받지 못하고 있습니다. 예약 사이트 탭을 새로고침해 주세요.';
  // 알림은 한 번만. 보내지 못했으면(told: false) 1분 뒤 다시 보낸다. 대시보드의 까닭은 1분마다 지금 것으로 바꾼다
  const told = !!(stall && stall.told)
    || await tgSend(`${OS.tagOf(site)}⏸ 감시가 멈췄습니다.\n${why}\n마지막 확인: ${status.lastPoll ? new Date(status.lastPoll).toLocaleString('ko-KR') : '없음'}`);
  await local.set({ [n('stall')]: { since: stall ? stall.since : status.lastPoll || Date.now(), why, told } });
}

chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== WATCH_ALARM) return;
  await migrated;
  for (const site of OS.SITE_KEYS) await checkWatch(site).catch((e) => console.warn(`[수강신청 도우미] ${site} 감시 확인 실패`, e));
  await syncWatch();
});
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && Object.keys(ch).some((k) => k === 'settings' || k.endsWith('.settings'))) syncWatch();
});
// 브라우저를 켜면 워커도 떠서 맨 아래 syncWatch() 가 돈다. 탭 번호가 새로 매겨지므로 지난번 신청 탭 목록은 비운다
chrome.runtime.onStartup.addListener(async () => { await tabsReady; if (bookings.size) { bookings.clear(); await saveTabs(); } });

// ── 잔여석 기록 ────────────────────────────────────────────
// 기록은 storage 를 읽고 고쳐 쓰므로 한 번에 하나씩(감시와 화면 기록이 겹쳐도 잃지 않게). 러너 정하기 · 기록 지우기도 같은 줄에 세운다
let queue = Promise.resolve();
const serial = (fn) => (queue = queue.then(fn, fn));

const SOURCE = { poll: '감시', screen: '화면', live: '신청 확인' };
const keyOf = (r) => OS.rowKey(r.groupCode, r.productCode, r.name);

/** 받은 표의 상품분류마다 감시 구간을 늘린다. 오래 비었으면 앞 구간을 넘기고(돌려준다) 새로 시작한다. 이름은 기록과 같은 「모집|상품분류」 */
function extendSpans(watching, snap, gap) {
  const closed = [];
  new Set(snap.rows.map((r) => `${r.groupName}|${r.product}`)).forEach((key) => {
    const s = watching[key];
    if (s && snap.t - s[1] <= gap) { s[1] = snap.t; return; }
    if (s) closed.push({ key, from: s[0], to: s[1] });
    watching[key] = [snap.t, snap.t];
  });
  return closed;
}

async function recordSnapshot(site, snap) {
  const n = (name) => K(site, name);
  const got = await local.get(['settings', n('lastSeen'), n('status'), n('latest'), n('stall'), n('watching')]);
  const settings = got.settings || {};
  const lastSeen = got[n('lastSeen')] || {};
  const status = got[n('status')] || {};
  const latest = got[n('latest')];
  const stall = got[n('stall')];
  const watching = got[n('watching')] || {};
  const poll = snap.source === 'poll';
  const back = poll && stall;   // 멈췄던 감시가 다시 돈다
  const merged = {};
  ((latest && latest.rows) || []).forEach((r) => { if (r.groupCode) merged[keyOf(r)] = r; });
  const changes = [];
  for (const r of snap.rows) {
    const key = keyOf(r);
    const prev = lastSeen[key];
    if (!prev || prev.left !== r.left || prev.capacity !== r.capacity) {
      changes.push({
        t: snap.t,
        source: SOURCE[snap.source] || snap.source,
        group: r.groupName,
        product: r.product,
        kind: r.kind,
        name: r.name,
        capacity: r.capacity,
        left: r.left,
        prevLeft: prev ? prev.left : null,
      });
      lastSeen[key] = { ...prev, left: r.left, capacity: r.capacity };
    }
    merged[key] = { ...merged[key], ...r, t: snap.t, source: snap.source };
  }
  const closed = extendSpans(watching, snap, gapLimit(settings));
  // 기록을 쌓지 못해도(디스크 부족 등) 감시 상태는 남긴다. 쌓지 못한 줄은 lastSeen 을 그대로 두어 다음에 다시 쌓는다
  const saved = await saveRecords(site, changes, closed);
  await local.set({
    ...(saved ? { [n('lastSeen')]: lastSeen, [n('watching')]: watching } : {}),
    [n('latest')]: { t: snap.t, rows: Object.values(merged) },
    ...(poll ? { [n('status')]: { ...status, lastPoll: snap.t, polls: (status.polls || 0) + 1, lastError: null } } : {}),
    ...(back ? { [n('stall')]: null } : {}),
  });
  if (back && stall.told) tgSend(`${OS.tagOf(site)}▶️ 감시가 다시 돌고 있습니다.`);
}

async function saveRecords(site, changes, spans = []) {
  try {
    if (changes.length) await OSDB.addChanges(site, changes);
    if (spans.length) await OSDB.addSpans(site, spans);
    return true;
  } catch (e) {
    console.warn(`[수강신청 도우미] ${site} 잔여석 기록을 쌓지 못했습니다`, e);
    return false;
  }
}

/** 신청 확인(Y/N). 값이 바뀔 때만 한 줄 기록한다 */
async function recordLive(site, msg) {
  const n = (name) => K(site, name);
  const got = await local.get([n('lastSeen'), n('latest')]);
  const lastSeen = got[n('lastSeen')] || {};
  const latest = got[n('latest')];
  const r = msg.row;
  const key = keyOf(r);
  const prev = lastSeen[key] || {};
  const changed = prev.live !== msg.live && await saveRecords(site, [{
    t: msg.t, source: SOURCE.live, group: r.groupName, product: r.product, kind: r.kind, name: r.name,
    capacity: r.capacity, left: r.left, prevLeft: prev.left ?? null, live: msg.live, prevLive: prev.live ?? null,
  }]);
  if (changed) lastSeen[key] = { ...prev, live: msg.live };
  const rows = ((latest && latest.rows) || []).map((x) => (keyOf(x) === key ? { ...x, live: msg.live, liveAt: msg.t } : x));
  await local.set({ ...(changed ? { [n('lastSeen')]: lastSeen } : {}), [n('latest')]: { t: (latest && latest.t) || msg.t, rows } });
}

async function clearRecords(site) {
  await OSDB.clear(site);
  await local.remove([K(site, 'lastSeen'), K(site, 'watching')]);
}

// ── 텔레그램 ───────────────────────────────────────────────
async function telegramConf() {
  const { settings = {} } = await local.get('settings');
  const tg = settings.telegram || {};
  return tg.token && tg.chatId ? tg : null;
}

/** 텔레그램 요청. 답이 없으면 wait(ms) 뒤에 끊는다. 텔레그램이 거절한 것이면 오류에 code(401 · 403 · 429 …)가 붙는다 */
async function tgCall(token, method, body, wait = 15000) {
  const signal = AbortSignal.timeout(wait);
  let json;
  let status;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      signal,
    });
    status = res.status;
    json = await res.json();
  } catch {
    throw new Error(signal.aborted ? '텔레그램이 답하지 않음' : status ? `텔레그램 응답 ${status}` : '텔레그램에 연결하지 못함');
  }
  if (!json.ok) throw Object.assign(new Error(json.description || `텔레그램 응답 ${status}`), { code: json.error_code || status, after: (json.parameters || {}).retry_after });
  return json.result;
}

/** 보내거나 듣지 못한 까닭을 남긴다(대시보드 「텔레그램」에 보임). 되면 지운다 */
async function noteTg(what, why) {
  const { tgError } = await local.get('tgError');
  if (why) await local.set({ tgError: { t: Date.now(), what, why } });
  else if (tgError && tgError.what === what) await local.set({ tgError: null });
}

/** 알림을 순서대로 보낸다. 잠깐 끊긴 것이면 두 번 더 해 본다. 보냈으면 텔레그램의 메시지({ message_id, date … }), 못 보냈으면 null.
 *  msg: 글, 또는 { text, entities }(withCopy). from: 신청({ tabId, job })을 대신해 보낸 것이면 — 그 메시지에 단 답장을 그 신청에 준다 */
let sending = Promise.resolve();
const tgPost = (msg, from) => (sending = sending.then(() => sendOne(msg, from)).catch(() => null));
/** 보냈으면 true */
const tgSend = async (msg, from) => !!(await tgPost(msg, from));
async function sendOne(msg, from) {
  const tg = await telegramConf();
  if (!tg) return null;
  let body = typeof msg === 'string' ? { text: msg } : msg;
  for (let k = 0; ; k++) {
    try {
      const sent = (await tgCall(tg.token, 'sendMessage', { chat_id: tg.chatId, ...body })) || {};
      await noteTg('보내기', null);
      if (from && from.tabId && sent.message_id) await rememberSent(sent.message_id, from);
      return sent;
    } catch (e) {
      if (e.code === 400 && body.entities) { body = { text: body.text }; continue; }   // 복사 상자를 받지 않으면 글만이라도 보낸다
      const refused = e.code >= 400 && e.code < 500 && e.code !== 429;   // 토큰 · 대화 ID 가 틀렸거나 봇을 막음: 다시 해도 같다
      if (refused || k === 2) { await noteTg('보내기', e.message); return null; }
      await sleep(e.after ? Math.min(e.after, 20) * 1000 : [2000, 5000][k]);
    }
  }
}

/** 알린 것으로 적어 둔 실패(줄 id, 적은 때 at)를 보내지 못했으면 알리지 않은 것으로 고친다. 같은 까닭이 이어질 때 다시 알리게 */
const untell = (site, { id, at }) => OSS.wishes(site, (list) => list.map((w) => (w.id === id && w.fail && w.fail.toldAt === at ? { ...w, fail: { ...w.fail, toldAt: 0 } } : w)));

// ── 답장 기다리기 ──────────────────────────────────────────
// 6자리 숫자 → 인증번호(otp), 「다시」 → 인증번호 받기, 「취소」 → 이 신청 그만두기(otpCmd).
// 여러 신청(사이트마다, 같은 사이트의 다른 신청인)이 함께 기다릴 수 있다. 텔레그램 답장을 듣는 것은 하나뿐이고(같은 봇을 둘이 들으면
// 서로 끊는다 — 409), 온 답장을 어느 신청에 줄지 이렇게 가른다:
//   1) 그 신청이 보낸 메시지(🎫 입장 · 🔐 인증번호 …)에 「답장」으로 단 것 → 그 신청
//   2) 기다리는 신청 중 그 메시지 앞에 물은 것이 하나뿐 → 그 신청
//   3) 여럿이면 앞에 붙인 사이트 이름(오션 · 반다비)이나 신청인 이름으로 가른다(「반다비 123456」)
//   4) 그래도 가를 수 없으면 번호를 쓰지 않고 어느 신청인지 다시 보내 달라고 한다
// 그 신청이 물은 뒤에 온 답장만 그 신청 것으로 본다(물은 메시지의 텔레그램 시각과 비교하므로 컴퓨터 시계와 상관없다).
const RESEND_RE = /^\s*(다시|재전송|재발송|resend|again)(?![0-9A-Za-z])/i;   // 한글 뒤 \b 는 안 맞으므로 뒤에 영숫자만 없으면 된다
const CANCEL_RE = /^\s*(취소|그만|중지|cancel|stop)(?![0-9A-Za-z])/i;
const CODE_RE = /(?<!\d)(\d{6})(?!\d)/;
const SENT_KEEP = 300;   // 신청 탭을 대신해 보낸 메시지를 이만큼 기억한다

/** 기다리는 신청들: 탭 → { tabId, site, job: 줄 id, label, who: 신청인, until, after: 이 텔레그램 시각(초) 뒤에 온 답장만,
 *  busy: 넘겨 준 답장을 그 탭이 쓰는 중, held: 쓰는 중에 온 답장(그 탭이 다시 물으면 넘긴다) } */
const waits = new Map();
const sentBy = new Map();   // 메시지 id → { tabId, job }
let tgOffset = 0;           // 답장을 어디까지 읽었는가(다음에 읽을 update_id)
let listener = null;        // 듣는 바퀴(하나만)

const saveWaits = () => session.set({ otpWaits: [...waits.values()], tgOffset });
async function rememberSent(id, from) {
  sentBy.set(id, from);
  while (sentBy.size > SENT_KEEP) sentBy.delete(sentBy.keys().next().value);
  await session.set({ tgSentBy: [...sentBy] });
}

/** 글 끝에 당사자 안내문을 고정폭 상자로 붙인다(텔레그램에서 누르면 그 글만 복사된다).
 *  텔레그램은 위치를 UTF-16 단위로 세는데, JS 문자열 길이도 같은 단위다 */
function withCopy(text, copy) {
  if (!copy) return text;
  const full = `${text}\n\n👇 당사자에게 보낼 안내문(누르면 복사됩니다)\n${copy}`;
  return { text: full, entities: [{ type: 'pre', offset: full.length - copy.length, length: copy.length }] };
}

/** 텔레그램에 묻고 답장을 듣는다(이미 듣고 있으면 그 바퀴가 이 신청 것도 가른다).
 *  text: 물을 글, copy: 끝에 붙일 당사자 안내문, ttl: 기다리는 시간(ms), keep: 같은 신청의 두 번째 물음부터 — 앞 물음 뒤에 온 답장도 이 신청 것으로 본다,
 *  app: 신청인 id, sentAt: 인증 창이 열려 있으면 그 번호를 받은 때(카톡 중계는 이 뒤에 그 신청인이 보낸 번호만 넣는다, 0이면 넣지 않음) */
async function askOtp(tabId, site, { text, copy = '', ttl, keep, label = '', job = null, app = null, sentAt = 0 }) {
  const tg = await telegramConf();
  if (!tg) return;
  const prev = keep ? waits.get(tabId) : null;
  const wait = {
    tabId, site, job, app, label, who: label.split(' · ')[0], until: Date.now() + ttl,
    after: prev ? prev.after : 0, busy: false, held: prev ? prev.held : [],
    since: sentAt || 0, tried: prev && sentAt && prev.since === sentAt ? prev.tried : [],   // tried: 이 인증 창에 넣어 본 번호
  };
  waits.set(tabId, wait);
  if (!listener) await skipOld(tg);   // 아무도 듣지 않던 동안 쌓인 것(지난 신청의 답장)은 읽지 않는다
  const many = waits.size > 1 ? `\n※ 지금 인증번호를 기다리는 신청이 ${waits.size}개입니다. 이 메시지를 길게 눌러 「답장」으로 보내 주세요.` : '';
  const kakao = text && sentAt ? await relayLine(app) : '';
  const sent = text ? await tgPost(withCopy(`${OS.tagOf(site)}${text}${kakao}${many}`, copy), { tabId, job }) : null;
  if (waits.get(tabId) !== wait) return;   // 묻는 사이에 새로 물었거나 끝났다
  if (!wait.after && sent && sent.date) wait.after = sent.date;
  await saveWaits();
  syncWatch();
  const next = wait.held.shift();   // 앞 답장을 쓰는 동안 온 답장
  if (next) await hand(wait, next);
  listen();
  relayWatch();
}

/** 쌓여 있던 것을 건너뛴다. 듣는 바퀴가 없을 때만 부른다(듣는 중에 부르면 텔레그램이 듣던 것을 끊는다) */
async function skipOld(tg) {
  try {
    const old = await tgCall(tg.token, 'getUpdates', { offset: -1, timeout: 0 });
    if (old.length) tgOffset = Math.max(tgOffset, old[old.length - 1].update_id + 1);
  } catch { /* 텔레그램이 답하지 않으면 지난번에 읽은 곳 다음부터 듣는다 */ }
}

/** 그 탭의 기다림을 끝낸다(결과가 나왔거나 그만둠 · 탭이 닫힘) */
async function endOtp(tabId) {
  if (!waits.delete(tabId)) return;
  await saveWaits();
}

function listen() {
  if (listener || !waits.size) return;
  listener = listenLoop().catch((e) => console.warn('[수강신청 도우미] 답장 듣기가 멈췄습니다', e)).finally(() => { listener = null; if (waits.size) listen(); });
}

/** 기다리는 신청이 있는 동안 답장을 듣고, 오면 가른다 */
async function listenLoop() {
  while (waits.size) {
    const now = Date.now();
    for (const w of [...waits.values()]) if (w.until <= now) waits.delete(w.tabId);   // 시간이 다 됨(그 탭이 스스로 자리를 놓는다)
    if (!waits.size) { await saveWaits(); break; }
    // 크롬은 30초 동안 확장 이벤트 · API 호출이 없으면 워커를 끈다(fetch 로 기다리는 것은 치지 않음).
    // 바퀴(최대 20초)마다 저장소를 읽는 이 호출이 워커를 켜 둔다
    const tg = await telegramConf();
    if (!tg) break;
    let updates;
    try {
      const last = Math.max(...[...waits.values()].map((w) => w.until));
      const timeout = Math.max(1, Math.min(20, Math.floor((last - now) / 1000)));
      updates = await tgCall(tg.token, 'getUpdates', { offset: tgOffset, timeout, allowed_updates: ['message'] }, (timeout + 10) * 1000);
      await noteTg('답장 듣기', null);
    } catch (e) {
      if (e.code) await noteTg('답장 듣기', e.code === 409 ? '같은 봇을 다른 프로그램이 함께 쓰고 있음(답장을 서로 가져감)' : e.message);
      await sleep(2000);
      continue;
    }
    for (const u of updates) {
      tgOffset = Math.max(tgOffset, u.update_id + 1);
      await session.set({ tgOffset });
      const m = u.message;
      if (m && String(m.chat.id) === String(tg.chatId)) await route(m);
    }
  }
}

/** 앞에 붙인 「반다비」 · 「홍길동」 같은 말을 떼어 낸 글과, 그 말에 모두 맞는 신청들(붙인 말이 없으면 빈 목록) */
function addressed(text, list) {
  const keys = (w) => [OS.SITES[w.site].name, OS.SITES[w.site].tag, w.who].filter(Boolean);
  const words = [...new Set(list.flatMap(keys))].sort((x, y) => y.length - x.length);   // 「오션사이드」를 「오션」보다 먼저
  let body = text.trim();
  let picked = list;
  let any = false;
  for (;;) {   // 「반다비 홍길동 123456」처럼 여럿이어도
    const word = words.find((wd) => body.startsWith(wd) || body.startsWith(`[${wd}]`));
    if (!word) break;
    body = body.slice(body.startsWith('[') ? word.length + 2 : word.length).replace(/^\s*[:·,]?\s*/, '');
    picked = picked.filter((w) => keys(w).includes(word));
    any = true;
  }
  return { body, any, picked: any ? picked : [] };
}

/** 답장 하나를 어느 신청에 줄지 정해 넘긴다 */
async function route(m) {
  const open = [...waits.values()];
  if (!open.length) return;
  const text = String(m.text || '');
  const { body, any, picked } = addressed(text, open);
  const cmd = RESEND_RE.test(body) ? 'resend' : CANCEL_RE.test(body) ? 'cancel' : null;
  const code = (body.match(CODE_RE) || [])[1];
  if (!cmd && !code) return;
  const reply = m.reply_to_message && m.reply_to_message.message_id;
  const which = (list) => tgSend(`❓ 인증번호를 기다리는 신청이 ${list.length}개라 어느 것인지 모릅니다. 보낸 답장은 쓰지 않았습니다.\n`
    + '그 신청의 🔐 메시지를 길게 눌러 「답장」으로 보내거나, 앞에 사이트 · 이름을 붙여 보내 주세요(예: 「반다비 123456」).\n'
    + list.map((w) => `· ${OS.tagOf(w.site)}${w.label}`).join('\n'));
  let target = null;
  if (reply && sentBy.has(reply)) {   // 그 신청의 메시지에 단 답장
    const from = sentBy.get(reply);
    target = waits.get(from.tabId);
    if (target && from.job && target.job && from.job !== target.job) target = null;   // 같은 탭의 앞 신청 메시지
    if (!target) { await tgSend('그 메시지의 신청은 지금 답장을 기다리지 않습니다.'); return; }
  } else {
    const asked = open.filter((w) => !m.date || !w.after || m.date >= w.after);   // 그 신청이 물은 뒤에 온 것
    if (any) {   // 사이트 · 이름을 붙였으면 그 신청에만
      const named = picked.filter((w) => asked.includes(w));
      target = named.length === 1 ? named[0] : null;
      if (!target) { await (named.length > 1 ? which(named) : tgSend('그 신청은 지금 인증번호를 기다리지 않습니다.')); return; }
    } else {
      target = asked.length === 1 ? asked[0] : null;
      if (!target) { if (asked.length > 1) await which(asked); return; }
    }
  }
  if (code && !target.tried.includes(code)) target.tried.push(code);   // 같은 번호가 카톡 중계로 또 오면 넣지 않게
  if (target.busy) { target.held.push({ cmd, code }); await saveWaits(); return; }   // 앞 답장을 쓰는 중 — 다시 물으면 넘긴다
  await hand(target, { cmd, code });
}

/** 답장을 그 신청의 탭에 넘기고 어떻게 됐는지 알린다. from: 카톡 중계로 온 번호면 보낸 사람(카톡 이름) */
async function hand(wait, { cmd, code, from }) {
  wait.busy = true;
  await saveWaits();
  const tag = OS.tagOf(wait.site);
  if (cmd === 'resend') await tgSend(`${tag}알겠습니다.`, wait);   // 새 번호나 받지 못하는 까닭은 사이트 탭이 이어서 알린다
  const res = await askTab(wait.tabId, cmd ? { type: 'otpCmd', cmd } : { type: 'otp', code });
  if (!res || res.state === 'idle') await endOtp(wait.tabId);
  if (!res) await tgSend(`${tag}예약 사이트 탭이 응답하지 않습니다. 컴퓨터에서 그 탭을 확인해 주세요.`);
  else if (res.state === 'idle') { if (!from) await tgSend(`${tag}지금은 답장을 기다리는 신청이 없습니다.`); }
  else if (res.state === 'ok' && !cmd) await tgSend(`${tag}${from ? `카카오톡(${from})으로 온 번호를 넣습니다.` : '받았습니다. 입력합니다.'}${waits.size > 1 ? `\n${wait.label}` : ''}`, wait);
  else if (res.state === 'closed' && from) await tgSend(`${tag}카카오톡(${from})으로 온 번호는 인증 창이 닫혀 있어 넣지 못했습니다: ${code}`, wait);
}

// ── 카톡 중계 ──────────────────────────────────────────────
// 신청인이 운영자 카톡으로 보낸 인증번호를 이 컴퓨터의 카톡 중계 프로그램(relay/host.mjs)이 myLore 자료에서 찾아 준다.
// 크롬 네이티브 메시징으로 띄우고, 인증 창이 열린 신청(since)이 있는 동안만 3초마다 묻는다(myLore 에는 아무것도 시키지 않는다).
// 찾은 번호는 텔레그램 답장과 같은 길(hand)로 넘긴다. 텔레그램 답장도 그대로 받는다(먼저 온 것을 쓴다).
//   - 그 신청인의 카톡 이름(없으면 성명)으로 온 글, 그 인증 창의 번호를 받은 뒤에 보낸 글만(휴대폰 · 컴퓨터 시계 차이 5초까지)
//   - 같은 사람이 여러 신청에 맞으면 글에 든 사이트 이름(오션 · 반다비)으로 가르고, 그래도 모르면 넣지 않고 텔레그램으로 묻는다
//   - 그 인증 창에 이미 넣어 본 번호는 다시 넣지 않는다(myLore 가 알림 사본을 대화 원문으로 바꿔 같은 글이 다시 보일 때 등)
// 중계 프로그램이 없거나 답하지 않으면 텔레그램으로 한 번 알리고(대시보드에도 까닭), 텔레그램 답장만으로 이어 간다.
const RELAY_HOST = 'com.swimhelper.kakao_relay';
const RELAY_EVERY = 3000;     // 묻는 간격(ms)
const RELAY_SLACK = 5000;     // 휴대폰과 컴퓨터 시계가 이만큼 달라도 받는다(ms)
const RELAY_WAIT = 10000;     // 중계 프로그램의 답을 기다리는 시간(ms)
const SEEN_KEEP = 300;        // 가른 글을 이만큼 기억한다
const relaySeen = new Set();  // 이미 가른 글(출처:id)
let relayer = null;           // 묻는 바퀴(하나만)
let relayWarned = false;      // 이어지는 실패를 텔레그램으로 알렸는가

/** 중계 프로그램과 잇는 길(하나). 이어져 있는 동안은 크롬이 서비스 워커를 끄지 않는다 */
let native = null;
function nativeCall(msg) {
  return new Promise((resolve, reject) => {
    if (!native) {
      const link = { port: chrome.runtime.connectNative(RELAY_HOST), calls: new Map(), next: 0 };
      link.port.onMessage.addListener((res) => { const done = link.calls.get(res && res.id); if (done) done(res); });
      link.port.onDisconnect.addListener(() => {
        if (native === link) native = null;
        const why = (chrome.runtime.lastError && chrome.runtime.lastError.message) || '카톡 중계 프로그램이 끝났습니다';
        [...link.calls.values()].forEach((done) => done(null, why));
      });
      native = link;
    }
    const link = native;
    const id = ++link.next;
    const timer = setTimeout(() => { const done = link.calls.get(id); if (done) done(null, '카톡 중계 프로그램이 답하지 않음'); }, RELAY_WAIT);
    link.calls.set(id, (res, why) => {
      clearTimeout(timer);
      link.calls.delete(id);
      if (res) resolve(res); else reject(new Error(why));
    });
    link.port.postMessage({ ...msg, id });
  });
}
function nativeClose() {
  if (!native) return;
  const link = native;
  native = null;
  link.port.disconnect();   // 내가 끊으면 onDisconnect 가 오지 않으므로 기다리던 것을 여기서 끝낸다
  [...link.calls.values()].forEach((done) => done(null, '끊음'));
}
let relayCall = nativeCall;   // 시험(dev/test)은 이 줄을 모의 서버로 바꾼다

/** 크롬의 네이티브 메시징 오류를 알아듣기 쉬운 말로 */
function relayWhy(message) {
  const m = String(message || '');
  if (/not found/i.test(m)) return '카톡 중계 프로그램이 등록되지 않았습니다(relay/install.mjs 로 등록)';
  if (/forbidden/i.test(m)) return '이 확장은 카톡 중계 프로그램을 부를 수 없습니다(이 확장 ID 로 다시 등록)';
  if (/exited/i.test(m)) return '카톡 중계 프로그램이 바로 끝났습니다(Node 22.13 이상인지, 폴더를 옮기지 않았는지 확인)';
  if (/communicating/i.test(m)) return '카톡 중계 프로그램과 주고받지 못했습니다';
  if (/connectNative/.test(m)) return '확장을 아직 새로 읽지 않았습니다(chrome://extensions 의 ↻)';
  return m || '알 수 없는 오류';
}

/** 카톡 중계를 켰으면 신청인들, 껐으면 null */
async function relayConf() {
  const { settings = {}, applicants = [] } = await local.get(['settings', 'applicants']);
  return settings.kakao && settings.kakao.on ? { applicants } : null;
}

/** 카톡 중계로 받을 기다림들: 인증 창이 열려 있는(since) 신청과 그 신청인의 카톡 이름 */
async function relayWaits() {
  const conf = await relayConf();
  if (!conf) return [];
  return [...waits.values()].filter((w) => w.since)
    .map((w) => ({ w, names: OS.kakaoNames(conf.applicants.find((a) => a.id === w.app)) })).filter((x) => x.names.length);
}

/** 🔐 메시지에 붙일 줄: 카톡 중계가 누구의 카톡을 보는지 */
async function relayLine(app) {
  const conf = await relayConf();
  const names = conf ? OS.kakaoNames(conf.applicants.find((a) => a.id === app)) : [];
  return names.length ? `\n📲 카톡 중계: 「${names.join('」 · 「')}」에게서 카톡으로 온 번호는 저절로 넣습니다.` : '';
}

/** 묻지 못한 까닭을 남긴다(대시보드 「카톡 중계」에 보임). 되면 지운다 */
async function noteRelay(why) {
  const { relayError } = await local.get('relayError');
  if (why) { if (!relayError || relayError.why !== why) await local.set({ relayError: { t: Date.now(), why } }); }
  else if (relayError) await local.set({ relayError: null });
}

function relayWatch() {
  if (relayer || !waits.size) return;
  relayer = relayLoop().catch((e) => console.warn('[수강신청 도우미] 카톡 중계가 멈췄습니다', e)).finally(() => { relayer = null; nativeClose(); });
}

/** 인증 창이 열린 신청이 있는 동안 카톡으로 온 번호를 묻고, 오면 가른다. 쓸 기다림이 없어지면 끝난다(다시 물을 때 새로 시작) */
async function relayLoop() {
  for (let fails = 0; ;) {
    const list = await relayWaits();
    if (!list.length) return;
    try {
      const names = [...new Set(list.flatMap((x) => x.names))];
      const since = Math.min(...list.map((x) => x.w.since)) - RELAY_SLACK;
      const res = await relayCall({ type: 'codes', names, since });
      if (!res || !res.ok) throw new Error((res && res.error) || '답이 없음');
      fails = 0;
      relayWarned = false;
      await noteRelay(null);
      for (const m of res.messages || []) await relayed(m);
    } catch (e) {
      fails++;
      const why = relayWhy(e.message);
      await noteRelay(why);
      if (!relayWarned) {
        relayWarned = true;
        await tgSend(`⚠️ 카톡 중계: ${why}\n카톡으로 받은 번호는 텔레그램으로 답장해 주세요.`);
      }
    }
    await sleep(fails ? Math.min(30000, RELAY_EVERY * 2 ** fails) : RELAY_EVERY);
  }
}

/** 카톡으로 온 글 하나({ key, sender, at, exact, text })를 맞는 신청에 넘긴다 */
async function relayed(m) {
  if (relaySeen.has(m.key)) return;
  relaySeen.add(m.key);
  while (relaySeen.size > SEEN_KEEP) relaySeen.delete(relaySeen.values().next().value);
  await session.set({ relaySeen: [...relaySeen] });
  const text = String(m.text || '');
  const code = (text.match(CODE_RE) || [])[1];
  if (!code) return;
  const sentAt = m.exact ? m.at : m.at + 59999;   // 분까지만 적힌 글은 그 분이 끝날 때 보낸 것일 수도 있다
  const fits = (await relayWaits()).filter(({ w, names }) => names.includes(m.sender) && sentAt >= w.since - RELAY_SLACK).map(({ w }) => w);
  let target = fits.length === 1 ? fits[0] : null;
  if (fits.length > 1) {   // 같은 사람이 여러 신청에서 기다림: 글에 든 사이트 이름으로 가른다
    const named = fits.filter((w) => [OS.SITES[w.site].name, OS.SITES[w.site].tag].some((word) => text.includes(word)));
    target = named.length === 1 ? named[0] : null;
    if (!target) {
      await tgSend(`❓ 카카오톡(${m.sender})으로 온 번호를 어느 신청에 넣을지 몰라 넣지 않았습니다: ${code}\n`
        + '그 신청의 🔐 메시지를 길게 눌러 「답장」으로 이 번호를 보내 주세요.\n' + fits.map((w) => `· ${OS.tagOf(w.site)}${w.label}`).join('\n'));
      return;
    }
  }
  if (!target || target.tried.includes(code)) return;
  target.tried.push(code);
  if (target.busy) { target.held.push({ code, from: m.sender }); await saveWaits(); return; }   // 앞 번호를 쓰는 중 — 다시 물으면 넘긴다
  await hand(target, { code, from: m.sender });
}

/** 대시보드 「연결 확인」: 중계 프로그램을 띄워 myLore 자료를 읽을 수 있는지 본다 */
async function relayPing() {
  try {
    const res = await relayCall({ type: 'ping' });
    if (!res || !res.ok) throw new Error((res && res.error) || '답이 없음');
    await noteRelay(null);
    relayWatch();   // 인증번호를 기다리는 도중에 켰으면 이제부터 묻는다(기다림이 없으면 아무것도 하지 않음)
    return { ok: true, lastAt: res.lastAt || 0 };
  } catch (e) {
    const why = relayWhy(e.message);
    await noteRelay(why);
    return { ok: false, error: why };
  } finally {
    if (!relayer) nativeClose();
  }
}

// 크롬이 워커를 껐다 다시 켰으면 기다리던 답장을 이어서 듣는다(그 사이에 온 답장도 텔레그램에 남아 있다)
const otpReady = session.get(['otpWaits', 'tgOffset', 'tgSentBy', 'relaySeen']).then((got) => {
  tgOffset = got.tgOffset || 0;
  (got.tgSentBy || []).forEach(([id, from]) => sentBy.set(id, from));
  (got.relaySeen || []).forEach((key) => relaySeen.add(key));
  (got.otpWaits || []).filter((w) => w.until > Date.now()).forEach((w) => waits.set(w.tabId, { ...w, busy: false, tried: w.tried || [] }));
  listen();
  relayWatch();
});
chrome.tabs.onRemoved.addListener(async (tabId) => {
  await otpReady;
  await endOtp(tabId);
  await tabsReady;
  closing.delete(tabId);
  if (bookings.delete(tabId) | opened.delete(tabId)) await saveTabs();
});

/** 봇에게 말을 건 대화들. 같은 대화는 한 번만, 최근 것부터 */
async function findChats(token) {
  const updates = await tgCall(token, 'getUpdates', { timeout: 0 });
  const chats = new Map();
  updates.map((u) => u.message && u.message.chat).filter(Boolean).reverse()
    .forEach((c) => { if (!chats.has(c.id)) chats.set(c.id, { id: c.id, name: [c.first_name, c.last_name].filter(Boolean).join(' ') || c.title || String(c.id) }); });
  return [...chats.values()];
}

// ── 메시지 ─────────────────────────────────────────────────
// 사이트 탭이 보낸 것은 그 탭 주소로 사이트를 안다. 대시보드는 msg.site 로 알려 준다
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab && sender.tab.id;
  const site = OS.SITES[msg.site] ? msg.site : sender.tab ? OS.siteOfUrl(sender.tab.url) : null;
  const need = () => { if (!site) throw new Error('어느 사이트의 부탁인지 모릅니다'); return site; };
  (async () => {
    await migrated;
    await tabsReady;
    switch (msg.type) {
      case 'hello': closing.delete(tabId); if (bookings.delete(tabId)) await saveTabs(); return { ok: true };   // 새로 읽힌 탭: 그 탭에서 하던 신청은 끝났다
      case 'isRunner': return { runner: await serial(() => isRunner(need(), tabId)), others: othersOf(need(), tabId) };
      case 'entered': await entered(need(), sender.tab, msg); return { ok: true };
      case 'bookEnd': return bookEnd(need(), sender.tab, msg);
      case 'closeTab':   // 신청을 마친, 확장이 연 탭만. 다른 탭이 감시하고 있을 때만. stay: 그 사이 사람이 쓰기 시작해 남긴다(닫힐 탭 목록에서만 뺀다)
        if (closing.delete(tabId) && !msg.stay && !bookings.has(tabId) && await otherRunner(need(), tabId)) await chrome.tabs.remove(tabId).catch(() => {});
        return { ok: true };
      case 'reopen': await reopen(need(), tabId, msg.seat); return { ok: true };
      case 'snapshot': await serial(() => recordSnapshot(need(), msg.snap)); return { ok: true };
      case 'live': await serial(() => recordLive(need(), msg)); return { ok: true };
      case 'pollError': await serial(() => patchStatus(need(), { lastError: msg.error, lastErrorAt: Date.now() })); return { ok: true };
      case 'clearRecords': await serial(() => clearRecords(need())); return { ok: true };
      case 'patchWish': await OSS.patchWish(need(), msg.id, msg.patch, msg.others); return { ok: true };
      case 'drawer': await setDrawer(msg.patch); return { ok: true };
      case 'notify': {
        const ok = await tgSend(`${OS.tagOf(site)}${msg.text}`, tabId && { tabId, job: msg.job || null });
        if (!ok && msg.told) await untell(need(), msg.told);
        return { ok };
      }
      case 'waitOtp': await otpReady; askOtp(tabId, need(), msg); return { ok: true, telegram: !!(await telegramConf()) };
      case 'cancelOtp': await otpReady; await endOtp(tabId); return { ok: true };
      case 'tgTest': return { ok: await tgSend('✅ 수강신청 도우미 시험 메시지입니다.') };
      case 'tgFindChat': return { ok: true, chats: await findChats(msg.token) };
      case 'relayPing': return relayPing();
      default: return { ok: false, error: '모르는 요청' };
    }
  })().then(sendResponse, (e) => sendResponse({ ok: false, error: String(e.message || e) }));
  return true;
});

syncWatch();   // 워커가 켜질 때마다 확인 알람이 있는지 본다(예전 저장을 옮긴 뒤)
