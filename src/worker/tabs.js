/*
 * 서비스 워커 · 탭: 어느 탭이 감시하고 어느 탭이 신청하는지 정하고, 감시가 멈췄는지 살핀다. background.js 가 읽는다(importScripts).
 *  - 사이트마다 감시를 맡을 사이트 탭(러너)을 하나만 정한다(탭이 여러 개여도 요청은 한 탭에서만). 그 탭이 닫히거나 다른 주소로 가거나
 *    잠들면 남은 그 사이트 탭이 이어받는다.
 *  - 자리를 잡은 탭(신청 탭)을 적어 두고 감시를 다른 탭에 넘긴다. 신청 탭이 예약 화면을 떠나면(닫힘 · 다른 주소 · 크롬이 내림) 그 신청을 거둔다.
 *  - 예약 화면이 열려 있지 않은 탭(사이트의 오류 화면 등)을 새로 연다.
 *  - 감시가 켜져 있는데 돌지 않으면 깨워 보고, 그래도 안 되면 대시보드 제목줄과 텔레그램으로 알린다(1분마다 확인).
 *  - 감시하는 탭들의 조회에 차례를 준다: 사이트가 둘이어도(같은 서버다) 조회와 조회 사이를 1초 이상 띄운다.
 */
// ── 조회 차례 ──────────────────────────────────────────────
// 감시하는 탭은 조회(강습 표 · 신청 확인)를 보내기 전에 여기서 차례를 받는다(watch.js 의 myTurn). 탭이나 사이트가 여럿이어도 한 줄로 세워
// 앞 조회와 OS.ASK_GAP_MS(1초) 이상 띄운다 — 모두 합쳐 1분 60회 이하. 신청 과정의 요청은 차례를 받지 않는다(자리가 나면 바로 누른다).
// 차례를 받은 탭은 조회를 보내면서 알리고(asked), 다음 차례는 그때부터 센다 — 차례가 탭에 늦게 닿아도 조회 사이가 좁아지지 않게.
// 차례는 메모리에만 둔다: 워커가 꺼졌다 켜지면 앞 차례를 잊어 한 번은 간격이 짧을 수 있다
const ASKED_WAIT_MS = 2000;     // 차례를 받은 탭이 보냈다고 알리기를 이만큼만 기다린다(그 탭이 닫혔거나 멈췄을 때 줄이 서 있지 않게)
let lastTurn = -Infinity;       // 마지막 조회를 보낸 때: 탭이 보냈다고 알린 때(알리기 전에는 차례를 내준 때). performance.now 기준 — 컴퓨터 시계를 고쳐도 밀리지 않게
let waiting = 0;                // 차례를 기다리는 조회 수
let line = Promise.resolve();   // 차례를 기다리는 줄: 앞 조회를 보냈다는 알림이 온 뒤에 다음 차례를 센다
let sent = null;                // 차례를 받은 탭이 보냈다고 알리면 부를 것
/** 차례가 오면 { turn: true } 로 답한다. within(ms) 안에 오지 않을 차례면 줄을 세우지 않고 바로 { turn: false }(다음 바퀴로 미뤄도 되는 조회) */
function turnToAsk(within) {
  const wait = Math.max(0, lastTurn + OS.ASK_GAP_MS - performance.now()) + waiting * OS.ASK_GAP_MS;
  if (typeof within === 'number' && wait > within) return { turn: false };
  waiting++;
  const mine = line.then(async () => {
    // 깬 뒤에 다시 잰다: 타이머가 조금 일찍 울리거나, 자는 사이에 앞 조회를 보냈다는 알림이 왔을 수 있다
    for (let rest; (rest = lastTurn + OS.ASK_GAP_MS - performance.now()) > 0;) await sleep(rest);
    lastTurn = performance.now();
    waiting--;
    return { turn: true };
  });
  line = mine.then(() => new Promise((ok) => {
    const timer = setTimeout(ok, ASKED_WAIT_MS);
    sent = () => { clearTimeout(timer); ok(); };
  }), () => {});
  return mine;
}
/** 차례를 받은 탭이 조회를 보냈다: 다음 차례는 지금부터 센다 */
function asked() {
  lastTurn = performance.now();
  if (sent) { sent(); sent = null; }
}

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
/** askTab 과 같되, 받을 스크립트가 없어(탭이 닫혔거나 다른 주소로 감) 보내지 못한 것은 'gone' 으로 가른다.
 *  null 은 5초 안에 답이 없는 것 — 크롬이 얼린 탭일 수 있고, 그 탭은 아직 자리를 붙잡고 있다 */
