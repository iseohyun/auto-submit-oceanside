/*
 * 입장한 뒤(이름 · 연락처 칸이 열림): 인증번호를 넣고 예약 결과가 나올 때까지 이 화면에서 자리를 붙잡는다.
 * 새로고침하거나 처음부터 다시 하지 않는다. 인증번호는 입장할 때 받고, 3분 동안 답이 없으면 저절로 새로 받는다(한 번 입장에 최대 5번).
 * 그 밖에는 텔레그램 답장대로 움직인다:
 *   6자리 숫자 → 인증번호를 넣고 예약,  「다시」 → 인증번호를 다시 받음(3분이 지났을 때),  「취소」 → 이 신청을 그만둠.
 *   카톡 중계를 켜 두면 신청인이 운영자 카톡으로 보낸 6자리도 서비스 워커가 같은 길(otp)로 넘긴다(인증 창이 열린 동안, 그 번호를 받은 뒤에 보낸 것만).
 * 5번을 다 받은 뒤에는 인증 창이 3분 만료로 닫혀도 다시 받지 않고 답장을 기다린다(화면에서 직접 해도 됨). 기다리는 시간은 「감시」의 「답장 대기」.
 * 화면에서 직접 연 인증 창은 저절로 다시 받지 않는다(사람이 하고 있음). 뒤에 있는 탭은 크롬이 타이머를 늦추므로 1분쯤 늦게 받을 수 있다.
 * 사이트는 그 3분을 1초 타이머로 센다. 크롬이 오래 뒤에 있는 탭의 타이머를 1분에 한 번만 깨우므로 뒤 탭의 인증 창은 몇 시간도 열려 있고,
 * 열려 있는 동안은 번호를 쓸 수 있다. 그래서 창이 닫히기만 기다리지 않고 「답장 대기」 시간까지 계속 듣는다.
 * 인증 뒤 마지막 예약 저장의 답을 받지 못하면(오지 않음 · 오류 · 알아볼 수 없는 답으로 끝남) 이미 예약됐는지 알 수 없다고 알린다(unsure).
 * 그때 같은 신청인의 다른 줄을 쉬게 하는 것은 booking.js 가 한다. 답이 끝내 오지 않은 때(hanging)는 그 요청이 이 화면에 남아 있으므로 화면도 새로 연다.
 */
