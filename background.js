/*
 * 서비스 워커의 시작점. 사이트(sites.js)마다 따로 한다. 하는 일은 파일마다 나눠 두고 여기서 차례로 읽는다(importScripts):
 *  - src/worker/tabs.js      감시를 맡을 탭(러너) 정하기 · 자리를 잡은 탭(신청 탭) · 예약 화면이 없는 탭 새로 열기 · 감시가 멈췄는지 살피기(1분마다)
 *                            · 조회 차례 주기(조회 사이 1초)
 *  - src/worker/records.js   잔여석을 받아 바뀐 줄만 IndexedDB 에 기록 · 감시 상태(status)
 *  - src/worker/telegram.js  텔레그램으로 알리기 · 인증번호 답장을 기다려 사이트 탭에 넘기기
 *  - src/worker/relay.js     카톡 중계(켰을 때): 이 컴퓨터의 중계 프로그램에 물어 신청인이 보낸 인증번호 받기
 * 이 파일이 하는 일:
 *  - 함께 쓰는 것을 둔다(저장소 · 그 사이트의 탭과 값 찾기 · 서랍 상태).
 *  - 켜질 때 예전 저장(사이트가 하나뿐이던 때)을 오션사이드 자리로 옮긴다(OSS.migrate). 다른 일은 그 뒤에 한다.
 *    크롬이 워커를 껐다 켰으면 기다리던 답장 · 카톡 중계를 이어받는다(otpReady).
 *  - 확장 아이콘: 대시보드에서 마지막으로 고른 사이트의 예약 탭을 열고(없으면 새로) 왼쪽 서랍에 대시보드를 연다.
 *  - 사이트 탭 · 대시보드의 부탁을 받는다(메시지). 수강신청 목록 · 서랍 상태도 여기서 고친다(store.js). 어느 사이트인지는 보낸 탭의 주소로 안다.
 * 나눈 파일들은 한 전역을 함께 쓴다(함수 · const · let 이 서로 보인다). 읽는 차례에 기대는 것은 「읽힐 때 바로 도는 줄」뿐이므로,
 * 그런 줄이 쓰는 값(local · session · K · migrated …)은 나눈 파일들을 읽기 전에 이 파일에 둔다.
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

const setDrawer = (patch) => OSS.update('drawer', ({ drawer = {} }) => ({ drawer: { ...drawer, ...patch } }));

// 하는 일마다 나눈 파일들. 읽힐 때 바로 도는 줄(저장을 읽어 두는 것 · 듣는 곳 달기)이 위의 값을 쓰므로 그 뒤에 읽는다
importScripts('src/worker/tabs.js', 'src/worker/records.js', 'src/worker/telegram.js', 'src/worker/relay.js');

// ── 켜질 때 ────────────────────────────────────────────────
// 크롬이 워커를 껐다 다시 켰으면 기다리던 답장을 이어서 듣는다(그 사이에 온 답장도 텔레그램에 남아 있다)
const otpReady = session.get(['otpWaits', 'tgOffset', 'tgSentBy', 'relaySeen']).then((got) => {
  tgOffset = got.tgOffset || 0;
  (got.tgSentBy || []).forEach(([id, from]) => sentBy.set(id, from));
  (got.relaySeen || []).forEach((key) => relaySeen.add(key));
  (got.otpWaits || []).filter((w) => w.until > Date.now()).forEach((w) => waits.set(w.tabId, { ...w, busy: false, toldHeld: false, tried: w.tried || [] }));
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

// ── 확장 아이콘 ────────────────────────────────────────────
chrome.action.onClicked.addListener(async () => {
  await migrated;
  await setDrawer({ open: true });
  const { settings = {} } = await local.get('settings');
  const site = OS.isSite(settings.site) ? settings.site : OS.DEFAULT_SITE;
  const tabs = await siteTabs(site);
  const status = (await siteGet(site, 'status')) || {};
  const tab = tabs.find((t) => t.id === status.runnerTab) || tabs[0];
  if (!tab) { await chrome.tabs.create({ url: OS.SITES[site].url }); return; }
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
});

// ── 메시지 ─────────────────────────────────────────────────
// 사이트 탭이 보낸 것은 그 탭 주소로 사이트를 안다. 대시보드는 msg.site 로 알려 준다
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab && sender.tab.id;
  const site = OS.isSite(msg.site) ? msg.site : sender.tab ? OS.siteOfUrl(sender.tab.url) : null;
  const need = () => { if (!site) throw new Error('어느 사이트의 부탁인지 모릅니다'); return site; };
  (async () => {
    await migrated;
    await tabsReady;
    switch (msg.type) {
      case 'hello':   // 새로 읽힌 탭: 그 탭에서 하던 신청은 끝났다. 답장 기다림도 끝낸다(남겨 두면 다음 신청의 답장을 「어느 것인지 모른다」며 쓰지 않는다)
        closing.delete(tabId);
        await otpReady;
        await endOtp(tabId);
        if (bookings.delete(tabId)) await saveTabs();
        return { ok: true };
      case 'isRunner': {
        const runner = await serial(() => isRunner(need(), tabId));
        // 그동안 부탁받은 목록 고치기(patchWish)를 마친 뒤에 답한다. 감시 탭은 이 답을 받은 뒤에 목록을 읽는다(content.js 의 watch) —
        // 「정원 초과」로 막히며 부탁한 기록은 그 화면이 답을 기다리지 못하고 넘어가므로, 새 화면이 그 기록보다 먼저 목록을 읽지 않게
        await OSS.settled();
        return { runner, others: othersOf(need(), tabId) };
      }
      case 'turn': return turnToAsk(msg.within);   // 조회 차례. 저장을 읽고 쓰는 줄(serial)에 세우지 않는다(기록이 밀려도 조회가 늦지 않게)
      case 'asked': asked(); return { ok: true };  // 차례를 받은 탭이 조회를 보냈다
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
