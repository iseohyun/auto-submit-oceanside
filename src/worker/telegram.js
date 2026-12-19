/*
 * 서비스 워커 · 텔레그램: 알림을 보내고, 인증번호 답장을 기다려 사이트 탭에 넘긴다. background.js 가 읽는다(importScripts).
 *  - 알림 앞에 사이트 표시([오션] · [반다비])를 붙인다. 보내지 못하면 대시보드에 까닭을 남긴다(tgError).
 *  - 답장: 6자리 숫자 → 인증번호, 「다시」 → 인증번호 다시 받기, 「취소」 → 그 신청 그만두기. 여러 신청이 함께 기다리면 어느 신청의 답장인지 가른다.
 *  - 크롬이 워커를 껐다 켜도 이어서 듣는다(기다림은 chrome.storage.session 에 둔다. 이어받기는 background.js 의 otpReady).
 *  - 카톡 중계(relay.js)가 찾은 번호도 같은 길(hand)로 넘긴다.
 */
// ── 텔레그램 ───────────────────────────────────────────────
async function telegramConf() {
  const { settings = {} } = await local.get('settings');
  const tg = settings.telegram || {};
  return tg.token && tg.chatId ? tg : null;
}

/** 텔레그램 요청. 답이 없으면 wait(ms) 뒤에 끊는다. 텔레그램이 거절한 것이면 오류에 code(401 · 403 · 429 …)가 붙는다 */
async function tgCall(token, method, body, wait = 15000) {
  const signal = AbortSignal.timeout(wait);
  let json;
  let status;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      signal,
    });
    status = res.status;
    json = await res.json();
  } catch {
    throw new Error(signal.aborted ? '텔레그램이 답하지 않음' : status ? `텔레그램 응답 ${status}` : '텔레그램에 연결하지 못함');
  }
  if (!json.ok) throw Object.assign(new Error(json.description || `텔레그램 응답 ${status}`), { code: json.error_code || status, after: (json.parameters || {}).retry_after });
  return json.result;
}

/** 보내거나 듣지 못한 까닭을 남긴다(대시보드 「텔레그램」에 보임). 되면 지운다 */
async function noteTg(what, why) {
  const { tgError } = await local.get('tgError');
  if (why) await local.set({ tgError: { t: Date.now(), what, why } });
  else if (tgError && tgError.what === what) await local.set({ tgError: null });
}

/** 알림을 순서대로 보낸다. 잠깐 끊긴 것이면 두 번 더 해 본다. 보냈으면 텔레그램의 메시지({ message_id, date … }), 못 보냈으면 null.
 *  msg: 글, 또는 { text, entities }(withCopy). from: 신청({ tabId, job })을 대신해 보낸 것이면 — 그 메시지에 단 답장을 그 신청에 준다 */
let sending = Promise.resolve();
let tgAhead = 0;   // 텔레그램 시계가 이 컴퓨터 시계보다 앞선 만큼(초). 메시지를 보낼 때마다 잰다(askOtp 가 묻는 글을 보내지 못했을 때 씀)
const tgPost = (msg, from) => (sending = sending.then(() => sendOne(msg, from)).catch(() => null));
/** 보냈으면 true */
const tgSend = async (msg, from) => !!(await tgPost(msg, from));
async function sendOne(msg, from) {
  const tg = await telegramConf();
  if (!tg) return null;
  let body = typeof msg === 'string' ? { text: msg } : msg;
  for (let k = 0; ; k++) {
    try {
      const sent = (await tgCall(tg.token, 'sendMessage', { chat_id: tg.chatId, ...body })) || {};
      if (sent.date) tgAhead = sent.date - Math.floor(Date.now() / 1000);
      await noteTg('보내기', null);
      if (from && from.tabId && sent.message_id) await rememberSent(sent.message_id, from);
      return sent;
    } catch (e) {
      if (e.code === 400 && body.entities) { body = { text: body.text }; continue; }   // 복사 상자를 받지 않으면 글만이라도 보낸다
      const refused = e.code >= 400 && e.code < 500 && e.code !== 429;   // 토큰 · 대화 ID 가 틀렸거나 봇을 막음: 다시 해도 같다
      if (refused || k >= 2) { await noteTg('보내기', e.message); return null; }   // 글만 다시 보낸 것(위)도 한 번으로 친다 — 세 번을 넘겨 끝없이 돌지 않게
      await sleep(e.after ? Math.min(e.after, 20) * 1000 : [2000, 5000][k] || 5000);
    }
  }
}

