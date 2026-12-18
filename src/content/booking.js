/*
 * 신청: 자리가 난 줄을 사이트 화면 그대로 눌러 예약까지 진행한다.
 *   (팝업 닫기 → 예약하기 → 모집 분류 → 상품분류 → 동의: 미리 열어 두었으면 건너뜀) → 강습 선택 → 이름 · 연락처 → 인증번호 → 예약
 *  - 누르는 곳마다 화면을 그 자리로 옮기고 빨간 테두리로 잠깐 표시한다(단계 n/8 은 대시보드 「감시」 아래에도).
 *  - 한 신청인이 하나를 잡으면 목록에서 그 사람의 나머지 줄은 「대기」로 돌린다.
 *  - 신청하는 동안 감시를 끄거나 그 줄의 체크를 풀거나 지우면 그만두고 화면을 처음으로 돌린다(저장을 이미 보냈으면 결과까지 본다).
 *  - 실패하면 1분 쉬고 다시 한다. 같은 까닭이 이어지면 알림은 30분에 한 번만 보낸다.
 *    예약 저장의 답만 받지 못했으면 이미 예약됐을 수 있으므로, 같은 신청인의 다른 줄은 5분 쉬게 해 그 줄부터 다시 신청해 본다.
 *  - 자리를 잡으면(입장) 이 탭은 신청 탭이 되고 감시는 다른 탭이 이어받는다(서비스 워커). 끝나면 워커에 알리고,
 *    확장이 연 탭이면 10초 뒤 닫는다(실패로 끝났거나 사람이 이 탭을 쓰는 중이면 남김).
 */
