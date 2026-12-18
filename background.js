/*
 * 서비스 워커.
 *  - 감시를 맡을 사이트 탭(러너)을 하나만 정한다(탭이 여러 개여도 요청은 한 탭에서만). 그 탭이 닫히거나 다른 주소로 가거나
 *    잠들면 남은 사이트 탭이 이어받는다.
 *  - 감시가 켜져 있는데 돌지 않으면 깨워 보고, 그래도 안 되면 대시보드 제목줄과 텔레그램으로 알린다(1분마다 확인).
 *    예약 화면이 열려 있지 않은 탭(사이트의 오류 화면 등)도 새로 연다.
 *  - 잔여석을 받아 바뀐 줄만 IndexedDB에 기록한다(그래프 · 엑셀 내보내기용). 출처: 감시(강습 표) · 화면(사이트에서 직접 검색) ·
 *    신청 확인(신청 직전 확인 요청의 Y/N). 표를 이어서 받은 구간도 함께 남긴다(보지 않은 시간을 그래프에서 비우려고).
 *  - 텔레그램: 알림을 보내고(못 보내면 대시보드에 까닭), 인증번호 답장을 기다려 사이트 탭에 넘긴다. 크롬이 워커를 껐다 켜도 이어서 듣는다.
 *  - 사이트 탭의 부탁을 받아 수강신청 목록 · 서랍 상태를 고친다(store.js).
 *  - 확장 아이콘: 예약 사이트 탭을 열고(없으면 새로) 왼쪽 서랍에 대시보드를 연다.
 * 저장(chrome.storage.local): settings, drawer, applicants, wishes, catalog, progress(사이트 탭이 남기는 진행 글),
 *   status(맡은 탭 · 마지막 확인 · 횟수 · 마지막 오류), latest(모집|상품|강습명마다 마지막 값), lastSeen(마지막으로 기록한 값),
 *   watching(지금 이어지는 감시 구간), stall(감시가 멈춘 까닭), tgError(텔레그램으로 보내거나 듣지 못한 까닭)
 * 저장(chrome.storage.session, 브라우저를 끄면 사라짐): otpWait(기다리는 답장), tgOffset(답장을 어디까지 읽었는가), misses(감시가 돌지 않은 것을 이어서 본 횟수)
 */
importScripts('src/shared/site.js', 'src/shared/store.js', 'src/shared/db.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const local = chrome.storage.local;
const session = chrome.storage.session;

chrome.action.onClicked.addListener(async () => {
  await setDrawer({ open: true });
  const tabs = await chrome.tabs.query({ url: OS.SITE_TABS });
  const { status = {} } = await local.get('status');
  const tab = tabs.find((t) => t.id === status.runnerTab) || tabs[0];
  if (!tab) { await chrome.tabs.create({ url: OS.SITE_URL }); return; }
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
});

const setDrawer = (patch) => OSS.update('drawer', ({ drawer = {} }) => ({ drawer: { ...drawer, ...patch } }));

// ── 러너 탭 ────────────────────────────────────────────────
// 크롬이 메모리 · 전원을 아끼려고 재운 탭(안의 스크립트가 돌지 않음). 재운 뒤에도 discarded 는 false 이고 status 만 unloaded 인 때가 있다
const asleep = (t) => !!(t.discarded || t.frozen || t.status === 'unloaded');

/** 그 탭이 아직 예약 사이트를 열고 깨어 있는가 */
async function tabAlive(id) {
  try { const t = await chrome.tabs.get(id); return (t.url || '').startsWith(OS.SITE_BASE) && !asleep(t); } catch { return false; }
}

/** 사이트 탭에 묻고 답을 받는다. 탭이 없거나 5초 안에 답하지 않으면 null */
async function askTab(tabId, msg) {
  try { return (await Promise.race([chrome.tabs.sendMessage(tabId, msg), sleep(5000)])) || null; } catch { return null; }
}

let keptTab = null;   // 크롬이 메모리를 아끼려고 재우지 않게 해 둔 탭

async function isRunner(tabId) {
  const { status = {} } = await local.get('status');
  if (status.runnerTab !== tabId) {
    if (await tabAlive(status.runnerTab)) return false;
    await patchStatus({ runnerTab: tabId });
  }
  if (keptTab !== tabId) {
    keptTab = tabId;
    chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => {});
  }
  return true;
}