(function (OSC) {
  const { $, shown, waitFor, must, step, alerted, alertMark, lastAlert } = OSC;
  const RESULT_RE = /\[SUCCESS\]|같은 권종|1인 최대|예약 등록에 실패/;   // 마지막 예약 요청의 결과 알림
  const VERIFIED_RE = /인증이 완료/;
  const STRANGE_RE = /^\[모르는 확인창\]/;
  const CONFIRM_RE = /^\[(모르는 )?확인창\]/;   // 사이트의 알림이 아니라 확인창에 어떻게 답했는지의 기록(page-bridge.js 가 알림과 같은 길로 넘긴다)
  const MAX_SENDS = 5;              // 인증번호는 한 번 입장에 최대 5번
  const CODE_MS = 3 * 60 * 1000;    // 받은 지 이만큼 지나면 저절로 새로 받는다(그 전에는 온 번호를 쓸 수 있어 「다시」도 받지 않음). 사이트의 인증 시간과 같은 값이라 안내 글은 「3분」이라고 적는다
  const EXPIRE_SLACK = 10 * 1000;   // 창이 닫혔을 때 이만큼 일찍이면 만료로 본다(사이트 타이머와 이 타이머의 차이)
  const SAVE_MS = 10 * 60 * 1000;   // 예약 저장의 답을 기다리는 시간(몰리면 늦을 수 있음)
  const SAVE_PATH = '/sale/insertTfOrderLogOnlyRes';   // 마지막 예약 저장 요청
  const NO_MORE = '인증번호를 더 받을 수 없습니다.';
  const EXPIRED_RE = /인증 시간이 만료/;   // 사이트가 3분 만료로 인증 창을 닫을 때의 알림
  // 확장을 새로 읽으면(chrome://extensions 의 ↻) 이 탭에 남은 옛 스크립트는 답장을 받지도, 결과를 목록에 적지도 못한다.
  // 그때는 인증번호를 저절로 새로 받지 않고(당사자에게 번호만 쌓인다) 화면에서 직접 하라고 알린다
  const CUT = OSC.CUT = '확장을 새로 읽어 이 탭은 텔레그램 답장을 받지 못합니다. 이 화면에서 직접 인증하거나, 이 탭을 새로고침해 주세요(새로고침하면 붙잡은 자리를 놓고 처음부터 다시 신청합니다).';

  let code = null;
  let cmd = null;        // 텔레그램 「다시」(resend) · 「취소」(cancel)
  let holding = false;   // 입장해 답장을 기다리는 중인가
  let asked = false;     // 이번 신청에서 물은 적이 있는가
  let strange = '';      // 처음 보는 확인창의 글
  let holdMark = 0;      // 이번 신청이 자리를 붙잡기 시작한 때. 이 뒤에 보낸 저장 요청만 이번 신청의 것으로 본다
  const modal = () => shown($('#authModal'));

  // 답장이 오면 받은 상태를 돌려준다: ok(씀) · closed(인증 창이 닫혀 있어 못 씀) · idle(진행 중인 신청 없음)
  chrome.runtime.onMessage.addListener((m, _sender, reply) => {
    if (m.type !== 'otp' && m.type !== 'otpCmd') return;
    if (!holding) { reply({ state: 'idle' }); return; }
    if (m.type === 'otp') code = m.code;
    else cmd = m.cmd;
    reply({ state: m.type === 'otp' && !modal() ? 'closed' : 'ok' });
    document.dispatchEvent(new Event('os-otp'));   // 기다리는 곳(waitFor)을 바로 깨운다. 뒤에 있는 탭은 타이머가 늦게 깬다
  });

  // 인증 뒤 마지막 예약 저장 요청이 서버 오류로 끝나거나 알아볼 수 없는 답(점검 안내 화면 등)으로 끝나면, 사이트는 아무 알림 없이 처음 화면으로
  // 돌아간다 → 요청이 끝난 것을 보고 안다. 사이트는 결과 알림을 요청이 끝나기 전에 띄우므로, 끝났는데 결과 알림이 없으면 예약됐는지 알 수 없는 것이다
  const saveLost = () => !alerted(RESULT_RE) && OSC.xhrEnded(holdMark, SAVE_PATH);
  const CHECK_SITE = '이미 예약됐는지 사이트에서도 확인해 주세요.';
  const unsure = (text) => Object.assign(new Error(`${text} ${CHECK_SITE}`), { unsure: true });
  function throwIfSaveLost() {
    const end = saveLost();
    if (!end) return;
    // 사이트가 처음 보는 글로 결과를 알렸으면 그 글도 전한다. 저장을 보내기 전의 것(인증 완료 알림, 확장이 「확인」으로 답한 확인창)은 결과가 아니다
    const said = lastAlert();
    const more = said && !VERIFIED_RE.test(said) && !CONFIRM_RE.test(said) ? ` 사이트 알림: ${said.replace(/\s+/g, ' ').slice(0, 100)}` : '';
    throw unsure(`인증은 됐지만 마지막 예약 저장 요청이 ${end.ok ? `알아볼 수 없는 답으로 끝났습니다(${end.status})` : `오류로 끝났습니다(${end.status || '연결 오류'})`}.${more}`);
  }

  /** 텔레그램에 묻고 ttl(ms) 동안 듣는다(답장이 오면 code · cmd 에 들어온다). 이번 신청의 두 번째 물음부터는 앞 물음 뒤에 온 답장도 듣는다.
   *  copy: 메시지 끝에 붙일 당사자 안내문(텔레그램에서 누르면 복사된다).
   *  sentAt: 인증 창이 열려 있으면 그 번호를 받은 때 — 카톡 중계는 이 뒤에 신청인이 카톡으로 보낸 번호만 넣는다(창이 없으면 0: 넣지 않음) */
  async function ask(label, text, ttl, copy = '', sentAt = 0) {
    code = null;
    cmd = null;
    const job = OSC.job();
    const res = await OSC.send({ type: 'waitOtp', text, copy, ttl, keep: asked, label, job: job && job.id, app: job && job.who, sentAt });
    asked = true;
    OSC.banner(!OSC.alive() ? `${label}\n자리를 붙잡고 있습니다. ${CUT}`
      : !res ? `${label}\n자리를 붙잡고 있습니다. 확장이 답하지 않아 텔레그램으로 묻지 못했습니다. 이 화면에서 직접 인증해 주세요.`
      : res.telegram ? `${label}\n자리를 붙잡고 텔레그램 답장을 기다립니다. (6자리 번호 · 「다시」 · 「취소」) 이 화면에서 직접 해도 됩니다.`
      : `${label}\n자리를 붙잡고 있습니다. 텔레그램이 설정되지 않았으니 이 화면에서 직접 인증해 주세요.`);
  }
  const askCode = (label, why, ttl, copy, sentAt) => ask(label, `🔐 ${label}\n${why ? `${why}\n` : ''}카카오톡(또는 문자)으로 온 인증번호 6자리를 여기에 답장해 주세요. (약 3분 안)\n새 번호가 필요하면 「다시」, 그만두려면 「취소」라고 답장하세요.`, ttl, copy, sentAt);

  /** 당사자(인증번호를 받는 사람)에게 전할 안내문. 운영자가 텔레그램에서 눌러 복사해 카카오톡 채널 등으로 보낸다.
   *  until: 번호를 넣어야 하는 때(인증 창이 열린 때 + 3분, 분 아래는 버려 조금 이르게), n: 몇 번째로 받은 번호인가(화면에서 직접 연 창이면 0 → 적지 않음) */
  function relayNote(until, n) {
    const d = new Date(until);
    const hhmm = [d.getHours(), d.getMinutes()].map((x) => String(x).padStart(2, '0')).join(':');
    return `[자동응답] 예약대기중입니다. ${OS.cur.codeFrom}으로부터 온 인증 메시지[숫자 6자리]를 공유해주세요. 공유기한은 3분입니다. `
      + `${hhmm}까지 공유해주셔야 합니다${n ? `(${n}/${MAX_SENDS})` : ''}\n(이 메시지의 응답은 운영자에게 알림이 가지 않습니다)`;
  }

  /** 인증번호 창 하나를 지킨다(n: 몇 번째로 받은 번호인가, 0 이면 화면에서 직접 연 창, sends: 지금까지 받은 수, quiet: 답이 없어 저절로 다시 받은 창).
   *  'result'(결과 알림) · 'closed'(결과 없이 닫힘) · 'strange'(처음 보는 확인창에 막힘) · 'resend' · 'auto'(3분 동안 답이 없어 새로 받음) ·
   *  'cancel' · null(답장 없이 시간이 다 됨) */
  async function otpRound(label, n, sends, holdMs, quiet = false) {
    const mark = alertMark();
    const openedAt = Date.now();
    const left = () => openedAt + holdMs - Date.now();
    const auto = () => n > 0 && sends < MAX_SENDS && OSC.alive();   // 3분이 지나면 저절로 새로 받는가(확장과 끊긴 탭은 받지 않는다: 번호를 전해 줄 길이 없다)
    const due = () => openedAt + CODE_MS - Date.now();
    const relay = relayNote(openedAt + CODE_MS, n);
    await askCode(label, n > 1 ? `${quiet ? '3분 동안 답이 없어 ' : ''}인증번호를 다시 보냈습니다(${n}번째). 새로 온 번호를 답장해 주세요.` : '', left(), relay, openedAt);
    for (;;) {
      if (alerted(RESULT_RE)) return 'result';
      if (cmd === 'cancel') return 'cancel';
      if (cmd === 'resend') {   // 온 번호를 아직 쓸 수 있으면 다시 받지 않고 그 번호를 기다린다
        const late = Date.now() - openedAt > CODE_MS;
        if (late && sends < MAX_SENDS) {
          must($('#authModal [onclick*="auth_modal.close"]'), '인증 창의 닫기 버튼').click();
          return 'resend';
        }
        await ask(label, `🔐 ${label}\n${late ? `${NO_MORE} 이미 온 번호를 답장해 주세요.` : `받은 지 3분이 안 되어 새로 받지 않았습니다. 이미 온 번호를 답장해 주세요.\n${auto() ? '3분이 지나도 답이 없으면 저절로 새로 받습니다.' : '3분이 지난 뒤 「다시」라고 하면 새로 받습니다.'}`}`, left(), '', openedAt);
        continue;
      }
      if (!modal()) {
        const verified = () => alerted(VERIFIED_RE, mark);
        if (!verified()) await waitFor(() => alerted(RESULT_RE) || saveLost() || verified(), 8000);
        // 인증이 끝났으면(직접 넣은 경우 포함) 예약 저장의 답을 끝까지 기다린다. 이때는 그만두라고 해도 기다린다(이미 예약됐을 수 있음)
        const saving = !!verified();
        if (saving) await waitFor(() => alerted(RESULT_RE) || saveLost() || alerted(STRANGE_RE, mark), SAVE_MS, { keep: true });
        throwIfSaveLost();
        strange = alerted(STRANGE_RE, mark);
        if (alerted(RESULT_RE)) return 'result';
        if (strange) return 'strange';
        // 인증은 끝났는데 저장의 답이 끝내 오지 않았다: 예약됐는지 알 수 없다. 인증 창이 닫힌 것으로 보고 번호를 새로 받으면 두 번 예약할 수 있다
        // 그 요청은 끝나지 않은 채 이 화면에 남아 있다(hanging). 뒤늦게 끝나면 사이트가 결과 알림을 띄우고 화면을 처음으로 돌린다 → booking.js 가 화면을 새로 열어 끊는다
        if (saving) throw Object.assign(unsure(`인증은 됐지만 ${OS.span(SAVE_MS)} 동안 예약 저장의 답이 오지 않았습니다.`), { hanging: true });
        return auto() && due() <= EXPIRE_SLACK ? 'auto' : 'closed';   // 3분 만료로 닫힘 → 저절로 새로 받는다
      }
      if (code) {
        const got = code;
        code = null;
        const before = alertMark();
        OSC.setValue('#authNumber', got, '인증번호 칸');
        must($('#authModal button[onclick*="verify"]'), '인증하기 버튼').click();
        await waitFor(() => alertMark() > before, 5000);
        if (alerted(/일치하지/, before)) await askCode(label, '인증번호가 맞지 않습니다. 다시 답장해 주세요.', left(), relay, openedAt);
        continue;
      }
      if (left() <= 0) return null;   // 맨 끝에서 본다(시간이 다 되는 순간 온 답장 · 저장 중인 예약을 버리지 않게)
      if (auto() && due() <= 0) {   // 3분이 지나도록 답이 없음(창은 뒤 탭이라 열려 있음) → 닫고 새로 받는다
        must($('#authModal [onclick*="auth_modal.close"]'), '인증 창의 닫기 버튼').click();
        return 'auto';
      }
      await waitFor(() => code || cmd || alerted(RESULT_RE) || !modal(), auto() ? Math.min(left(), Math.max(0, due())) : left());
    }
  }

  /** 인증 창이 없을 때: 텔레그램 「다시」 · 「취소」나 화면에서 직접 한 결과를 기다린다.
   *  'result' · 'resend' · 'cancel' · 'open'(인증 창이 늦게 열렸거나 화면에서 직접 열었음) · null(시간 초과)
   *  쓸 수 없는 답장(창이 닫힌 뒤 온 6자리, 횟수를 다 쓴 「다시」)이면 까닭을 알리고 계속 듣는다 */
  async function waitCommand(label, why, sends, holdMs) {
    const more = sends < MAX_SENDS;
    const how = `${more ? '인증번호를 다시 받으려면 「다시」, ' : `인증번호는 이미 ${sends}번 받았습니다. 화면의 「예약하기(현장결제)」를 직접 눌러 인증하거나, `}그만두려면 「취소」라고 답장해 주세요.`;
    const until = Date.now() + holdMs;
    if (cmd === 'cancel' || (cmd === 'resend' && more)) return cmd;   // 창이 닫히는 동안 온 답장
    for (let note = cmd === 'resend' ? NO_MORE : why; ;) {
      const text = `${label}\n${note}\n자리는 그대로 붙잡고 있습니다(${Math.max(1, Math.round((until - Date.now()) / 60000))}분 동안).\n`;
      await ask(label, `⏳ ${text}${how}`, until - Date.now());
      OSC.banner(`${text}${OSC.alive() ? how : CUT}`);
      const got = await waitFor(() => (alerted(RESULT_RE) && 'result') || (saveLost() && 'lost') || cmd
        || (modal() && 'open') || (code && 'code'), until - Date.now());
      throwIfSaveLost();
      if (got === 'code') note = '인증 창이 닫혀 있어 방금 보낸 번호는 쓸 수 없습니다.';
      else if (got === 'resend' && !more) note = NO_MORE;
      else return got;
    }
  }

  async function keepSeat(label, holdMs) {
    for (let sends = 0, quiet = false; ;) {
      if (alerted(RESULT_RE)) return 'result';
      const mark = alertMark();
      cmd = null;   // 이미 쓴 「다시」로 또 누르지 않게
      const payBtn = await step(7, sends ? `인증번호 다시 받기 (${sends + 1}번째)` : '예약하기(현장결제)', must($('#nextBtnForPayment2'), '예약하기(현장결제) 버튼'));
      const xmark = OSC.xhrMark();   // 누르기 바로 전: 이 뒤에 보낸 요청(인증번호 보내기)만 본다
      payBtn.click();
      sends++;
      await waitFor(() => modal() || alerted(/실패|입력하세요|입력해\s?주시기/, mark) || OSC.xhrFailed(xmark));   // 반다비는 「입력해 주시기」로 띄어 쓴다
      // 창이 열리지 않아도 다시 눌러 번호를 또 보내지 않는다. 답장(「다시」)이 오면 그때 누른다
      // 까닭은 이번에 누른 뒤에 온 알림만 본다(앞서 온 알림을 까닭으로 적지 않게)
      let got = modal() ? 'open' : await waitCommand(label, `인증번호 창이 열리지 않았습니다: ${lastAlert(mark) || '응답 없음'}`, sends, holdMs);
      for (let n = sends; got === 'open'; n = 0) {   // 0: 화면에서 직접 다시 연 창(몇 번째인지 말하지 않음)
        await step(8, '인증번호', $('#authModal'));
        const opened = alertMark();
        got = await otpRound(label, n, sends, holdMs, quiet);
        // 닫힌 까닭: 사이트의 3분 만료(알림이 온다)인지, 화면에서 직접 닫았는지
        if (got === 'closed') got = await waitCommand(label, alerted(EXPIRED_RE, opened) ? '인증 시간(3분)이 지났습니다.' : '인증 창이 닫혔습니다.', sends, holdMs);
        else if (got === 'strange') got = await waitCommand(label, `사이트가 처음 보는 확인창을 띄워 「취소」로 답했습니다. 컴퓨터에서 직접 확인해 주세요.\n${strange}`, sends, holdMs);
      }
      quiet = got === 'auto';
      if (got !== 'resend' && !quiet) return got;
    }
  }

  /** 예약 결과가 나올 때까지 붙잡는다. 'result' · 'cancel' · null(답장 없이 시간이 다 됨) */
  OSC.hold = async function (label, holdMs) {
    holding = true;
    asked = false;
    holdMark = OSC.xhrMark();
    try {
      return await keepSeat(label, holdMs);
    } finally {
      holding = false;
      OSC.send({ type: 'cancelOtp' });
    }
  };
})(OSC);
