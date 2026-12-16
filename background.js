/*
 * 서비스 워커.
 *  - 감시를 맡을 사이트 탭(러너)을 하나만 정한다(탭이 여러 개여도 요청은 한 탭에서만).
 *  - 잔여석을 받아 바뀐 줄만 IndexedDB에 기록한다(엑셀 내보내기용). 출처: 감시(강습 표) · 화면(사이트에서 직접 검색) ·
 *    신청 확인(신청 직전 확인 요청의 Y/N). latest 에는 모집|상품|강습명마다 마지막 값을 모아 둔다.
 *  - 텔레그램: 알림을 보내고, 인증번호 답장을 기다려 사이트 탭에 넘긴다.
 *  - 확장 아이콘: 예약 사이트 탭을 열고(없으면 새로) 왼쪽 서랍에 대시보드를 연다.
 * 저장(chrome.storage.local): settings, applicants, catalog, latest, status, lastSeen, progress
 */
importScripts('src/shared/db.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SITE_URL = 'https://reserv.tfunkorea.co.kr/sale/siteDetail/OCEANSIDE?indivimall=oceanside';

chrome.action.onClicked.addListener(async () => {
  const { settings = {} } = await chrome.storage.local.get('settings');
  await chrome.storage.local.set({ settings: { ...settings, drawerOpen: true } });
  const [tab] = await chrome.tabs.query({ url: 'https://reserv.tfunkorea.co.kr/sale/siteDetail/OCEANSIDE*' });
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  } else {
    await chrome.tabs.create({ url: SITE_URL });
  }
});

// ── 러너 탭 ────────────────────────────────────────────────
async function tabAlive(id) {
  if (!id) return false;
  try { await chrome.tabs.get(id); return true; } catch { return false; }
}

async function isRunner(tabId) {
  const { status = {} } = await chrome.storage.local.get('status');
  if (status.runnerTab === tabId) return true;
  if (await tabAlive(status.runnerTab)) return false;
  await patchStatus({ runnerTab: tabId });
  return true;
}

async function patchStatus(patch) {
  const { status = {} } = await chrome.storage.local.get('status');
  await chrome.storage.local.set({ status: { ...status, ...patch } });
}

// ── 잔여석 기록 ────────────────────────────────────────────
// 기록은 storage 를 읽고 고쳐 쓰므로 한 번에 하나씩(감시와 화면 기록이 겹쳐도 잃지 않게)
let queue = Promise.resolve();
const serial = (fn) => (queue = queue.then(fn, fn));

const SOURCE = { poll: '감시', screen: '화면', live: '신청 확인' };
const keyOf = (r) => `${r.groupCode}|${r.productCode}|${r.name}`;

async function recordSnapshot(snap) {
  const { lastSeen = {}, status = {}, latest } = await chrome.storage.local.get(['lastSeen', 'status', 'latest']);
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
  if (changes.length) await OSDB.addChanges(changes);
  await chrome.storage.local.set({
    lastSeen,
    latest: { t: snap.t, rows: Object.values(merged) },
    status: {
      ...status,
      ...(snap.source === 'poll' ? { lastPoll: snap.t, polls: (status.polls || 0) + 1, lastError: null } : { lastScreen: snap.t }),
      logged: (status.logged || 0) + changes.length,
    },
  });
}

/** 신청 확인(Y/N). 값이 바뀔 때만 한 줄 기록한다 */
async function recordLive(msg) {
  const { lastSeen = {}, status = {}, latest } = await chrome.storage.local.get(['lastSeen', 'status', 'latest']);
  const r = msg.row;
  const key = keyOf(r);
  const prev = lastSeen[key] || {};
  if (prev.live !== msg.live) {
    await OSDB.addChanges([{
      t: msg.t, source: SOURCE.live, group: r.groupName, product: r.product, kind: r.kind, name: r.name,
      capacity: r.capacity, left: r.left, prevLeft: prev.left ?? null, live: msg.live, prevLive: prev.live ?? null,
    }]);
    lastSeen[key] = { ...prev, live: msg.live };
  }
  const rows = ((latest && latest.rows) || []).map((x) => (keyOf(x) === key ? { ...x, live: msg.live, liveAt: msg.t } : x));
  await chrome.storage.local.set({
    lastSeen,
    latest: { t: (latest && latest.t) || msg.t, rows },
    status: { ...status, lastLive: msg.t, lives: (status.lives || 0) + 1, logged: (status.logged || 0) + (prev.live !== msg.live ? 1 : 0) },
  });
}