/** 알린 것으로 적어 둔 실패(줄 id, 적은 때 at)를 보내지 못했으면 알리지 않은 것으로 고친다. 같은 까닭이 이어질 때 다시 알리게 */
const untell = (site, { id, at }) => OSS.wishes(site, (list) => list.map((w) => (w.id === id && w.fail && w.fail.toldAt === at ? { ...w, fail: { ...w.fail, toldAt: 0 } } : w)));

// ── 답장 기다리기 ──────────────────────────────────────────
// 6자리 숫자 → 인증번호(otp), 「다시」 → 인증번호 받기, 「취소」 → 이 신청 그만두기(otpCmd).
// 여러 신청(사이트마다, 같은 사이트의 다른 신청인)이 함께 기다릴 수 있다. 텔레그램 답장을 듣는 것은 하나뿐이고(같은 봇을 둘이 들으면
// 서로 끊는다 — 409), 온 답장을 어느 신청에 줄지 이렇게 가른다:
//   1) 그 신청이 보낸 메시지(🎫 입장 · 🔐 인증번호 …)에 「답장」으로 단 것 → 그 신청
//   2) 기다리는 신청 중 그 메시지 앞에 물은 것이 하나뿐 → 그 신청
//   3) 여럿이면 앞에 붙인 사이트 이름(오션 · 반다비)이나 신청인 이름으로 가른다(「반다비 123456」)
//   4) 그래도 가를 수 없으면 번호를 쓰지 않고 어느 신청인지 다시 보내 달라고 한다
// 그 신청이 물은 뒤에 온 답장만 그 신청 것으로 본다(물은 메시지의 텔레그램 시각과 비교하므로 컴퓨터 시계와 상관없다).
// 「다시」 · 「취소」는 그 말만 보냈을 때만 듣는다(뒤에 짧은 높임 · 부탁 말은 됨). 취소는 붙잡은 자리를 놓는 일이라 잘못 들으면 안 된다.
// 「취소하지 말고 기다려 주세요」처럼 다른 말이 붙으면 쓰지 않고 되묻고, 6자리 숫자가 함께 있으면 번호로 본다(「다시 보냅니다 123456」)
const CMD_WORDS = { resend: /^(다시|재전송|재발송|resend|again)/i, cancel: /^(취소|그만|중지|cancel|stop)/i };
// 명령 말 뒤에 와도 되는 짧은 높임 · 부탁 말. 「보내 줘」 · 「받을게요」는 「다시」에만 붙는다(「그만 보내」를 취소로 듣지 않게)
const CMD_TAIL = {
  resend: /^\s*(한\s?번)?\s*(더)?\s*(요|해|해요|할게요?|합니다|하겠습니다|해\s?줘요?|해\s?주세요|해\s?주십시오|보내|보내요|보내\s?줘요?|보내\s?주세요|받을게요?|받아\s?줘요?|받아\s?주세요|줘요?|주세요|부탁해요?|부탁드려요|부탁드립니다|부탁합니다|바랍니다|please)?[\s.!~]*$/i,
  cancel: /^\s*(요|해|해요|할게요?|합니다|하겠습니다|해\s?줘요?|해\s?주세요|해\s?주십시오|부탁해요?|부탁드려요|부탁드립니다|부탁합니다|바랍니다|please)?[\s.!~]*$/i,
};
const CODE_RE = /(?<!\d)(\d{6})(?!\d)/;   // 카톡 중계 프로그램(relay/host.mjs)도 같은 식으로 번호를 찾는다. 고치면 함께 고친다
const AFTER_SLACK = 5;   // 묻는 글을 보내지 못해 「물은 때」를 컴퓨터 시계로 어림할 때 이만큼 이르게 잡는다(초)
const SENT_KEEP = 300;   // 신청 탭을 대신해 보낸 메시지를 이만큼 기억한다