/** status 는 워커만 고친다. 늘 serial 줄 안에서 부른다 */
async function patchStatus(patch) {
  const { status = {} } = await local.get('status');
  await local.set({ status: { ...status, ...patch } });
}

// ── 예약 화면이 없는 탭 ────────────────────────────────────
// 사이트의 오류 화면이거나, 크롬이 재워 빈 화면만 남은 탭. 감시는 이어지지만 신청할 수 없으므로 사이트 탭이 바퀴마다 부탁하고 여기서 새로 연다.
// 탭이 스스로 새로고침하지 않는 까닭: 재웠던 탭은 그러면 화면이 열려도 워커의 말(답장 등)이 닿지 않는다
const LOST_LONG_MS = 5 * 60 * 1000;
let lost = { since: 0, askedAt: 0, at: 0, told: '' };   // 없어진 때 · 마지막 부탁 · 마지막으로 새로 연 때 · 알린 것

/** seat: 자리가 난 줄(없으면 ''). 새로 여는 간격은 1분(5분이 지나면 10분), 자리가 났으면 15초(5분이 지나면 1분) */
async function reopen(tabId, seat) {
  const now = Date.now();
  if (now - lost.askedAt > 2 * 60 * 1000) lost = { since: now, at: 0, told: '' };   // 그 사이에는 열려 있었다
  lost.askedAt = now;
  const long = now - lost.since > LOST_LONG_MS;
  if (seat && lost.at && lost.told !== 'seat') {   // 한 번 새로 열어 봐도 그대로일 때만 알린다
    lost.told = 'seat';
    tgSend(`🟢 자리 발견: ${seat}\n예약 화면이 열리지 않아 아직 신청하지 못했습니다. 계속 새로 열어 보고, 열리면 바로 신청합니다. 급하면 직접 신청해 주세요.`);
  } else if (long && !lost.told) {
    lost.told = 'long';
    tgSend('⚠️ 예약 화면이 5분 넘게 열리지 않습니다.\n감시는 이어지지만 자리가 나도 신청할 수 없습니다. 예약 사이트를 확인해 주세요.');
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

/** 확인 알람은 감시가 켜져 있거나 텔레그램 답장을 기다리는 동안에만 둔다(꺼진 워커를 다시 켜는 일도 한다) */
async function syncWatch() {
  await otpReady;
  const { settings = {}, stall } = await local.get(['settings', 'stall']);
  const alarm = await chrome.alarms.get(WATCH_ALARM);
  if (settings.monitoring || otpWait) {
    if (!alarm) await chrome.alarms.create(WATCH_ALARM, { periodInMinutes: 1 });
  } else if (alarm) await chrome.alarms.clear(WATCH_ALARM);
  if (!settings.monitoring) {
    await session.remove('misses');
    if (stall) await local.set({ stall: null });
  }
}

async function checkWatch() {
  const { settings = {}, status = {}, stall, catalog } = await local.get(['settings', 'status', 'stall', 'catalog']);
  if (!settings.monitoring) return;
  const { misses = 0 } = await session.get('misses');
  const fresh = Date.now() - (status.lastPoll || 0) < gapLimit(settings);
  const tabs = fresh ? [] : await chrome.tabs.query({ url: OS.SITE_TABS });
  const tab = tabs.find((t) => t.id === status.runnerTab) || tabs[0];   // 맡은 탭이 없으면 열려 있는 사이트 탭의 상태를 본다
  const pong = tab && !asleep(tab) ? await askTab(tab.id, { type: 'ping' }) : null;
  if (fresh || (pong && pong.booking)) {
    if (misses) await session.set({ misses: 0 });
    return;
  }
  const broken = !!tab && tab.title === new URL(OS.SITE_URL).host;   // 사이트에 연결하지 못한 크롬의 오류 화면(제목이 주소뿐이고 스크립트가 돌지 않는다)
  // 답장을 기다리며 자리를 붙잡은 탭이 얼기만 했으면 새로 열지 않고 알리기만 한다(누르면 이어진다. 새로 열면 자리를 놓는다)
  await otpReady;
  const held = !!tab && tab.frozen && !tab.discarded && tab.status !== 'unloaded' && !!otpWait && otpWait.tabId === tab.id;
  if (tab && !held && (asleep(tab) || broken)) await chrome.tabs.reload(tab.id).catch(() => {});
  await session.set({ misses: misses + 1 });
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
    || await tgSend(`⏸ 감시가 멈췄습니다.\n${why}\n마지막 확인: ${status.lastPoll ? new Date(status.lastPoll).toLocaleString('ko-KR') : '없음'}`);
  await local.set({ stall: { since: stall ? stall.since : status.lastPoll || Date.now(), why, told } });
}

chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== WATCH_ALARM) return;
  await checkWatch();
  await syncWatch();
});
chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.settings) syncWatch(); });
chrome.runtime.onStartup.addListener(() => {});   // 브라우저를 켜면 워커도 떠서 맨 아래 syncWatch() 가 돌게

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

