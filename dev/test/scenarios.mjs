/*
 * 감시 · 신청 시나리오(화면은 사이트 탭 그대로, 서버와 텔레그램은 모의). 대시보드 화면은 ui.mjs.
 * 하나 = { name, title, seconds, …설정(rig.mjs 참고), check(log, api) → [[조건, 맞는가]] }
 */
import { BANDABI_CATALOG, BANDABI_URL, CATALOG, GROUPS, KAKAO, SITE, SITE_URL, wish } from './rig.mjs';

const TG = '텔레그램';
const ASK = /온 인증번호 6자리/;           // 봇이 인증번호를 묻는 글
/** 당사자 안내문(봇이 물을 때 끝에 붙는 복사 상자): 마감 시각 · 몇 번째 */
const RELAY = /^\[자동응답\] 예약대기중입니다\. 티펀코리아\(tifun\)으로부터 온 인증 메시지\[숫자 6자리\]를 공유해주세요\. 공유기한은 3분입니다\. (\d\d:\d\d)까지 공유해주셔야 합니다\((\d\/5)\)\n\(이 메시지의 응답은 운영자에게 알림이 가지 않습니다\)$/;
const DONE = /✅ 신청 완료/;
const STALL = /⏸ 감시가 멈췄습니다/;
const BACK = /▶️ 감시가 다시/;
const SEAT = /자리:/;                      // 자리가 있는 강습 표를 준 때
const B104 = /A150 B104/;
const within = (x, max) => x >= 0 && x <= max;   // NaN(일어나지 않음)은 맞지 않는 것으로
const done = (log) => ['신청 완료', log.count(TG, DONE) === 1];

// 서비스 워커에 더하는 코드
const note = (kind, expr) => `fetch('${SITE}/__ev', { method: 'POST', body: JSON.stringify({ kind: '${kind}', text: ${expr} }) })`;
/** sec 초 뒤에 실행. tabs = 사이트 탭들, edit(열쇠, 고치는 함수) */
const at = (sec, code) => `chrome.runtime.onInstalled.addListener(({ reason }) => { if (reason === 'install') setTimeout(async () => {
  const tabs = await chrome.tabs.query({ url: '${SITE}/sale/siteDetail/OCEANSIDE*' });
  const edit = async (key, fn) => { const got = await chrome.storage.local.get(key); await chrome.storage.local.set({ [key]: fn(got[key]) }); };
  ${code} }, ${sec * 1000}); });\n`;
/** sec 초에 열려 있는 오션사이드 탭 수를 「탭수」로 남긴다(「탭」은 화면이 보이는지) */
const tabsAt = (sec) => at(sec, note('탭수', 'String(tabs.length)'));
/** 자리를 잡은 뒤 감시를 넘길 새 탭을 열지 않는 사본(신청 탭 하나뿐일 때를 시험) */
const NO_SPARE = ['background.js', 'const t = await chrome.tabs.create({ url: OS.SITES[site].url, active: false, windowId: tab.windowId, index: tab.index + 1 }).catch(() => null);', 'const t = null;'];
/** 멈춤 확인을 1분마다 → 6초마다, 기준 90초 → 15초로 줄인 사본 */
const FAST = [['background.js', 'periodInMinutes: 1 }', 'periodInMinutes: 0.1 }'], ['background.js', 'Math.max(90, ', 'Math.max(14, ']];
const showWish = `${note('목록', "JSON.stringify((await chrome.storage.local.get('oceanside.wishes'))['oceanside.wishes'].map(({ id, enabled, status, note, fail, pausedUntil }) => ({ id, enabled, status, note, fail: fail && fail.n, rest: pausedUntil > Date.now() })))")};`;

/** 대시보드 「텔레그램」에 보일 실패 까닭이 적히면 남긴다 */
const showTg = `chrome.storage.onChanged.addListener((ch) => { const v = ch.tgError && ch.tgError.newValue; if (v) ${note('텔레그램오류', "v.what + ': ' + v.why")}; });\n`;

/** 봇이 물으면 sec 초 뒤 맞는 번호를 답장하고, 신청이 끝나면 마친다 */
const answer = (sec) => (api, e) => {
  if (e.kind !== TG) return;
  if (ASK.test(e.text)) setTimeout(() => api.say(api.otp), sec * 1000);
  if (DONE.test(e.text)) api.finish();
};

// ── 빠르기 ──────────────────────────────────────────────────
/** 자리가 있는 표를 준 때부터 강습을 누르기까지, 답장한 때부터 번호를 넣기까지 */
const quick = (log) => {
  const seat = log.at('표', SEAT);
  const said = log.at('답장');
  return [['자리가 보인 뒤 0.6초 안에 누름', within(log.at('신청확인', /./, seat) - seat, 0.6)], ['답장 뒤 0.6초 안에 번호를 넣음', within(log.at('번호칸', /./, said) - said, 0.6)], done(log)];
};
const speed = [
  { name: 'speed-front', title: '앞 탭 · 1지망에 자리', openAt: 25, on: answer(5), seconds: 90, check: quick },
  { name: 'speed-back', title: '뒤 탭 · 1지망에 자리', openAt: 25, hideAfter: 8, on: answer(20), seconds: 110, check: quick },
  { name: 'speed-second', title: '뒤 탭 · 2지망(다른 상품분류)에 자리', openAt: 25, hideAfter: 8, seed: { wishes: [wish('B101', '0530 초급'), wish('B104', '0930 연수', { id: 'w2' })] }, on: answer(20), seconds: 110, check: quick },
  {
    name: 'interval', title: '뒤 탭에서도 같은 표를 5초 간격으로 봄', openAt: Infinity, hideAfter: 8, seconds: 100,
    // 뒤 탭의 타이머는 크롬이 1초 단위로 올려 잡아 5초와 6초가 섞이고, 드물게 7초도 나온다
    check(log) { const g = log.gaps('표', B104, 15); const avg = g.reduce((a, b) => a + b, 0) / g.length; return [['평균 4.5~6초', avg >= 4.5 && avg <= 6.05], ['가장 긴 간격 7.3초 아래', Math.max(...g) < 7.3], ['가장 짧은 간격 3초 위', Math.min(...g) > 2.9]]; },
  },
];