/** 답장 글 읽기: { code } 번호 · { cmd: 'resend' | 'cancel' } 명령 · { unclear: true } 쓰지 않고 되물을 글 · null 상관없는 글 */
function readReply(body) {
  const code = (body.match(CODE_RE) || [])[1];
  const cmd = Object.keys(CMD_WORDS).find((k) => CMD_WORDS[k].test(body));
  if (!cmd) return code ? { code } : null;
  const rest = body.replace(CMD_WORDS[cmd], '');
  if (CMD_TAIL[cmd].test(rest)) return { cmd };
  if (!code) return { unclear: true };   // 「취소하지 말고 기다려 주세요」 · 「그만 보내」
  // 취소 말과 번호가 함께 오면 어느 쪽인지 모른다(「취소 123456」 · 「취소합니다 123456」 · 「취소 말고 123456」).
  // 「다시 123456」 · 「다시 보냅니다 123456」 · 「취소하지 말고 123456」 · 「그만큼 기다렸어요 123456」은 번호
  const alone = /^[\s\d.,:;!~-]/.test(rest) || CMD_TAIL.cancel.test(rest.replace(code, ''));   // 취소 말이 한 낱말로 서 있다
  return cmd === 'cancel' && alone ? { unclear: true } : { code };
}

/** 기다리는 신청들: 탭 → { tabId, site, job: 줄 id, label, who: 신청인, until, after: 이 텔레그램 시각(초) 뒤에 온 답장만,
 *  rough: after 가 컴퓨터 시계로 어림한 값(묻는 글을 아직 보내지 못함),
 *  busy: 넘겨 준 답장을 그 탭이 쓰는 중, held: 쓰는 중에 온 답장(그 탭이 다시 물으면 넘긴다), toldHeld: 쓰는 중이라 미뤘다고 알렸는가 } */
const waits = new Map();
const sentBy = new Map();   // 메시지 id → { tabId, job }
let tgOffset = 0;           // 답장을 어디까지 읽었는가(다음에 읽을 update_id)
let listener = null;        // 듣는 바퀴(하나만)

const saveWaits = () => session.set({ otpWaits: [...waits.values()], tgOffset });
async function rememberSent(id, from) {
  sentBy.set(id, { tabId: from.tabId, job: from.job || null });   // 가르는 데 쓰는 것만 적는다(기다림을 통째로 받아도 신청인 · 넣어 본 번호를 남기지 않게)
  while (sentBy.size > SENT_KEEP) sentBy.delete(sentBy.keys().next().value);
  await session.set({ tgSentBy: [...sentBy] });
}

/** 글 끝에 당사자 안내문을 고정폭 상자로 붙인다(텔레그램에서 누르면 그 글만 복사된다).
 *  텔레그램은 위치를 UTF-16 단위로 세는데, JS 문자열 길이도 같은 단위다 */
function withCopy(text, copy) {
  if (!copy) return text;
  const full = `${text}\n\n👇 당사자에게 보낼 안내문(누르면 복사됩니다)\n${copy}`;
  return { text: full, entities: [{ type: 'pre', offset: full.length - copy.length, length: copy.length }] };
}

/** 텔레그램에 묻고 답장을 듣는다(이미 듣고 있으면 그 바퀴가 이 신청 것도 가른다).
 *  text: 물을 글, copy: 끝에 붙일 당사자 안내문, ttl: 기다리는 시간(ms), keep: 같은 신청의 두 번째 물음부터 — 앞 물음 뒤에 온 답장도 이 신청 것으로 본다,
 *  app: 신청인 id, sentAt: 인증 창이 열려 있으면 그 번호를 받은 때(카톡 중계는 이 뒤에 그 신청인이 보낸 번호만 넣는다, 0이면 넣지 않음) */
