/*
 * 감시 · 신청 시나리오(화면은 사이트 탭 그대로, 서버와 텔레그램은 모의). 대시보드 화면은 ui.mjs.
 * 하나 = { name, title, seconds, …설정(rig.mjs 참고), check(log, api) → [[조건, 맞는가]] }
 */
import { BANDABI_CATALOG, BANDABI_URL, CATALOG, GROUPS, KAKAO, KAKAO_CALL, SITE, SITE_URL, W, wish } from './rig.mjs';

const TG = '텔레그램';
const ASK = /온 인증번호 6자리/;           // 봇이 인증번호를 묻는 글
/** 당사자 안내문(봇이 물을 때 끝에 붙는 복사 상자): 마감 시각 · 몇 번째 */
const RELAY = /^\[자동응답\] 예약대기중입니다\. 티펀코리아\(tifun\)으로부터 온 인증 메시지\[숫자 6자리\]를 공유해주세요\. 공유기한은 3분입니다\. (\d\d:\d\d)까지 공유해주셔야 합니다\((\d\/5)\)\n\(이 메시지의 응답은 운영자에게 알림이 가지 않습니다\)$/;
const DONE = /✅ 신청 완료/;
const UNCLEAR = /방금 보낸 글은 쓰지 않았습니다/;   // 「다시」 · 「취소」에 다른 말이 붙어 쓰지 않고 되묻는 글
const STALL = /⏸ 감시가 멈췄습니다/;
const BACK = /▶️ 감시가 다시/;
const SEAT = /자리:/;                      // 자리가 있는 강습 표를 준 때
const B104 = /A150 B104/;
const within = (x, max) => x >= 0 && x <= max;   // NaN(일어나지 않음)은 맞지 않는 것으로
const done = (log) => ['신청 완료', log.count(TG, DONE) === 1];
/** 「정원 초과」로 막힌 때들: 사이트가 첫 화면으로 돌아가기(페이지를 다시 읽음) 바로 앞(2초 안)의 신청 확인 N. 그런 N 이 없는 읽기는 NaN.
 *  신청 확인의 N 을 모두 세면 감시가 물어서 받은 N 까지 막힌 것으로 센다 */
const blockedAt = (log) => {
  const no = log.all('신청확인', /N$/).map((e) => e.at);
  return log.all('페이지', /읽음/).slice(1).map((p) => no.filter((t) => t <= p.at && t > p.at - 2).pop() ?? NaN);
};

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
const NO_SPARE = [W.tabs, 'const t = await chrome.tabs.create({ url: OS.SITES[site].url, active: false, windowId: tab.windowId, index: tab.index + 1 }).catch(() => null);', 'const t = null;'];
/** 멈춤 확인을 1분마다 → 6초마다, 기준 90초 → 15초로 줄인 사본 */
const FAST = [[W.tabs, 'periodInMinutes: 1 }', 'periodInMinutes: 0.1 }'], [W.tabs, 'Math.max(90, ', 'Math.max(14, ']];
const showWish = `${note('목록', "JSON.stringify((await chrome.storage.local.get('oceanside.wishes'))['oceanside.wishes'].map(({ id, enabled, status, note, fail, pausedUntil }) => ({ id, enabled, status, note, fail: fail && fail.n, rest: pausedUntil > Date.now() })))")};`;

