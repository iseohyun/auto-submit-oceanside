/*
 * 감시: 강습 표 · 신청 확인을 받아 잔여석을 모으고(기록은 서비스 워커가), 지금 신청할 줄을 고른다. 화면은 누르지 않고 요청만 보낸다.
 * 두 과정을 번갈아 한다 — ① 강습 표(희망 강습의 상품분류 먼저, 이어서 강습 목록에서 체크한 것. 모집 분류가 여럿이면 모두)
 * ② 신청 확인(희망 강습 중 자리가 있는 줄을, 사이트가 신청 직전에 묻는 요청으로 다시 확인 — 신청 중인 사람까지 셈한 값).
 * 물어볼 줄이 없으면 ①만 한다. 사이트 화면에서 직접 검색해 나온 표 · 신청 확인 응답도 함께 모은다(page-bridge.js).
 * 조회(이 두 요청)는 하나씩, 앞 조회와 1초 이상 띄워 보낸다(OS.ASK_GAP_MS — 차례는 서비스 워커가 탭 · 사이트를 통틀어 준다. 1분 60회 이하).
 * 그래서 한 바퀴에 희망 강습의 표는 모두 보고, 체크만 한 표는 간격 안에 차례가 오는 만큼만 오래 못 본 것부터 본다(나머지는 다음 바퀴).
 * 순위 유지: 자리가 새로 보이면, 그보다 순위가 높은 줄(본 지 1초가 넘었다)을 차례를 기다리지 않고 다시 본 뒤에 신청할 줄을 정한다.
 * 「자리가 새로 보였다」는 이번 바퀴의 조회가 알려 준 것만 가리킨다. 기억해 둔 자리로 다시 고를 수 있게 된 줄(쉬는 시간이 끝남 · 다른 탭의 신청이 끝남 · 줄을 켬)은
 * 서두르지 않고, 차례대로 그 줄의 표를 다시 본 뒤에 신청한다.
 * 「정원 초과」로 막혔던 줄은 강습 표 차례에도 신청 확인을 묻는다(표보다 먼저) — 바퀴마다 물어, 풀리면 바로 다시 들어가려고.
 * 같은 사이트의 다른 탭에서 자리를 잡고 답장을 기다리는 신청이 있으면 그 신청인 · 강습은 고르지 않는다(한 사람은 하나씩, 한 강습도 하나씩).
 */