async function askOtp(tabId, site, { text, copy = '', ttl, keep, label = '', job = null, app = null, sentAt = 0 }) {
  const tg = await telegramConf();
  if (!tg) return;
  const prev = keep ? waits.get(tabId) : null;
  // 「물은 때」(after)는 묻는 글을 보낸 텔레그램 시각이다. 보내기 전 · 보내지 못했을 때는 컴퓨터 시계로 어림해 둔다(rough) —
  // 비워 두면 지난 신청에 늦게 온 「취소」까지 이 신청 것으로 읽는다
  const wait = {
    tabId, site, job, app, label, who: label.split(' · ')[0], until: Date.now() + ttl,
    after: prev ? prev.after : Math.floor(Date.now() / 1000) + tgAhead - AFTER_SLACK, rough: prev ? !!prev.rough : true,
    busy: false, held: prev ? prev.held : [],
    since: sentAt || 0, tried: prev && sentAt && prev.since === sentAt ? prev.tried : [],   // tried: 이 인증 창에 넣어 본 번호
  };
  waits.set(tabId, wait);
  await saveWaits();   // 묻는 사이(다시 보내기까지 10초쯤)에 워커가 꺼져도 이 기다림이 남게
  if (!listener) await skipOld(tg);   // 아무도 듣지 않던 동안 쌓인 것(지난 신청의 답장)은 읽지 않는다
  const many = waits.size > 1 ? `\n※ 지금 인증번호를 기다리는 신청이 ${waits.size}개입니다. 이 메시지를 길게 눌러 「답장」으로 보내 주세요.` : '';
  const kakao = text && sentAt ? await relayLine(app) : '';
  const sent = text ? await tgPost(withCopy(`${OS.tagOf(site)}${text}${kakao}${many}`, copy), { tabId, job }) : null;
  if (waits.get(tabId) !== wait) return;   // 묻는 사이에 새로 물었거나 끝났다
  if (wait.rough && sent && sent.date) { wait.after = sent.date; wait.rough = false; }
  await saveWaits();
  syncWatch();
  const next = wait.held.shift();   // 앞 답장을 쓰는 동안 온 답장
  if (next) await hand(wait, next);
  listen();
  relayWatch();
}

/** 쌓여 있던 것을 건너뛴다. 듣는 바퀴가 없을 때만 부른다(듣는 중에 부르면 텔레그램이 듣던 것을 끊는다) */
async function skipOld(tg) {
  try {
    const old = await tgCall(tg.token, 'getUpdates', { offset: -1, timeout: 0 });
    if (old.length) tgOffset = Math.max(tgOffset, old[old.length - 1].update_id + 1);
  } catch { /* 텔레그램이 답하지 않으면 지난번에 읽은 곳 다음부터 듣는다 */ }
}

/** 그 탭의 기다림을 끝낸다(결과가 나왔거나 그만둠 · 탭이 닫힘) */
async function endOtp(tabId) {
  if (!waits.delete(tabId)) return;
  await saveWaits();
}

function listen() {
  if (listener || !waits.size) return;
  listener = listenLoop().catch((e) => console.warn('[수강신청 도우미] 답장 듣기가 멈췄습니다', e)).finally(() => { listener = null; if (waits.size) listen(); });
}

/** 기다리는 신청이 있는 동안 답장을 듣고, 오면 가른다 */
async function listenLoop() {
  while (waits.size) {
    const now = Date.now();
    for (const w of [...waits.values()]) if (w.until <= now) waits.delete(w.tabId);   // 시간이 다 됨(그 탭이 스스로 자리를 놓는다)
    if (!waits.size) { await saveWaits(); break; }
    // 크롬은 30초 동안 확장 이벤트 · API 호출이 없으면 워커를 끈다(fetch 로 기다리는 것은 치지 않음).
    // 바퀴(최대 20초)마다 저장소를 읽는 이 호출이 워커를 켜 둔다
    const tg = await telegramConf();
    if (!tg) { await sleep(5000); continue; }   // 기다리는 중에 텔레그램 설정을 지웠다: 쉬었다가 다시 본다(바로 끝내면 listen 이 쉬지 않고 다시 돈다)
    let updates;
    try {
      const last = Math.max(...[...waits.values()].map((w) => w.until));
      const timeout = Math.max(1, Math.min(20, Math.floor((last - now) / 1000)));
      updates = await tgCall(tg.token, 'getUpdates', { offset: tgOffset, timeout, allowed_updates: ['message'] }, (timeout + 10) * 1000);
      await noteTg('답장 듣기', null);
    } catch (e) {
      if (e.code) await noteTg('답장 듣기', e.code === 409 ? '같은 봇을 다른 프로그램이 함께 쓰고 있음(답장을 서로 가져감)' : e.message);
      await sleep(2000);
      continue;
    }
    for (const u of updates) {
      tgOffset = Math.max(tgOffset, u.update_id + 1);
      await session.set({ tgOffset });
      const m = u.message;
      if (m && String(m.chat.id) === String(tg.chatId)) await route(m);
    }
  }
}