// ── 인증번호 ────────────────────────────────────────────────
const otp = [
  {
    name: 'late', title: '인증 창이 열린 채 75초 뒤 답장', on: answer(75), seconds: 130, patches: [NO_SPARE],   // 다른 탭이 워커를 깨워 두지 않을 때도
    check: (log) => [['듣는 동안 워커가 꺼지지 않음', !log.count('폴링끊김') || log.at('폴링끊김') > log.at(TG, DONE)], done(log)],
  },
  // 워커가 30초 만에 꺼지는 사본(듣는 동안 저장소를 부르지 않게 고침): 알람이 다시 켜면 이어서 듣는가
  ...[['dead', '꺼져 있는 동안'], ['back', '되살아난 뒤']].map(([when, text]) => ({
    name: `resume-${when}`, title: `서비스 워커가 꺼졌다 켜짐 · 답장은 ${text}`, seconds: 170,
    patches: [
      ['background.js', '    const tg = await telegramConf();\n    if (!tg) break;\n    let updates;', '    const tg = globalThis.__tg || (globalThis.__tg = await telegramConf());\n    if (!tg) break;\n    let updates;'],
      ['background.js', "      await noteTg('답장 듣기', null);\n", ''],
      NO_SPARE,   // 감시를 이어받은 탭이 5초마다 말을 걸면 워커가 꺼지지 않는다
    ],
    on(api, e) {
      if (e.kind === '폴링끊김' && !api.cut) { api.cut = true; if (when === 'dead') setTimeout(() => api.say(api.otp), 1000); }
      if (e.kind === '폴링' && api.cut && when === 'back' && !api.said) { api.said = true; setTimeout(() => api.say(api.otp), 8000); }
      if (e.kind === TG && DONE.test(e.text)) api.finish();
    },
    check: (log) => [['워커가 꺼짐', log.count('폴링끊김') > 0], done(log)],
  })),
  {
    name: 'expire', title: '만료 → 못 쓰는 6자리 → 80초 조용 → 「다시」 → 새 번호', otpSeconds: 15, seconds: 180, worker: showTg,
    on(api, e) {
      if (e.kind !== TG) return;
      if (/인증 시간\(3분\)이 지났습니다/.test(e.text) && !api.step) { api.step = 1; setTimeout(() => api.say(api.otp), 3000); setTimeout(() => api.say('다시'), 83000); }
      if (/다시 보냈습니다\(2번째\)/.test(e.text) && api.step === 1) { api.step = 2; setTimeout(() => api.say(api.otp), 4000); }
      if (DONE.test(e.text)) api.finish();
    },
    check: (log) => [['쓸 수 없다는 안내 1번', log.count(TG, /방금 보낸 번호는 쓸 수 없습니다/) === 1], ['새 번호 안내 1번', log.count(TG, /다시 보냈습니다\(2번째\)/) === 1], ['번호는 2번만 받음', log.count('인증발송') === 2], ['새로 묻느라 끊긴 듣기를 실패로 적지 않음', log.count('텔레그램오류') === 0], done(log)],
  },
  // 사이트는 3분을 1초 타이머로 세는데, 크롬은 오래 뒤에 있는 탭의 타이머를 1분에 한 번만 깨운다 → 인증 창이 몇 시간도 열려 있고, 그동안 번호를 쓸 수 있다
  {
    name: 'long-open', title: '인증 창이 3분이 지나도 열려 있음(뒤 탭) → 3분에 저절로 새로 받고, 그 뒤에 온 답장(새 번호)으로 완료', otpSeconds: 3600, hideAfter: 8, on: answer(185), seconds: 215,
    check: (log) => [['3분에 저절로 1번 더 받음', log.count('인증발송') === 2 && log.count(TG, /3분 동안 답이 없어 인증번호를 다시 보냈습니다\(2번째\)/) === 1], done(log)],
  },
  {
    name: 'long-resend', title: '3분 안의 「다시」는 새로 받지 않고 온 번호를 기다림 → 3분이 지나면 저절로 새로 받음', otpSeconds: 3600, seconds: 60,
    patches: [['src/content/otp.js', 'const CODE_MS = 3 * 60 * 1000;', 'const CODE_MS = 12 * 1000;']],
    on(api, e) {
      if (e.kind !== TG) return;
      if (/다시 보냈습니다\(2번째\)/.test(e.text)) setTimeout(() => api.say(api.otp), 2000);
      else if (ASK.test(e.text) && !api.said) { api.said = true; setTimeout(() => api.say('다시'), 3000); }
      if (DONE.test(e.text)) api.finish();
    },
    check: (log) => [['3분 안에는 새로 받지 않음', log.count(TG, /새로 받지 않았습니다[\s\S]*저절로 새로 받습니다/) === 1], ['3분이 지나 저절로 새로 받음', log.count('인증발송') === 2 && log.count(TG, /3분 동안 답이 없어/) === 1], done(log)],
  },
  {
    name: 'auto-resend', title: '답이 없으면 3분마다 저절로 새로 받음(뒤 탭, 창이 열려 있음) → 5번에서 멈추고 5번째 번호로 완료', otpSeconds: 3600, seconds: 120,
    patches: [['src/content/otp.js', 'const CODE_MS = 3 * 60 * 1000;', 'const CODE_MS = 10 * 1000;']],
    on(api, e) {
      if (e.kind !== TG) return;
      if (/다시 보냈습니다\(5번째\)/.test(e.text)) setTimeout(() => api.say(api.otp), 15000);   // 5번째 뒤에는 3분이 지나도 더 받지 않는다
      if (DONE.test(e.text)) api.finish();
    },
    check: (log) => [['저절로 4번 더 받음(모두 5번)', log.count('인증발송') === 5 && log.count(TG, /3분 동안 답이 없어 인증번호를 다시 보냈습니다/) === 4],
      ['안내문도 n/5', log.count('복사', /\(5\/5\)/) === 1], done(log)],
  },
  {
    name: 'auto-expire', title: '인증 창이 3분 만료로 닫힘(앞 탭) → 기다리지 않고 저절로 새로 받음', otpSeconds: 10, seconds: 60,
    patches: [['src/content/otp.js', 'const CODE_MS = 3 * 60 * 1000;', 'const CODE_MS = 10 * 1000;']],
    on(api, e) {
      if (e.kind !== TG) return;
      if (/다시 보냈습니다\(2번째\)/.test(e.text)) setTimeout(() => api.say(api.otp), 2000);
      if (DONE.test(e.text)) api.finish();
    },
    check: (log) => [['저절로 1번 더 받음', log.count('인증발송') === 2 && log.count(TG, /3분 동안 답이 없어/) === 1], ['만료 안내 없이', log.count(TG, /인증 시간\(3분\)이 지났습니다/) === 0], done(log)],
  },
  {
    name: 'limit', title: '인증번호 5번을 다 쓴 뒤 「다시」 → 화면에서 직접 열고 답장', otpSeconds: 5, seconds: 200,
    on(api, e) {
      if (e.kind !== TG) return;
      if (/더 받을 수 없습니다/.test(e.text)) { api.hand = true; setTimeout(() => { api.cmd = "document.querySelector('#nextBtnForPayment2').click()"; }, 3000); }
      else if (/인증 시간\(3분\)이 지났습니다/.test(e.text)) setTimeout(() => api.say('다시'), 1500);
      else if (api.hand && ASK.test(e.text) && !api.said) { api.said = true; setTimeout(() => api.say(api.otp), 1500); }
      if (DONE.test(e.text)) api.finish();
    },
    check: (log) => [['저절로 5번 + 직접 1번', log.count('인증발송') === 6], ['더 받을 수 없다는 안내 1번', log.count(TG, /더 받을 수 없습니다/) === 1], done(log)],
  },
  {
    name: 'slow', title: '인증 발송의 답이 70초 늦음 → 늦게 열린 창에서 이어감', otpDelay: () => 70000, on: answer(3), seconds: 130,
    check: (log) => [['번호는 1번만 받음', log.count('인증발송') === 1], ['창이 열리지 않았다는 안내', log.count(TG, /창이 열리지 않았습니다/) === 1], done(log)],
  },
  {
    name: 'relay-note', title: '당사자 안내문(누르면 복사): 마감 시각 · 몇 번째(1/5 → 「다시」 → 2/5)', otpSeconds: 5, seconds: 90,
    on(api, e) {
      if (e.kind !== TG) return;
      if (/인증 시간\(3분\)이 지났습니다/.test(e.text) && !api.again) { api.again = true; setTimeout(() => api.say('다시'), 1500); }
      else if (/다시 보냈습니다\(2번째\)/.test(e.text)) setTimeout(() => api.say(api.otp), 1500);
      if (DONE.test(e.text)) api.finish();
    },
    check(log, api) {
      const opens = log.all('인증창', /열림/).map((x) => x.at);
      const asks = log.all(TG, ASK);
      const copies = log.all('복사');
      const hhmm = (sec) => { const d = new Date(api.t0 + sec * 1000); return [d.getHours(), d.getMinutes()].map((x) => String(x).padStart(2, '0')).join(':'); };
      // 마감 시각 = 인증 창이 열린 때 + 3분(분 아래 버림). 창이 열린 기록과 확장이 잰 때가 몇 초 다를 수 있다
      const ok = (c, n, open) => { const m = c && RELAY.exec(c.text); return !!m && m[2] === `${n}/5` && [-5, 5].some((s) => hhmm(open + 180 + s) === m[1]); };
      return [
        ['묻는 글마다 끝에 안내문 상자', asks.length === 2 && copies.length === 2 && asks.every((a, i) => a.text.endsWith(`\n${copies[i].text}`))],
        ['첫 안내문: 존댓말 그대로 · 마감 시각 · (1/5)', ok(copies[0], 1, opens[0])],
        ['「다시」 뒤: 새 마감 시각 · (2/5)', ok(copies[1], 2, opens[1])],
        done(log),
      ];
    },
  },
  {
    name: 'manual', title: '사람이 화면의 인증 창에 직접 입력', seconds: 60,
    on(api, e) {
      if (e.kind === '인증창' && e.text === '열림') setTimeout(() => { api.cmd = `document.getElementById('authNumber').value='${api.otp}';auth_modal.verify()`; }, 8000);
      if (e.kind === TG && DONE.test(e.text)) api.finish();
    },
    check: (log) => [['답장 없이', log.count('답장') === 0], done(log)],
  },
  {
    name: 'wrong', title: '틀린 번호 → 맞는 번호', seconds: 70,
    on(api, e) {
      if (e.kind !== TG) return;
      if (/맞지 않습니다/.test(e.text)) setTimeout(() => api.say(`번호는 ${api.otp} 입니다`), 3000);
      else if (ASK.test(e.text)) setTimeout(() => api.say(api.otp === '111111' ? '222222' : '111111'), 3000);
      if (DONE.test(e.text)) api.finish();
    },
    check: (log) => [['맞지 않는다는 안내 1번', log.count(TG, /맞지 않습니다/) === 1], done(log)],
  },
  {
    name: 'cancel', title: '「취소」 답장', seconds: 40, worker: at(32, showWish),
    on(api, e) { if (e.kind === TG && ASK.test(e.text)) setTimeout(() => api.say('취소'), 3000); },
    check: (log) => [['취소 알림', log.count(TG, /취소했습니다/) === 1], ['그 줄의 체크가 꺼짐', log.count('목록', /"enabled":false/) === 1], ['다시 들어가지 않음', log.count('입장') === 1], ['저장 안 함', log.count('예약저장') === 0]],
  },
  ...[['nobody', '답장이 없음', 8], ['nobody-open', '인증 창이 계속 열려 있는데 답장이 없음', 3600]].map(([name, title, otpSeconds]) => ({
    name, title: `${title} → 정한 시간 뒤 자리를 놓고 1분 뒤 다시`, otpSeconds, seed: { settings: { holdMin: 0.5 } }, seconds: 140,
    on(api, e) { if (e.kind === TG && /답장이 없어/.test(e.text)) api.left = true; if (e.kind === TG && api.left && ASK.test(e.text)) setTimeout(() => api.say(api.otp), 1000); if (e.kind === TG && DONE.test(e.text)) api.finish(); },
    check(log) { const left = log.at(TG, /30초|0.5분 동안 답장이 없어/); return [['자리를 놓는다는 알림', left > 0], ['화면을 새로 읽음', log.count('페이지', /읽음/) >= 2], ['1분쯤 쉬고 다시 들어감', within(log.at('입장', /./, left) - left, 80) && log.at('입장', /./, left) - left > 55], done(log)]; },
  })),
  {
    name: 'strange', title: '저장 직전에 처음 보는 확인창 → 「취소」로 답하고 알림 → 「다시」로 이어감', seconds: 90,
    page: "(()=>{const c=window.confirm;let n=0;window.confirm=(m)=>c(n++?m:'행사 안내를 받아 보시겠습니까?');})()",
    on(api, e) {
      if (e.kind !== TG) return;
      if (/처음 보는 확인창/.test(e.text)) setTimeout(() => api.say('다시'), 2000);
      else if (ASK.test(e.text)) setTimeout(() => api.say(api.otp), 2000);
      if (DONE.test(e.text)) api.finish();
    },
    check: (log) => [['확인창 글을 알림', log.count(TG, /행사 안내를 받아 보시겠습니까/) === 1], ['저장은 1번', log.count('예약저장') === 1], done(log)],
  },
];