(function (OSC) {
  const { $, shown, must, waitFor, step, advance, alerted } = OSC;
  const FAIL_PAUSE_MS = 60 * 1000;
  const UNSURE_PAUSE_MS = 5 * 60 * 1000;
  const RETELL_MS = 30 * 60 * 1000;
  const HOLD_MIN = 30;                  // 답장 대기 기본값(분)
  const CLOSE_MS = 10 * 1000;           // 신청이 끝난 탭을 닫기 전에 결과를 보여 주는 시간
  const OVER_RE = /정원을 초과/;
  const STOP_TEXT = { off: '감시를 꺼서', unchecked: '목록에서 체크를 풀어서', deleted: '목록에서 지워서', changed: '목록에서 신청인을 바꿔서' };
  class Gone extends Error { }          // 받아 온 표로는 자리가 있었는데 화면에서 고를 수 없다 = 그 사이 다른 사람이 가져갔다

  // 지금 신청 중인 줄 { id, who: 신청인, label, fail: 앞서 실패한 기록, flow, entered: 입장했는가, over: 정원 초과로 막혔는가, stop: 그만두는 까닭, closing: 결과가 나왔는가 }
  let job = null;
  OSC.job = () => job;

  // ── 그만두기: 신청하는 동안 대시보드에서 감시를 끄거나 그 줄을 고쳤다 ──
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local' || !job || job.stop || job.closing) return;
    const mine = ch[OSC.K('settings')];
    const list = ch[OSC.K('wishes')];
    if (mine && !(mine.newValue || {}).monitoring) job.stop = 'off';
    else if (list) {
      const w = (list.newValue || []).find((x) => x.id === job.id);
      job.stop = !w ? 'deleted' : !OS.isWaiting(w) ? 'unchecked' : w.applicantId !== job.who ? 'changed' : '';
    }
    if (job.stop && job.flow) OSC.stopFlow(job.flow, job.stop);
  });

  // 「정원 초과」 뒤에는 사이트가 곧바로 처음 화면으로 넘어가므로(이 스크립트도 사라짐), 알림을 받는 즉시 「바로 다시 노림」으로 적어 둔다
  document.addEventListener('os-alert', (e) => {
    if (!job || job.over || !OVER_RE.test(String(e.detail))) return;
    job.over = true;
    OSC.leaving();
    const { fail, told } = failNote(job.fail, '정원 초과');
    OSC.patchWish(job.id, { pausedUntil: 0, contestedAt: Date.now(), fail, note: '정원 초과(신청 진행 중인 사람 있음) · 자리가 풀리면 바로 다시' });
    if (!told) tellFail(job.id, fail, `🔁 ${job.label}\n정원 초과(다른 사람이 신청 진행 중)로 막혔습니다. 쉬지 않고 신청 확인을 계속 물어 자리가 풀리면 바로 다시 들어갑니다.`);
  });

  const stamp = () => new Date().toLocaleString();

  // ── 실패 ──────────────────────────────────────────────────
  const justTold = (fail) => !!fail && Date.now() - fail.toldAt < RETELL_MS;
  /** 실패 기록 { why, n: 같은 까닭으로 이어진 수, toldAt }. told: 같은 까닭을 30분 안에 이미 알렸다 */
  function failNote(prev, why) {
    const same = !!prev && prev.why === why;
    const told = same && justTold(prev);
    return { told, fail: { why, n: same ? prev.n + 1 : 1, toldAt: told ? prev.toldAt : Date.now() } };
  }
  const tellFail = (id, fail, text) => OSC.tell(text, { id, at: fail.toldAt });
  /** 1분 쉬고 다시 하게 적어 두고 알린다. 입장한 뒤의 실패는 답장한 사람이 기다리므로 늘 알린다. unsure: 이미 예약됐는지 알 수 없다 */
  async function failed(w, label, why, { extra = '', unsure = false } = {}) {
    const { fail, told } = failNote(w.fail, why);
    await OSC.patchWish(w.id, { pausedUntil: Date.now() + FAIL_PAUSE_MS, fail, note: `${why.slice(0, 120)}${fail.n > 1 ? ` (이어서 ${fail.n}번째)` : ''}` },
      unsure ? { pausedUntil: Date.now() + UNSURE_PAUSE_MS, note: `앞 신청이 예약됐는지 알 수 없어 5분 쉼 ${stamp()}` } : undefined);
    const more = unsure ? ' 두 번 예약되지 않게 같은 신청인의 다른 줄은 5분 쉽니다.' : job.entered ? '' : ' 같은 까닭이 이어지면 30분에 한 번만 알립니다.';
    if (!told || job.entered) tellFail(w.id, fail, `⚠️ ${label}\n${why.slice(0, 300)}${extra}\n1분 뒤 처음부터 다시 신청합니다.${more}`);
    OSC.banner(`신청 실패: ${label}\n${why}`);
  }

  // ── 신청 ──────────────────────────────────────────────────
  /** 강습 고르기. 사이트는 이미 고른 줄을 또 누르면 고른 것을 푼다(요청 없음). 그때는 한 번 더 눌러 다시 고른다 */
  const pick = (radio) => { radio.click(); if (!radio.checked) radio.click(); };

  /** 강습을 골라 입장하고(이름 · 연락처 칸이 열림) 이름 · 연락처를 넣는다 */
  async function enter(f, { w, app, group }, t0, ready) {
    const { label } = job;
    if (!ready) await OSC.openTable(group, w.productCode);
    const findRow = () => OSC.tableRows().find((tr) => OS.rowInfo(tr).name === w.className);
    const openRadio = () => { const r = findRow(); return r && r.querySelector('input[type="radio"]:not([disabled])'); };
    if (ready && !openRadio()) await OSC.refill(4, group, w.productCode);   // 열어 둔 표가 자리가 나기 전 것이면 표만 새로 받는다
    const row = must(await waitFor(findRow), `강습 「${w.className}」`);
    if (!OS.hasSeat(OS.rowInfo(row))) throw new Gone('그 사이 자리가 찼습니다');
    if (!OSC.isOn(group, w.productCode)) throw new Error('화면에서 고른 상품분류가 신청할 강습과 다릅니다');
    // 라디오를 누르면 사이트가 정원 확인을 묻고, 통과하면 이름 · 연락처 칸을 연다(입장)
    await advance(5, `강습 선택 「${w.className}」${ready ? ' (열어 둔 표에서 바로)' : ''}`, openRadio,
      () => shown($('#resInfoArea')) || alerted(/정원을 초과|선택하시기/), { press: pick });
    if (!shown($('#resInfoArea'))) throw new Error(OSC.lastAlert() || '예약자 정보 칸이 열리지 않았습니다');

    const took = OSC.timing(f, t0);   // 자리 발견부터 입장까지
    console.info('[수강신청 도우미] 입장까지', took);
    job.entered = true;
    OSC.send({ type: 'entered', wishId: w.id, who: app.id, label, place: OS.rowKey(w.groupCode, w.productCode, w.className) });   // 감시는 다른 탭이 이어받는다
    OSC.runner = false;   // 대시보드 「감시」 아래 글은 감시 탭이 쓴다. 이 신청은 대시보드의 「진행 중인 신청」에 보인다
    await step(6, '이름 · 연락처', $('#resInfoArea'));
    OSC.setValue('#userName', app.name);
    OSC.setValue('#userPhoneNumber', String(app.phone).replace(/\D/g, ''));
    OSC.tell(`🎫 입장: ${label}\n자리를 잡았습니다. 이름 · 연락처를 넣고 인증번호를 기다립니다.\n⏱ 입장까지 ${took}`);
  }

  /** 예약 결과를 목록에 적고 알린다. 화면을 처음으로 돌려야 하면 그 까닭을 돌려준다 */
  async function settle(got, w, holdMin) {
    const { label } = job;
    if (got === 'cancel') {   // 텔레그램 「취소」: 그 줄의 체크를 끈다(다시 켜면 다시 신청)
      await OSC.patchWish(w.id, { enabled: false, fail: null, note: `텔레그램에서 취소 ${stamp()}` });
      OSC.tell(`⏹ ${label}\n취소했습니다. 대시보드에서 그 줄의 체크를 다시 켜면 다시 신청합니다.`);
      return `취소: ${label}`;
    }
    if (!got) {
      await OSC.patchWish(w.id, { pausedUntil: Date.now() + FAIL_PAUSE_MS, note: `${holdMin}분 동안 답장이 없어 자리를 놓음 ${stamp()}` });
      OSC.tell(`⌛ ${label}\n${holdMin}분 동안 답장이 없어 자리를 놓고 감시로 돌아갑니다.\n자리가 남아 있으면 1분 뒤 다시 신청하고 인증번호도 새로 받습니다.`);
      return `답장이 없어 자리를 놓음: ${label}`;
    }
    const msg = OSC.alerts.join('\n');
    if (/\[SUCCESS\]/.test(msg)) {
      await OSC.patchWish(w.id, { status: 'done', fail: null, note: `신청 완료 ${stamp()}` }, { status: 'hold', note: '다른 희망 강습이 신청되어 대기' });
      OSC.tell(`✅ 신청 완료: ${label}\n현장 방문 결제를 잊지 마세요.`);
      OSC.banner(`신청 완료: ${label}`);
    } else if (/같은 권종|이미 \[/.test(msg)) {
      await OSC.patchWish(w.id, { status: 'done', fail: null, note: '이미 예약되어 있음' }, { status: 'hold', note: '다른 희망 강습이 이미 예약되어 있어 대기' });
      OSC.tell(`ℹ️ ${label}\n이미 예약되어 있다고 합니다. 같은 신청인의 나머지 줄은 대기로 돌렸습니다.`);
    } else if (/최대/.test(msg)) {
      const full = { status: 'hold', note: '1인 최대 강습 수 초과' };
      await OSC.patchWish(w.id, full, full);
      OSC.tell(`⛔ ${label}\n1인 최대 강습 수를 넘어 신청할 수 없습니다.`);
    } else await failed(w, label, `신청이 끝나지 않았습니다: ${OSC.lastAlert() || '결과 알림 없음'}`);
    return '';
  }

  /** 신청 탭이었으면(입장했으면) 끝났다고 워커에 알린다. 확장이 연 탭이고 다른 탭이 감시 중이면 결과를 10초 보여 주고 닫는다. 닫으면 true */
  async function handBack(leave, keep) {
    const busy = () => OSC.handsOn() || OSC.drawerBusy();
    const r = await OSC.send({ type: 'bookEnd', keep, busy: busy() });
    if (!(r && r.close)) return false;
    OSC.banner(`${leave || '신청이 끝났습니다.'}\n다른 탭이 감시하고 있어 이 탭은 10초 뒤 닫습니다.`);
    await OSC.sleep(CLOSE_MS);
    const stay = busy();   // 그 사이 사람이 이 탭을 쓰기 시작했다
    await OSC.send({ type: 'closeTab', stay });
    return !stay;
  }

  /** 자리가 난 줄(OSC.nextWish 가 고른 것)을 신청한다. 끝나거나 그만둘 때까지 돌아오지 않는다 */
  OSC.book = async function ({ w: { id }, app: { id: who } }) {
    const t0 = Date.now();
    job = { id, who };
    let leave = '';   // 화면을 처음으로 돌리는 까닭
    let keep = false; // 실패로 끝남: 신청 탭이었으면 닫지 않고 화면을 남긴다
    let entered = false;
    let f = null;
    try {
      // 이 바퀴를 시작한 뒤에 감시를 끄거나 그 줄을 고쳤으면 신청하지 않는다
      const st = await OSC.load();
      const hit = st.settings.monitoring && OSC.active(st).find((x) => x.w.id === id && x.app.id === who);
      if (!hit || job.stop) return;
      const { w, group } = hit;
      const label = OSC.labelOf(hit);
      Object.assign(job, { label, fail: w.fail });
      if (!justTold(w.fail)) OSC.tell(`🟢 자리 발견: ${label}\n신청을 시작합니다.`);
      OSC.banner(`자리 발견: ${label} — 신청 진행 중`);
      const ready = await OSC.takeScreen(group, w.productCode);
      f = job.flow = OSC.startFlow({ title: '신청 진행', total: 8, label, stop: job.stop });
      try {
        await enter(f, hit, t0, ready);
        const holdMin = Number(st.settings.holdMin) || HOLD_MIN;
        const got = await OSC.hold(label, holdMin * 60 * 1000);
        job.closing = true;
        leave = await settle(got, w, holdMin);
      } catch (e) {
        const took = OSC.timing(f, t0);
        if (e instanceof OSC.Stopped) {
          const why = `${STOP_TEXT[job.stop]} 신청을 그만둠`;
          await OSC.patchWish(id, { note: `${why} ${stamp()}` });
          OSC.tell(`⏹ ${label}\n${STOP_TEXT[job.stop]} 신청을 그만뒀습니다.${job.entered ? ' 인증번호는 답장하지 않으셔도 됩니다.' : ''}`);
          leave = `${why}: ${label}`;
        } else if (e instanceof Gone) {   // 쉬지 않고 곧바로 다시 지켜본다
          const { fail, told } = failNote(w.fail, e.message);
          await OSC.patchWish(id, { fail });
          if (!told) tellFail(id, fail, `💨 ${label}\n${e.message}. 쉬지 않고 계속 지켜봅니다.\n⏱ ${took}`);
          OSC.banner(`${label}\n${e.message}. 쉬지 않고 계속 지켜봅니다. ⏱ ${took}`);
        } else if (job.over) OSC.banner(`정원 초과: ${label}\n자리가 풀리면 바로 다시 들어갑니다. ⏱ ${took}`);   // 기록 · 알림은 사이트 알림을 받은 때 이미 했다
        else {
          keep = true;
          await failed(w, label, String(e.message || e), { extra: `\n⏱ 멈춘 때까지 ${took}`, unsure: e.unsure });
        }
      }
    } finally {
      if (f) OSC.endFlow(f);
      entered = !!job.entered;
      job = null;
    }
    if (entered && await handBack(leave, keep)) return;
    if (leave) await OSC.reload(leave);
  };
})(OSC);