/** 앞에 붙인 「반다비」 · 「홍길동」 같은 말을 떼어 낸 글과, 그 말에 모두 맞는 신청들(붙인 말이 없으면 빈 목록) */
function addressed(text, list) {
  const keys = (w) => [OS.SITES[w.site].name, OS.SITES[w.site].tag, w.who].filter(Boolean);
  const words = [...new Set(list.flatMap(keys))].sort((x, y) => y.length - x.length);   // 「오션사이드」를 「오션」보다 먼저
  let body = text.trim();
  let picked = list;
  let any = false;
  for (;;) {   // 「반다비 홍길동 123456」처럼 여럿이어도
    const word = words.find((wd) => body.startsWith(wd) || body.startsWith(`[${wd}]`));
    if (!word) break;
    body = body.slice(body.startsWith('[') ? word.length + 2 : word.length).replace(/^\s*[:·,]?\s*/, '');
    picked = picked.filter((w) => keys(w).includes(word));
    any = true;
  }
  return { body, any, picked: any ? picked : [] };
}

/** 답장 하나를 어느 신청에 줄지 정해 넘긴다 */
async function route(m) {
  const open = [...waits.values()];
  if (!open.length) return;
  const text = String(m.text || '');
  const { body, any, picked } = addressed(text, open);
  const read = readReply(body);
  if (!read) return;
  const { cmd = null, code = null } = read;
  const reply = m.reply_to_message && m.reply_to_message.message_id;
  const asked = open.filter((w) => !m.date || !w.after || m.date >= w.after);   // 그 신청이 물은 뒤에 온 것
  if (read.unclear) {   // 물은 뒤에 온 글일 때만 되묻는다(지난 신청에 늦게 온 글에는 답하지 않는다)
    if (asked.length || (reply && sentBy.has(reply))) {
      await tgSend('✋ 방금 보낸 글은 쓰지 않았습니다. 인증번호는 6자리 숫자만, 새 번호를 받으려면 「다시」, 그 신청을 그만두려면 「취소」 한 마디만 보내 주세요.');
    }
    return;
  }
  const which = (list) => tgSend(`❓ 인증번호를 기다리는 신청이 ${list.length}개라 어느 것인지 모릅니다. 보낸 답장은 쓰지 않았습니다.\n`
    + '그 신청의 🔐 메시지를 길게 눌러 「답장」으로 보내거나, 앞에 사이트 · 이름을 붙여 보내 주세요(예: 「반다비 123456」).\n'
    + list.map((w) => `· ${OS.tagOf(w.site)}${w.label}`).join('\n'));
  let target = null;
  if (reply && sentBy.has(reply)) {   // 그 신청의 메시지에 단 답장
    const from = sentBy.get(reply);
    target = waits.get(from.tabId);
    if (target && from.job && target.job && from.job !== target.job) target = null;   // 같은 탭의 앞 신청 메시지
    if (!target) { await tgSend('그 메시지의 신청은 지금 답장을 기다리지 않습니다.'); return; }
  } else {
    if (any) {   // 사이트 · 이름을 붙였으면 그 신청에만
      const named = picked.filter((w) => asked.includes(w));
      target = named.length === 1 ? named[0] : null;
      if (!target) { await (named.length > 1 ? which(named) : tgSend('그 신청은 지금 인증번호를 기다리지 않습니다.')); return; }
    } else {
      target = asked.length === 1 ? asked[0] : null;
      if (!target) { if (asked.length > 1) await which(asked); return; }
    }
  }
  if (code && !target.tried.includes(code)) target.tried.push(code);   // 같은 번호가 카톡 중계로 또 오면 넣지 않게
  if (target.busy) {   // 앞 답장을 쓰는 중(번호를 넣고 예약 저장의 답을 기다리는 동안 등) — 그 탭이 다시 물으면 넘긴다
    target.held.push({ cmd, code });
    const first = !target.toldHeld;   // 그때까지는 아무 답이 없으므로 한 번 알린다. 「취소」를 보내고 멈춘 줄 알면 안 된다
    target.toldHeld = true;
    await saveWaits();
    if (first) {
      await tgSend(`${OS.tagOf(target.site)}앞 답장을 쓰는 중이라 방금 답장은 아직 쓰지 않았습니다. 그 결과를 알려 드린 뒤에도 답장을 기다리게 되면 그때 씁니다.\n`
        + '번호를 이미 넣었으면 그 예약은 「취소」로 멈출 수 없습니다.', target);
    }
    return;
  }
  await hand(target, { cmd, code });
}