// ── 신청하는 동안 대시보드에서 고침 ─────────────────────────
// 입장하면 감시는 새 탭이 이어받는다(페이지 2번째 읽음). 그만두면 신청 탭을 새로 읽어(3번째) 감시를 돌려받고 새 탭은 닫는다
const quit = (name, title, code, text) => ({
  name, title, seconds: 45, worker: at(20, code) + at(38, showWish) + tabsAt(39),
  on(api, e) { if (e.kind === '탭수') api.finish(); },
  check: (log) => [['입장했음', log.at('입장') < 20], ['그만뒀다는 알림', log.count(TG, text) === 1],
    ['신청 탭을 새로 읽음', log.count('페이지', /읽음/) === 3 && log.at('페이지', /읽음/, 20) < 26], ['감시를 넘겨받았던 새 탭은 닫음', (log.all('탭수')[0] || {}).text === '1'],
    ['다시 들어가지 않음', log.count('입장') === 1], ['저장 안 함', log.count('예약저장') === 0]],
});
const stopping = [
  quit('quit-off', '답장을 기다리는 중에 감시를 끔', "await edit('oceanside.settings', (s) => ({ ...s, monitoring: false }));", /감시를 꺼서 신청을 그만뒀습니다/),
  quit('quit-uncheck', '답장을 기다리는 중에 그 줄의 체크를 풂', "await edit('oceanside.wishes', (l) => l.map((w) => ({ ...w, enabled: false })));", /체크를 풀어서 신청을 그만뒀습니다/),
  quit('quit-delete', '답장을 기다리는 중에 그 줄을 지움', "await edit('oceanside.wishes', () => []);", /지워서 신청을 그만뒀습니다/),
];

// ── 실패하고 다시 ──────────────────────────────────────────
const CHECK = 'selectAvailableCntForEducationReserve';
const TWO = [wish('B104', '0930 연수'), wish('B101', '0530 초급', { id: 'w2' })];   // 같은 사람의 두 줄
const TWO_SEATS = ['B104|0930 연수', 'B101|0530 초급'];
const failing = [
  {
    name: 'save500', title: '첫 저장이 500(뒤 탭) → 바로 알림 → 1분 뒤 다시 신청해 완료', openAt: 20, hideAfter: 8, save: (n) => (n === 1 ? '500' : 1), on: answer(5), seconds: 160,
    check: (log) => [['오류를 1번 알림', log.count(TG, /저장 요청이 오류로 끝났습니다\(500\)/) === 1], ['저장 2번', log.count('예약저장') === 2], done(log)],
  },
  {
    name: 'save-lost', title: '저장은 됐는데 답만 오류(500) → 같은 사람의 다른 줄보다 먼저 다시 확인하고, 이미 예약됐으면 나머지는 대기', seed: { wishes: TWO }, seat: TWO_SEATS,
    save: (n) => (n === 1 ? '500' : 9), on: answer(2), seconds: 100, worker: at(95, showWish),
    check: (log) => [['2순위로 넘어가지 않음', log.count('입장', /B101/) === 0], ['이미 예약됐다고 알림', log.count(TG, /이미 예약되어 있다고/) === 1], ['나머지 줄은 대기', log.count('목록', /"id":"w2","status":"hold"/) === 1]],
  },
  { name: 'save9', title: '첫 저장 실패(-9) → 1분 뒤 다시 신청해 완료', save: (n) => (n === 1 ? -9 : 1), on: answer(3), seconds: 150, check: (log) => [['실패 알림', log.count(TG, /예약 등록에 실패/) === 1], done(log)] },
  {
    name: 'again', title: '입장하지 못하는 같은 실패가 이어짐 → 알림은 한 번', fail: (name) => (name === CHECK ? '500' : ''), seconds: 200, worker: at(195, showWish),
    check: (log) => [['실패 알림 1번', log.count(TG, /⚠️/) === 1], ['자리 발견 알림 1번', log.count(TG, /🟢/) === 1], ['그래도 다시 해 봄', log.count('목록', /"fail":[2-9]/) === 1]],
  },
  {
    name: 'tell-lost', title: '실패 알림을 보내지 못함 → 같은 실패가 이어질 때 다시 알림', fail: (name) => (name === CHECK ? '500' : ''), seconds: 75,
    patches: [['src/content/booking.js', 'const FAIL_PAUSE_MS = 60 * 1000;', 'const FAIL_PAUSE_MS = 12 * 1000;']],
    tgFail(n, text) { return /⚠️/.test(text) && (this.lost = (this.lost || 0) + 1) <= 3 ? '500' : ''; },
    check: (log) => [['나중에 1번 알림', log.count(TG, /⚠️/) === 1]],
  },
  {
    name: 'tell-lost-over', title: '정원 초과 알림을 보내지 못한 채 화면이 넘어감 → 다시 막힐 때 알림', seconds: 60,
    available() { this.last = this.last === 'Y' ? 'N' : (this.asked = (this.asked || 0) + 1) % 4 ? 'N' : 'Y'; return this.last; },   // 확인은 가끔 Y 인데 누르면 늘 N
    tgFail(n, text) { return /🔁/.test(text) && (this.lost = (this.lost || 0) + 1) <= 3 ? '500' : ''; },
    check: (log) => [['두 번 넘게 막힘', log.count('페이지', /읽음/) > 2], ['나중에 1번 알림', log.count(TG, /🔁/) === 1]],
  },
  {
    name: 'pick-again', title: '강습을 고를 때 사이트의 확인 요청이 두 번 500 → 그 단계만 다시 눌러 입장', seconds: 60, on: answer(2),
    fail(name) { return name === CHECK && (this.asked = (this.asked || 0) + 1) <= 2 ? '500' : ''; },
    check: (log) => [['12초 안에 입장', within(log.at('입장'), 12)], ['실패 알림 없음', log.count(TG, /⚠️/) === 0], done(log)],
  },
  {
    name: 'contest', title: '정원 초과(신청 중인 사람) → 쉬지 않고 물어 풀리면 바로 다시', available: (t) => (t < 50 ? 'N' : 'Y'), on: answer(2), seconds: 100,
    check(log) { const yes = log.at('신청확인', /Y$/); return [['막혔다는 알림 1번', log.count(TG, /🔁/) === 1], ['풀린 뒤 8초 안에 입장', within(log.at('입장') - yes, 8)], ['풀리기를 10초 안 간격으로 물음', Math.max(...log.gaps('신청확인', /N$/, 12)) < 10], done(log)]; },
  },
  {
    name: 'contest-slow-page', title: '정원 초과 뒤 사이트의 첫 화면이 늦게 오는 사이 다른 줄에 자리 → 그 이동을 멈추고 끝까지 신청', seed: { wishes: TWO }, seat: TWO_SEATS, openAt: 10,
    available: (t, code) => (code === 'B104' ? 'N' : 'Y'), slowPage: (k) => (k > 1 ? 12000 : 0), on: answer(8), seconds: 60,
    check: (log) => [['2순위 입장은 1번', log.count('입장', /B101/) === 1], ['도중에 화면이 바뀌지 않음', log.count('페이지', /읽음/) === 1], done(log)],
  },
  {
    name: 'contest-hang', title: '정원 초과로 막힌 줄의 신청 확인이 답하지 않는 사이 다른 줄에 자리 → 기다리지 않고 신청', seed: { wishes: TWO }, always: 'B104|0930 연수', seat: 'B101|0530 초급', openAt: 30,
    available: (t, code) => (code === 'B104' ? 'N' : 'Y'), fail: (name, code, t) => (name === CHECK && code === 'B104' && t > 20 ? 'hang' : ''), on: answer(2), seconds: 75,
    check(log) { const seat = log.at('표', /B101 · 자리/); return [['자리를 본 뒤 5초 안에 입장', within(log.at('입장', /B101/) - seat, 5)], done(log)]; },
  },
  {
    name: 'gone', title: '이동하는 사이 자리가 참 → 알리고 쉬지 않고 계속 봄', openAt: 25, seed: { wishes: [wish('B101', '0530 초급'), wish('B104', '0930 연수', { id: 'w2' })] }, seconds: 60,
    on(api, e) { if (e.kind === '표' && SEAT.test(e.text)) this.closeAt = e.at; },   // 감시가 한 번 본 바로 뒤에 자리가 없어진다
    check: (log) => [['그 사이 찼다는 알림 1번', log.count(TG, /💨/) === 1], ['들어가지 않음', log.count('입장') === 0], ['쉬지 않고 계속 봄', Math.max(...log.gaps('표', B104, 27)) < 9]],
  },
  {
    name: 'stale', title: '저장 실패 뒤 그 표가 계속 500 → 옛 자리로 다시 신청하지 않음', save: () => -9, on: answer(2), seconds: 120,
    fail(name, code) { return this.failed && name === 'selectSubProductListForClassLimit' && code === 'B104' ? '500' : ''; },
    check: (log) => [['신청은 1번만 시작', log.count(TG, /자리 발견/) === 1]],
  },
];
failing.at(-1).save = function () { this.failed = true; return -9; };

