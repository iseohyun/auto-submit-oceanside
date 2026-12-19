/*
 * 서비스 워커 · 잔여석 기록: 사이트 탭이 받아 온 잔여석에서 바뀐 줄만 IndexedDB(db.js)에 쌓고, 감시 상태(status)를 적는다. background.js 가 읽는다(importScripts).
 *  - 출처: 감시(강습 표) · 화면(사이트에서 직접 검색) · 신청 확인(신청 직전 확인 요청의 Y/N). 그래프 · 엑셀 내보내기에 쓴다.
 *  - 표를 이어서 받은 구간도 함께 남긴다(보지 않은 시간을 그래프에서 비우려고).
 *  - 저장을 읽고 고쳐 쓰는 일은 한 번에 하나씩 한다(serial). 러너 정하기 · 기록 지우기도 같은 줄에 세운다.
 */
// ── 잔여석 기록 ────────────────────────────────────────────
// 기록은 storage 를 읽고 고쳐 쓰므로 한 번에 하나씩(감시와 화면 기록이 겹쳐도 잃지 않게). 러너 정하기 · 기록 지우기도 같은 줄에 세운다
let queue = Promise.resolve();
const serial = (fn) => (queue = queue.then(fn, fn));

const SOURCE = { poll: '감시', screen: '화면', live: '신청 확인' };
const keyOf = OS.keyOfRow;
const KEEP_ROWS_MS = 30 * 24 * 60 * 60 * 1000;   // 이만큼 다시 보지 못한 줄(지난 모집의 강습)은 「마지막으로 본 값」에서 지운다

/** 받은 표의 상품분류마다 감시 구간을 늘린다. 오래 비었으면 앞 구간을 넘기고(돌려준다) 새로 시작한다. 이름은 기록과 같은 「모집|상품분류」.
 *  snap.also: 이번에 받지는 않았지만 돌아가며 보는 중인 표(체크만 한 표는 조회를 1초씩 띄우느라 여러 바퀴에 한 번 본다 — watch.js).
 *  그 표의 구간이 아직 이어져 있으면 늘리기만 한다(새로 시작하거나 끝내는 것은 그 표를 실제로 받았을 때) */
function extendSpans(watching, snap, gap) {
  const closed = [];
  const got = new Set(snap.rows.map((r) => `${r.groupName}|${r.product}`));
  got.forEach((key) => {
    const s = watching[key];
    if (s && snap.t - s[1] <= gap) { s[1] = snap.t; return; }
    if (s) closed.push({ key, from: s[0], to: s[1] });
    watching[key] = [snap.t, snap.t];
  });
  (Array.isArray(snap.also) ? snap.also : []).forEach((key) => {
    const s = watching[key];
    if (s && !got.has(key) && snap.t - s[1] <= gap) s[1] = snap.t;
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
  const old = (latest && latest.rows) || [];
  old.forEach((r) => { if (r.groupCode && snap.t - (r.t || 0) < KEEP_ROWS_MS) merged[keyOf(r)] = r; });
  const dropped = old.length - Object.keys(merged).length;   // 오래되어 지우는 줄 수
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
  // 기록을 쌓지 못해도(디스크 부족 등) 감시 상태는 남긴다. 바뀐 줄과 감시 구간은 따로 쌓고 따로 적는다 — 한쪽만 실패했을 때 이미 쌓인 쪽을 또 쌓지 않게.
  // 쌓지 못한 줄은 lastSeen 을, 쌓지 못한 구간은 watching 을 그대로 두어 다음에 다시 쌓는다
  const savedChanges = !changes.length || await stored(site, '바뀐 줄', () => OSDB.addChanges(site, changes));
  const savedSpans = !closed.length || await stored(site, '감시 구간', () => OSDB.addSpans(site, closed));
  // lastSeen 은 바뀐 줄을 쌓았거나 지울 줄이 있을 때만 다시 쓴다(바뀐 것이 없는 바퀴가 대부분이다). 그때 더는 보지 않는 줄도 함께 지운다
  const writeSeen = savedChanges && !!(changes.length || dropped);
  if (writeSeen) Object.keys(lastSeen).forEach((key) => { if (!(key in merged)) delete lastSeen[key]; });
  await local.set({
    ...(writeSeen ? { [n('lastSeen')]: lastSeen } : {}),
    ...(savedSpans ? { [n('watching')]: watching } : {}),
    [n('latest')]: { t: snap.t, rows: Object.values(merged) },
    ...(poll ? { [n('status')]: { ...status, lastPoll: snap.t, polls: (status.polls || 0) + 1, lastError: null } } : {}),
    ...(back ? { [n('stall')]: null } : {}),
  });
  if (back && stall.told) tgSend(`${OS.tagOf(site)}▶️ 감시가 다시 돌고 있습니다.`);
}

/** 기록 쌓기(work)를 하고 됐는지 돌려준다. 쌓지 못하면(디스크 부족 등) 적어 두고 false */
async function stored(site, what, work) {
  try {
    await work();
    return true;
  } catch (e) {
    console.warn(`[수강신청 도우미] ${site} 잔여석 기록(${what})을 쌓지 못했습니다`, e);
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
  const changed = prev.live !== msg.live && await stored(site, '신청 확인', () => OSDB.addChanges(site, [{
    t: msg.t, source: SOURCE.live, group: r.groupName, product: r.product, kind: r.kind, name: r.name,
    capacity: r.capacity, left: r.left, prevLeft: prev.left ?? null, live: msg.live, prevLive: prev.live ?? null,
  }]));
  if (changed) lastSeen[key] = { ...prev, live: msg.live };
  const rows = ((latest && latest.rows) || []).map((x) => (keyOf(x) === key ? { ...x, live: msg.live, liveAt: msg.t } : x));
  await local.set({ ...(changed ? { [n('lastSeen')]: lastSeen } : {}), [n('latest')]: { t: (latest && latest.t) || msg.t, rows } });
}

async function clearRecords(site) {
  await OSDB.clear(site);
  await local.remove([K(site, 'lastSeen'), K(site, 'watching')]);
}
