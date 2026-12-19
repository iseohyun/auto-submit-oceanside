/*
 * 서비스 워커 · 카톡 중계(켰을 때만): 신청인이 운영자 카톡으로 보낸 인증번호를 이 컴퓨터의 중계 프로그램(relay/host.mjs, 크롬 네이티브 메시징)에
 * 물어 받아, 텔레그램 답장과 같은 길(telegram.js 의 hand)로 사이트 탭에 넘긴다. background.js 가 읽는다(importScripts).
 * 중계 프로그램은 myLore 자료를 읽기만 한다. 없거나 답하지 않으면 텔레그램으로 한 번 알리고 텔레그램 답장만으로 이어 간다.
 */
// ── 카톡 중계 ──────────────────────────────────────────────
// 신청인이 운영자 카톡으로 보낸 인증번호를 이 컴퓨터의 카톡 중계 프로그램(relay/host.mjs)이 myLore 자료에서 찾아 준다.
// 크롬 네이티브 메시징으로 띄우고, 인증 창이 열린 신청(since)이 있는 동안만 3초마다 묻는다(myLore 에는 아무것도 시키지 않는다).
// 찾은 번호는 텔레그램 답장과 같은 길(hand)로 넘긴다. 텔레그램 답장도 그대로 받는다(먼저 온 것을 쓴다).
//   - 그 신청인의 카톡 이름(없으면 성명)으로 온 글, 그 인증 창의 번호를 받은 뒤에 보낸 글만(휴대폰 · 컴퓨터 시계 차이 5초까지)
//   - 같은 사람이 여러 신청에 맞으면 글에 든 사이트 이름(오션 · 반다비)으로 가르고, 그래도 모르면 넣지 않고 텔레그램으로 묻는다
//   - 그 인증 창에 이미 넣어 본 번호는 다시 넣지 않는다(myLore 가 알림 사본을 대화 원문으로 바꿔 같은 글이 다시 보일 때 등)
// 중계 프로그램이 없거나 답하지 않으면 텔레그램으로 한 번 알리고(대시보드에도 까닭), 텔레그램 답장만으로 이어 간다.
const RELAY_HOST = 'com.swimhelper.kakao_relay';
const RELAY_EVERY = 3000;     // 묻는 간격(ms)
const RELAY_SLACK = 5000;     // 휴대폰과 컴퓨터 시계가 이만큼 달라도 받는다(ms)
const RELAY_WAIT = 10000;     // 중계 프로그램의 답을 기다리는 시간(ms)
const SEEN_KEEP = 300;        // 가른 글을 이만큼 기억한다
const relaySeen = new Set();  // 이미 가른 글(출처:id)
let relayer = null;           // 묻는 바퀴(하나만)
let relayWarned = false;      // 이어지는 실패를 텔레그램으로 알렸는가

/** 중계 프로그램과 잇는 길(하나). 이어져 있는 동안은 크롬이 서비스 워커를 끄지 않는다 */
let native = null;
/** 중계 프로그램에 부탁하고 답을 받는다 */
function nativeCall(msg) {
  return new Promise((resolve, reject) => {
    if (!native) {
      const link = { port: chrome.runtime.connectNative(RELAY_HOST), calls: new Map(), next: 0 };
      link.port.onMessage.addListener((res) => { const done = link.calls.get(res && res.id); if (done) done(res); });
      link.port.onDisconnect.addListener(() => {
        if (native === link) native = null;
        const why = (chrome.runtime.lastError && chrome.runtime.lastError.message) || '카톡 중계 프로그램이 끝났습니다';
        [...link.calls.values()].forEach((done) => done(null, why));
      });
      native = link;
    }
    const link = native;
    const id = ++link.next;
    const timer = setTimeout(() => { const done = link.calls.get(id); if (done) done(null, '카톡 중계 프로그램이 답하지 않음'); }, RELAY_WAIT);
    link.calls.set(id, (res, why) => {
      clearTimeout(timer);
      link.calls.delete(id);
      if (res) resolve(res); else reject(new Error(why));
    });
    link.port.postMessage({ ...msg, id });
  });
}
function nativeClose() {
  if (!native) return;
  const link = native;
  native = null;
  link.port.disconnect();   // 내가 끊으면 onDisconnect 가 오지 않으므로 기다리던 것을 여기서 끝낸다
  [...link.calls.values()].forEach((done) => done(null, '끊음'));
}

/** 크롬의 네이티브 메시징 오류를 알아듣기 쉬운 말로 */
function relayWhy(message) {
  const m = String(message || '');
  if (/not found/i.test(m)) return '카톡 중계 프로그램이 등록되지 않았습니다(relay/install.mjs 로 등록)';
  if (/forbidden/i.test(m)) return '이 확장은 카톡 중계 프로그램을 부를 수 없습니다(이 확장 ID 로 다시 등록)';
  if (/exited/i.test(m)) return '카톡 중계 프로그램이 바로 끝났습니다(Node 22.13 이상인지, 폴더를 옮기지 않았는지 확인)';
  if (/communicating/i.test(m)) return '카톡 중계 프로그램과 주고받지 못했습니다';
  if (/connectNative/.test(m)) return '확장을 아직 새로 읽지 않았습니다(chrome://extensions 의 ↻)';
  return m || '알 수 없는 오류';
}

/** 카톡 중계를 켰으면 신청인들, 껐으면 null */
async function relayConf() {
  const { settings = {}, applicants = [] } = await local.get(['settings', 'applicants']);
  return settings.kakao && settings.kakao.on ? { applicants } : null;
}