// ── 순서 · 모집 분류 ────────────────────────────────────────
const apps = ['가나다', '라마바', '사아자'].map((name, i) => ({ id: `a${i}`, name, phone: `0100000000${i}` }));
const [ADULT, CHILD] = GROUPS;
const childProducts = CATALOG.products.slice(0, 3);
const order = [
  {
    name: 'order', title: '1순위 자리 없음 · 2순위(다른 상품) · 3순위(1순위와 같은 상품) 자리 → 2순위부터', openAt: 15, seat: ['B101|0630 초급', 'B104|0930 연수'], seconds: 60,
    seed: { applicants: apps, wishes: [wish('B101', '0530 초급', { who: 'a0' }), wish('B104', '0930 연수', { id: 'w2', who: 'a1' }), wish('B101', '0630 초급', { id: 'w3', who: 'a2' })] },
    on(api, e) { if (e.kind === TG && /자리 발견/.test(e.text)) api.finish(1500); },
    check: (log) => [['2순위부터', /라마바/.test((log.all(TG, /자리 발견/)[0] || { text: '' }).text)]],
  },
  {
    name: 'other-group', title: '대시보드에서 어린이 모집을 보는 중에도 성인 모집의 희망 강습을 감시 · 신청', openAt: 20, seconds: 70, on: answer(2),
    seed: { catalog: { ...CATALOG, group: CHILD, products: childProducts, byGroup: { [ADULT.code]: { products: CATALOG.products, at: Date.now() } } }, settings: { watch: { [ADULT.code]: ['B102|중급'], [CHILD.code]: ['B103|고급'] } } },
    check: (log) => [['성인 모집에서 체크한 표도 받음', log.count('표', /A150 B102/) > 1], ['어린이 모집에서 체크한 표도 받음', log.count('표', /A151 B103/) > 1], ['체크하지 않은 표는 받지 않음', log.count('표', /A151 B10[12]|A150 B10[13]/) === 0], ['성인 모집으로 입장', log.count('입장', /^A150 B104/) === 1], done(log)],
  },
  {
    name: 'child-group', title: '모집 분류가 다른 두 줄: 같은 상품 · 같은 강습명이라도 그 줄의 모집으로 신청', openAt: 20, seat: 'A151|B101|0530 초급', seconds: 70, on: answer(2),
    seed: { catalog: { ...CATALOG, byGroup: { [CHILD.code]: { products: childProducts, at: Date.now() } } }, wishes: [wish('B101', '0530 초급'), wish('B101', '0530 초급', { id: 'w2', group: CHILD })] },
    check: (log) => [['어린이 모집으로 입장', log.count('입장', /^A151 B101/) === 1 && log.count('입장') === 1], done(log)],
  },
  {
    name: 'old-data', title: '예전 저장(사이트 이름 없는 열쇠, 모집 분류가 없는 목록, 설정 속 서랍 상태)을 옮겨 그대로 씀', openAt: 15, seconds: 60, on: answer(2),
    seed: { legacy: true, wishes: [wish('B104', '0930 연수', { group: null })], settings: { drawerOpen: false, drawerWidth: 500 } },
    worker: at(10, note('저장', "JSON.stringify(await chrome.storage.local.get(null), (k, v) => (k === 'catalog' || k === 'oceanside.catalog' ? (v && v.group && v.group.code) : v))")),
    check: (log) => {
      const got = JSON.parse((log.all('저장')[0] || { text: '{}' }).text);
      const mine = got['oceanside.settings'] || {};
      return [
        ['예전 열쇠는 없어짐', ['wishes', 'catalog', 'status', 'latest'].every((k) => !(k in got))],
        ['오션사이드 자리로 옮김', Array.isArray(got['oceanside.wishes']) && got['oceanside.catalog'] === CATALOG.group.code],
        ['감시 켜기는 사이트 설정으로', mine.monitoring === true && !('monitoring' in (got.settings || {}))],
        ['서랍 상태는 drawer 로', got.drawer && got.drawer.open === false && got.drawer.width === 500],
        ['모집 분류를 채움', (got['oceanside.wishes'] || [])[0] && got['oceanside.wishes'][0].groupCode === CATALOG.group.code],
        done(log)];
    },
  },
];