async function giveTab(tabId, msg) {
  try { return (await Promise.race([chrome.tabs.sendMessage(tabId, msg), sleep(5000)])) || null; } catch { return 'gone'; }
}

const keptTabs = new Set();   // 크롬이 메모리를 아끼려고 재우지 않게 해 둔 탭

async function isRunner(site, tabId) {
  if (bookings.delete(tabId)) {   // 신청 탭이 다시 묻는다 = 신청이 끝났거나 탭이 새로 읽혔다. 그 탭의 답장 기다림도 끝낸다
    await saveTabs();
    await otpReady;
    await endOtp(tabId);
  }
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
// 그 탭이 닫히거나 새로 읽히거나(hello) 다시 감시를 맡거나(isRunner), 워커가 켜질 때 그 탭이 없거나 브라우저를 새로 켜면 지운다.
// 다른 주소로 갔거나 크롬이 내린(discard) 탭은 워커에 아무 말도 오지 않으므로 1분마다 살펴 지운다(sweepBookings)
const bookings = new Map();   // 탭 → { tabId, site, wishId, who: 신청인, label, place: 모집|상품분류|강습명, at }
const opened = new Set();     // 확장이 연 사이트 탭(쉬게 되면 닫아도 되는 것). storage.session
const closing = new Set();    // 결과를 보여 주고 닫을 탭(그동안은 감시하지 않으므로 감시를 넘길 탭으로 고르지 않는다)
const saveTabs = () => Promise.all([local.set({ bookings: [...bookings.values()] }), session.set({ openedTabs: [...opened] })]);
/** 워커가 켜질 때: 지금 열려 있는 사이트 탭의 신청만 되살린다(브라우저를 다시 켜면 탭 번호가 바뀐다) */
const tabsReady = Promise.all([local.get('bookings'), session.get('openedTabs')]).then(async ([l, s]) => {
  const live = new Set((await Promise.all(OS.SITE_KEYS.map(siteTabs))).flat().map((t) => t.id));
  const kept = (l.bookings || []).filter((b) => OS.isSite(b.site) && live.has(b.tabId));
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

/** 그 탭이 예약 화면을 떠났으면 어떻게 떠났는지(글), 아니면 ''. 떠난 탭에서 하던 신청은 이어질 수 없다.
 *  주소로만 가른다(답하는지는 보지 않는다): 확장을 새로 읽어 옛 스크립트로 자리를 붙잡고 있는 탭과 얼기만 한 탭은 그대로 둔다 */
async function leftSite({ tabId, site }) {
  let t;
  try { t = await chrome.tabs.get(tabId); } catch { return '닫혔습니다'; }
  if (t.status === 'loading') return '';   // 넘어가는 중이면 다음에 본다(새로고침이면 새 스크립트가 hello 로 알린다)
  if (OS.siteOfUrl(t.url) !== site) return '다른 주소로 갔습니다';
  return t.discarded || t.status === 'unloaded' ? '크롬이 메모리를 아끼려고 내렸습니다' : '';
}

/** 예약 화면을 떠난 신청 탭의 신청 · 답장 기다림을 거둔다(1분마다). 남겨 두면 그 신청인 · 강습은 계속 「신청 중」이라 감시가 다시 신청하지 않고,
 *  그 신청에 보낸 답장은 갈 곳이 없다. 거둔 것은 텔레그램으로 알린다 */
async function sweepBookings() {
  await tabsReady;
  await otpReady;
  for (const b of [...bookings.values()]) {
    const how = await leftSite(b);
    if (!how || bookings.get(b.tabId) !== b) continue;
    bookings.delete(b.tabId);
    closing.delete(b.tabId);
    opened.delete(b.tabId);   // 다시 예약 화면으로 돌아와도 사람이 쓰는 탭으로 본다(저절로 닫지 않는다)
    await saveTabs();
    await endOtp(b.tabId);
    await tgSend(`${OS.tagOf(b.site)}⏹ ${b.label || '진행 중이던 신청'}\n신청하던 탭이 ${how}. 그 신청은 거뒀습니다. 자리가 남아 있으면 감시가 다시 신청하고, 인증번호도 새로 받습니다.`);
  }
  for (const w of [...waits.values()]) {   // 신청 탭 기록 없이 남은 기다림(남겨 두면 다음 신청의 답장을 「어느 것인지 모른다」며 쓰지 않는다)
    if (!bookings.has(w.tabId) && await leftSite(w)) await endOtp(w.tabId);
  }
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
    tgSend(`${OS.tagOf(site)}⚠️ 예약 화면이 ${OS.span(LOST_LONG_MS)} 넘게 열리지 않습니다.\n감시는 이어지지만 자리가 나도 신청할 수 없습니다. 예약 사이트를 확인해 주세요.`);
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
/** 강습 표를 이만큼 받지 못하면 감시가 이어지지 않은 것으로 본다(오류로 간격이 늘어도 기본 최대 60초라 넘지 않는다).
 *  표 하나하나의 감시 구간도 이 기준으로 잇는다 — 돌아가며 보는 표는 받지 못한 바퀴에도 감시 탭이 「보는 중」이라고 알려 준다(records.js 의 extendSpans) */
const gapLimit = (settings) => Math.max(90, OS.numberOf(settings, 'intervalSec') * 3) * 1000;

/** 감시가 켜진 사이트들 */
async function monitoredSites() {
  const got = await local.get(OS.SITE_KEYS.map((s) => K(s, 'settings')));
  return OS.SITE_KEYS.filter((s) => (got[K(s, 'settings')] || {}).monitoring);
}

/** 확인 알람은 어느 사이트든 감시가 켜져 있거나, 텔레그램 답장을 기다리거나, 신청 탭이 있는 동안에만 둔다(꺼진 워커를 다시 켜는 일도 한다) */
async function syncWatch() {
  await migrated;
  await otpReady;
  await tabsReady;
  const on = await monitoredSites();
  const alarm = await chrome.alarms.get(WATCH_ALARM);
  if (on.length || waits.size || bookings.size) {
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
  // 자리를 붙잡은 탭(신청 탭 · 답장을 기다리는 탭)이 얼기만 했으면 새로 열지 않고 알리기만 한다(누르면 이어진다. 새로 열면 자리를 놓는다).
  // 텔레그램을 쓰지 않으면 기다림(waits)이 없으므로 신청 탭 목록(bookings)도 본다
  await otpReady;
  const held = !!tab && tab.frozen && !tab.discarded && tab.status !== 'unloaded' && (waits.has(tab.id) || bookings.has(tab.id));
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
  await sweepBookings().catch((e) => console.warn('[수강신청 도우미] 신청 탭 확인 실패', e));
  for (const site of OS.SITE_KEYS) await checkWatch(site).catch((e) => console.warn(`[수강신청 도우미] ${site} 감시 확인 실패`, e));
  await syncWatch();
});
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && Object.keys(ch).some((k) => k === 'settings' || k.endsWith('.settings'))) syncWatch();
});
// 브라우저를 켜면 워커도 떠서 background.js 맨 아래의 syncWatch() 가 돈다. 탭 번호가 새로 매겨지므로 지난번 신청 탭 목록은 비운다
chrome.runtime.onStartup.addListener(async () => { await tabsReady; if (bookings.size) { bookings.clear(); await saveTabs(); } });