async function recordSnapshot(snap) {
  const { settings = {}, lastSeen = {}, status = {}, latest, stall, watching = {} } = await local.get(['settings', 'lastSeen', 'status', 'latest', 'stall', 'watching']);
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
  const saved = await saveRecords(changes, closed);
  await local.set({
    ...(saved ? { lastSeen, watching } : {}),
    latest: { t: snap.t, rows: Object.values(merged) },
    ...(poll ? { status: { ...status, lastPoll: snap.t, polls: (status.polls || 0) + 1, lastError: null } } : {}),
    ...(back ? { stall: null } : {}),
  });
  if (back && stall.told) tgSend('▶️ 감시가 다시 돌고 있습니다.');
}

async function saveRecords(changes, spans = []) {
  try {
    if (changes.length) await OSDB.addChanges(changes);
    if (spans.length) await OSDB.addSpans(spans);
    return true;
  } catch (e) {
    console.warn('[오션사이드] 잔여석 기록을 쌓지 못했습니다', e);
    return false;
  }
}

/** 신청 확인(Y/N). 값이 바뀔 때만 한 줄 기록한다 */
async function recordLive(msg) {
  const { lastSeen = {}, latest } = await local.get(['lastSeen', 'latest']);
  const r = msg.row;
  const key = keyOf(r);
  const prev = lastSeen[key] || {};
  const changed = prev.live !== msg.live && await saveRecords([{
    t: msg.t, source: SOURCE.live, group: r.groupName, product: r.product, kind: r.kind, name: r.name,
    capacity: r.capacity, left: r.left, prevLeft: prev.left ?? null, live: msg.live, prevLive: prev.live ?? null,
  }]);
  if (changed) lastSeen[key] = { ...prev, live: msg.live };
  const rows = ((latest && latest.rows) || []).map((x) => (keyOf(x) === key ? { ...x, live: msg.live, liveAt: msg.t } : x));
  await local.set({ ...(changed ? { lastSeen } : {}), latest: { t: (latest && latest.t) || msg.t, rows } });
}