// ── 사이트가 느리거나 멈춤 ──────────────────────────────────
const TABLE = 'selectSubProductListForClassLimit';
const OLD_STAGE = ['src/content/stage.js', 'const STAGE_TTL_MS = 20 * 60 * 1000;', 'const STAGE_TTL_MS = 25 * 1000;'];   // 열어 둔 화면을 25초마다 새로 여는 사본
const trouble = [
  {
    name: 'fail-one', title: '다른 표 하나(B102)가 계속 500 · 70초에 1지망 자리', openAt: 70, seconds: 110, fail: (name, code) => (name === TABLE && code === 'B102' ? '500' : ''), on(api, e) { if (e.kind === '입장') api.finish(); },
    check(log) { return [['10초 안에 신청 시작', within(log.at('입장') - 70, 10)], ['오류 난 표는 간격을 늘림', log.count('표', /B102/) <= 5]]; },
  },
  {
    name: 'fail-first', title: '1지망 표가 계속 500 → 나머지는 평소대로', openAt: Infinity, seconds: 120, fail: (name, code) => (name === TABLE && code === 'B104' ? '500' : ''),
    check(log) { return [['나머지 표의 가장 긴 공백 8초 아래', Math.max(...log.gaps('표', /B101/)) < 8], ['미리 열기를 되풀이하지 않음', log.count('요청', /selectProductList/) <= 2]]; },
  },
  {
    name: 'hang-one', title: '다른 표 하나(B102)가 답하지 않음 · 80초에 1지망 자리', openAt: 80, seconds: 130, fail: (name, code) => (name === TABLE && code === 'B102' ? 'hang' : ''), on(api, e) { if (e.kind === '입장') api.finish(); },
    check(log) { return [['1지망 표의 가장 긴 공백 13초 아래', Math.max(...log.gaps('표', B104, 5, 80)) < 13], ['자리가 난 뒤 15초 안에 입장', within(log.at('입장') - 80, 15)], ['답하지 않는 표는 쉬게 둠', log.count('표', /B102/) <= 5]]; },
  },
  {
    name: 'hang-all', title: '20~75초 동안 모든 요청이 답하지 않음 → 풀리면 저절로 이어감', openAt: Infinity, seconds: 130, patches: FAST,
    fail(name, code, t) { if (t > 20 && code === 'B104') this.down = true; return this.down && t < 75 ? 'hang' : ''; },   // 바퀴의 첫 표부터 막는다(중간부터 막으면 앞의 표는 받은 것이 되어 멈춤 · 복구가 한 번 더 나온다)
    check(log) { return [['풀린 뒤 35초 안에 다시 봄', within(log.at('표', /\d$/, 75) - 75, 35)], ['멈춤 알림 1번', log.count(TG, STALL) === 1], ['복구 알림 1번', log.count(TG, BACK) === 1]]; },
  },
  {
    name: 'fail-all', title: '25~80초 동안 모든 표가 500 → 간격을 늘리고, 멈춤 · 복구를 한 번씩 알림', openAt: Infinity, seconds: 125, patches: FAST, fail: (name, code, t) => (name === TABLE && t > 25 && t < 80 ? '500' : ''),
    check(log) { return [['멈춤 알림 1번', log.count(TG, STALL) === 1], ['복구 알림 1번', log.count(TG, BACK) === 1], ['간격을 늘림', log.all('표', /B104.*500/).length <= 8]]; },
  },
  {
    name: 'not-table', title: '25~80초 동안 강습 표 대신 다른 화면(점검 안내 등)이 정상 응답으로 옴 → 감시한 것으로 치지 않고 알림', openAt: Infinity, seconds: 125, patches: FAST, fail: (name, code, t) => (name === TABLE && t > 25 && t < 80 ? '200' : ''),
    check: (log) => [['멈춤 알림 1번', log.count(TG, STALL) === 1], ['까닭을 알림', log.count(TG, /강습 표가 아닌/) === 1], ['복구 알림 1번', log.count(TG, BACK) === 1]],
  },
  ...['500', 'hang'].map((how) => ({
    name: `down-${how}`, title: `처음부터 모든 요청이 ${how === 'hang' ? '답하지 않음' : '500'}`, openAt: Infinity, seconds: 80, fail: () => how,
    patches: [['background.js', 'periodInMinutes: 1 }', 'periodInMinutes: 0.2 }'], FAST[1]],   // 세 번째 확인(36초)이 첫 바퀴가 시간 초과로 끝나는 30초보다 뒤에 오게
    check: (log) => [['멈춤 알림 1번', log.count(TG, STALL) === 1], ['까닭을 알림', log.count(TG, how === 'hang' ? /답이 없음/ : /응답 500/) === 1]],
  })),
  {
    name: 'stage-stuck', title: '미리 열어 두기가 막혀도(사이트 화면의 요청만 답하지 않음) 감시 · 신청은 이어짐', openAt: 45, seconds: 90, fail: (name, code, t) => (name === 'selectProductList' && t < 40 ? 'hang' : ''), on: answer(2),
    check(log) { return [['막힌 동안에도 5초 간격으로 봄', Math.max(...log.gaps('표', B104, 3, 45)) < 7], ['자리가 난 뒤 15초 안에 입장', within(log.at('입장') - 45, 15)], done(log)]; },
  },
  {
    name: 'stage-hang', title: '미리 열던 1지망 표가 답하지 않는 사이 2지망(다른 상품분류)에 자리 → 기다리지 않고 신청', openAt: 12, seat: 'B101|0530 초급', seconds: 90, on: answer(2),
    seed: { wishes: [wish('B104', '0930 연수'), wish('B101', '0530 초급', { id: 'w2' })] },
    fail(name, code) { const n = name === TABLE && code === 'B104' ? this.asked = (this.asked || 0) + 1 : 0; return n === 2 ? '500' : n === 3 ? 'hang' : ''; },   // 감시 1번 → 미리 열기(500) → 그 표만 다시 받기(답 없음)
    check(log) { const seat = log.at('표', SEAT); return [['자리가 보인 뒤 3초 안에 입장', within(log.at('입장', /B101/) - seat, 3)], done(log)]; },
  },
  {
    name: 'reload-stuck', title: '화면을 새로 여는 요청이 답하지 않는 사이 자리가 남 → 옛 화면으로 신청', openAt: 45, seconds: 100, hangPage: (k) => k > 1, on: answer(2),
    patches: [OLD_STAGE],
    check(log) { return [['새로 열려고 함', log.count('페이지', /답하지 않음/) >= 1], ['자리가 난 뒤 20초 안에 입장', within(log.at('입장') - 45, 20)], done(log)]; },
  },
];