/** 감시 상태에 오류 글(대시보드 「감시」 아래에 보이는 것)이 적히면 「감시오류」로 남긴다 */
const showPollError = `chrome.storage.onChanged.addListener((ch) => { const s = ch['oceanside.status']; const v = s && s.newValue && s.newValue.lastError; if (v && v !== (s.oldValue || {}).lastError) ${note('감시오류', 'v')}; });\n`;
/** 시험이 api.cmd 에 글을 넣으면(일이 일어난 때에 맞춰) 워커에서 code 를 한 번 실행한다. 신청 화면이 뜨지 않는 시험에서만 쓴다(신청 화면도 api.cmd 를 받아 간다) */
const onCmd = (code) => `const cmdTimer = setInterval(async () => { const c = await fetch('${SITE}/__cmd?booking=1').then((r) => r.text()).catch(() => ''); if (!c) return; clearInterval(cmdTimer); ${code} }, 200);\n`;
/** 강습 표 차례만 도는 사본(신청 확인 차례 없이). 기억해 둔 자리를 강습 표 차례가 어떻게 다루는지 볼 때 */
const TABLES_ONLY = ['src/content/watch.js', 'const live = turn++ % 2 === 1 ? liveRows(active(st)) : [];', 'const live = [];'];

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
      [W.telegram, '    const tg = await telegramConf();\n    if (!tg) { await sleep(5000); continue; }', '    const tg = globalThis.__tg || (globalThis.__tg = await telegramConf());\n    if (!tg) { await sleep(5000); continue; }'],
      [W.telegram, "      await noteTg('답장 듣기', null);\n", ''],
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
  {
    // 번호를 넘긴 뒤에는 그 탭이 다시 물을 때까지 답장을 쌓아 두기만 한다. 저장의 답을 기다리는 동안 온 「취소」는 쓸 수 없으므로 그렇다고 알린다
    name: 'busy-cancel', title: '번호를 넣고 예약 저장의 답을 기다리는 중에 온 「취소」 → 쓰지 못한다고 바로 알리고, 예약은 그대로 끝냄',
    save: () => new Promise((r) => setTimeout(() => r(1), 12000)), seconds: 60,
    on(api, e) {
      if (e.kind !== TG) return;
      if (ASK.test(e.text) && !api.said) { api.said = true; setTimeout(() => api.say(api.otp), 2000); }
      if (/받았습니다\. 입력합니다/.test(e.text)) setTimeout(() => api.say('취소'), 3000);
      if (DONE.test(e.text)) api.finish();
    },
    check: (log) => [['앞 답장을 쓰는 중이라고 1번 알림', log.count(TG, /앞 답장을 쓰는 중/) === 1], ['취소하지 않음', log.count(TG, /취소했습니다/) === 0], done(log)],
  },
  {
    name: 'cmd-words', title: '다른 말이 붙은 「취소」 · 번호가 붙은 「취소」는 쓰지 않고 되물음 → 「다시 보냅니다 123456」은 번호로', seconds: 70,
    on(api, e) {
      if (e.kind !== TG) return;
      if (ASK.test(e.text) && !api.step) { api.step = 1; setTimeout(() => api.say('취소하지 말고 기다려 주세요'), 3000); }
      else if (UNCLEAR.test(e.text) && api.step === 1) { api.step = 2; setTimeout(() => api.say(`취소 ${api.otp}`), 2000); }
      else if (UNCLEAR.test(e.text) && api.step === 2) { api.step = 3; setTimeout(() => api.say(`다시 보냅니다 ${api.otp}`), 2000); }
      if (DONE.test(e.text)) api.finish();
    },
    check: (log) => [['쓰지 않았다고 2번 되물음', log.count(TG, UNCLEAR) === 2], ['취소하지 않음', log.count(TG, /취소했습니다/) === 0 && log.count('입장') === 1],
      ['번호를 새로 받지 않음', log.count('인증발송') === 1], done(log)],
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
const PAIR = [{ id: 'a0', name: '가나다', phone: '01000000000' }, { id: 'a1', name: '라마바', phone: '01000000001' }];   // 두 사람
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
    // 사이트는 저장의 답이 JSON 이 아니면 아무 알림도 띄우지 않고 처음 화면으로 돌아간다(요청은 오류 없이 끝난다)
    name: 'save-html', title: '인증 뒤 저장의 답이 알아볼 수 없는 화면(점검 안내 등) → 기다리지 않고 바로 알림(이미 예약됐을 수 있음), 인증번호를 새로 받지 않음',
    save: () => 'html', seconds: 50,
    on(api, e) {
      if (e.kind !== TG) return;
      if (ASK.test(e.text) && !api.said) { api.said = true; setTimeout(() => api.say(api.otp), 2000); }
      if (/알아볼 수 없는 답/.test(e.text)) api.finish(4000);
    },
    check(log) {
      const saved = log.at('예약저장');
      return [['저장한 뒤 10초 안에 알림', within(log.at(TG, /저장 요청이 알아볼 수 없는 답으로 끝났습니다/) - saved, 10)], ['사이트에서 확인하라고 함', log.count(TG, /이미 예약됐는지 사이트에서도 확인/) === 1],
        ['인증번호를 새로 받지 않음', log.count('인증발송') === 1],
        // 저장을 보내기 전에 확장이 「확인」으로 답한 확인창은 결과가 아니다(그 글이 붙으면 「사이트에서 확인」 안내가 목록 메모에서 잘린다)
        ['확장이 답한 확인창 글을 사이트 알림으로 붙이지 않음', log.count(TG, /사이트 알림: \[확인창\]/) === 0]];
    },
  },
  {
    name: 'save-hang', title: '인증 뒤 저장 요청이 답하지 않음 → 정한 시간 뒤 알림(이미 예약됐을 수 있음). 인증 창이 닫힌 것으로 보고 자리를 붙잡은 채 기다리지 않음',
    save: () => 'hang', seconds: 60, patches: [['src/content/otp.js', 'const SAVE_MS = 10 * 60 * 1000;', 'const SAVE_MS = 15 * 1000;']],
    on(api, e) {
      if (e.kind !== TG) return;
      if (ASK.test(e.text) && !api.said) { api.said = true; setTimeout(() => api.say(api.otp), 2000); }
      if (/예약 저장의 답이 오지 않았습니다/.test(e.text)) api.finish(6000);
    },
    check(log) {
      const told = log.at(TG, /동안 예약 저장의 답이 오지 않았습니다/);
      return [['답이 오지 않았다고 알림', log.count(TG, /동안 예약 저장의 답이 오지 않았습니다/) === 1], ['사이트에서 확인하라고 함', log.count(TG, /이미 예약됐는지 사이트에서도 확인/) === 1],
        ['인증 창이 닫혔다고 하지 않음', log.count(TG, /인증 창이 닫혔습니다|3분 동안 답이 없어/) === 0], ['인증번호를 새로 받지 않음', log.count('인증발송') === 1],
        ['그만둔 뒤 화면을 새로 엶(남은 요청을 끊음)', within(log.at('페이지', /읽음/, told) - told, 5)]];
    },
  },
  {
    // 저장의 답을 정한 시간(여기서는 10초)까지 기다리다 그만둔 뒤에도 그 요청은 그 화면에 남는다. 화면을 그대로 쓰면 뒤늦게 온 답(여기서는 38초 뒤의 「완료」)이
    // 그때 그 화면에서 하고 있는 다른 사람 줄의 결과로 읽힌다(번호도 넣지 않은 줄이 「신청 완료」). 그만둘 때 화면을 새로 열어 그 요청을 끊는지 본다
    name: 'save-late', title: '저장의 답이 그만둔 뒤에 옴 → 그만둘 때 화면을 새로 열어, 늦은 답이 그 뒤에 신청하는 다른 사람 줄의 결과로 적히지 않음',
    seat: ['B104|0930 연수', 'B101|0630 초급'], seatAt: { 'B101|0630 초급': 22 }, seconds: 70,
    seed: { applicants: PAIR, wishes: [wish('B104', '0930 연수', { who: 'a0' }), wish('B101', '0630 초급', { id: 'w2', who: 'a1' })] },
    save: () => new Promise((r) => setTimeout(() => r(1), 38000)),
    patches: [['src/content/otp.js', 'const SAVE_MS = 10 * 60 * 1000;', 'const SAVE_MS = 10 * 1000;'], NO_SPARE],   // 탭 하나: 그만둔 그 탭이 감시 · 다음 신청을 이어서 한다
    on(api, e) {
      if (e.kind === TG && ASK.test(e.text) && !api.said) { api.said = true; setTimeout(() => api.say(api.otp), 2000); }   // 첫 물음에만 답한다
      if (e.kind === '예약저장') api.finish(6000);   // 늦은 답을 준 뒤 6초 더 본다
    },
    check(log) {
      const told = log.at(TG, /동안 예약 저장의 답이 오지 않았습니다/);
      return [['답이 오지 않았다고 1번 알림', log.count(TG, /동안 예약 저장의 답이 오지 않았습니다/) === 1],
        ['그만둔 뒤 화면을 새로 엶(남은 요청을 끊음)', within(log.at('페이지', /읽음/, told) - told, 5)],
        ['늦은 답이 오기 전에 둘째 줄에 입장', log.at('입장', /B101/) > told && log.at('입장', /B101/) < log.at('예약저장')],
        ['번호를 넣지 않은 둘째 줄을 완료로 적지 않음', log.count(TG, DONE) === 0], ['저장은 한 번만 보냄', log.count('예약저장') === 1]];
    },
  },
  {
    // 쉬는 시간(여기서는 10초)은 같은 실패가 두 번 이어질 때까지 그대로, 세 번째부터 2배씩: 10 · 10 · 20초.
    // 저장이 번번이 「예약 등록에 실패」로 끝나게 해 입장 → 답장 → 실패를 되풀이한다(입장한 뒤의 실패는 늘 알리므로 알림마다 쉬는 시간을 볼 수 있다)
    name: 'fail-rest', title: '같은 실패가 이어짐 → 쉬는 시간을 늘리고(세 번째부터 2배씩), 알림에는 실제로 쉬는 시간을 적음', save: () => -9, seconds: 130,
    patches: [['src/content/booking.js', 'const FAIL_PAUSE_MS = 60 * 1000;', 'const FAIL_PAUSE_MS = 10 * 1000;']],
    on(api, e) {
      if (e.kind === TG && ASK.test(e.text)) setTimeout(() => api.say(api.otp), 2000);
      if (e.kind === '입장' && (api.entered = (api.entered || 0) + 1) >= 4) api.finish(1000);
    },
    check(log) {
      const told = log.all(TG, /⚠️[^]*예약 등록에 실패/).map((e) => e.text);
      const saved = log.all('예약저장').map((e) => e.at);
      const entered = log.all('입장').map((e) => e.at);
      const rest = (k) => entered[k + 1] - saved[k];   // k번째 실패부터 다음 입장까지
      return [['실패할 때마다 알림(입장한 뒤라 늘 알림)', told.length >= 3], ['첫 두 번은 10초 뒤라고 알림', told.slice(0, 2).every((t) => /10초 뒤 처음부터 다시 신청합니다/.test(t))],
        ['세 번째는 20초 뒤라고 알림', /20초 뒤 처음부터 다시 신청합니다. 같은 까닭으로 3번째라 더 오래 쉽니다/.test(told[2] || '')],
        ['첫 두 번은 10초 넘게 쉼', rest(0) >= 10 && rest(1) >= 10], ['세 번째는 20초 넘게 쉼', rest(2) >= 20]];
    },
  },
  {
    // 신청 확인은 Y 인데 누르면 N: 풀렸다고 해서 들어가 보면 또 막힌다. 처음 두 번은 바로 다시, 세 번째부터 10 · 20 · 40초(최대 1분) 쉬고 다시 묻는다
    name: 'contest-rest', title: '신청 확인은 되는데 누르면 정원 초과가 이어짐 → 두 번까지는 바로 다시, 세 번째부터 쉬는 시간을 늘림',
    available() { this.last = this.last === 'N' ? 'Y' : 'N'; return this.last; }, seconds: 110,
    // 막힌 횟수는 사이트가 첫 화면으로 돌아간 횟수로 센다. 감시가 그 줄을 한 번 더 물으면(아래 contest-rest-late) Y · N 의 차례가 바뀌어 감시도 N 을 받는다
    on(api, e) { if (e.kind === '페이지' && /읽음/.test(e.text) && (api.pages = (api.pages || 0) + 1) >= 6) api.finish(); },
    check(log) {
      const t = blockedAt(log);
      const gap = t.slice(1).map((x, i) => x - t[i]);
      return [['다섯 번 막힘', t.length >= 5], ['막혔다는 알림 1번', log.count(TG, /🔁/) === 1], ['세 번째 뒤에는 10초 넘게 쉼', gap[2] >= 10], ['네 번째 뒤에는 20초 넘게 쉼', gap[3] >= 20]];
    },
  },
  {
    // 「정원 초과」 알림을 받으면 막힌 기록(막힌 때 · 이어진 횟수 · 쉬는 시간)을 워커에 적어 달라고 하고, 사이트는 곧바로 첫 화면으로 넘어간다(답을 기다리지 못한다).
    // 저장이 늦어도(컴퓨터가 바쁠 때) 새 화면의 감시는 워커의 답을 받은 뒤에 목록을 읽고, 워커는 부탁받은 고치기를 마친 뒤에 답한다(content.js · background.js 의 isRunner).
    // 그러지 않으면 막힌 기록이 없는 목록으로 첫 바퀴를 돌아, 신청 확인(Y)을 받지 않고 곧바로 다시 들어가 본다(이 시험에서는 그 신청의 확인이 Y 가 되어 입장해 버린다)
    name: 'contest-late', title: '정원 초과로 막힌 기록이 늦게 저장됨 → 새 화면이 그 기록을 본 뒤에 돌아, 신청 확인(Y)을 받고서야 다시 들어감',
    available() { this.last = this.last === 'N' ? 'Y' : 'N'; return this.last; }, seconds: 40,
    patches: [['src/shared/store.js', 'if (patch && Object.keys(patch).length) await local.set(patch);', 'if (patch && Object.keys(patch).length) { await new Promise((r) => setTimeout(r, 300)); await local.set(patch); }']],
    on(api, e) { if (e.kind === '페이지' && /읽음/.test(e.text) && (api.pages = (api.pages || 0) + 1) >= 4) api.finish(); },
    check(log) {
      const t = blockedAt(log);
      const yn = log.all('신청확인').filter((e) => e.at <= t[2]).map((e) => e.text.slice(-1)).join('');
      return [['세 번 막힘', t.length >= 3], ['막힐 때마다 신청 확인(Y)을 받고서 다시 들어감', yn === 'NYNYN'], ['입장하지 않음', log.count('입장') === 0]];
    },
  },
  {
    // 워커가 그 부탁을 늦게 다루면(여기서는 쉬는 시간이 든 부탁을 1초 뒤에야 다룬다) 워커의 답을 받고 읽어도 옛 목록이다. 새 화면의 첫 바퀴는
    // 쉬는 줄을 쉬지 않는 줄로 알고 한 번 묻는다. 신청은 시작하기 직전에 목록을 다시 읽으므로(booking.js) 쉬는 동안에는 시작하지 않는다
    name: 'contest-rest-late', title: '정원 초과가 이어지는데 워커가 쉬는 시간을 늦게 적음(새 화면이 옛 목록으로 돎) → 그 줄을 한 번 묻지만 쉬는 동안 신청하지 않음',
    available() { this.last = this.last === 'N' ? 'Y' : 'N'; return this.last; }, seconds: 60,
    patches: [['background.js', "case 'patchWish': await OSS.patchWish(", "case 'patchWish': if (msg.patch && msg.patch.pausedUntil) await new Promise((r) => setTimeout(r, 1000)); await OSS.patchWish("]],
    on(api, e) { if (e.kind === '페이지' && /읽음/.test(e.text) && (api.pages = (api.pages || 0) + 1) >= 5) api.finish(); },
    check(log) {
      const t = blockedAt(log);
      return [['네 번 막힘', t.length >= 4], ['세 번째로 막힌 뒤 쉬는 줄을 한 번 물음(늦게 저장된 탓)', log.all('신청확인').some((e) => e.at > t[2] + 0.5 && e.at < t[2] + 9)],
        ['그래도 세 번째 뒤에는 10초 넘게 쉼', t[3] - t[2] >= 10]];
    },
  },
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
    check(log) { const yes = log.at('신청확인', /Y$/); return [['막혔다는 알림 1번', log.count(TG, /🔁/) === 1], ['풀린 뒤 8초 안에 입장', within(log.at('입장') - yes, 8)], ['풀리기를 매 바퀴 물음(가장 긴 간격 7.5초 아래)', Math.max(...log.gaps('신청확인', /N$/, 12)) < 7.5], ['풀린 뒤 7초 안에 알아챔', within(yes - 50, 7)], done(log)]; },
  },
  {
    // 막혔던 줄의 표에서 자리가 없어졌다가 다시 보이면, 남은 표를 다 본 뒤가 아니라 그 표를 본 바로 다음 조회로 신청 확인을 묻는다
    name: 'contest-again', title: '정원 초과로 막힌 줄의 자리가 표에서 없어졌다가 다시 남 → 그 표를 본 바로 뒤에 신청 확인을 묻고, 풀렸으면 바로 신청', seconds: 100,
    available(t) { return t >= (this.backAt ?? Infinity) ? 'Y' : 'N'; },
    on(api, e) {
      if (!api.began) { api.began = true; this.openAt = 0; this.closeAt = undefined; this.backAt = undefined; }
      // 막힌 뒤(25초 뒤)에 자리가 표에서 없어지고, 45초 뒤에 다시 난다(이때부터 신청 확인도 Y)
      if (e.at > 25 && !this.closeAt && !this.backAt) this.closeAt = e.at;
      if (e.at > 45 && !this.backAt && e.kind === '표' && /^A150 B10[123]/.test(e.text)) { this.backAt = e.at; this.openAt = e.at; this.closeAt = Infinity; }
      answer(2)(api, e);
    },
    check(log) {
      const seen = log.at('표', /^A150 B104 · 자리/, 45);   // 다시 난 자리를 본 때
      return [['막혔다는 알림 1번', log.count(TG, /🔁/) === 1], ['자리가 다시 보인 뒤 2.2초 안에 신청 확인', within(log.at('신청확인', /Y$/, seen) - seen, 2.2)],
        ['3.5초 안에 입장', within(log.at('입장', /./, seen) - seen, 3.5)], done(log)];
    },
  },
  {
    name: 'contest-slow-page', title: '정원 초과 뒤 사이트의 첫 화면이 늦게 오는 사이 다른 줄에 자리 → 그 이동을 멈추고 끝까지 신청', seed: { wishes: TWO }, seat: TWO_SEATS, openAt: 10,
    available: (t, code) => (code === 'B104' ? 'N' : 'Y'), slowPage: (k) => (k > 1 ? 12000 : 0), on: answer(8), seconds: 60,
    // 1순위에서 자리를 보고 나머지 표를 미룬 바퀴였으므로, 막힌 뒤의 다음 바퀴는 신청 확인 차례여도 강습 표를 본다(두 바퀴 뒤가 아니라)
    check: (log) => [['2순위 입장은 1번', log.count('입장', /B101/) === 1], ['도중에 화면이 바뀌지 않음', log.count('페이지', /읽음/) === 1],
      // 2순위 자리는 막히기 전에 먼저 봤을 수도 있다(자리가 두 표를 받는 사이에 열리면 2순위 표에서 먼저 보이고, 1순위 표를 다시 본 뒤 1순위부터 신청한다).
      // 그래서 막힌 뒤에 처음 본 때로 잰다
      ['막힌 뒤 다음 바퀴에 2순위 표를 봄(9.2초 안)', within(log.at('표', /B101 · 자리/, log.at(TG, /🔁/)) - log.at(TG, /🔁/), 9.2)], done(log)],
  },
  {
    name: 'contest-hang', title: '정원 초과로 막힌 줄의 신청 확인이 답하지 않는 사이 다른 줄에 자리 → 기다리지 않고 신청', seed: { wishes: TWO }, always: 'B104|0930 연수', seat: 'B101|0530 초급', openAt: 30,
    available: (t, code) => (code === 'B104' ? 'N' : 'Y'), fail: (name, code, t) => (name === CHECK && code === 'B104' && t > 20 ? 'hang' : ''), on: answer(2), seconds: 75,
    // 막힌 줄은 그 바퀴를 시작하며 이미 물었고 답이 없었다. 자리를 본 뒤에 같은 줄을 또 묻고 기다리지 않는다(기다리면 3초가 더 든다)
    check(log) { const seat = log.at('표', /B101 · 자리/); return [['자리를 본 뒤 2.5초 안에 입장', within(log.at('입장', /B101/) - seat, 2.5)], done(log)]; },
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
    // 조회를 1초씩 띄우므로, 2순위 표에서 자리를 본 때에는 1순위 표를 본 지 1초가 지나 있다. 그 사이 1순위에도 자리가 났는지 다시 보고 정해야 한다
    name: 'order-fresh', title: '1순위 표를 본 바로 뒤에 1 · 2순위(같은 사람)의 자리가 함께 남 → 2순위 표에서 자리를 봐도 1순위 표를 다시 보고 1순위부터',
    seed: { wishes: TWO }, seat: TWO_SEATS, openAt: Infinity, seconds: 60,
    on(api, e) {
      if (!api.began) { api.began = true; this.openAt = Infinity; }
      if (e.kind === '표' && /^A150 B104/.test(e.text) && e.at > 12 && this.openAt === Infinity) this.openAt = e.at;   // 1순위 표(자리 없음)를 준 바로 뒤에 두 자리가 함께 난다
      if (e.kind === '입장') api.finish(1500);
    },
    check(log) { const seat = log.at('표', SEAT); return [['1순위부터 입장', /B104/.test((log.all('입장')[0] || { text: '' }).text)], ['자리가 보인 뒤 1초 안에 입장', within(log.at('입장') - seat, 1)]]; },
  },
  {
    name: 'order-fresh-live', title: '정원 초과로 막힌 1 · 2순위(같은 사람)가 1순위의 신청 확인을 받은 바로 뒤에 함께 풀림 → 2순위가 풀린 것을 봐도 1순위를 다시 묻고 1순위부터',
    seed: { wishes: TWO }, always: TWO_SEATS, seconds: 90,
    available(t) { return t >= (this.yesAt ?? Infinity) ? 'Y' : 'N'; },
    on(api, e) {
      if (!api.began) { api.began = true; this.yesAt = undefined; }
      // 두 줄이 모두 막힌 뒤(30초 뒤), 1순위의 신청 확인에 N을 준 바로 뒤에 둘 다 풀린다
      if (e.kind === '신청확인' && /B104 \S+ N$/.test(e.text) && e.at > 30 && this.yesAt === undefined) this.yesAt = e.at;
      if (e.kind === '입장') api.finish(1500);
    },
    check: (log) => [['두 줄 모두 막혔었음', log.count('신청확인', /B104 \S+ N$/) > 1 && log.count('신청확인', /B101 \S+ N$/) > 0], ['1순위부터 입장', /B104/.test((log.all('입장')[0] || { text: '' }).text)]],
  },
  {
    // 기억해 둔 표의 자리만으로는 신청을 시작하지 않는다: 꺼 두었던 줄을 켜면(쉬는 시간이 끝난 때 · 다른 탭의 신청이 끝난 때도 같다) 그 줄의 자리는 「새로 보인」 것이 아니라
    // 전에 본 것이다. 그 표를 차례대로 다시 본 뒤에 정해야 한다. 강습 표 차례만 도는 사본으로 본다(신청 확인 차례에는 그 줄을 신청 확인으로 다시 묻는다)
    name: 'order-old', title: '꺼 둔 2순위 줄을 켬 · 그 표의 자리는 감시가 마지막으로 본 바로 뒤에 없어짐 → 기억해 둔 자리로 신청을 시작하지 않고 표를 다시 봄',
    seed: { wishes: [wish('B104', '0930 연수'), wish('B101', '0530 초급', { id: 'w2', enabled: false })] }, seat: 'B101|0530 초급', seconds: 45, patches: [TABLES_ONLY],
    worker: onCmd(`const key = 'oceanside.wishes'; await chrome.storage.local.set({ [key]: (await chrome.storage.local.get(key))[key].map((w) => ({ ...w, enabled: true })) }); ${note('켬', "'2순위 줄'")};`),
    on(api, e) {
      if (!api.began) { api.began = true; this.closeAt = undefined; }
      // 감시가 그 표(자리 있음)를 본 바로 뒤에 자리가 없어지고, 줄을 켠다
      if (e.kind === '표' && /^A150 B101 · 자리/.test(e.text) && e.at > 15 && !this.closeAt) { this.closeAt = e.at; api.cmd = 'on'; }
    },
    check(log) {
      const on = log.at('켬');
      return [['줄을 켰음', on > 0], ['켠 뒤 그 표를 다시 봄', log.at('표', /^A150 B101/, on) > 0], ['기억해 둔 자리로 신청을 시작하지 않음', log.count(TG, /자리 발견/) === 0 && log.count(TG, /💨/) === 0]];
    },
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
    // 희망 강습 없이 체크만 한 표뿐일 때: 답하지 않는 표 하나 때문에 그 바퀴를 통째로 놓친 것으로 치지 않는다(그러면 전체 간격이 늘고, 그 표가 쉬는 시간은 늘지 않는다)
    name: 'hang-only', title: '희망 강습 없이 체크만 한 표 3개 · 하나(B101)가 답하지 않음 → 나머지 표는 그대로 보고, 답하지 않는 표만 쉬는 시간을 늘림', openAt: Infinity, seconds: 85,
    seed: { wishes: [] }, worker: showPollError, fail: (name, code) => (name === TABLE && code === 'B101' ? 'hang' : ''),
    check(log) {
      const tries = log.gaps('표', /^A150 B101/);
      return [['한 바퀴를 통째로 놓친 것으로 치지 않음', log.count('감시오류', /하나도 받지 못했습니다/) === 0], ['받지 못한 표가 있다고 적음', log.count('감시오류', /1개를 받지 못해/) > 0],
        ['나머지 표는 계속 봄(가장 긴 공백 18초 아래)', Math.max(...log.gaps('표', /^A150 B102/, 10)) < 18], ['답하지 않는 표는 쉬는 시간이 늘어남', tries.length >= 2 && tries.at(-1) > tries[0] + 5]];
    },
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
    patches: [[W.tabs, 'periodInMinutes: 1 }', 'periodInMinutes: 0.2 }'], FAST[1]],   // 세 번째 확인(36초)이 첫 바퀴가 시간 초과로 끝나는 30초보다 뒤에 오게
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
    // 누르기 전에 보낸 요청(여기서는 화면을 읽을 때 보낸 것)이 누른 뒤에 오류로 끝나도, 지금 누른 단계의 요청이 실패한 것이 아니다.
    // 사이트의 목록 요청(/company/select…)은 화면을 처음부터 열 때 끊으므로(os-abort), 끊기지 않는 다른 주소로 본다: 강습을 누르고 1.5초 뒤 오류로 끝난다
    name: 'aside-fail', title: '강습을 누르기 전에 보낸 다른 요청이 누른 뒤에 오류로 끝남 → 그 단계를 다시 누르지 않고 입장', openAt: 15, seconds: 70, on: answer(2),
    page: "var x=new XMLHttpRequest();x.open('POST','/company/zzSlowNotice');x.send();",
    fail(name) { return name === 'zzSlowNotice' ? new Promise((r) => { (this.slow = this.slow || []).push(() => r('500')); }) : ''; },
    available() { setTimeout(() => (this.slow || []).splice(0).forEach((end) => end()), 1500); return new Promise((r) => setTimeout(() => r('Y'), 4000)); },
    check: (log) => [['강습은 한 번만 누름(신청 확인 1번)', log.count('신청확인') === 1], ['입장도 한 번', log.count('입장') === 1], ['실패 알림 없음', log.count(TG, /⚠️/) === 0], done(log)],
  },
  {
    // 신청은 60초에 포기하고 끝났는데, 그때 보낸 확인의 답(정원 초과)이 70초에 온다. 사이트는 알림 창을 띄우고 처음 화면으로 넘어가는데,
    // 창이 그대로 뜨면 누가 닫을 때까지 그 탭(감시도)이 멈춘다. 그 뒤에도 강습 표를 계속 받는지로 감시가 이어지는지 본다
    name: 'late-alert', title: '강습을 고른 뒤 확인의 답이 70초 늦음(신청은 60초에 포기) → 늦게 온 정원 초과 알림이 창으로 떠 탭을 멈추지 않고, 감시가 이어짐',
    openAt: 10, seconds: 125, available: () => new Promise((r) => setTimeout(() => r('N'), 70000)),
    page: "document.addEventListener('os-alert',(e)=>window.__p('사이트알림',String(e.detail).replace(/\\s+/g,' ').slice(0,60)))",
    on(api, e) { if (e.kind === '신청확인') api.finish(22000); },
    check(log) {
      const late = log.at('신청확인');
      return [['60초 뒤 포기했다고 알림', log.count(TG, /60초 안에 바뀌지 않았습니다/) === 1], ['늦은 알림을 창으로 띄우지 않고 넘겨받음', log.count('사이트알림', /정원을 초과/) === 1],
        ['늦게 온 알림을 텔레그램으로 전함', log.count(TG, /ℹ️[^]*답이 늦게 와[^]*사이트 알림: [^]*정원을 초과/) === 1],
        ['사이트가 처음 화면으로 넘어감', within(log.at('페이지', /2번째 읽음/) - late, 5)], ['그 뒤에도 감시가 이어짐', within(log.at('표', /./, late + 6) - late, 20)]];
    },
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
    patches: [...FAST, NO_SCRIPT, [W.tabs, 'if (tab && !held && (asleep(tab) || broken)) await', 'if (tab && broken) await']],
    worker: at(20, 'await chrome.tabs.discard(tabs[0].id);') + at(65, 'await chrome.tabs.update(tabs[0].id, { active: true });'),
    check: (log) => [['멈춤 알림 1번', log.count(TG, STALL) === 1], ['까닭: 탭을 재움', log.count(TG, /재웠습니다/) === 1], ['복구 알림 1번', log.count(TG, BACK) === 1]],
  },
  {
    name: 'frozen', title: '답장을 기다리는 탭을 크롬이 얼림 → 새로 열지 않고 알리기만(붙잡은 자리를 놓지 않게)', hideAfter: 8, on: answer(45), seconds: 75,
    patches: [...FAST, [W.tabs, 'const tabs = fresh ? [] : await siteTabs(site);', 'const tabs = fresh ? [] : (await siteTabs(site)).map((t) => ({ ...t, frozen: true }));'], NO_SPARE],
    // 답장을 기다리는 동안만 본다. 신청이 끝나면 붙잡은 자리가 없으므로, 이 사본에서 늘 「언」 것으로 보이는 탭은 다음 확인 때 새로 열릴 수 있다(다시 감시하기 전에 확인이 오면)
    check: (log) => [['답장을 기다리는 동안 화면을 그대로 둠', log.all('페이지', /읽음/).filter((e) => e.at < log.at(TG, DONE)).length === 1], ['탭을 재웠다고 알림', log.count(TG, /재웠습니다/) === 1], done(log)],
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
    patches: [[W.tabs, 'const LOST_LONG_MS = 5 * 60 * 1000;', 'const LOST_LONG_MS = 20 * 1000;']],
    page: "document.querySelectorAll('[onclick*=startRes]').forEach((b) => b.remove())",
    check: (log) => [['감시는 이어짐', Math.max(...log.gaps('표', B104, 5, 46)) < 9 && log.at('신청확인', /./, 80) < 100], ['신청할 수 없다고 알림 1번', log.count(TG, /⚠️[^]*열리지 않습니다/) === 1], ['자리가 나면 알림 1번', log.count(TG, /🟢[^]*예약 화면이 열리지 않아/) === 1], ['새로 연 것은 2번까지', log.count('페이지') <= 3]],
  },
  {
    name: 'offline-page', title: '화면을 새로 여는 때 연결이 끊겨 크롬의 오류 화면이 뜸 → 저절로 다시 엶', openAt: Infinity, seconds: 100, badPage: (k, t) => (t > 10 && t < 70 ? 'cut' : ''), patches: [...FAST, OLD_STAGE],
    // 끊긴 시간: 마지막 표(33초쯤까지) 뒤 15초가 지나야 놓친 것으로 세고, 6초마다의 확인을 세 번 놓쳐야 알린다 → 늦어도 66초. 그때까지 끊겨 있게 70초로 둔다
    check(log) { const back = log.at('표', /./, 70) - 70; return [['연결된 뒤 10초 안에 이어서 봄', within(back, 10)], ['까닭을 알림 1번', log.count(TG, STALL) === 1 && log.count(TG, /연결하지 못했습니다/) === 1], ['복구 알림 1번', log.count(TG, BACK) === 1]]; },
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
  {
    // 끊긴 옛 스크립트는 답장을 받을 길도, 결과를 적을 길도 없다. 3분(여기서는 25초)이 지나도 번호를 새로 받지 않고(당사자에게 번호만 쌓인다)
    // 화면의 안내 글로 알린다. 화면에서 직접 인증하면 예약은 되고, 그 결과를 목록 · 텔레그램에 남기지 못했다고 화면에 알린다
    name: 'update-booking-quiet', title: '답장을 기다리는 중에 확장을 새로 읽음 → 끊긴 탭은 인증번호를 저절로 새로 받지 않고 화면에 알림 → 직접 인증하면 결과를 남기지 못했다고 알림',
    otpSeconds: 3600, seconds: 75, patches: [['src/content/otp.js', 'const CODE_MS = 3 * 60 * 1000;', 'const CODE_MS = 25 * 1000;']], worker: at(20, 'chrome.runtime.reload();'),
    // 화면 아래 안내 글에 「확장을 새로 읽어」가 들어가면 그 글을 「안내」로 남긴다
    page: "(()=>{let last='';setInterval(()=>{const el=[...document.documentElement.children].find((d)=>d.style&&d.style.zIndex==='2147483646');const t=el?el.textContent:'';if(t!==last&&/확장을 새로 읽어/.test(t))window.__p('안내',t);last=t;},500);})()",
    on(api, e) {
      // 입장하고 35초 뒤(저절로 새로 받았을 때보다 10초 뒤) 사람이 화면의 인증 창에 직접 넣는다
      if (e.kind === '입장' && !api.set) { api.set = true; setTimeout(() => { api.cmd = `document.getElementById('authNumber').value='${api.otp}';auth_modal.verify()`; }, 35000); }
      if (e.kind === '안내' && /남기지 못했습니다/.test(e.text)) api.finish();
    },
    check: (log) => [['입장했음', log.at('입장') < 20], ['끊긴 탭은 번호를 저절로 새로 받지 않음', log.count('인증발송') === 1],
      ['화면에 답장을 받지 못한다고 알림', within(log.at('안내', /텔레그램 답장을 받지 못합니다/) - 20, 10)],
      ['직접 인증하면 예약은 됨', log.count('예약저장') === 1], ['결과를 남기지 못했다고 화면에 알림', log.count('안내', /신청 완료[\s\S]*남기지 못했습니다/) === 1],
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
      // 감시를 넘겨받은 새 탭은 이미 신청 중인 줄의 표가 아니라 아직 고를 수 있는 줄의 표부터 본다(조회를 1초씩 띄우므로 순서대로 보면 셋째는 5초 뒤에야 들어간다)
      ['셋째까지 자리가 보인 뒤 4초 안에 입장', within((log.all('입장')[2] || {}).at - log.at('표', SEAT), 4)],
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
    // 새로 읽힌 탭의 답장 기다림이 남으면, 다음 신청이 「기다리는 신청이 2개」가 되어 그냥 보낸 번호를 쓰지 않는다
    name: 'reload-booking', title: '답장을 기다리는 신청 탭을 사람이 새로고침 → 앞 기다림을 끝내고, 다시 시작한 신청에 그냥 보낸 번호를 넣음',
    openAt: 15, seconds: 80, worker: at(30, 'await chrome.tabs.reload(tabs[0].id);'),
    on(api, e) {
      if (e.kind !== TG) return;
      if (ASK.test(e.text) && (api.asks = (api.asks || 0) + 1) === 2) setTimeout(() => api.say(api.otp), 2000);
      if (DONE.test(e.text)) api.finish();
    },
    check: (log) => [['다시 입장', log.count('입장') === 2 && log.at('입장', /./, 30) < 50], ['앞 기다림을 남기지 않음', log.count(TG, /기다리는 신청이 2개/) === 0],
      ['어느 신청인지 되묻지 않음', log.count(TG, /어느 것인지 모릅니다/) === 0], done(log)],
  },
  {
    // 닫힌 탭 · 새로 읽힌 탭과 달리, 다른 주소로 간 탭은 워커에 아무 말도 오지 않는다. 1분마다(여기서는 6초) 살펴 그 신청을 거둔다
    name: 'booking-away', title: '답장을 기다리는 신청 탭이 다른 주소로 감 → 그 신청을 거두고 알림, 감시하던 탭이 그 신청을 다시 시작',
    openAt: 15, seconds: 95, patches: FAST,
    on(api, e) {
      if (e.kind !== TG) return;
      if (ASK.test(e.text)) {
        const n = api.asks = (api.asks || 0) + 1;
        if (n === 1) setTimeout(() => { api.cmd = blank; api.ev('사람', '신청 탭을 다른 주소로'); }, 5000);
        else if (n === 2) setTimeout(() => api.say(api.otp), 2000);
      }
      if (DONE.test(e.text)) api.finish();
    },
    check(log) {
      const left = log.at('사람');
      return [['거뒀다고 1번 알림', log.count(TG, /신청하던 탭이 다른 주소로 갔습니다/) === 1], ['30초 안에 다시 입장', log.count('입장') === 2 && within(log.at('입장', /./, left) - left, 30)],
        ['떠난 탭에 답장을 주지 않음', log.count(TG, /응답하지 않습니다/) === 0], done(log)];
    },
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

// ── 조회 간격 ───────────────────────────────────────────────
// 감시의 조회(강습 표 · 신청 확인)는 서비스 워커에서 차례를 받아, 탭이나 사이트가 여럿이어도 앞 조회와 1초 이상 띄운다(합쳐서 1분 60회 이하).
// 처음 얼마 동안은 빼고 잰다(화면을 미리 여는 동안 사이트 화면이 스스로 보내는 표 요청이 섞인다).
// 간격은 탭이 보낸 때로 잰다: SENT 사본은 조회를 보낼 때마다 그 탭의 시계를 「보냄」으로 남긴다. 모의 서버가 받은 때(「표」 · 「신청확인」)는
// 여러 시나리오를 함께 돌릴 때 수백 ms씩 늦게 적히기도 해서(전체를 돌릴 때 0.5초까지 봄) 횟수와 간격의 가운데 값만 본다
const SENT = ['src/content/watch.js', '    lastAsk = Date.now();\n',
  `    lastAsk = Date.now();\n    fetch(location.origin + '/__ev', { method: 'POST', body: JSON.stringify({ kind: '보냄', text: String(lastAsk) }) }).catch(() => {});\n`];
const asksIn = (log, from, to) => [...log.all('표'), ...log.all('신청확인')].map((e) => e.at).filter((x) => x >= from && x <= to).sort((a, b) => a - b);
const sentIn = (log, from, to) => log.all('보냄').filter((e) => e.at >= from && e.at <= to).map((e) => Number(e.text) / 1000).sort((a, b) => a - b);
const gapsOf = (t) => t.slice(1).map((x, i) => x - t[i]);
const middle = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
/** from~to 초의 조회가 1분에 60번을 넘지 않고(받은 때로 재므로 1번은 봐 준다), 보낸 때로 서로 1초 이상 떨어져 있고(시계 눈금만큼 봐줘 0.99초),
 *  받는 쪽에도 몰려 가지 않는가(받은 간격의 가운데 값 0.9초 이상) */
const paced = (log, from, to) => {
  const [got, sent] = [asksIn(log, from, to), sentIn(log, from, to)];
  return [['조회가 1분에 60번 이하', got.length > 5 && got.length / (to - from) * 60 <= 61],
    ['보낸 조회 사이 1초 이상', sent.length > 5 && Math.min(...gapsOf(sent)) >= 0.99],
    ['받는 쪽에도 몰리지 않음(받은 간격의 가운데 값 0.9초 이상)', middle(gapsOf(got)) >= 0.9]];
};
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const EVERY = ['B101', 'B102', 'B103', 'B104', 'B105', 'B106', 'B107'];   // 오션 성인 모집의 상품분류 전부
const pace = [
  {
    name: 'pace-default', title: '처음 설정(표 4개 · 5초): 조회를 1초씩 띄워도 표 4개를 매 바퀴 모두 봄', openAt: Infinity, seconds: 62, patches: [SENT],
    check(log) {
      const n = (code) => log.all('표', new RegExp(`^A150 ${code}`)).filter((e) => e.at >= 15 && e.at <= 60).length;
      const avg = mean(log.gaps('표', B104, 15, 60));
      return [...paced(log, 15, 60), ['1지망 표는 평균 4.5~5.6초마다', avg >= 4.5 && avg <= 5.6],
        ['체크만 한 표 3개도 매 바퀴', ['B101', 'B102', 'B103'].every((c) => Math.abs(n(c) - n('B104')) <= 1)]];
    },
  },
  {
    name: 'pace-many', title: '표 10개를 체크하고 간격 3초: 1지망 표는 매 바퀴, 체크만 한 표는 돌아가며 · 자리가 나면 바로 신청', openAt: 60, seconds: 110, on: answer(2), patches: [SENT],
    seed: { catalog: { ...CATALOG, byGroup: { [CHILD.code]: { products: childProducts, at: Date.now() } } }, settings: { intervalSec: 3, watch: { [ADULT.code]: EVERY, [CHILD.code]: ['B101', 'B102', 'B103'] } } },
    check(log) {
      const others = [...EVERY.filter((c) => c !== 'B104').map((c) => `A150 ${c}`), ...['B101', 'B102', 'B103'].map((c) => `A151 ${c}`)];
      const seat = log.at('표', SEAT);
      return [...paced(log, 15, 58), ['1지망 표는 매 바퀴(가장 긴 간격 5.5초 아래)', Math.max(...log.gaps('표', B104, 15, 58)) < 5.5],
        ['체크만 한 표 9개도 모두 돌아가며(가장 긴 간격 25초 아래)', others.every((k) => { const g = log.gaps('표', new RegExp(`^${k}`), 15, 58); return g.length > 0 && Math.max(...g) < 25; })],
        ['자리가 난 뒤 5.5초 안에 봄', within(seat - 60, 5.5)], ['자리가 보인 뒤 0.6초 안에 누름', within(log.at('신청확인', /./, seat) - seat, 0.6)], done(log)];
    },
  },
  {
    name: 'pace-two', title: '오션 · 반다비를 함께 감시(같은 서버): 두 곳을 합쳐 조회를 1초씩 띄우고, 두 곳 모두 1지망 표는 매 바퀴', urls: [SITE_URL, BANDABI_URL], openAt: Infinity, seconds: 92, seed: bandabiSeed(), patches: [SENT],
    check(log) {
      const g = (re) => log.gaps('표', re, 20, 90);
      const [ocean, bandabi] = [mean(g(B104)), mean(g(/^A126 B102/))];
      return [...paced(log, 20, 90), ['오션 1지망 표는 평균 4.5~6.5초마다', ocean >= 4.5 && ocean <= 6.5], ['반다비 1지망 표는 평균 4.5~6.5초마다', bandabi >= 4.5 && bandabi <= 6.5],
        ['체크만 한 표도 모두(가장 긴 간격 25초 아래)', [/^A150 B101/, /^A150 B102/, /^A150 B103/, /^A126 B103/].every((re) => g(re).length > 0 && Math.max(...g(re)) < 25)]];
    },
  },
  {
    name: 'pace-alone', title: '서비스 워커가 조회 차례를 주지 않아도(답이 없음) 그 탭 안에서는 1초씩 띄움', openAt: Infinity, seconds: 62,
    patches: [SENT, [W.tabs, 'function turnToAsk(within) {', 'function turnToAsk(within) { return null;']],
    check: (log) => [...paced(log, 15, 60), ['표 4개를 모두 봄', ['B101', 'B102', 'B103', 'B104'].every((c) => log.all('표', new RegExp(`^A150 ${c}`)).filter((e) => e.at >= 15).length >= 6)]],
  },
  {
    // 신청할 자리가 있는데 시작하지 못하고 미뤄 두는 동안에는 조회를 서두르지 않는다: 그보다 위의 막힌 줄을 바퀴마다 차례 없이 묻지 않는다.
    // 화면에 「예약하기」가 없어 신청을 시작하지 못하게 하고, 워커가 화면을 새로 열지 않는 사본으로 본다(새로 열면 그때마다 자리가 「새로 보인」 것이 된다)
    name: 'pace-held', title: '신청할 자리가 있는데 시작하지 못하는 동안에도 조회는 1초씩 띄움 — 위 순위의 막힌 줄을 차례 없이 묻지 않음', seconds: 62,
    patches: [SENT, [W.tabs, '  await chrome.tabs.reload(tabId);', '']],
    seed: { wishes: [wish('B104', '0930 연수', { contestedAt: Date.now() + 24 * 60 * 60 * 1000 }), wish('B101', '0530 초급', { id: 'w2' })] }, always: TWO_SEATS,
    available: (t, code) => (code === 'B104' ? 'N' : 'Y'), page: "document.querySelectorAll('[onclick*=startRes]').forEach((b) => b.remove())",
    check: (log) => [...paced(log, 25, 60), ['막힌 윗줄은 매 바퀴 물음(가장 긴 간격 7.5초 아래)', Math.max(...log.gaps('신청확인', /B104 \S+ N$/, 25)) < 7.5], ['신청은 시작하지 못함', log.count('입장') === 0]],
  },
  {
    // 한 바퀴를 통째로 놓쳐 간격을 늘린 뒤 다시 받은 바퀴가, 늘린 간격만큼 체크만 한 표를 몰아 보느라 그다음 바퀴(1지망 표)를 늦추지 않는다
    name: 'pace-after-fail', title: '표 10개 · 한 바퀴 동안 모든 표가 500 → 간격을 한 번 늘린 뒤, 다시 받으면 곧바로 평소 간격으로', openAt: Infinity, seconds: 60,
    seed: { catalog: { ...CATALOG, byGroup: { [CHILD.code]: { products: childProducts, at: Date.now() } } }, settings: { watch: { [ADULT.code]: EVERY, [CHILD.code]: ['B101', 'B102', 'B103'] } } },
    // 바퀴의 첫 표(1지망)부터 7초 동안 막는다 — 그 바퀴에 보내는 표를 모두 덮고, 늘린 간격(10초) 뒤의 다음 바퀴에는 풀려 있다
    fail(name, code, t) { if (name !== TABLE) return ''; if (t > 20 && code === 'B104' && !this.downAt) this.downAt = t; return this.downAt && t < this.downAt + 7 ? '500' : ''; },
    on(api) { if (!api.began) { api.began = true; this.downAt = undefined; } },
    check(log) {
      const down = log.at('표', /B104 → 500/);
      const [back, next] = log.all('표', /^A150 B104(?! → )/).map((e) => e.at).filter((x) => x > down);
      return [['놓친 뒤 간격을 늘림(8~12.5초 뒤에 다시 봄)', back - down >= 8 && back - down <= 12.5], ['다시 받은 다음 바퀴는 평소 간격(7.5초 안)', within(next - back, 7.5)]];
    },
  },
  {
    // 체크만 한 표는 돌아가며 보므로(조회를 1초씩 띄운다) 표마다 다시 보기까지 여러 바퀴가 걸린다. 그 사이에도 감시는 이어진 것이라 기록의 감시 구간이 끊기면 안 된다
    // (그래프에서 보지 않은 시간으로 비게 된다). 끊긴 것으로 보는 기준(90초)을 9초로 줄인 사본으로 본다
    name: 'pace-spans', title: '표 10개 · 간격 3초: 체크만 한 표를 돌아가며 보는 동안에도 기록의 감시 구간이 끊기지 않음', openAt: Infinity, seconds: 75,
    seed: { catalog: { ...CATALOG, byGroup: { [CHILD.code]: { products: childProducts, at: Date.now() } } }, settings: { intervalSec: 3, watch: { [ADULT.code]: EVERY, [CHILD.code]: ['B101', 'B102', 'B103'] } } },
    patches: [[W.tabs, 'Math.max(90, ', 'Math.max(8, ']],
    worker: at(70, `${note('구간', "JSON.stringify([(await OSDB.spans('oceanside')).length, Object.keys((await chrome.storage.local.get('oceanside.watching'))['oceanside.watching'] || {}).length])")};`),
    check(log) { const [closed, tables] = JSON.parse((log.all('구간')[0] || { text: '[-1,-1]' }).text); return [['표 10개를 모두 보는 중', tables === 10], ['끊긴 감시 구간 없음', closed === 0]]; },
  },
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
    patches: [[W.relay, KAKAO_CALL, `${KAKAO_CALL} return Promise.reject(new Error('Specified native messaging host not found.'));`]],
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

export default [...speed, ...otp, ...stopping, ...failing, ...order, ...trouble, ...watch, ...telegram, ...sites, ...sameSite, ...pace, ...kakao];