async function clearRecords() {
  await OSDB.clear();
  await local.remove(['lastSeen', 'watching']);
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

/** 알림을 순서대로 보낸다. 잠깐 끊긴 것이면 두 번 더 해 본다. 보냈으면 true */
let sending = Promise.resolve();
const tgSend = (text) => (sending = sending.then(() => sendOne(text)).catch(() => false));
async function sendOne(text) {
  const tg = await telegramConf();
  if (!tg) return false;
  for (let k = 0; ; k++) {
    try {
      await tgCall(tg.token, 'sendMessage', { chat_id: tg.chatId, text });
      await noteTg('보내기', null);
      return true;
    } catch (e) {
      const refused = e.code >= 400 && e.code < 500 && e.code !== 429;   // 토큰 · 대화 ID 가 틀렸거나 봇을 막음: 다시 해도 같다
      if (refused || k === 2) { await noteTg('보내기', e.message); return false; }
      await sleep(e.after ? Math.min(e.after, 20) * 1000 : [2000, 5000][k]);
    }
  }
}

/** 알린 것으로 적어 둔 실패(줄 id, 적은 때 at)를 보내지 못했으면 알리지 않은 것으로 고친다. 같은 까닭이 이어질 때 다시 알리게 */
const untell = ({ id, at }) => OSS.wishes((list) => list.map((w) => (w.id === id && w.fail && w.fail.toldAt === at ? { ...w, fail: { ...w.fail, toldAt: 0 } } : w)));

// 답장 기다리기. 6자리 숫자 → 인증번호(otp), 「다시」 → 인증번호 받기, 「취소」 → 이 신청 그만두기(otpCmd)
const RESEND_RE = /^\s*(다시|재전송|재발송|resend|again)(?![0-9A-Za-z])/i;   // 한글 뒤 \b 는 안 맞으므로 뒤에 영숫자만 없으면 된다
const CANCEL_RE = /^\s*(취소|그만|중지|cancel|stop)(?![0-9A-Za-z])/i;

let otpWait = null;   // 지금 기다리는 물음 { tabId, until, offset }. 새로 묻거나 취소하면 앞의 것은 멈춘다

/** 텔레그램에 묻고 답장을 듣기 시작한다.
 *  text: 물을 글(null 이면 묻지 않고 듣기만), ttl: 기다리는 시간(ms), keep: 앞 물음 뒤에 온 답장부터 듣는다(아니면 지금부터 오는 것만) */
async function askOtp(tabId, { text, ttl, keep }) {
  const tg = await telegramConf();
  if (!tg) return;
  const wait = { tabId, until: Date.now() + ttl, offset: 0 };
  otpWait = wait;
  const { tgOffset = 0 } = await session.get('tgOffset');
  if (keep && tgOffset) wait.offset = tgOffset;
  else {
    try {
      const old = await tgCall(tg.token, 'getUpdates', { offset: -1, timeout: 0 });
      if (old.length) wait.offset = old[old.length - 1].update_id + 1;
    } catch { wait.offset = tgOffset; }   // 텔레그램이 답하지 않으면 지난번에 읽은 곳 다음부터 듣는다(지난 신청의 답장을 다시 읽지 않게)
  }
  if (text) await tgSend(text);
  if (otpWait !== wait) return;   // 묻는 사이에 새로 물었거나 취소됐다
  await session.set({ otpWait: wait, tgOffset: wait.offset });
  syncWatch();
  await listenOtp(wait);
}

async function endOtp() {
  if (otpWait && otpWait.offset) await session.set({ tgOffset: otpWait.offset });
  otpWait = null;
  await session.remove('otpWait');
}

/** 답장이 올 때까지 듣고, 오면 사이트 탭에 넘긴 뒤 어떻게 됐는지 답한다 */
async function listenOtp(wait) {
  while (otpWait === wait && Date.now() < wait.until) {
    // 크롬은 30초 동안 확장 이벤트 · API 호출이 없으면 워커를 끈다(fetch 로 기다리는 것은 치지 않음).
    // 바퀴(최대 20초)마다 저장소를 읽는 이 호출이 워커를 켜 둔다
    const tg = await telegramConf();
    if (!tg) break;
    let updates;
    try {
      const timeout = Math.max(1, Math.min(20, Math.floor((wait.until - Date.now()) / 1000)));
      updates = await tgCall(tg.token, 'getUpdates', { offset: wait.offset, timeout, allowed_updates: ['message'] }, (timeout + 10) * 1000);
      await noteTg('답장 듣기', null);
    } catch (e) {
      if (otpWait !== wait) return;   // 새로 물으면 텔레그램이 앞에 듣던 것을 끊는다(409)
      if (e.code) await noteTg('답장 듣기', e.code === 409 ? '같은 봇을 다른 프로그램이 함께 쓰고 있음(답장을 서로 가져감)' : e.message);
      await sleep(2000);
      continue;
    }
    for (const u of updates) {
      wait.offset = u.update_id + 1;
      const m = u.message;
      if (!m || String(m.chat.id) !== String(tg.chatId)) continue;
      const text = String(m.text || '');
      const cmd = RESEND_RE.test(text) ? 'resend' : CANCEL_RE.test(text) ? 'cancel' : null;
      const code = text.match(/(?<!\d)(\d{6})(?!\d)/);
      if (otpWait !== wait || !(cmd || code)) continue;
      await endOtp();
      if (cmd === 'resend') await tgSend('알겠습니다.');   // 새 번호나 받지 못하는 까닭은 사이트 탭이 이어서 알린다
      const res = await askTab(wait.tabId, cmd ? { type: 'otpCmd', cmd } : { type: 'otp', code: code[1] });
      if (!res) await tgSend('예약 사이트 탭이 응답하지 않습니다. 컴퓨터에서 그 탭을 확인해 주세요.');
      else if (res.state === 'idle') await tgSend('지금은 답장을 기다리는 신청이 없습니다.');
      else if (res.state === 'ok' && !cmd) await tgSend('받았습니다. 입력합니다.');
      return;
    }
  }
  if (otpWait === wait) await endOtp();
}

// 크롬이 워커를 껐다 다시 켰으면 기다리던 답장을 이어서 듣는다(그 사이에 온 답장도 텔레그램에 남아 있다)
const otpReady = session.get('otpWait').then(({ otpWait: saved }) => {
  if (!saved || saved.until < Date.now()) return;
  otpWait = saved;
  listenOtp(saved);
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
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab && sender.tab.id;
  (async () => {
    switch (msg.type) {
      case 'isRunner': return { runner: await serial(() => isRunner(tabId)) };
      case 'reopen': await reopen(tabId, msg.seat); return { ok: true };
      case 'snapshot': await serial(() => recordSnapshot(msg.snap)); return { ok: true };
      case 'live': await serial(() => recordLive(msg)); return { ok: true };
      case 'pollError': await serial(() => patchStatus({ lastError: msg.error, lastErrorAt: Date.now() })); return { ok: true };
      case 'clearRecords': await serial(clearRecords); return { ok: true };
      case 'patchWish': await OSS.patchWish(msg.id, msg.patch, msg.others); return { ok: true };
      case 'drawer': await setDrawer(msg.patch); return { ok: true };
      case 'notify': {
        const ok = await tgSend(msg.text);
        if (!ok && msg.told) await untell(msg.told);
        return { ok };
      }
      case 'waitOtp': await otpReady; askOtp(tabId, msg); return { ok: true, telegram: !!(await telegramConf()) };
      case 'cancelOtp': await otpReady; await endOtp(); return { ok: true };
      case 'tgTest': return { ok: await tgSend('✅ 오션사이드 수강신청 도우미 시험 메시지입니다.') };
      case 'tgFindChat': return { ok: true, chats: await findChats(msg.token) };
      default: return { ok: false, error: '모르는 요청' };
    }
  })().then(sendResponse, (e) => sendResponse({ ok: false, error: String(e.message || e) }));
  return true;
});

OSS.migrate();
syncWatch();   // 워커가 켜질 때마다 확인 알람이 있는지 본다