// ── 감시가 멈췄는지 · 탭 ────────────────────────────────────
const blank = `location.href = '/__blank'`;
const LOST = /예약 화면이/;
const NO_SCRIPT = ['src/content/content.js', '\n  main();\n', '\n  if (document.body.children.length) main();\n'];   // 재운 탭의 빈 화면에서는 돌지 않는 사본(옛 크롬처럼)
const watch = [
  {
    name: 'closed', title: '사이트 탭을 닫음 → 알림 1 → 다시 엶 → 복구 1', openAt: Infinity, patches: FAST, hideAfter: 8, seconds: 90,
    worker: at(20, `await chrome.tabs.remove(tabs.map((t) => t.id)); await chrome.alarms.create('다시열기', { when: Date.now() + 45000 });`)
      + `chrome.alarms.onAlarm.addListener((a) => { if (a.name === '다시열기') chrome.tabs.create({ url: '${SITE_URL}' }); });\n`,
    check: (log) => [['멈춤 알림 1번', log.count(TG, STALL) === 1], ['까닭: 탭이 닫힘', log.count(TG, /닫혔거나/) === 1], ['복구 알림 1번', log.count(TG, BACK) === 1]],
  },
  {
    // 새 크롬은 재운 탭에 같은 주소의 빈 화면을 남기고, 확장 스크립트는 거기서도 돈다
    name: 'asleep', title: '크롬이 탭을 재움 → 화면을 저절로 다시 열고, 자리가 나면 신청', openAt: 40, patches: FAST, hideAfter: 8, seconds: 80, worker: at(20, 'await chrome.tabs.discard(tabs[0].id);'), on: answer(2),
    check: (log) => [['10초 안에 다시 엶', within(log.at('페이지', /2번째 읽음/) - 20, 10)], ['멈춤 알림 없음', log.count(TG, STALL) === 0], ['자리가 난 뒤 8초 안에 입장', within(log.at('입장') - 40, 8)], done(log)],
  },
  {
    name: 'asleep-still', title: '재운 탭에서 스크립트가 돌지 않음 → 워커가 새로 열어 저절로 이어감', openAt: Infinity, hideAfter: 8, seconds: 70, patches: [...FAST, NO_SCRIPT], worker: at(20, 'await chrome.tabs.discard(tabs[0].id);'),
    check: (log) => [['30초 안에 다시 엶', within(log.at('페이지', /2번째 읽음/) - 20, 30)], ['이어서 감시', log.count('표', B104) > 8 && log.at('표', B104, 60) < 70], ['멈춤 알림 없음', log.count(TG, STALL) === 0]],
  },
  {
    name: 'asleep-dead', title: '재운 탭이 깨워지지 않음 → 알림 1 → 누르면 복구 1', openAt: Infinity, hideAfter: 8, seconds: 90,
    patches: [...FAST, NO_SCRIPT, ['background.js', 'if (tab && !held && (asleep(tab) || broken)) await', 'if (tab && broken) await']],
    worker: at(20, 'await chrome.tabs.discard(tabs[0].id);') + at(65, 'await chrome.tabs.update(tabs[0].id, { active: true });'),
    check: (log) => [['멈춤 알림 1번', log.count(TG, STALL) === 1], ['까닭: 탭을 재움', log.count(TG, /재웠습니다/) === 1], ['복구 알림 1번', log.count(TG, BACK) === 1]],
  },
  {
    name: 'frozen', title: '답장을 기다리는 탭을 크롬이 얼림 → 새로 열지 않고 알리기만(붙잡은 자리를 놓지 않게)', hideAfter: 8, on: answer(45), seconds: 75,
    patches: [...FAST, ['background.js', 'const tabs = fresh ? [] : await siteTabs(site);', 'const tabs = fresh ? [] : (await siteTabs(site)).map((t) => ({ ...t, frozen: true }));'], NO_SPARE],
    check: (log) => [['화면을 그대로 둠', log.count('페이지', /읽음/) === 1], ['탭을 재웠다고 알림', log.count(TG, /재웠습니다/) === 1], done(log)],
  },
  {
    name: 'bad-page', title: '화면을 새로 여는 때 사이트가 오류 화면을 줌 → 저절로 다시 열고 신청', openAt: 110, seconds: 150, badPage: (k) => (k === 2 || k === 3 ? '502' : ''), on: answer(2), patches: [OLD_STAGE],
    check(log) { const bad = log.at('페이지', /오류 화면/); const back = log.at('페이지', /4번째 읽음/) - bad; return [['그동안에도 감시', Math.max(...log.gaps('표', B104, 3, 100)) < 9], ['두 번째는 1분 쉬고', back > 55 && back < 75], ['자리가 난 뒤 15초 안에 입장', within(log.at('입장') - 110, 15)], ['걱정할 알림 없음', log.count(TG, LOST) === 0], done(log)]; },
  },
  {
    name: 'bad-page-seat', title: '화면이 계속 오류인데 자리가 남 → 알리고 15초마다 새로 열어, 열리면 신청', openAt: 45, seconds: 130, badPage: (k, t) => (t > 10 && t < 80 ? '502' : ''), on: answer(2), patches: [OLD_STAGE],
    // 입장한 뒤에는 감시를 넘겨받을 새 탭이 열리므로(페이지 읽음) 간격은 입장 전까지만 본다
    check: (log) => [['새로 여는 간격 14~25초', log.gaps('페이지', /./, 45, log.at('입장')).every((g) => g > 14 && g < 25)], ['자리를 알림 1번', log.count(TG, /🟢[^]*예약 화면이 열리지 않아/) === 1], ['열린 뒤 바로 신청', within(log.at('입장') - 80, 25)], done(log)],
  },
  {
    name: 'no-button', title: '사이트가 바뀌어 「예약하기」가 없음 → 되풀이해 새로 열지 않고, 못 한다고 알림', openAt: 45, seconds: 100,
    patches: [['background.js', 'const LOST_LONG_MS = 5 * 60 * 1000;', 'const LOST_LONG_MS = 20 * 1000;']],
    page: "document.querySelectorAll('[onclick*=startRes]').forEach((b) => b.remove())",
    check: (log) => [['감시는 이어짐', Math.max(...log.gaps('표', B104, 5, 46)) < 9 && log.at('신청확인', /./, 80) < 100], ['신청할 수 없다고 알림 1번', log.count(TG, /⚠️[^]*열리지 않습니다/) === 1], ['자리가 나면 알림 1번', log.count(TG, /🟢[^]*예약 화면이 열리지 않아/) === 1], ['새로 연 것은 2번까지', log.count('페이지') <= 3]],
  },
  {
    name: 'offline-page', title: '화면을 새로 여는 때 연결이 끊겨 크롬의 오류 화면이 뜸 → 저절로 다시 엶', openAt: Infinity, seconds: 100, badPage: (k, t) => (t > 10 && t < 55 ? 'cut' : ''), patches: [...FAST, OLD_STAGE],
    check(log) { const back = log.at('표', /./, 55) - 55; return [['연결된 뒤 10초 안에 이어서 봄', within(back, 10)], ['까닭을 알림 1번', log.count(TG, STALL) === 1 && log.count(TG, /연결하지 못했습니다/) === 1], ['복구 알림 1번', log.count(TG, BACK) === 1]]; },
  },
  {
    name: 'takeover', title: '감시 탭이 다른 주소로 감 → 남은 사이트 탭이 이어받음', openAt: Infinity, patches: FAST, siteTabAfter: 10, seconds: 60, page: (k) => (k === 1 ? `setTimeout(() => __p('사람', '다른 주소로').then(() => { ${blank}; }), 25000)` : ''),
    check(log) { const left = log.at('사람'); return [['8초 안에 이어받음', within(log.at('표', /./, left + 0.5) - left, 8)], ['멈춤 알림 없음', log.count(TG, STALL) === 0]]; },
  },
  {
    name: 'sleep-takeover', title: '감시 탭이 잠듦 → 남은 사이트 탭이 이어받음', openAt: Infinity, patches: FAST, siteTabAfter: 10, seconds: 55,
    worker: at(25, `const status = (await chrome.storage.local.get('oceanside.status'))['oceanside.status']; await chrome.tabs.discard(status.runnerTab); ${note('사람', "'감시 탭을 재움'")};`),
    check(log) { const left = log.at('사람'); return [['8초 안에 이어받음', within(log.at('표', /./, left + 0.5) - left, 8)], ['멈춤 알림 없음', log.count(TG, STALL) === 0]]; },
  },
  {
    name: 'off', title: '감시를 끄면 알람이 없어지고 알리지 않음', openAt: Infinity, patches: FAST, hideAfter: 8, seconds: 62,
    worker: at(20, "await edit('oceanside.settings', (s) => ({ ...s, monitoring: false }));") + at(24, `await chrome.tabs.remove(tabs.map((t) => t.id)); ${note('알람', "String((await chrome.alarms.getAll()).length)")};`),   // 그 뒤로는 워커도 꺼진다
    check: (log) => [['남은 알람 없음', log.count('알람', /^0$/) === 1], ['멈춤 알림 없음', log.count(TG, STALL) === 0]],
  },
  { name: 'hold', title: '답장을 기다리는 60초 동안 멈춤 알림 없음', patches: FAST, hideAfter: 8, seconds: 80, check: (log) => [['입장했음', log.count('입장') === 1], ['멈춤 알림 없음', log.count(TG, STALL) === 0]] },
  { name: 'no-catalog', title: '강습 목록 없이 감시를 켬', patches: FAST, seed: { catalog: null }, seconds: 45, check: (log) => [['멈춤 알림 1번', log.count(TG, STALL) === 1], ['까닭: 강습 목록', log.count(TG, /강습 목록이 없습니다/) === 1]] },
  { name: 'page-stuck', title: '사이트 첫 화면이 바깥 스크립트를 기다리다 멈춤', openAt: Infinity, patches: FAST, hideAfter: 8, hangJquery: true, seconds: 45, check: (log) => [['멈춤 알림 1번', log.count(TG, STALL) === 1], ['까닭: 응답하지 않음', log.count(TG, /응답하지 않습니다/) === 1]] },
  {
    name: 'update', title: '감시 중에 확장을 새로 읽음 → 탭이 새로 읽히고 이어서 감시', openAt: Infinity, seconds: 60, worker: at(20, 'chrome.runtime.reload();'),
    check: (log) => [['화면을 새로 읽음', log.count('페이지', /읽음/) === 2], ['10초 안에 이어서 봄', within(log.at('표', /./, 21) - 20, 12)]],
  },
  {
    name: 'update-booking', title: '답장을 기다리는 중에 확장을 새로 읽음 → 화면을 건드리지 않음', seconds: 45, worker: at(20, 'chrome.runtime.reload();'),
    // 페이지: 처음(1), 입장하며 감시를 넘겨받은 새 탭(2), 그 탭이 새 확장으로 다시 읽힘(3). 신청 탭은 그대로
    check: (log) => [['입장했음', log.at('입장') < 20], ['신청 탭 화면은 그대로 둠', log.count('페이지', /읽음/) === 3],
      ['자리를 붙잡은 신청인을 다시 신청하지 않음', log.count('입장') === 1]],
  },
];

// ── 텔레그램 ────────────────────────────────────────────────
const telegram = [
  {
    name: 'tg-retry', title: '텔레그램이 두 번 실패 → 다시 보내 빠짐없이 감', tgFail: (n) => (n <= 2 ? ['500', 'cut'][n - 1] : ''), on: answer(3), seconds: 60,
    check: (log) => [['실패 2번', log.count('전송실패') === 2], ['자리 발견도 감', log.count(TG, /자리 발견/) === 1], done(log)],
  },
  {
    name: 'old-cancel', title: '앞 신청에 답장한 「취소」 → 다음 신청을 시작할 때 텔레그램이 잠깐 끊겨도 다시 읽지 않음', seed: { wishes: TWO }, seat: TWO_SEATS, seconds: 60,
    updatesFail: (b, api) => b.offset === -1 && api.log.count('답장') > 0,
    on(api, e) {
      if (e.kind !== TG) return;
      if (ASK.test(e.text)) { const text = api.asked ? '' : '취소'; api.asked = true; setTimeout(() => api.say(text || api.otp), 3000); }
      if (DONE.test(e.text)) api.finish();
    },
    check: (log) => [['취소는 1번', log.count(TG, /취소했습니다/) === 1], done(log)],
  },
];

