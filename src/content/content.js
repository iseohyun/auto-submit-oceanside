/*
 * 예약 사이트 탭의 본체: 서랍을 열고, 감시가 켜져 있으면 정해 둔 간격(기본 5초, ±1초 흔들림)마다 한 바퀴씩 돈다.
 *   한 바퀴 = 잔여석 받기(watch.js) → 자리가 났으면 신청(booking.js), 아니면 1지망 화면 미리 열어 두기(stage.js)
 * 같은 사이트 탭이 여러 개면 서비스 워커가 정한 한 탭(러너)만 감시 · 신청한다. 서랍 · 화면 기록은 탭마다 돈다.
 * 러너가 자리를 잡으면(입장) 그 탭은 신청 탭이 되어 답장을 기다리고, 워커가 다른 탭을 깨워(없으면 새로 열어) 감시를 넘긴다.
 */
(function (OSC) {
  const { sleep } = OSC;
  const MIN_GAP_MS = 3000;    // 바퀴 사이 최소 간격(시작에서 시작까지)
  const REST_MS = 1000;       // 한 바퀴가 간격보다 길었어도 이만큼은 쉰다
  const BACKOFF_MAX = 12;     // 하나도 받지 못하면 간격을 두 배씩, 최대 12배까지 늘린다
  const STANDBY_MS = 5000;    // 다른 탭이 감시하는 동안 이만큼마다 물어본다(감시를 넘겨받을 때는 워커가 깨운다)

  let wake = () => {};
  /** 쉬다가 워커가 깨우면 바로 일어난다 */
  const nap = (ms) => new Promise((r) => { const t = setTimeout(r, ms); wake = () => { clearTimeout(t); r(); }; });

  // ── 확장을 새로 읽었을 때 ──────────────────────────────────
  let retired = false;
  /** 끊긴 옛 스크립트를 멈춘다. 화면에서 하던 일이 없으면 탭을 새로고침해 새 스크립트가 이어받게 하고,
   *  신청 중(인증을 기다리는 중 등)이거나 직접 신청하는 중이면 화면을 건드리지 않고 알리기만 한다 */
  function retire() {
    if (retired) return;
    retired = true;
    if (!OSC.job() && !OSC.entering()) { location.reload(); return; }
    OSC.banner('확장이 새로 읽혔습니다. 지금 진행 중인 화면은 그대로 두었습니다. 끝나면 이 탭을 새로고침해 주세요.');
  }
  window.addEventListener('unhandledrejection', (e) => {
    if (/Extension context invalidated/.test(String((e.reason && e.reason.message) || e.reason))) { e.preventDefault(); retire(); }
  });

  // ── 한 바퀴 ───────────────────────────────────────────────
  const toldWhileHands = new Set();   // 직접 신청하는 동안 자리가 났다고 알린 줄
  /** 사람이 사이트 화면에서 직접 신청하는 중이면 끼어들지 않고, 자리가 났다고 한 번만 알린다 */
  function leaveToHands(hit) {
    const label = OSC.labelOf(hit);
    OSC.banner(`자리 발견: ${label}\n사이트 화면에서 직접 신청하는 중이라 손대지 않았습니다.`);
    if (toldWhileHands.has(hit.w.id)) return;
    toldWhileHands.add(hit.w.id);
    OSC.tell(`👀 자리 발견: ${label}\n사이트 화면에서 직접 신청하는 중이라 자동으로 신청하지 않았습니다.`);
  }

  /** 예약 화면이 없으면(사이트의 오류 화면, 크롬이 재워 빈 화면만 남은 탭) 감시는 이어지지만 신청할 수 없다. 워커에 부탁해 새로 연다
   *  (얼마 만에 여는지는 워커가 정한다). 사람이 이 탭을 쓰는 중이면 두고, 서랍만 쓰는 중이면 자리가 났을 때만 연다 */
  function reopen(hit, did) {
    OSC.banner(hit ? `자리 발견: ${OSC.labelOf(hit)}\n예약 화면이 열려 있지 않아 새로 엽니다.` : `예약 화면이 열려 있지 않아 새로 엽니다 · ${did} 확인`);
    if (OSC.handsOn() || OSC.entering() || (!hit && OSC.drawerBusy())) return;
    OSC.send({ type: 'reopen', seat: hit ? OSC.labelOf(hit) : '' });
  }

  async function cycle(st) {
    if (!(st.catalog && st.catalog.group)) { OSC.banner('대시보드에서 「강습 목록 불러오기」를 먼저 해 주세요.'); return; }
    const did = await OSC.poll(st);
    const entering = OSC.entering();
    if (!entering) toldWhileHands.clear();
    const hit = OSC.nextWish(st);
    if (hit && entering) { leaveToHands(hit); return; }
    if (!OSC.onSite()) { reopen(hit, did); return; }
    if (hit) { await OSC.book(hit); return; }   // 한 바퀴에 하나만. 페이지가 다시 읽힐 수도 있다
    OSC.routine(`감시 중 · ${new Date().toLocaleTimeString()} · ${did} 확인 · 기다리는 줄 ${OSC.ready(st).length}개${OSC.othersNote()}${OSC.stageNote()}`);
    await OSC.prepare(st);
  }

  async function watch() {
    for (let backoff = 1; OSC.alive();) {
      const t0 = Date.now();
      const st = await OSC.load();
      if (!st.settings.monitoring) {
        if (!OSC.flow()) {   // 흐름 시험 중이면 그 글을 덮지 않는다
          if (OSC.hasBanner()) OSC.banner('감시 꺼짐');
          OSC.runner = false;
        }
        await sleep(2000);
        continue;
      }
      const r = await OSC.send({ type: 'isRunner' });
      OSC.runner = !!(r && r.runner);
      OSC.setOthers(r && r.others);
      if (!OSC.runner) {
        if (!OSC.flow()) OSC.banner('다른 탭에서 감시 중입니다.');
        await nap(STANDBY_MS);
        continue;
      }
      let why = '';
      try {
        await cycle(st);
        backoff = 1;
      } catch (e) {
        backoff = Math.min(backoff * 2, BACKOFF_MAX);
        why = String(e.message || e);
        OSC.send({ type: 'pollError', error: why });
      }
      // 시작에서 시작까지를 간격으로 잡는다(한 바퀴가 길어져도 같은 표를 보는 간격이 늘지 않게)
      const gap = Math.max(MIN_GAP_MS, (Number(st.settings.intervalSec) || 5) * 1000 * backoff + (Math.random() * 2 - 1) * 1000);
      const rest = Math.max(why ? MIN_GAP_MS : REST_MS, gap - (Date.now() - t0));
      if (why) OSC.routine(`오류: ${why} · ${Math.round(rest / 1000)}초 뒤 다시`);
      await sleep(rest);
    }
  }

  // 감시가 멈췄는지 살피는 서비스 워커와, 감시를 끄거나 줄을 고치려는 대시보드의 물음에 지금 신청 중인지 답한다
  chrome.runtime.onMessage.addListener((m, _sender, reply) => {
    if (m.type === 'wake') { wake(); reply({ ok: true }); return; }   // 다른 탭이 자리를 잡아 감시를 넘겨받는다
    if (m.type !== 'ping') return;
    const job = OSC.job();
    reply({ booking: !!job, wishId: job && job.id, label: job && job.label, entered: !!(job && job.entered), busy: OSC.handsOn() || OSC.drawerBusy() });
  });

  /** 뜻밖의 오류로 끝나도 5초 뒤 다시 돈다. 확장과 끊겼으면 그만둔다 */
  async function main() {
    while (OSC.alive()) {
      try { await watch(); } catch (e) { console.warn('[수강신청 도우미] 감시를 다시 시작합니다', e); await sleep(5000); }
    }
    retire();
  }

  if (!OSC.site) return;   // 같은 주소 모양의 다른 사이트(대관 등)
  OSC.setupDrawer();
  OSC.send({ type: 'hello' });   // 이 탭이 신청 탭이었다면(확장을 새로 읽은 뒤 새로고침 등) 그 신청은 끝났다고 알린다
  main();
  // 끊길 때 확장에 묻고 있던 것은 답이 오지 않아 감시가 그 자리에서 멈출 수 있다. 그래도 탭을 새로 읽게 따로 살핀다
  const dead = setInterval(() => { if (!OSC.alive()) { clearInterval(dead); retire(); } }, 2000);
})(OSC);