(function (OSC) {
  const LIVE_FRESH_MS = 30 * 1000;      // 신청 확인 N(신청 중인 사람으로 꽉 참)을 믿는 시간 — 그동안은 신청을 시작하지 않는다
  const CONTEST_MS = 15 * 60 * 1000;    // 「정원 초과」로 막힌 강습은 이 동안 쉬지 않고 매 바퀴 신청 확인을 물어, Y가 나오면 바로 다시 들어간다
  const EXTRA_WAIT_MS = 3000;           // 강습 표 차례에 덧붙여 묻는 신청 확인은 이만큼만 기다린다
  // 미뤄도 되는 조회(체크만 한 표의 둘째부터)는 다음 바퀴를 시작할 때보다 이만큼 앞서 차례가 올 때만 이번 바퀴에 보낸다 — 바퀴가 밀려
  // 희망 강습의 표를 보는 간격이 늘지 않게. 바퀴 끝에 쉬는 1초(content.js 의 REST_MS)보다 0.25초 짧게 둔 것은, 처음 설정(표 4개)에서
  // 간격이 4초로 잡힌 바퀴의 넷째 표가 수십 ms 차이로 밀리지 않게 하려는 여유다
  const LAST_ASK_MS = 750;

  // ── 조회 차례 ─────────────────────────────────────────────
  // 조회(강습 표 · 신청 확인)는 보내기 전에 서비스 워커에서 차례를 받는다(tabs.js 의 turnToAsk). 워커가 탭 · 사이트를 통틀어 한 줄로 세워
  // 앞 조회와 OS.ASK_GAP_MS(1초) 이상 띄운다. 신청 과정의 요청(booking.js · screen.js)은 차례를 받지 않는다(자리가 나면 바로 누른다)
  let lastAsk = 0;   // 이 탭이 마지막으로 조회를 보낸 때(워커가 답하지 않을 때 이 탭에서라도 띄우려고)
  /** 조회를 지금 보낸다고 적고 워커에 알린다. 워커는 다음 차례를 이때부터 센다 — 차례가 이 탭에 늦게 닿아도 조회 사이가 좁아지지 않게 */
  function asking() {
    lastAsk = Date.now();
    OSC.send({ type: 'asked' });
  }
  /** 조회 차례를 기다린다. within(ms)을 주면 그 안에 차례가 오지 않을 때 기다리지 않고 false(다음 바퀴로 미뤄도 되는 조회) */
  async function myTurn(within) {
    if (within < 0) return false;
    const r = await OSC.send({ type: 'turn', within });
    if (r && r.turn === false) return false;
    if (!(r && r.turn)) {   // 워커가 답하지 않았다
      const wait = lastAsk + OS.ASK_GAP_MS - Date.now();
      if (wait > within) return false;
      if (wait > 0) await OSC.sleep(wait);
    }
    asking();
    return true;
  }

  // ── 마지막으로 본 줄들(모집|상품분류|강습명 → 줄) ──────────────
  const seen = new Map();
  const keyOf = OS.keyOfRow;
  const remember = (rows) => rows.forEach((r) => seen.set(keyOf(r), { ...seen.get(keyOf(r)), ...r }));
  /** 표를 받지 못한 상품분류는 지금 자리를 모르는 것이다. 옛 표의 자리로 신청을 시작하지 않게 지운다 */
  function forget(groupCode, productCode) {
    const head = OS.rowKey(groupCode, productCode, '');
    [...seen.keys()].filter((k) => k.startsWith(head)).forEach((k) => seen.delete(k));
  }
  const strip = ({ groupCode, groupName, productCode, product, kind, name, time, level, capacity, left, open, sub }) =>
    ({ groupCode, groupName, productCode, product, kind, name, time, level, capacity, left, open, sub });
  // 기록은 서비스 워커에 맡기고 기다리지 않는다(신청이 늦어지지 않게. 워커는 받은 차례대로 쌓는다)
  const snapshot = (source, rows, more) => { OSC.send({ type: 'snapshot', snap: { t: Date.now(), source, rows: rows.map(strip), ...more } }); };
  /** 신청 확인의 답을 그 줄에 적는다. 줄은 표를 받을 때마다 새로 만들어지므로(remember), 묻는 사이에 표가 새로 왔어도 지금 기억하는 줄에 적는다 */
  function gotLive(row, yn) {
    const now = seen.get(keyOf(row)) || row;
    Object.assign(now, { live: yn, liveAt: Date.now() });
    OSC.send({ type: 'live', t: Date.now(), row: strip(now), live: yn });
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

  // ── 자리가 새로 보였는가 ──────────────────────────────────
  /** 한 바퀴 동안 쓰는 것. news: 이번 바퀴의 조회로 새로 신청할 수 있게 된 줄, got: 표 → 이번 바퀴에 받은 줄들(다시 본 표는 나중 것만 남는다),
   *  just: 방금 본 표(자리가 새로 보인 표 · 순위 확인으로 다시 본 표), asked: 이번 바퀴에 신청 확인을 물은 줄,
   *  spent: 그중 차례를 기다리지 않고 다시 묻지 않을 줄 — 이미 그렇게 물었거나(순위 유지는 한 바퀴에 한 번씩), 물었는데 답을 받지 못한 줄(또 물어도 기다리기만 한다),
   *  notes: 덧붙여 물은 신청 확인의 결과 글 */
  const newRound = () => ({ news: new Set(), got: new Map(), just: new Set(), asked: new Set(), spent: new Set(), notes: [] });
  /** 조회 하나의 답을 적고(put), 그 답으로 새로 신청할 수 있게 된 줄을 rd.news 에 더한다. 「자리가 새로 보였다」는 이번 바퀴의 조회가 알려 준 것만 가리킨다 —
   *  쉬는 시간이 끝났거나, 다른 탭의 신청이 끝났거나, 줄을 켜서 다시 고를 수 있게 된 줄은 기억해 둔 자리라 서두르지 않고 차례대로 그 표를 다시 본다 */
  function learn(st, rd, put) {
    const line = active(st);
    const had = new Set(line.filter(bookable).map(({ w }) => w.id));
    put();
    line.filter(bookable).forEach(({ w }) => { if (!had.has(w.id)) rd.news.add(w.id); });
  }
  /** 지금 신청할 줄(line 의 hit 번째)이 이번 바퀴의 조회로 새로 보인 것인가 */
  const isNew = (line, hit, rd) => hit >= 0 && rd.news.has(line[hit].w.id);
  /** 지금 신청할 줄이 있고, 그것이 이번 바퀴의 조회로 새로 보인 것인가 */
  function found(st, rd) {
    const line = active(st);
    return isNew(line, line.findIndex(bookable), rd);
  }

  // ── ① 강습 표 ─────────────────────────────────────────────
  /** 볼 곳: 희망 강습의 상품분류를 순위대로 먼저(wish), 이어서 강습 목록에서 체크만 한 상품분류 */
  function targets(st) {
    const out = new Map();
    const add = (group, code, name, wish) => { const key = placeOf(group.code, code); if (!out.has(key)) out.set(key, { key, group, code, name, wish }); };
    ready(st).forEach(({ w, group }) => add(group, w.productCode, w.productName, true));
    OS.watchedPlaces(st.catalog, st.settings).forEach(({ group, product }) => add(group, product.code, product.name, false));
    return [...out.values()];
  }

  // 오류가 난 표만 잠깐 쉰다(10초 · 20초 · 40초 · 최대 60초). 나머지 표는 평소 간격대로 받는다
  const rests = new Map();   // 모집|상품분류 → { n: 이어진 오류 수, until, why }
  const resting = (key) => { const r = rests.get(key); return !!r && r.until > Date.now(); };
  const askedAt = new Map();   // 모집|상품분류 → 그 표를 마지막으로 물은 때(체크만 한 표를 오래 못 본 것부터 보려고)
  const spanOf = new Map();    // 모집|상품분류 → 기록이 그 표를 부르는 이름들(「모집 이름|상품분류 이름」. 받지 못한 바퀴에 감시 구간을 이을 때 쓴다)
  /** 강습 표의 응답 → 줄들(모집 · 상품분류를 붙여서) */
  const rowsIn = (t, html) => OS.parseClasses(html).map((r) => ({ ...r, groupCode: t.group.code, groupName: r.groupName || t.group.name, productCode: t.code }));

  /** 받은 표 하나를 적는다: 미리 열어 둔 화면의 표도 같은 응답으로 최신으로, 줄들을 기억하고, 이번 바퀴에 받은 것(rd.got)에 넣는다 */
  function keep(st, rd, t, html) {
    OSC.refresh(t.group, t.code, html);
    const list = rowsIn(t, html);
    if (list.length) spanOf.set(t.key, [...new Set(list.map((r) => `${r.groupName}|${r.product}`))]);
    rd.got.set(t.key, list);
    learn(st, rd, () => remember(list));
  }

  /** 강습 표를 차례로 받아 rd.got 에 넣고, 받지 못한 표들을 돌려준다(until: 다음 바퀴를 시작할 때). 희망 강습의 표는 순위대로 모두 보고,
   *  체크만 한 표는 오래 못 본 것부터 하나는 꼭, 그다음부터는 다음 바퀴가 늦어지지 않는 데까지만 본다 — 조회를 1초씩 띄워도 희망 강습의 표를 보는 간격이 늘지 않게.
   *  희망 강습에 자리가 새로 보이면 나머지 표는 다음 바퀴로 미루고 돌아간다(신청이 늦지 않게. 그보다 순위가 높은 줄은 relook 이 다시 본다).
   *  희망 강습의 표는 지금 고를 수 있는 줄의 것을 먼저 본다(다른 탭이 신청 중이거나 쉬는 줄의 표는 그 뒤) */
  async function pollTables(st, until, rd) {
    const all = targets(st);
    const due = all.filter((t) => !resting(t.key));
    const bad = all.filter((t) => resting(t.key)).map((t) => ({ name: t.name, why: rests.get(t.key).why }));   // 받지 못한 표
    // 희망 강습의 표 중에서도 지금 고를 수 있는 줄이 걸린 표를 그 순위대로 먼저 본다. 다른 탭이 신청 중인 신청인 · 강습의 표와 실패해 쉬는 줄의 표는 그 뒤다 —
    // 여러 신청인의 자리가 함께 났을 때, 감시를 넘겨받은 새 탭이 이미 신청 중인 줄의 표부터 1초씩 띄워 보느라 다음 신청이 늦어지지 않게(보는 표의 수는 같다)
    const rank = new Map();   // 표 → 그 표에 걸린, 지금 고를 수 있는 줄 중 가장 높은 순위
    active(st).forEach(({ w }, i) => { const key = placeOf(w.groupCode, w.productCode); if (!rank.has(key)) rank.set(key, i); });
    const rankOf = (t) => (rank.has(t.key) ? rank.get(t.key) : Infinity);
    const wished = due.filter((t) => t.wish).sort((a, b) => (rankOf(a) === rankOf(b) ? 0 : rankOf(a) - rankOf(b)));
    const plan = [...wished, ...due.filter((t) => !t.wish).sort((a, b) => (askedAt.get(a.key) || 0) - (askedAt.get(b.key) || 0))];
    let silent = 0;   // 이어서 답이 없던 표 수
    for (const [i, t] of plan.entries()) {
      // 꼭 보는 표: 희망 강습의 표 전부 + 체크만 한 표 하나. 거기까지 하나도 받지 못했으면 한 표를 더 본다 — 희망 강습 없이 체크만 한 표뿐일 때,
      // 첫 표가 답하지 않는다고 나머지를 미루면 한 바퀴를 통째로 받지 못한 것이 된다. 그 밖의 표는 이번 바퀴 안에 차례가 올 때만 본다(못 본 표는 다음 바퀴에 먼저 본다)
      const must = i <= wished.length || (i === wished.length + 1 && !rd.got.size);
      if (!(await myTurn(must ? undefined : until - LAST_ASK_MS - Date.now()))) break;
      askedAt.set(t.key, Date.now());
      OSC.routine(`강습 표 확인 ${i + 1}/${plan.length} · ${OS.shortGroup(t.group.name)} · ${t.name}`);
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
      silent = 0;
      rests.delete(t.key);
      keep(st, rd, t, html);
      // 자리가 새로 보였다: 남은 표는 다음 바퀴로 미룬다(이 표는 방금 본 것이라 순위 확인에서 또 보지 않는다)
      if (found(st, rd)) { rd.just.add(t.key); break; }
      // 「정원 초과」로 막혔던 줄의 표에 자리가 보이는데 이번 바퀴에 아직 신청 확인을 묻지 않았다(표에서 없어졌던 자리가 다시 났거나, 화면이 새로 열린 뒤 처음 본 표):
      // 신청 확인이 Y여야 신청할 수 있으니, 남은 표를 다 볼 때까지 미루지 않고 곧바로(차례는 지켜서) 묻는다. 풀려 있으면 남은 표는 다음 바퀴로 미룬다
      const hot = hotRows(st).filter((r) => !rd.asked.has(keyOf(r)));
      if (hot.length) {
        rd.notes.push(await pollLive(st, hot, EXTRA_WAIT_MS, false, rd).catch((e) => e.message));
        if (found(st, rd)) break;   // 이 표는 차례를 한 번 기다린 뒤라(본 지 1초가 넘었다) 순위 확인에서 다시 볼 수 있게 둔다
      }
      // 전부터 신청할 수 있던 줄뿐이다(사람이 화면을 쓰는 중이라 미뤄 둔 것, 쉬는 시간이 끝나거나 줄을 켜서 다시 고를 수 있게 된 것): 서두르지 않는다.
      // 이번 바퀴에 표를 받을 차례가 아직 남은 그 줄이나 더 높은 순위의 줄이 있으면 거기까지는 차례대로 보고 정한다 — 기억해 둔 자리만으로는 신청을 시작하지 않는다
      const line = active(st);
      const later = new Set(plan.slice(i + 1).map((x) => x.key));
      const cut = line.findIndex(({ w }) => later.has(placeOf(w.groupCode, w.productCode)));
      if ((cut < 0 ? line : line.slice(0, cut)).some(bookable)) break;
    }
    if (all.length && !rd.got.size) {   // 하나도 받지 못했으면 전체 간격을 늘린다(content.js 의 backoff)
      rests.clear();
      throw new Error(`강습 표를 하나도 받지 못했습니다: ${[...new Set(bad.map((b) => b.why))].join(' · ')}`);
    }
    return bad;
  }

  /** 순위 유지: 조회를 1초씩 띄우므로, 자리가 새로 보인 때에는 그보다 순위가 높은 줄의 표를 본 지 1초가 넘었다(여러 강습에 자리가 한꺼번에 나면
   *  낮은 순위부터 신청하게 된다). 그 표들을 순위대로, 차례를 기다리지 않고 한 번씩 다시 본 뒤 정한다 — 이번 바퀴의 조회로 자리가 새로 보였을 때만 생기는 조회다.
   *  덧붙여 보는 것이라 받지 못해도 찾은 자리를 버리지 않고, 오래 기다리지도 않는다(답이 없으면 나머지도 묻지 않는다). 오류로 쉬는 표와 방금 본 표(rd.just)는 건너뛴다 */
  async function relook(st, rd) {
    const all = targets(st);
    for (;;) {
      const line = active(st);
      const hit = line.findIndex(bookable);
      if (hit <= 0 || !isNew(line, hit, rd)) return;
      const t = line.slice(0, hit).filter(({ w }) => !OS.hasSeat(rowOf(w))).map(({ w }) => all.find((x) => x.key === placeOf(w.groupCode, w.productCode)))
        .find((x) => x && !rd.just.has(x.key) && !resting(x.key));
      if (!t) return;
      rd.just.add(t.key);
      asking();
      askedAt.set(t.key, Date.now());
      OSC.routine(`순위 확인 · ${OS.shortGroup(t.group.name)} · ${t.name}`);
      let html;
      try { html = await OS.classesHtml(t.group, t.code, EXTRA_WAIT_MS); } catch (e) { if (e.timeout) return; continue; }
      keep(st, rd, t, html);
    }
  }

  // ── ② 신청 확인 ───────────────────────────────────────────
  /** 물어볼 줄: 희망 강습(line) 중 표에 자리가 있고 권종코드가 있는 것 */
  const liveRows = (line) => [...new Set(line.map(({ w }) => rowOf(w)))].filter((r) => r && r.sub && OS.hasSeat(r));
  /** 그중 「정원 초과」로 막혔던 줄(신청 확인이 Y여야 신청할 수 있다). 지금 신청할 줄이 있으면 그보다 위의 줄만 */
  function hotRows(st) {
    const line = active(st);
    const hit = line.findIndex(bookable);
    return liveRows((hit < 0 ? line : line.slice(0, hit)).filter(({ w }) => contested(w)));
  }

  /** 신청 확인을 순위대로 묻는다. 아직 물을 줄보다 위 순위에 신청할 자리가 확인되면 나머지는 묻지 않고 돌아간다(신청이 늦지 않게).
   *  rush: 자리가 새로 보여 그 위 순위의 줄을 다시 묻는 것 — 차례를 기다리지 않는다(부르는 쪽이 rd.spent 에 없는 줄만 넘긴다) */
  async function pollLive(st, rows, wait, rush, rd) {
    let ok = 0;
    let err = null;
    let asked = 0;
    for (const [i, row] of rows.entries()) {
      if (rush) { rd.spent.add(keyOf(row)); asking(); }   // 차례를 기다리지는 않지만 보낸다고는 알린다(다른 탭의 다음 조회가 이 조회와 붙지 않게)
      else await myTurn();
      asked++;
      rd.asked.add(keyOf(row));
      OSC.routine(`신청 확인 ${i + 1}/${rows.length} · ${row.product} ${row.name}`);
      try {
        const yn = await OS.liveAvailable(OS.groupOf(st.catalog, row.groupCode), row.productCode, row.sub, wait);
        ok++;
        if (yn) learn(st, rd, () => gotLive(row, yn));
      } catch (e) { err = e; rd.spent.add(keyOf(row)); }
      // 순위 유지: 아직 물을 줄이 걸린 희망 강습보다 위에 신청할 줄이 있으면 그만 묻는다
      const later = new Set(rows.slice(i + 1).map(keyOf));
      const line = active(st);
      const cut = line.findIndex(({ w }) => later.has(OS.rowKey(w.groupCode, w.productCode, w.className)));
      if ((cut < 0 ? line : line.slice(0, cut)).some(bookable)) break;
    }
    // 순위 유지: 차례를 기다리며 물었으면(1초씩), 이번에 새로 신청할 수 있게 된 줄보다 순위가 높은 줄의 답은 1초가 넘게 지났다.
    // 그 줄들을 차례를 기다리지 않고 한 번씩 다시 물은 뒤 정한다(함께 풀렸으면 높은 순위부터 신청하게)
    if (!rush) {
      const line = active(st);
      const hit = line.findIndex(bookable);
      const mine = new Set(rows.map(keyOf));   // 이번에 물은 줄만(줄은 표를 받을 때마다 새로 만들어지므로 열쇠로 견준다)
      const above = hit > 0 && isNew(line, hit, rd) ? liveRows(line.slice(0, hit)).filter((r) => mine.has(keyOf(r)) && !rd.spent.has(keyOf(r))) : [];
      if (above.length) await pollLive(st, above, EXTRA_WAIT_MS, true, rd).catch(() => {});
    }
    if (err && !ok) throw new Error(`신청 확인을 받지 못했습니다: ${err.message}`);
    return `신청 확인 ${asked}줄`;
  }

  // ── 한 바퀴 ───────────────────────────────────────────────
  let turn = 0;
  /** 이번 차례의 과정 하나를 하고, 무엇을 봤는지 글로 돌려준다. 짝수 차례는 강습 표, 홀수 차례는 신청 확인(물어볼 줄이 없으면 강습 표).
   *  자리가 새로 보여 나머지 표를 미룬 바퀴의 다음은 강습 표 차례다 */
  OSC.poll = async function (st, until) {
    const rd = newRound();
    const live = turn++ % 2 === 1 ? liveRows(active(st)) : [];
    if (live.length) return pollLive(st, live, undefined, false, rd);
    let bad = [];       // 받지 못한 표
    let done = false;   // 강습 표를 받는 일을 마쳤다(하나도 받지 못해 오류로 끝난 바퀴는 기록하지 않는다)
    const rows = () => [...rd.got.values()].flat();
    try {
      // 「정원 초과」로 막혔던 줄은 강습 표 차례에도 신청 확인을 물어 매 바퀴(5초) 본다. 표보다 먼저 묻는다 — 조회를 1초씩 띄우므로 표를 다 본 뒤에 물으면
      // 신청 확인 차례(바퀴를 시작하며 묻는다)와 간격이 고르지 않게 된다(표가 4개면 1초 · 9초가 번갈아). 덧붙여 묻는 것이라 답을 받지 못해도 그냥 넘어간다
      const first = hotRows(st);
      if (first.length) rd.notes.push(await pollLive(st, first, EXTRA_WAIT_MS, false, rd).catch((e) => e.message));
      // 막혔던 자리가 방금 풀렸으면 표는 다음 바퀴에 보고 바로 신청하러 간다(그보다 순위가 높은 줄의 표만 아래에서 다시 본다)
      if (!found(st, rd)) {
        bad = await pollTables(st, until, rd);
        done = true;
      }
      await relook(st, rd);
      // 표를 본 뒤에 한 번 더 묻는다. 자리가 새로 보였으면 그 위의 막혔던 줄을 차례를 기다리지 않고 다시(순위 유지 — 이번 바퀴에 그렇게 물었거나 답이 없던 줄은 빼고),
      // 아니면 이번 바퀴에 아직 묻지 않은 줄만 차례대로. 덧붙여 묻는 것이라, 답을 받지 못해도 표에서 찾은 자리를 버리지 않는다
      const fresh = found(st, rd);
      const hot = hotRows(st).filter((r) => !(fresh ? rd.spent : rd.asked).has(keyOf(r)));
      if (hot.length) {
        rd.notes.push(await pollLive(st, hot, EXTRA_WAIT_MS, fresh, rd).catch((e) => e.message));
        await relook(st, rd);   // 막혔던 줄이 여기서 풀렸으면 그 위 순위의 표도 다시 본다
      }
      // 자리가 새로 보여 나머지 표를 미뤘다. 그 신청이 곧바로 끝나 이 탭이 감시를 이어 가면(그 사이 자리가 참, 「정원 초과」 뒤 사이트의 첫 화면이 늦게 열림),
      // 다음 바퀴는 신청 확인 차례여도 미룬 표부터 본다 — 그러지 않으면 다른 희망 강습의 표를 두 바퀴 뒤에야 본다
      if (found(st, rd)) turn = 0;
      return [done || rd.got.size ? `강습 표 ${rows().length}줄` : '', rd.notes.length ? `${rd.notes.join(' · ')}(정원 초과 다시 노림)` : ''].filter(Boolean).join(' · ');
    } finally {
      // 기록은 한 바퀴에 한 번, 받은 표를 모아 보낸다(순위 확인으로 다시 본 표까지). 받지 못한 표는 그 뒤에 알린다 — 기록이 앞의 오류 글을 지우므로 이 순서여야 한다
      if (done || rd.got.size) {
        // 돌아가며 보는 표(체크만 한 표)는 이번 바퀴에 받지 못했어도 감시가 이어지고 있다고 함께 알린다 — 기록의 감시 구간이 끊기지 않게(records.js 의 extendSpans).
        // 체크만 한 표를 하나도 받지 못한 바퀴에는 알리지 않는다(자리가 나서 나머지를 미뤘거나, 사람이 화면을 쓰는 동안 그 뒤의 표를 보지 못하고 있는 때)
        const all = targets(st);
        const also = all.some((t) => !t.wish && rd.got.has(t.key))
          ? all.filter((t) => !t.wish && !rd.got.has(t.key) && !resting(t.key)).flatMap((t) => spanOf.get(t.key) || []) : [];
        snapshot('poll', rows(), also.length ? { also } : undefined);
        if (bad.length) OSC.send({ type: 'pollError', error: `강습 표 ${bad.length}개를 받지 못해 나머지만 감시합니다: ${bad.map((b) => `${b.name}(${b.why})`).join(' · ')}` });
      }
    }
  };

  Object.assign(OSC, { ready, active, nextWish, labelOf, resting: (group, productCode) => resting(placeOf(group.code, productCode)) });
})(OSC);