/** 답장을 그 신청의 탭에 넘기고 어떻게 됐는지 알린다. from: 카톡 중계로 온 번호면 보낸 사람(카톡 이름) */
async function hand(wait, { cmd, code, from }) {
  wait.busy = true;
  await saveWaits();
  const tag = OS.tagOf(wait.site);
  if (cmd === 'resend') await tgSend(`${tag}알겠습니다.`, wait);   // 새 번호나 받지 못하는 까닭은 사이트 탭이 이어서 알린다
  const res = await giveTab(wait.tabId, cmd ? { type: 'otpCmd', cmd } : { type: 'otp', code });
  if (res === null) {   // 5초 안에 답이 없다: 크롬이 얼린 탭일 수 있다. 그 탭은 아직 자리를 붙잡고 있으니 기다림을 남긴다(탭을 깨우고 다시 답장하면 이어진다)
    if (waits.get(wait.tabId) === wait) { wait.busy = false; wait.held = []; wait.toldHeld = false; await saveWaits(); }
    await tgSend(from
      ? `${tag}카카오톡(${from})으로 온 번호를 넣지 못했습니다. 예약 사이트 탭이 응답하지 않습니다. 컴퓨터에서 그 탭을 눌러 깨운 뒤 이 번호를 답장해 주세요: ${code}`
      : `${tag}예약 사이트 탭이 응답하지 않습니다. 크롬이 그 탭을 재웠을 수 있습니다. 컴퓨터에서 그 탭을 눌러 깨운 뒤 다시 답장해 주세요.`, wait);
    return;
  }
  const gone = res === 'gone';   // 받을 스크립트가 없다(탭이 닫혔거나 다른 주소로 감)
  if (gone || res.state === 'idle') await endOtp(wait.tabId);
  if (gone) await tgSend(`${tag}예약 사이트 탭이 응답하지 않습니다. 컴퓨터에서 그 탭을 확인해 주세요.`);
  else if (res.state === 'idle') { if (!from) await tgSend(`${tag}지금은 답장을 기다리는 신청이 없습니다.`); }
  else if (res.state === 'ok' && !cmd) await tgSend(`${tag}${from ? `카카오톡(${from})으로 온 번호를 넣습니다.` : '받았습니다. 입력합니다.'}${waits.size > 1 ? `\n${wait.label}` : ''}`, wait);
  else if (res.state === 'closed' && from) await tgSend(`${tag}카카오톡(${from})으로 온 번호는 인증 창이 닫혀 있어 넣지 못했습니다: ${code}`, wait);
}

/** 봇에게 말을 건 대화들. 같은 대화는 한 번만, 최근 것부터 */
async function findChats(token) {
  const updates = await tgCall(token, 'getUpdates', { timeout: 0 });
  const chats = new Map();
  updates.map((u) => u.message && u.message.chat).filter(Boolean).reverse()
    .forEach((c) => { if (!chats.has(c.id)) chats.set(c.id, { id: c.id, name: [c.first_name, c.last_name].filter(Boolean).join(' ') || c.title || String(c.id) }); });
  return [...chats.values()];
}
