/*
 * 미리 열어 두기와 흐름 시험. 둘 다 강습 선택 · 신청은 하지 않고 강습 표가 열리는 데까지만 누른다.
 *  - 미리 열어 두기: 1지망(목록 맨 위의 신청할 수 있는 줄)의 상품분류 강습 표까지 열어 두고(동의 체크까지), 감시가 받은 표로 계속 최신으로 바꿔 둔다.
 *    그 상품분류의 강습에 자리가 나면 1~4단계 없이 바로 강습을 고른다. 여는 동안에도 감시는 이어지고, 열지 못하면 1 · 2 · 4 … 10분 뒤 다시 연다.
 *    오래 열어 두면 사이트 세션이 끊길 수 있으므로 일정 시간마다 새로 연다(서랍을 쓰는 중이면 손을 뗄 때까지 미룬다).
 *  - 흐름 시험(대시보드 단추): 신청과 같은 클릭 코드로 천천히 눌러 보이고, 10초 뒤 페이지를 다시 읽어 처음 화면으로 돌린다.
 * 어느 쪽이든 희망 강습에 자리가 나면 신청에 화면을 넘긴다(takeScreen).
 */
(function (OSC) {
  const STAGE_TTL_MS = 20 * 60 * 1000;
  const RETRY_MAX_MIN = 10;
  const JOIN_MS = 5000;          // 자리가 난 상품분류를 마침 여는 중이면 이만큼은 다 열리기를 기다린다
  const TEST_SHOW_MS = 10 * 1000;

  let stagedAt = 0;       // 강습 표를 열어 둔 때(0 이면 열어 둔 것이 없음)
  let run = null;         // 지금 화면을 누르는 중 { kind: 'stage' · 'test', flow, on: 여는 곳, done: 끝나면 풀리는 약속 }
  let fails = 0;          // 이어서 열지 못한 수
  let failedOn = '';      // 열지 못한 곳(1지망이 바뀌면 바로 다시 열어 본다)
  let retryAt = 0;
  let why = '';           // 미리 열지 못한 까닭

  const stagedFor = (group, productCode) => !!stagedAt && OSC.tableOpen(group, productCode);

  /** 감시가 받은 표를 열어 둔 화면에도 넣는다. 사람이 화면을 보고 있으면(방금 누름) 건드리지 않는다 */
  OSC.refresh = (group, productCode, html) => {
    if (!OSC.flow() && !OSC.handsOn() && !OSC.entering() && stagedFor(group, productCode)) OSC.fillTable(html);
  };
  OSC.stageNote = () => (fails ? ` · 미리 열어 두지 못함(${why})` : '');

  function start(kind, on, flow, work) {
    const r = { kind, on, flow: OSC.startFlow(flow) };
    run = r;
    r.done = work().catch(() => {}).finally(() => { OSC.endFlow(r.flow); run = null; });
    return r;
  }

  async function openStage(group, productCode, on) {
    try {
      await OSC.openTable(group, productCode);
      stagedAt = Date.now();
      fails = 0;
    } catch (e) {
      if (e instanceof OSC.Stopped) return;
      failedOn = on;
      const min = Math.min(RETRY_MAX_MIN, 2 ** fails++);
      retryAt = Date.now() + min * 60 * 1000;
      why = e.message;
      OSC.banner(`미리 열어 두기 실패: ${why}\n자리가 나면 처음부터 이동해 신청합니다. ${min}분 뒤 다시 엽니다.`);
    }
  }

  /** 1지망 화면을 열어 둔다. 다 열리기를 기다리지 않는다(여는 동안에도 감시가 이어지게) */
  OSC.prepare = async function (st) {
    if (run || OSC.flow() || OSC.handsOn() || OSC.entering() || OSC.reloading()) return;
    const first = OSC.active(st)[0];
    if (!first) return;
    const { w, group } = first;
    const ok = stagedFor(group, w.productCode);
    if (ok && Date.now() - stagedAt < STAGE_TTL_MS) return;
    if (stagedAt) {   // 오래됐거나, 1지망이 바뀌었거나, 화면이 달라졌다 → 처음 화면에서 다시 연다
      if (!OSC.drawerBusy()) await OSC.reload(ok ? '미리 열어 둔 화면이 오래되어 새로 엽니다.' : '');
      return;
    }
    const on = `${group.code}|${w.productCode}`;
    if (on !== failedOn) fails = 0;
    if ((fails && Date.now() < retryAt) || OSC.resting(group, w.productCode)) return;   // 지금 받지 못하는 표는 미리 열지 않는다
    start('stage', on, { title: '미리 열어 두기', total: 4, label: '1지망 강습 표까지 열어 두고 기다립니다(신청하지 않음)' },
      () => openStage(group, w.productCode, on));
  };

  async function leaveScreen(text) {
    OSC.stopFlow(run.flow, text);
    await run.done;
  }

  /** 신청이 화면을 넘겨받는다. 열어 둔 강습 표를 바로 쓸 수 있으면 true, 처음부터 열어야 하면 false */
  OSC.takeScreen = async function (group, productCode) {
    OSC.keepPage();
    if (run && run.on === `${group.code}|${productCode}` && run.kind === 'stage') await Promise.race([run.done, OSC.sleep(JOIN_MS)]);
    if (run) await leaveScreen('자리가 나서 신청으로 넘어감');
    const open = stagedFor(group, productCode);
    stagedAt = 0;   // 신청을 거친 화면은 다시 열어 둔다
    return open;
  };

  // 여는 중에 사람이 사이트를 직접 누르면 그만두고 비켜 준다
  document.addEventListener('os-hand', () => { if (run && run.kind === 'stage') OSC.stopFlow(run.flow, '사람이 화면을 누름'); });

  // ── 흐름 시험 ─────────────────────────────────────────────
  async function flowTest(group, product) {
    try {
      await OSC.openTable(group, product.code);
      const rows = OSC.tableRows();
      await OSC.step(5, '강습 표', OSC.$('#productSubCardListArea'));
      const free = rows.filter((tr) => OS.hasSeat(OS.rowInfo(tr))).length;
      OSC.banner(`흐름 시험 끝: 강습 표 ${rows.length}줄이 열렸습니다(자리 있는 줄 ${free}개). 신청은 하지 않았습니다.\n10초 뒤 처음 화면으로 돌아갑니다.`);
    } catch (e) {
      if (e instanceof OSC.Stopped) throw e;
      OSC.banner(`흐름 시험 실패: ${e.message}\n10초 뒤 처음 화면으로 돌아갑니다.`);
    }
    await OSC.waitFor(() => false, TEST_SHOW_MS);
    OSC.reload();
  }

  chrome.runtime.onMessage.addListener((m, _sender, reply) => {
    if (m.type !== 'flowTest') return undefined;
    (async () => {
      if (OSC.job()) return { ok: false, error: '지금 신청을 진행하고 있습니다.' };
      if (OSC.entering()) return { ok: false, error: '사이트 화면에서 직접 신청하는 중입니다.' };
      if (run && run.kind === 'test') return { ok: false, error: '이미 시험하고 있습니다.' };
      if (run) await leaveScreen('흐름 시험을 시작함');
      stagedAt = 0;
      start('test', '', { title: '흐름 시험', total: 5, pause: 1200, label: `${m.product.name || m.product.code} — 강습 선택 · 신청은 하지 않습니다` },
        () => flowTest(m.group, m.product));
      return { ok: true };
    })().then(reply, (e) => reply({ ok: false, error: String(e.message || e) }));
    return true;
  });
})(OSC);