/** 카톡 중계로 받을 기다림들: 인증 창이 열려 있는(since) 신청과 그 신청인의 카톡 이름 */
async function relayWaits() {
  const conf = await relayConf();
  if (!conf) return [];
  return [...waits.values()].filter((w) => w.since)
    .map((w) => ({ w, names: OS.kakaoNames(conf.applicants.find((a) => a.id === w.app)) })).filter((x) => x.names.length);
}

/** 🔐 메시지에 붙일 줄: 카톡 중계가 누구의 카톡을 보는지 */
async function relayLine(app) {
  const conf = await relayConf();
  const names = conf ? OS.kakaoNames(conf.applicants.find((a) => a.id === app)) : [];
  return names.length ? `\n📲 카톡 중계: 「${names.join('」 · 「')}」에게서 카톡으로 온 번호는 저절로 넣습니다.` : '';
}

/** 묻지 못한 까닭을 남긴다(대시보드 「카톡 중계」에 보임). 되면 지운다 */
async function noteRelay(why) {
  const { relayError } = await local.get('relayError');
  if (why) { if (!relayError || relayError.why !== why) await local.set({ relayError: { t: Date.now(), why } }); }
  else if (relayError) await local.set({ relayError: null });
}

function relayWatch() {
  if (relayer || !waits.size) return;
  relayer = relayLoop().catch((e) => console.warn('[수강신청 도우미] 카톡 중계가 멈췄습니다', e)).finally(() => { relayer = null; nativeClose(); });
}

/** 인증 창이 열린 신청이 있는 동안 카톡으로 온 번호를 묻고, 오면 가른다. 쓸 기다림이 없어지면 끝난다(다시 물을 때 새로 시작) */
async function relayLoop() {
  for (let fails = 0; ;) {
    const list = await relayWaits();
    if (!list.length) return;
    try {
      const names = [...new Set(list.flatMap((x) => x.names))];
      const since = Math.min(...list.map((x) => x.w.since)) - RELAY_SLACK;
      const res = await nativeCall({ type: 'codes', names, since });
      if (!res || !res.ok) throw new Error((res && res.error) || '답이 없음');
      fails = 0;
      relayWarned = false;
      await noteRelay(null);
      for (const m of res.messages || []) await relayed(m);
    } catch (e) {
      fails++;
      const why = relayWhy(e.message);
      await noteRelay(why);
      if (!relayWarned) {
        relayWarned = true;
        await tgSend(`⚠️ 카톡 중계: ${why}\n카톡으로 받은 번호는 텔레그램으로 답장해 주세요.`);
      }
    }
    await sleep(fails ? Math.min(30000, RELAY_EVERY * 2 ** fails) : RELAY_EVERY);
  }
}

/** 카톡으로 온 글 하나({ key, sender, at, exact, text, code })를 맞는 신청에 넘긴다 */
async function relayed(m) {
  if (relaySeen.has(m.key)) return;
  relaySeen.add(m.key);
  while (relaySeen.size > SEEN_KEEP) relaySeen.delete(relaySeen.values().next().value);
  await session.set({ relaySeen: [...relaySeen] });
  const text = String(m.text || '');
  const code = /^\d{6}$/.test(m.code) ? m.code : (text.match(CODE_RE) || [])[1];   // 중계 프로그램이 글 전체에서 찾아 준 번호(text 는 앞 300자뿐)
  if (!code) return;
  const sentAt = m.exact ? m.at : m.at + 59999;   // 분까지만 적힌 글은 그 분이 끝날 때 보낸 것일 수도 있다
  const fits = (await relayWaits()).filter(({ w, names }) => names.includes(m.sender) && sentAt >= w.since - RELAY_SLACK).map(({ w }) => w);
  let target = fits.length === 1 ? fits[0] : null;
  if (fits.length > 1) {   // 같은 사람이 여러 신청에서 기다림: 글에 든 사이트 이름으로 가른다
    const named = fits.filter((w) => [OS.SITES[w.site].name, OS.SITES[w.site].tag].some((word) => text.includes(word)));
    target = named.length === 1 ? named[0] : null;
    if (!target) {
      await tgSend(`❓ 카카오톡(${m.sender})으로 온 번호를 어느 신청에 넣을지 몰라 넣지 않았습니다: ${code}\n`
        + '그 신청의 🔐 메시지를 길게 눌러 「답장」으로 이 번호를 보내 주세요.\n' + fits.map((w) => `· ${OS.tagOf(w.site)}${w.label}`).join('\n'));
      return;
    }
  }
  if (!target || target.tried.includes(code)) return;
  target.tried.push(code);
  if (target.busy) { target.held.push({ code, from: m.sender }); await saveWaits(); return; }   // 앞 번호를 쓰는 중 — 다시 물으면 넘긴다
  await hand(target, { code, from: m.sender });
}

/** 대시보드 「연결 확인」: 중계 프로그램을 띄워 myLore 자료를 읽을 수 있는지 본다 */
async function relayPing() {
  try {
    const res = await nativeCall({ type: 'ping' });
    if (!res || !res.ok) throw new Error((res && res.error) || '답이 없음');
    await noteRelay(null);
    relayWatch();   // 인증번호를 기다리는 도중에 켰으면 이제부터 묻는다(기다림이 없으면 아무것도 하지 않음)
    return { ok: true, lastAt: res.lastAt || 0 };
  } catch (e) {
    const why = relayWhy(e.message);
    await noteRelay(why);
    return { ok: false, error: why };
  } finally {
    if (!relayer) nativeClose();
  }
}
