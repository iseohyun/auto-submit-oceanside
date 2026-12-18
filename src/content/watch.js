/*
 * 감시: 강습 표 · 신청 확인을 받아 잔여석을 모으고(기록은 서비스 워커가), 지금 신청할 줄을 고른다. 화면은 누르지 않고 요청만 보낸다.
 * 두 과정을 번갈아 한다 — ① 강습 표(희망 강습의 상품분류 먼저, 이어서 강습 목록에서 체크한 것. 모집 분류가 여럿이면 모두)
 * ② 신청 확인(희망 강습 중 자리가 있는 줄을, 사이트가 신청 직전에 묻는 요청으로 다시 확인 — 신청 중인 사람까지 셈한 값).
 * 물어볼 줄이 없으면 ①만 한다. 사이트 화면에서 직접 검색해 나온 표 · 신청 확인 응답도 함께 모은다(page-bridge.js).
 * 같은 사이트의 다른 탭에서 자리를 잡고 답장을 기다리는 신청이 있으면 그 신청인 · 강습은 고르지 않는다(한 사람은 하나씩, 한 강습도 하나씩).
 */
(function (OSC) {
  const LIVE_FRESH_MS = 30 * 1000;      // 신청 확인 N(신청 중인 사람으로 꽉 참)을 믿는 시간 — 그동안은 신청을 시작하지 않는다
  const CONTEST_MS = 15 * 60 * 1000;    // 「정원 초과」로 막힌 강습은 이 동안 쉬지 않고 매 바퀴 신청 확인을 물어, Y가 나오면 바로 다시 들어간다
  const EXTRA_WAIT_MS = 3000;           // 강습 표 차례에 덧붙여 묻는 신청 확인은 이만큼만 기다린다

  // ── 마지막으로 본 줄들(모집|상품분류|강습명 → 줄) ──────────────
  const seen = new Map();
  const keyOf = (r) => OS.rowKey(r.groupCode, r.productCode, r.name);
  const remember = (rows) => rows.forEach((r) => seen.set(keyOf(r), { ...seen.get(keyOf(r)), ...r }));
  /** 표를 받지 못한 상품분류는 지금 자리를 모르는 것이다. 옛 표의 자리로 신청을 시작하지 않게 지운다 */
  function forget(groupCode, productCode) {
    const head = OS.rowKey(groupCode, productCode, '');
    [...seen.keys()].filter((k) => k.startsWith(head)).forEach((k) => seen.delete(k));
  }
  const strip = ({ groupCode, groupName, productCode, product, kind, name, time, level, capacity, left, open, sub }) =>
    ({ groupCode, groupName, productCode, product, kind, name, time, level, capacity, left, open, sub });
  // 기록은 서비스 워커에 맡기고 기다리지 않는다(신청이 늦어지지 않게. 워커는 받은 차례대로 쌓는다)
  const snapshot = (source, rows) => { OSC.send({ type: 'snapshot', snap: { t: Date.now(), source, rows: rows.map(strip) } }); };
  function gotLive(row, yn) {
    Object.assign(row, { live: yn, liveAt: Date.now() });
    OSC.send({ type: 'live', t: Date.now(), row: strip(row), live: yn });
  }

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
      snapshot('screen', rows);
    } else {
      const yn = OS.readYN(d.text);
      const row = [...seen.values()].find((r) => r.groupCode === groupCode && r.productCode === productCode && r.sub === q.get('subProductCode'));
      if (row && yn) gotLive(row, yn);
    }
  });

  // ── 희망 강습 중 지금 볼 것 ────────────────────────────────
  /** 신청을 기다리는 줄(목록 순서 = 우선순위): 체크되어 있고, 신청인의 이름 · 연락처가 있고, 모집이 사이트에 있는 것. [{ w, app, group }] */
  function ready(st) {
    const apps = new Map(st.applicants.map((a) => [a.id, a]));
    return st.wishes.filter(OS.isWaiting)
      .map((w) => ({ w, app: apps.get(w.applicantId), group: OS.groupOf(st.catalog, w.groupCode) }))
      .filter(({ app, group }) => group && app && app.name && app.phone);
  }
  const labelOf = ({ w, app }) => `${app.name} · ${w.productName} ${w.className}`;

  // 같은 사이트의 다른 탭(신청 탭)에서 진행 중인 신청 [{ wishId, who: 신청인, place: 모집|상품분류|강습명 }]. 서비스 워커가 바퀴마다 알려 준다
  let others = [];
  const full = () => others.length >= OS.BOOK_MAX;
  /** 다른 탭이 신청 중인 신청인이나 강습인가. 같은 신청인의 줄은 순위가 있는 대안이고, 같은 강습은 남은 자리를 다투게 된다 */
  const taken = (w) => others.some((b) => b.who === w.applicantId || b.place === OS.rowKey(w.groupCode, w.productCode, w.className));
  OSC.setOthers = (list) => { others = Array.isArray(list) ? list : []; };
  OSC.othersNote = () => (others.length ? ` · 다른 탭에서 신청 중 ${others.length}개${full() ? '(최대라 새 신청은 기다림)' : ''}` : '');

  /** 그중 지금 고를 수 있는 줄: 실패해서 잠깐 쉬는 줄과 다른 탭이 신청 중인 신청인 · 강습을 뺀다. 함께 진행하는 신청이 최대면 없음 */
  const active = (st) => (full() ? [] : ready(st).filter(({ w }) => !(w.pausedUntil > Date.now()) && !taken(w)));
  const rowOf = (w) => seen.get(OS.rowKey(w.groupCode, w.productCode, w.className));
  const placeOf = (groupCode, productCode) => `${groupCode}|${productCode}`;

  const contested = (w) => w.contestedAt && Date.now() - w.contestedAt < CONTEST_MS;
  /** 지금 신청을 시작해도 되는 자리인가: 표에 자리가 있고, 최근 신청 확인이 N이 아닐 것.
   *  「정원 초과」로 막혔던 줄은 그 뒤에 받은 신청 확인이 Y일 때만(헛걸음으로 새로고침을 되풀이하지 않게) */
  function bookable({ w }) {
    const row = rowOf(w);
    if (!OS.hasSeat(row)) return false;
    const fresh = Date.now() - (row.liveAt || 0) < LIVE_FRESH_MS;
    if (contested(w)) return fresh && row.live === 'Y' && row.liveAt > w.contestedAt;
    return !(fresh && row.live === 'N');
  }
  /** 지금 신청할 줄: 목록 위에서부터 자리가 난 첫 줄. 없으면 undefined */
  const nextWish = (st) => active(st).find(bookable);

  // ── ① 강습 표 ─────────────────────────────────────────────
  /** 볼 곳: 희망 강습의 상품분류를 순위대로 먼저, 이어서 강습 목록에서 체크한 상품분류 */
  function targets(st) {
    const out = new Map();
    const add = (group, code, name) => { const key = placeOf(group.code, code); if (!out.has(key)) out.set(key, { key, group, code, name }); };
    ready(st).forEach(({ w, group }) => add(group, w.productCode, w.productName));
    OS.watchedPlaces(st.catalog, st.settings).forEach(({ group, product }) => add(group, product.code, product.name));
    return [...out.values()];
  }

  // 오류가 난 표만 잠깐 쉰다(10초 · 20초 · 40초 · 최대 60초). 나머지 표는 평소 간격대로 받는다
  const rests = new Map();   // 모집|상품분류 → { n: 이어진 오류 수, until, why }
  const resting = (key) => { const r = rests.get(key); return !!r && r.until > Date.now(); };

  /** 강습 표를 차례로 받는다. 희망 강습에 자리가 보이면 나머지 표는 다음 바퀴로 미루고 바로 돌아간다(신청이 늦지 않게) */
  async function pollTables(st) {
    const all = targets(st);
    const due = all.filter((t) => !resting(t.key));
    const bad = all.filter((t) => resting(t.key)).map((t) => ({ name: t.name, why: rests.get(t.key).why }));   // 받지 못한 표
    const rows = [];
    let ok = 0;
    let silent = 0;   // 이어서 답이 없던 표 수
    for (const [i, t] of due.entries()) {
      OSC.routine(`강습 표 확인 ${i + 1}/${due.length} · ${OS.shortGroup(t.group.name)} · ${t.name}`);
      let html;
      try {
        html = await OS.classesHtml(t.group, t.code);
      } catch (e) {
        const n = (rests.get(t.key) || { n: 0 }).n + 1;
        rests.set(t.key, { n, until: Date.now() + Math.min(60, 5 * 2 ** n) * 1000, why: e.message });
        bad.push({ name: t.name, why: e.message });
        forget(t.group.code, t.code);
        silent = e.timeout ? silent + 1 : 0;
        if (silent === 2) break;   // 사이트가 답하지 않는다. 하나씩 시간이 다 되도록 기다리지 않고 나머지는 다음 바퀴에 본다
        continue;
      }
      ok++;
      silent = 0;
      rests.delete(t.key);
      OSC.refresh(t.group, t.code, html);   // 미리 열어 둔 표도 같은 응답으로 최신으로
      const list = OS.parseClasses(html).map((r) => ({ ...r, groupCode: t.group.code, groupName: r.groupName || t.group.name, productCode: t.code }));
      rows.push(...list);
      remember(list);
      // 순위 유지: 이번 바퀴에 표를 받을 차례가 아직 남은 더 높은 순위의 줄이 있으면, 그 앞까지만 보고 정한다
      const later = new Set(due.slice(i + 1).map((x) => x.key));
      const line = active(st);
      const cut = line.findIndex(({ w }) => later.has(placeOf(w.groupCode, w.productCode)));
      if ((cut < 0 ? line : line.slice(0, cut)).some(bookable)) break;
    }
    if (all.length && !ok) {   // 하나도 받지 못했으면 전체 간격을 늘린다(content.js 의 backoff)
      rests.clear();
      throw new Error(`강습 표를 하나도 받지 못했습니다: ${[...new Set(bad.map((b) => b.why))].join(' · ')}`);
    }
    snapshot('poll', rows);
    if (bad.length) OSC.send({ type: 'pollError', error: `강습 표 ${bad.length}개를 받지 못해 나머지만 감시합니다: ${bad.map((b) => `${b.name}(${b.why})`).join(' · ')}` });
    return `강습 표 ${rows.length}줄`;
  }

  // ── ② 신청 확인 ───────────────────────────────────────────
  /** 물어볼 줄: 희망 강습(line) 중 표에 자리가 있고 권종코드가 있는 것 */
  const liveRows = (line) => [...new Set(line.map(({ w }) => rowOf(w)))].filter((r) => r && r.sub && OS.hasSeat(r));

  async function pollLive(st, rows, wait) {
    let ok = 0;
    let err = null;
    for (const [i, row] of rows.entries()) {
      OSC.routine(`신청 확인 ${i + 1}/${rows.length} · ${row.product} ${row.name}`);
      try {
        const yn = await OS.liveAvailable(OS.groupOf(st.catalog, row.groupCode), row.productCode, row.sub, wait);
        ok++;
        if (yn) gotLive(row, yn);
      } catch (e) { err = e; }
    }
    if (err && !ok) throw new Error(`신청 확인을 받지 못했습니다: ${err.message}`);
    return `신청 확인 ${rows.length}줄`;
  }

  // ── 한 바퀴 ───────────────────────────────────────────────
  let turn = 0;
  /** 이번 차례의 과정 하나를 하고, 무엇을 봤는지 글로 돌려준다. 짝수 차례는 강습 표, 홀수 차례는 신청 확인(물어볼 줄이 없으면 강습 표) */
  OSC.poll = async function (st) {
    const live = turn++ % 2 === 1 ? liveRows(active(st)) : [];
    if (live.length) return pollLive(st, live);
    const did = await pollTables(st);
    // 「정원 초과」로 막혔던 줄은 강습 표 차례에도 신청 확인을 물어 매 바퀴(5초) 본다. 지금 신청할 줄이 있으면 그보다 위의 줄만 묻는다.
    // 덧붙여 묻는 것이라, 답을 받지 못해도 표에서 찾은 자리를 버리지 않는다
    const line = active(st);
    const hit = line.findIndex(bookable);
    const hot = liveRows((hit < 0 ? line : line.slice(0, hit)).filter(({ w }) => contested(w)));
    return hot.length ? `${did} · ${await pollLive(st, hot, EXTRA_WAIT_MS).catch((e) => e.message)}(정원 초과 다시 노림)` : did;
  };

  Object.assign(OSC, { ready, active, nextWish, labelOf, resting: (group, productCode) => resting(placeOf(group.code, productCode)) });
})(OSC);