// ── 텔레그램 ───────────────────────────────────────────────
async function telegramConf() {
  const { settings = {} } = await chrome.storage.local.get('settings');
  const tg = settings.telegram || {};
  return tg.token && tg.chatId ? tg : null;
}

async function tgCall(token, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const json = await res.json().catch(() => ({}));
  if (!json.ok) throw new Error(json.description || `텔레그램 응답 ${res.status}`);
  return json.result;
}

async function tgSend(text) {
  const tg = await telegramConf();
  if (!tg) return false;
  try { await tgCall(tg.token, 'sendMessage', { chat_id: tg.chatId, text }); return true; } catch { return false; }
}

let otpSeq = 0;
let otpWaiting = null;

/** 인증번호 답장을 기다려 탭으로 넘긴다. 3분(사이트 제한)보다 조금 짧게 기다린다. */
async function waitForOtp(tabId, label) {
  const tg = await telegramConf();
  if (!tg) return { ok: false, reason: '텔레그램 설정 없음' };
  const id = ++otpSeq;
  otpWaiting = id;
  let offset = 0;
  try {
    const old = await tgCall(tg.token, 'getUpdates', { offset: -1, timeout: 0 });
    if (old.length) offset = old[old.length - 1].update_id + 1;
  } catch { /* 처음 쓰는 봇이면 비어 있다 */ }

  await tgSend(`🔐 ${label}\n문자로 온 인증번호 6자리를 여기에 답장해 주세요. (약 3분 안)`);
  const deadline = Date.now() + 170000;
  while (otpWaiting === id && Date.now() < deadline) {
    let updates = null;
    try {
      const wait = Math.max(1, Math.min(20, Math.floor((deadline - Date.now()) / 1000)));
      updates = await tgCall(tg.token, 'getUpdates', { offset, timeout: wait, allowed_updates: ['message'] });
    } catch { await sleep(2000); continue; }
    for (const u of updates) {
      offset = u.update_id + 1;
      const m = u.message;
      if (!m || String(m.chat.id) !== String(tg.chatId)) continue;
      const code = String(m.text || '').match(/(?<!\d)(\d{6})(?!\d)/);
      if (code && otpWaiting === id) {
        otpWaiting = null;
        chrome.tabs.sendMessage(tabId, { type: 'otp', code: code[1] }).catch(() => {});
        await tgSend('받았습니다. 입력합니다.');
        return { ok: true };
      }
    }
  }
  if (otpWaiting === id) {
    otpWaiting = null;
    chrome.tabs.sendMessage(tabId, { type: 'otpTimeout' }).catch(() => {});
  }
  return { ok: false, reason: '시간 초과' };
}

// ── 메시지 ─────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab && sender.tab.id;
  (async () => {
    switch (msg.type) {
      case 'isRunner': return { runner: await isRunner(tabId) };
      case 'snapshot': await serial(() => recordSnapshot(msg.snap)); return { ok: true };
      case 'live': await serial(() => recordLive(msg)); return { ok: true };
      case 'pollError': await patchStatus({ lastError: msg.error, lastErrorAt: Date.now() }); return { ok: true };
      case 'notify': return { ok: await tgSend(msg.text) };
      case 'waitOtp': waitForOtp(tabId, msg.label); return { ok: true, telegram: !!(await telegramConf()) };
      case 'cancelOtp': otpWaiting = null; return { ok: true };
      case 'tgTest': {
        const ok = await tgSend('✅ 오션사이드 수강신청 도우미 시험 메시지입니다.');
        return { ok };
      }
      case 'tgFindChat': {
        const updates = await tgCall(msg.token, 'getUpdates', { timeout: 0 });
        const chats = updates.map((u) => u.message && u.message.chat).filter(Boolean);
        const last = chats[chats.length - 1];
        return last ? { ok: true, chatId: last.id, name: last.first_name || last.title || '' } : { ok: false };
      }
      default: return { ok: false, error: '모르는 요청' };
    }
  })().then(sendResponse, (e) => sendResponse({ ok: false, error: String(e.message || e) }));
  return true;
});