// ── 여러 사이트 ─────────────────────────────────────────────
// 반다비 줄은 「A126|상품|강습명」(반다비의 모집 코드). 저장은 bandabi.* 자리에
const BANDABI_SEAT = 'A126|B102|0700초급';
const bandabiSeed = (more = {}) => ({ 'bandabi.settings': { monitoring: true }, 'bandabi.catalog': BANDABI_CATALOG, 'bandabi.wishes': [wish('B102', '0700초급', { id: 'b1', site: 'BANDABI' })], ...more });
/** 두 사이트가 함께 물을 때 사이트마다 맞는 번호로 sec 초 뒤 답장한다. 완료가 2번 오면 마친다.
 *  style — reply: 그 물음 메시지에 「답장」으로, prefix: 앞에 사이트 이름을 붙여, plain: 둘 다 물은 뒤 아무 표시 없이 한 번 보내 보고
 *  봇이 어느 것인지 물으면 그때 「답장」으로 */
const answerEach = (sec, style = 'reply') => (api, e) => {
  if (e.kind !== TG) return;
  const asks = api.asks || (api.asks = {});
  const reply = (key) => api.say(api.otpOf[key], undefined, asks[key]);
  if (ASK.test(e.text)) {
    const key = /^\[반다비\]/.test(e.text) ? 'bandabi' : 'oceanside';
    asks[key] = api.msgId;   // 방금 보낸 이 물음
    if (style === 'reply') setTimeout(() => reply(key), sec * 1000);
    if (style === 'prefix') setTimeout(() => api.say(`${key === 'bandabi' ? '반다비' : '오션'} ${api.otpOf[key]}`), sec * 1000);
    if (style === 'plain' && asks.bandabi && asks.oceanside && !api.plain) { api.plain = true; setTimeout(() => api.say(api.otpOf.bandabi), sec * 1000); }
  }
  if (style === 'plain' && /어느 것인지 모릅니다/.test(e.text)) setTimeout(() => { reply('bandabi'); setTimeout(() => reply('oceanside'), 1500); }, sec * 1000);
  if (DONE.test(e.text) && api.log.count(TG, DONE) >= 2) api.finish();
};
/** 신청인마다 받은 번호를 sec 초 뒤 그 물음 메시지에 「답장」으로. 「탭수」 기록이 오면 마친다 */
const answerByName = (sec) => (api, e) => {
  if (e.kind === '탭수') api.finish();
  if (e.kind !== TG || !ASK.test(e.text)) return;
  const [, name] = e.text.match(/🔐 (\S+) · /) || [];
  const id = api.msgId;
  setTimeout(() => api.say(api.otpBy[name], undefined, id), sec * 1000);
};
const two = [{ id: 'a0', name: '가나다', phone: '01000000000' }, { id: 'a1', name: '라마바', phone: '01000000001' }];
const four = [...two, { id: 'a2', name: '사아자', phone: '01000000002' }, { id: 'a3', name: '차카타', phone: '01000000003' }];
const FOUR_SEATS = ['B104|0930 연수', 'B101|0630 초급', 'B102|0730 중급', 'B103|0830 고급'];
const sameSite = [
  {
    name: 'same-site-two', title: '한 사이트 두 신청인: 첫 신청이 답장을 기다리는 동안 새 탭이 감시해 둘째도 입장 → 번호를 각자에, 끝나면 탭 하나',
    seat: ['B104|0930 연수', 'B101|0630 초급'], seatAt: { 'B104|0930 연수': 15, 'B101|0630 초급': 25 }, seconds: 90, on: answerByName(20), worker: tabsAt(72),
    seed: { applicants: two, wishes: [wish('B104', '0930 연수', { who: 'a0' }), wish('B101', '0630 초급', { id: 'w2', who: 'a1' })] },
    check: (log) => [
      ['감시는 이어짐', Math.max(...log.gaps('표', /./, 15, 55)) < 9],
      ['첫 신청이 기다리는 동안 둘째 입장', log.count('입장') === 2 && log.at('입장', /B101/) < log.at('답장')],
      ['둘째 물음에 답장 방법을 붙임', log.count(TG, /기다리는 신청이 2개/) === 1],
      ['다른 신청의 번호를 넣지 않음', log.count(TG, /맞지 않습니다/) === 0],
      ['신청 완료 2번', log.count(TG, DONE) === 2],
      ['끝나면 사이트 탭 하나', (log.all('탭수')[0] || {}).text === '1'],
    ],
  },
  {
    name: 'book-max', title: '한 사이트 네 신청인에 함께 자리 → 셋까지 함께 입장하고, 넷째는 하나가 끝난 뒤에',
    seat: FOUR_SEATS, openAt: 15, seconds: 115, on: answerByName(25), worker: tabsAt(100),
    seed: { applicants: four, wishes: FOUR_SEATS.map((s, i) => wish(s.split('|')[0], s.split('|')[1], { id: `w${i}`, who: `a${i}` })) },
    check: (log) => [
      ['셋은 함께 입장', log.count('입장') === 4 && log.all('입장').slice(0, 3).every((e) => e.at < log.at(TG, DONE))],
      ['넷째는 하나가 끝난 뒤에', log.at('입장', /B103/) > log.at(TG, DONE)],
      // 신청이 끝나 10초 뒤 닫힐 탭을 감시 탭으로 깨우면, 그 10초 동안 아무도 감시하지 않고 그 탭도 닫히지 않고 남는다
      ['넷째가 입장한 뒤에도 감시가 이어짐', (() => {
        const d = log.at('입장', /B103/);
        const t = [d, ...log.all('표').map((e) => e.at).filter((x) => x > d && x <= 95)];
        return t.length > 1 && Math.max(...t.slice(1).map((x, i) => x - t[i])) < 9;
      })()],
      ['다른 신청의 번호를 넣지 않음', log.count(TG, /맞지 않습니다/) === 0],
      ['신청 완료 4번', log.count(TG, DONE) === 4],
      ['끝나면 사이트 탭 하나', (log.all('탭수')[0] || {}).text === '1'],
    ],
  },
  {
    name: 'closed-booking', title: '답장을 기다리는 신청 탭을 사람이 닫음 → 감시하던 탭이 그 신청을 다시 시작',
    openAt: 15, seconds: 70, worker: at(30, 'await chrome.tabs.remove(tabs[0].id);'),
    on(api, e) {
      if (e.kind !== TG) return;
      if (ASK.test(e.text) && (api.asks = (api.asks || 0) + 1) === 2) setTimeout(() => api.say(api.otp), 2000);
      if (DONE.test(e.text)) api.finish();
    },
    check: (log) => [['다시 입장', log.count('입장') === 2 && log.at('입장', /./, 30) < 45], ['닫힌 탭에 답장을 주지 않음', log.count(TG, /응답하지 않습니다/) === 0], done(log)],
  },
  {
    name: 'same-person', title: '같은 신청인의 두 줄에 함께 자리 → 하나만 신청(다른 탭이 감시해도 그 사람은 고르지 않음)',
    seat: ['B104|0930 연수', 'B101|0630 초급'], openAt: 15, seconds: 70, worker: at(55, showWish),
    on: (api, e) => { if (e.kind === '목록') api.finish(); else if (e.kind === TG && ASK.test(e.text)) setTimeout(() => api.say(api.otp), 20000); },
    seed: { wishes: [wish('B104', '0930 연수'), wish('B101', '0630 초급', { id: 'w2' })] },
    check: (log) => {
      const list = JSON.parse((log.all('목록')[0] || { text: '[]' }).text);
      return [['입장은 1번', log.count('입장') === 1], ['그동안에도 감시', Math.max(...log.gaps('표', /./, 15, 40)) < 9],
        ['둘째 줄은 대기로', (list.find((w) => w.id === 'w2') || {}).status === 'hold'], done(log)];
    },
  },
];

/** 두 사이트가 거의 함께 입장해 둘 다 인증번호를 기다림 */
const together = (name, title, style, more = []) => ({
  name, title, urls: [SITE_URL, BANDABI_URL], seat: ['B104|0930 연수', BANDABI_SEAT], openAt: 20, seconds: 120, on: answerEach(2, style), seed: bandabiSeed(),
  check: (log) => [['오션 표를 받음', log.count('표', /^A150 /) > 3], ['반다비 표를 받음', log.count('표', /^A126 /) > 3],
    ['두 곳 다 입장', log.count('입장', /^A150 B104 /) === 1 && log.count('입장', /^A126 B102 /) === 1],
    ['다른 신청의 번호를 넣지 않음', log.count(TG, /맞지 않습니다/) === 0], ...more.map((f) => f(log)), ['신청 완료 2번', log.count(TG, DONE) === 2]],
});
const sites = [
  {
    name: 'bandabi-book', title: '반다비: 감시 · 입장 · 인증 · 저장(알림 앞에 [반다비])', urls: [BANDABI_URL], seat: BANDABI_SEAT, openAt: 15, seconds: 75, on: answer(2),
    seed: { site: 'bandabi', wishes: [wish('B102', '0700초급', { id: 'b1', site: 'BANDABI' })], catalog: BANDABI_CATALOG },
    check: (log) => [['반다비 표를 받음', log.count('표', /^A126 B10[23]/) > 0], ['반다비로 입장', log.count('입장', /^A126 B102 /) === 1],
      ['반다비로 저장', log.count('예약저장', /^A126 B102 이름 있음 · 연락처 있음 → 1/) === 1], ['알림 앞에 [반다비]', log.all(TG, /자리 발견|신청 완료/).every((e) => /^\[반다비\] /.test(e.text))], done(log)],
  },
  together('two-sites', '오션 · 반다비를 함께 감시 → 둘 다 입장해 함께 기다리고, 물음 메시지에 「답장」한 번호를 그 신청에', 'reply'),
  together('two-prefix', '둘 다 기다릴 때 앞에 사이트 이름을 붙인 번호(「반다비 123456」)를 그 사이트 신청에', 'prefix'),
  together('two-plain', '둘 다 기다릴 때 표시 없는 번호 → 쓰지 않고 어느 신청인지 물음, 「답장」으로 다시 보내면 씀', 'plain',
    [(log) => ['어느 것인지 한 번 물음', log.count(TG, /어느 것인지 모릅니다/) === 1]]),
];

// ── 카톡 중계 ───────────────────────────────────────────────
// 신청인이 운영자 카톡으로 보낸 번호. 중계 프로그램(relay/host.mjs, 크롬 네이티브 메시징) 대신 모의 서버(/__kakao)가 api.kakao 로 넣은 글을 준다(KAKAO 사본)
const MOM = '엄마';   // 신청인 홍길동이 운영자 카톡에 보이는 이름
const kakaoSeed = (on = true) => ({ applicants: [{ id: 'a1', name: '홍길동', phone: '01000000000', kakao: MOM }], settings: { kakao: { on } } });
const VIA = /카카오톡\(엄마\)으로 온 번호를 넣습니다/;
const opened = (e) => e.kind === '인증창' && e.text === '열림';
const kakao = [
  {
    name: 'kakao-relay', title: '카톡 중계: 신청인이 카톡으로 보낸 번호를 저절로 넣음(창이 열리기 전 글 · 다른 사람 글은 넣지 않음)', seconds: 90, patches: [KAKAO], seed: kakaoSeed(),
    on(api, e) {
      if (opened(e) && !api.kk) {
        api.kk = true;
        api.kakao(MOM, '111111', { ago: 30 });   // 창이 열리기 전에 보낸 번호(지난 신청 것)
        setTimeout(() => api.kakao('김철수', '222222'), 2000);   // 다른 사람
        setTimeout(() => api.kakao(MOM, `인증번호 [${api.otp}] 입니다`), 4000);
      }
      if (e.kind === TG && DONE.test(e.text)) api.finish();
    },
    check: (log) => [['🔐 물음에 카톡 중계 안내', log.count(TG, /📲 카톡 중계: 「엄마」/) >= 1], ['카톡 번호를 넣었다고 알림', log.count(TG, VIA) === 1],
      ['번호는 한 번만 넣음(앞 글 · 다른 사람 글은 넣지 않음)', log.count('번호칸', /^6자리/) === 1], ['텔레그램 답장 없이', log.count('답장') === 0], done(log)],
  },
  {
    name: 'kakao-wrong', title: '카톡 중계: 틀린 번호 → 다시 물음, 같은 틀린 번호가 대화 원문으로 다시 들어와도 넣지 않고 맞는 번호로 완료', seconds: 90, patches: [KAKAO], seed: kakaoSeed(),
    on(api, e) {
      if (opened(e) && !api.kk) { api.kk = true; setTimeout(() => api.kakao(MOM, '000000'), 2000); }
      if (e.kind === TG && /인증번호가 맞지 않습니다/.test(e.text) && !api.kk2) {
        api.kk2 = true;
        api.kakao(MOM, '000000', { source: 'kakaotalk' });
        setTimeout(() => api.kakao(MOM, api.otp), 5000);
      }
      if (e.kind === TG && DONE.test(e.text)) api.finish();
    },
    check: (log) => [['틀렸다고 한 번 다시 물음', log.count(TG, /인증번호가 맞지 않습니다/) === 1], ['번호는 두 번만 넣음', log.count('번호칸', /^6자리/) === 2], done(log)],
  },
  {
    name: 'kakao-off', title: '카톡 중계를 끄면 카톡 번호를 넣지 않고 중계 프로그램도 부르지 않음(텔레그램 답장으로 완료)', seconds: 90, patches: [KAKAO], seed: kakaoSeed(false),
    on(api, e) {
      if (opened(e) && !api.kk) { api.kk = true; setTimeout(() => api.kakao(MOM, api.otp), 1000); }
      if (e.kind === TG && ASK.test(e.text) && !api.said) { api.said = true; setTimeout(() => api.say(api.otp), 10000); }
      if (e.kind === TG && DONE.test(e.text)) api.finish();
    },
    check: (log, api) => [['중계 프로그램을 부르지 않음', !api.kakaoPolls], ['카톡 중계 안내 · 알림 없음', log.count(TG, /📲|카카오톡\(엄마\)/) === 0],
      ['텔레그램 답장 번호만 넣음', log.count('번호칸', /^6자리/) === 1 && log.at('번호칸', /^6자리/) > log.at('답장')], done(log)],
  },
  {
    name: 'kakao-missing', title: '카톡 중계 프로그램이 등록되지 않았으면 텔레그램으로 한 번 알리고, 텔레그램 답장으로 완료', seconds: 90, seed: kakaoSeed(), on: answer(8),
    patches: [['background.js', 'let relayCall = nativeCall;', "let relayCall = async () => { throw new Error('Specified native messaging host not found.'); };"]],
    check: (log) => [['한 번만 알림', log.count(TG, /⚠️ 카톡 중계: 카톡 중계 프로그램이 등록되지 않았습니다/) === 1], done(log)],
  },
  {
    name: 'kakao-two', title: '카톡 중계 · 같은 사람이 두 사이트에서 기다림: 표시 없는 카톡 번호는 넣지 않고 물음, 둘 다 기다릴 때 「반다비」가 든 글은 반다비에',
    urls: [SITE_URL, BANDABI_URL], seat: ['B104|0930 연수', BANDABI_SEAT], openAt: 20, seconds: 150, patches: [KAKAO], seed: bandabiSeed(kakaoSeed()),
    on(api, e) {
      if (e.kind !== TG) return;
      const asks = api.asks || (api.asks = {});
      if (ASK.test(e.text)) asks[/^\[반다비\]/.test(e.text) ? 'bandabi' : 'oceanside'] = api.msgId;
      if (asks.bandabi && asks.oceanside && !api.kk) { api.kk = true; setTimeout(() => api.kakao(MOM, api.otpOf.oceanside), 2000); }
      if (/어느 신청에 넣을지 몰라/.test(e.text) && !api.kk2) { api.kk2 = true; setTimeout(() => api.kakao(MOM, `반다비 인증번호 ${api.otpOf.bandabi}`), 1000); }   // 오션은 아직 기다림
      if (/^\[반다비\] ✅/.test(e.text)) setTimeout(() => api.say(api.otpOf.oceanside, undefined, asks.oceanside), 1000);   // 그 뒤 운영자가 오션 물음에 「답장」으로
      if (DONE.test(e.text) && api.log.count(TG, DONE) >= 2) api.finish();
    },
    check: (log) => [['두 곳 다 입장', log.count('입장', /^A150 B104 /) === 1 && log.count('입장', /^A126 B102 /) === 1],
      ['표시 없는 카톡 번호는 넣지 않고 물음', log.count(TG, /어느 신청에 넣을지 몰라 넣지 않았습니다/) === 1],
      ['오션이 기다리는 동안 「반다비」가 든 카톡 번호는 반다비에', log.count(TG, /^\[반다비\] 카카오톡\(엄마\)으로 온 번호를 넣습니다/) === 1 && log.at(TG, /^\[반다비\] 카카오톡/) < log.at(TG, /^\[오션\] ✅/)],
      ['다른 신청의 번호를 넣지 않음', log.count(TG, /맞지 않습니다/) === 0], ['신청 완료 2번', log.count(TG, DONE) === 2]],
  },
];

export default [...speed, ...otp, ...stopping, ...failing, ...order, ...trouble, ...watch, ...telegram, ...sites, ...sameSite, ...kakao];
