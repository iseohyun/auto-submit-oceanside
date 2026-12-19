/*
 * 시험 환경: 받아 둔 사이트 화면(site/ 오션사이드, site/bandabi/ 반다비)을 그대로 주는 모의 서버 + 모의 텔레그램 + 격리된 시험용 크로미움(확장 사본).
 * 예약 사이트와 텔레그램 주소는 모두 이 서버로 돌리고 나머지 주소는 막는다(jQuery CDN만 예외). 실제 사이트 · 텔레그램에는 아무것도 가지 않는다.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

const HERE = import.meta.dirname;
const PROJECT = process.env.PROJECT || path.resolve(HERE, '..', '..');
const SITE_DIR = path.join(HERE, 'site');
export const SITE = 'https://reserv.tfunkorea.co.kr';
export const SITE_URL = `${SITE}/sale/siteDetail/OCEANSIDE?indivimall=oceanside`;
/** 서비스 워커를 나눈 파일들(시나리오가 고칠 곳을 가리킬 때 쓴다) */
export const W = { tabs: 'src/worker/tabs.js', records: 'src/worker/records.js', telegram: 'src/worker/telegram.js', relay: 'src/worker/relay.js' };
/** 카톡 중계 프로그램(크롬 네이티브 메시징) 대신 모의 서버의 /__kakao 를 부르게 하는 사본(api.kakao 로 넣은 글을 준다). 워커의 nativeCall 첫머리를 바꾼다 */
export const KAKAO_CALL = 'function nativeCall(msg) {';
export const KAKAO = [W.relay, KAKAO_CALL, `${KAKAO_CALL} return fetch('${SITE}/__kakao', { method: 'POST', body: JSON.stringify(msg) }).then((r) => r.json());`];
export const BANDABI_URL = `${SITE}/sale/siteDetail/BANDABI?indivimall=bandabi`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 받아 둔 사이트 하나: { company, key(저장 열쇠), meta, page(파일 이름) } */
function siteData(company, key, dir) {
  if (!fs.existsSync(path.join(dir, 'meta.json'))) return null;
  const cache = new Map();
  const page = (name) => { if (!cache.has(name)) cache.set(name, fs.readFileSync(path.join(dir, name), 'utf8')); return cache.get(name); };
  return { company, key, meta: JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')), page };
}
const OCEAN = siteData('OCEANSIDE', 'oceanside', SITE_DIR);
if (!OCEAN) throw new Error('사이트 화면이 없습니다. 먼저 「node fetch-site.mjs」를 한 번 돌려 주세요.');
const BANDABI = siteData('BANDABI', 'bandabi', path.join(SITE_DIR, 'bandabi'));
// 두 사이트 시나리오가 반다비 강습 목록을 읽으므로 반다비 화면도 꼭 있어야 한다(없으면 시나리오 목록을 읽는 데서 알 수 없는 오류로 멈춘다)
if (!BANDABI) throw new Error('반다비 사이트 화면이 없습니다. 「node fetch-site.mjs bandabi」도 한 번 돌려 주세요.');
const SITES = Object.fromEntries([OCEAN, BANDABI].map((x) => [x.company, x]));
const { meta } = OCEAN;
const page = OCEAN.page;

// ── 시험용 크로미움 · 인증서 ───────────────────────────────
/** 확장을 명령줄로 읽을 수 있는 크로미움(보통 크롬은 안 됨). 없으면 npx playwright-core install chromium */
function findChromium() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const root = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  const dirs = fs.existsSync(root) ? fs.readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => b.slice(9) - a.slice(9)) : [];
  const exe = dirs.flatMap((d) => ['chrome-win64', 'chrome-win'].map((x) => path.join(root, d, x, 'chrome.exe'))).find((f) => fs.existsSync(f));
  if (!exe) throw new Error('시험용 크로미움이 없습니다. 「npx playwright-core install chromium」으로 받거나 CHROME_PATH 를 정해 주세요.');
  return exe;
}
export const CHROME = findChromium();

/** 모의 서버의 자체 서명 인증서. 처음 한 번 openssl(Git for Windows 에 들어 있음)로 만든다.
 *  이름을 .pem 으로 하지 않는다: 크롬은 확장 폴더 안에 .pem 열쇠가 있으면 확장 목록에 경고를 띄운다 */
function certificate() {
  const [key, cert] = ['server.key', 'server.crt'].map((f) => path.join(HERE, f));
  if (!fs.existsSync(key) || !fs.existsSync(cert)) {
    const git = (() => { try { return path.join(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '..', '..', '..', 'usr', 'bin', 'openssl.exe'); } catch { return ''; } })();
    const args = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3650', '-subj', '/CN=oceanside-test', '-keyout', key, '-out', cert];
    const exe = ['openssl', git].find((x) => { try { execFileSync(x, args, { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } }); return true; } catch { return false; } });
    if (!exe) throw new Error('openssl 을 찾지 못해 시험용 인증서를 만들지 못했습니다(Git for Windows 를 깔면 됩니다).');
  }
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}
const CERT = certificate();

// ── 강습 표 ────────────────────────────────────────────────
const plain = (s) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const ROW_RE = /<tr[^>]*>[\s\S]*?<\/tr>/g;
const cellsOf = (tr) => [...tr.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map((m) => plain(m[1]));
/** 상품분류 안의 강습들 [{ name, kind }] */
export const classesOf = (code, site = OCEAN) => (site.page(`classes-${code}.html`).match(ROW_RE) || []).map(cellsOf)
  .filter((c) => c.length >= 9 && c[0] !== '대분류').map((c) => ({ name: c[3], kind: c[2] }));

/** 강습 표를 사이트 모양 그대로 만든다. free: { 강습명: 잔여 } — 나머지 줄은 자리가 없는 줄로 */
function tableHtml(site, group, product, free) {
  let n = 0;
  return site.page(`classes-${product.code}.html`).replaceAll(site.meta.group.name, group.name).replace(ROW_RE, (tr) => {
    const c = cellsOf(tr);
    if (c.length < 9 || c[0] === '대분류') return tr;
    const left = free[c[3]] || 0;
    const sub = `C${product.code.slice(1)}${++n}`;
    const save = `trClick(this); fn_selectedTr.saveItem('${site.company}', '${group.code}', '${group.name}', '${product.code}', '${product.name}', '${sub}', '${c[2]}-${c[3]}-${c[4]}', '${c[5].replace(/\D/g, '')}')`;
    let k = 0;
    return tr.replace(/^<tr[^>]*>/, left ? `<tr onclick="${save}" style="cursor:pointer;">` : '<tr style="background-color:darkgray;">')
      .replace(/(<th[^>]*>)[\s\S]*?(<\/th>)/g, (m, a, b) => (++k === 8 ? `${a}${left}${b}` : m))
      .replace(/\s+disabled(="[^"]*")?(?=\s*>)/, '').replace(/(<input type="radio"[^>]*?)>/, left ? '$1>' : '$1 disabled>');
  });
}

// ── 확장 사본 ──────────────────────────────────────────────
/** 수강신청 목록 한 줄. 반다비 줄은 { site: 'BANDABI' } */
export const wish = (productCode, className, { id = 'w1', who = 'a1', site = 'OCEANSIDE', group = SITES[site].meta.group, ...rest } = {}) => ({
  id, applicantId: who, productCode, productName: SITES[site].meta.products.find((p) => p.code === productCode).name, className, status: 'pending',
  ...(group ? { groupCode: group.code, groupName: group.name } : {}), ...rest,
});
export const GROUPS = meta.groups;
const catalogOf = (site) => site && ({ groups: site.meta.groups, group: site.meta.group, products: site.meta.products.map((p) => ({ ...p, classes: classesOf(p.code, site) })), at: Date.now(), byGroup: {} });
export const CATALOG = catalogOf(OCEAN);
export const BANDABI_CATALOG = catalogOf(BANDABI);

// 저장 꼴: 함께 쓰는 것(settings · applicants · drawer · tgError)과 사이트마다의 것(「사이트.이름」). 설정 중 사이트 것은 아래 둘
const SHARED_KEYS = ['settings', 'applicants', 'drawer', 'tgError'];
const SITE_FIELDS = ['monitoring', 'watch'];
/** 시험이 주는 값(사이트 이름 없이: wishes · catalog · latest …)을 지금 저장 꼴로. legacy 면 사이트가 하나뿐이던 때의 꼴 그대로.
 *  사이트 이름이 붙은 열쇠(「bandabi.wishes」)는 그대로 둔다 */
function storageOf({ legacy, site = 'oceanside', ...values }) {
  if (legacy) return values;
  const out = {};
  Object.entries(values).forEach(([k, v]) => {
    if (k.includes('.')) { out[k] = v; return; }
    if (k !== 'settings') { out[SHARED_KEYS.includes(k) ? k : `${site}.${k}`] = v; return; }
    out.settings = Object.fromEntries(Object.entries(v).filter(([f]) => !SITE_FIELDS.includes(f)));
    out[`${site}.settings`] = Object.fromEntries(Object.entries(v).filter(([f]) => SITE_FIELDS.includes(f)));
  });
  return out;
}

/** 시험마다 확장 사본을 만든다. patches: [[파일, 찾을 글, 바꿀 글]](찾을 글이 정확히 한 번), worker: 서비스 워커에 더할 코드,
 *  seed: 처음 저장된 값(사이트 이름 없이 적으면 오션사이드 자리에). seed.legacy: 예전 꼴로 넣고, 워커가 켜질 때처럼 옮기게 한다 */
function makeExt({ name, patches = [], seed = {}, worker = '', hideAfter, siteTabAfter, urls = [] }) {
  const dir = path.join(HERE, 'ext', name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  ['manifest.json', 'background.js', 'src'].forEach((f) => fs.cpSync(path.join(PROJECT, f), path.join(dir, f), { recursive: true }));
  patches.forEach(([file, from, to]) => {
    const p = path.join(dir, file);
    const s = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
    if (s.split(from).length !== 2) throw new Error(`${name}: 고칠 자리가 한 곳이 아닙니다 — ${file} 의 「${from.slice(0, 60)}」`);
    fs.writeFileSync(p, s.replace(from, () => to));
  });
  const data = storageOf({
    applicants: [{ id: 'a1', name: '홍길동', phone: '01000000000' }],
    wishes: [wish('B104', '0930 연수')],
    catalog: CATALOG,
    ...seed,
    settings: { monitoring: true, intervalSec: 5, telegram: { token: 'TEST', chatId: '1' }, ...seed.settings },
  });
  // 예전 꼴은 넣은 뒤 워커가 켜질 때 하는 일(옮기기 → 알람 맞추기)을 한 번 더 한다(설치 때는 넣기 전에 이미 했으므로)
  const migrate = seed.legacy ? '.then(() => OSS.migrate()).then(() => syncWatch())' : '';
  const later = (sec, url, active = true) => (sec ? `setTimeout(() => chrome.tabs.create({ url: '${url}', active: ${active} }), ${sec * 1000});` : '');
  // 처음 주소가 여럿이면 둘째부터는 뒤 탭으로 연다(시험용 크로미움은 명령줄에 주소를 둘 주면 아무것도 열지 않는다)
  const more = urls.slice(1).map((url, i) => later(1.5 + i, url, false)).join('');
  const code = `chrome.runtime.onInstalled.addListener(({ reason }) => { if (reason !== 'install') return; chrome.storage.local.set(${JSON.stringify(data)})${migrate};
${later(hideAfter, `${SITE}/__blank`)}${later(siteTabAfter, SITE_URL)}${more} });\n${worker}\n`;
  const bg = path.join(dir, 'background.js');
  fs.writeFileSync(bg, code + fs.readFileSync(bg, 'utf8'));
  return dir;
}

// ── 기록 ───────────────────────────────────────────────────
/** 시험에서 일어난 일들 [{ at: 초, kind, text }] 을 물어보는 도구 */
export class Log {
  events = [];
  all(kind, re = /./) { return this.events.filter((e) => e.kind === kind && re.test(e.text)); }
  count(kind, re) { return this.all(kind, re).length; }
  /** 그런 일이 (after 초 뒤에) 처음 일어난 때(초). 없으면 NaN */
  at(kind, re = /./, after = 0) { const e = this.events.find((x) => x.kind === kind && x.at >= after && re.test(x.text)); return e ? e.at : NaN; }
  /** 이어진 두 일 사이의 간격들(초) */
  gaps(kind, re, from = 0, to = Infinity) { const t = this.all(kind, re).map((e) => e.at).filter((x) => x >= from && x <= to); return t.slice(1).map((x, i) => x - t[i]); }
}

// ── 모의 서버 ──────────────────────────────────────────────
const DEFAULT_SEAT = 'B104|0930 연수';
// 사이트 화면에 얹는 관찰 코드: 인증 창 · 번호 칸 · 탭이 보이는지를 기록하고, 시험이 시키는 것(api.cmd)을 1초마다 받아 실행한다.
// api.cmd 는 신청 화면(예약 정보 · 인증 창)이 떠 있는 탭만 받는다 — 입장하면 감시를 넘겨받는 탭이 따로 열리기 때문
const PROBE = `<script>(function(){const p=(kind,text)=>fetch('/__ev',{method:'POST',body:JSON.stringify({kind,text})});window.__p=p;
const m=document.getElementById('authModal'),n=document.getElementById('authNumber');let last='';
const st=()=>{const d=getComputedStyle(m).display==='none'?'닫힘':'열림';if(d!==last){last=d;p('인증창',d);}};
new MutationObserver(st).observe(m,{attributes:true});st();
document.addEventListener('visibilitychange',()=>p('탭',document.visibilityState));
n.addEventListener('input',()=>p('번호칸',n.value.length+'자리'));
const r=document.getElementById('resInfoArea');const booking=()=>!!(r&&r.getClientRects().length)||last==='열림';
setInterval(async()=>{try{const c=await(await fetch('/__cmd?booking='+(booking()?1:0))).text();if(c)eval(c);}catch{}},1000);})();</script>`;

/**
 * 시나리오(sc) 하나의 서버. sc 에서 쓰는 것:
 *  seat: 자리가 나는 줄(「상품|강습명」 또는 「모집|상품|강습명」, 여러 줄이면 배열), openAt: 자리가 나는 때(초, 없으면 처음부터), closeAt: 자리가 없어지는 때,
 *  seatAt: 줄마다 따로 자리가 나는 때({ 줄: 초 }, 없는 줄은 openAt),
 *  always: 늘 자리가 있는 줄
 *  fail(요청 이름, 상품코드, 초) → '500' · 'hang'(답하지 않음). 약속이면 그때까지 답을 미룬다, available(초, 상품코드) → 'Y' · 'N'(신청 확인. 약속이면 그만큼 늦게 답함), otpSeconds · otpDelay(번째)
 *  save(번째) → 저장 결과 코드 · '500' · 'html'(정상 응답인데 JSON 이 아님: 점검 화면 등) · 'hang'(답하지 않음). 약속이면 그만큼 늦게 답함,
 *  page: 사이트 화면에 더할 코드(글 또는 몇 번째 읽기인지 받는 함수), hangPage(번째): 사이트 화면이 답하지 않음,
 *  slowPage(번째): 사이트 화면이 늦게 오는 시간(ms),
 *  badPage(번째, 초) → '502'(사이트의 오류 화면) · 'cut'(연결이 끊겨 크롬의 오류 화면),
 *  tgFail(번째, 글) → '500' · '403' · 'cut', updatesFail(요청, api): 답장 듣기(getUpdates)가 500
 */
async function startServer(sc, api) {
  const { ev } = api;
  const now = () => (Date.now() - api.t0) / 1000;
  const rowsOf = (list) => [list || []].flat().map((s) => (s.split('|').length === 3 ? s : `${meta.group.code}|${s}`).split('|'));   // 모집을 적지 않으면 오션사이드 성인
  const freeIn = (group, code) => {
    const t = now();
    const open = (s) => t >= ((sc.seatAt || {})[s] ?? (sc.openAt || 0)) && t < (sc.closeAt || Infinity);
    return Object.fromEntries([...rowsOf(sc.always), ...rowsOf([sc.seat || DEFAULT_SEAT].flat().filter(open))].filter(([g, p]) => g === group && p === code).map(([, , name]) => [name, 1]));
  };
  const answerUpdates = (b, res, json) => {
    api.waiters.splice(0).forEach((answer) => answer('conflict'));   // 진짜 텔레그램처럼: 새로 들으면 앞에 듣고 있던 것은 409 로 끊는다
    if (b.offset === -1) { json({ ok: true, result: api.updates.slice(-1) }); return; }
    const from = Number(b.offset) || 0;
    const get = () => api.updates.filter((u) => u.update_id >= from);
    ev('폴링', `getUpdates timeout=${b.timeout}`);
    let over = false;
    const answer = (why) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      if (why === 'conflict') json({ ok: false, error_code: 409, description: 'Conflict: terminated by other getUpdates request' }, 409);
      else json({ ok: true, result: get() });
    };
    const timer = setTimeout(answer, (Number(b.timeout) || 0) * 1000);
    res.on('close', () => { if (!over) { over = true; clearTimeout(timer); ev('폴링끊김', '답하기 전에 연결이 끊김(서비스 워커가 멈춤)'); } });
    if (get().length) answer(); else api.waiters.push(answer);
  };

  const server = https.createServer(CERT, async (req, res) => {
    const host = String(req.headers.host || '');
    const url = req.url.split('?')[0];
    let data = '';
    for await (const chunk of req) data += chunk;
    const send = (code, type, s) => { if (!res.writableEnded && !res.destroyed) { res.writeHead(code, { 'Content-Type': `${type};charset=utf-8`, 'Cache-Control': 'no-store' }); res.end(s); } };
    const json = (o, code = 200) => send(code, 'application/json', JSON.stringify(o));
    const html = (s) => send(200, 'text/html', s);

    if (host.startsWith('code.jquery.com')) { ev('jQuery', '요청을 받았지만 답하지 않음'); return; }
    if (host.startsWith('api.telegram.org')) {
      const b = data ? JSON.parse(data) : {};
      if (url.endsWith('/getUpdates')) {
        if (sc.updatesFail && sc.updatesFail(b, api)) { ev('듣기실패', `offset=${b.offset}`); json({ ok: false, error_code: 500, description: 'Internal Server Error' }, 500); return; }
        answerUpdates(b, res, json);
        return;
      }
      const bad = sc.tgFail && sc.tgFail(api.tgSent = (api.tgSent || 0) + 1, b.text);
      if (bad) { ev('전송실패', `${bad} ${b.text}`); if (bad === 'cut') res.destroy(); else json({ ok: false, error_code: Number(bad), description: bad === '403' ? 'Forbidden: bot was blocked by the user' : 'Internal' }, Number(bad)); return; }
      // 글 모양(entities): 실제 텔레그램처럼 글 밖을 가리키면 거절하고, 고정폭(누르면 복사) 부분은 「복사」로 남긴다
      const ents = b.entities || [];
      if (ents.some((x) => !(x.offset >= 0 && x.length > 0 && x.offset + x.length <= String(b.text).length))) { ev('전송실패', `400 ${b.text}`); json({ ok: false, error_code: 400, description: "Bad Request: can't parse entities" }, 400); return; }
      const id = api.msgId = (api.msgId || 0) + 1;   // 시험은 이 글의 일(on)에서 api.msgId 로 이 메시지에 답장할 수 있다
      ev('텔레그램', b.text);
      ents.filter((x) => x.type === 'pre' || x.type === 'code').forEach((x) => ev('복사', b.text.slice(x.offset, x.offset + x.length)));
      json({ ok: true, result: { message_id: id, date: Math.floor(Date.now() / 1000), chat: { id: Number(b.chat_id) || 1 }, text: b.text } });
      return;
    }
    if (url === '/__ev') { const e = JSON.parse(data); ev(e.kind, e.text); json({}); return; }
    if (url === '/__cmd') { const c = /[?&]booking=1/.test(req.url) ? api.cmd : ''; if (c) api.cmd = ''; send(200, 'text/plain', c); return; }
    if (url === '/__blank') { html('<title>다른 탭</title>'); return; }
    if (url === '/__kakao') {   // 카톡 중계 프로그램(relay/host.mjs) 대신: 시나리오가 api.kakao 로 넣은 글을 같은 규칙(이름 · since)으로 준다
      const b = JSON.parse(data || '{}');
      if (b.type === 'ping') { json({ id: b.id, ok: true, version: 1, lastAt: Date.now() - 60000 }); return; }
      if (b.type !== 'codes') { json({ id: b.id, ok: false, error: '모르는 부탁' }); return; }
      api.kakaoPolls = (api.kakaoPolls || 0) + 1;
      const names = b.names || [];
      json({ id: b.id, ok: true, messages: api.kakaoMsgs.filter((m) => names.includes(m.sender) && (m.exact ? m.at >= b.since : m.at + 60000 > b.since)) });
      return;
    }
    const pageOf = url.match(/^\/sale\/siteDetail\/([A-Z0-9]+)$/);
    if (pageOf && SITES[pageOf[1]] && pageOf[1] !== 'OCEANSIDE') {   // 반다비 화면(오션사이드처럼 늦게 · 오류로 주는 시험은 없다)
      const k = api.bloads = (api.bloads || 0) + 1;
      ev('페이지', `${SITES[pageOf[1]].key} ${k}번째 읽음`);
      html(SITES[pageOf[1]].page('page.html') + PROBE);
      return;
    }
    if (url.startsWith('/sale/siteDetail/OCEANSIDE')) {
      const k = api.loads = (api.loads || 0) + 1;
      if (sc.hangPage && sc.hangPage(k)) { ev('페이지', `${k}번째 — 답하지 않음`); return; }
      const broken = sc.badPage && sc.badPage(k, now());
      if (broken) {
        ev('페이지', `${k}번째 — 오류 화면(${broken})`);
        if (broken === 'cut') req.socket.destroy(); else send(Number(broken), 'text/html', `<html><head><title>${broken}</title></head><body><h1>${broken}</h1></body></html>`);
        return;
      }
      if (sc.slowPage) {
        await sleep(sc.slowPage(k) || 0);
        if (res.destroyed) { ev('페이지', `${k}번째 — 받기 전에 그만둠`); return; }
      }
      ev('페이지', `${k}번째 읽음`);
      const own = typeof sc.page === 'function' ? sc.page(k) : sc.page;
      html((sc.otpSeconds ? page('page.html').replaceAll('authTimeLeft = 180', `authTimeLeft = ${sc.otpSeconds}`) : page('page.html')) + PROBE + (own ? `<script>${own}</script>` : ''));
      return;
    }

    const q = new URLSearchParams(data);
    const name = url.split('/').pop();
    // 어느 사이트의 요청인가: 보낸 회사 코드, 없으면 보낸 화면의 주소
    const from = String(req.headers.referer || '').match(/\/sale\/siteDetail\/([A-Z0-9]+)/);
    const site = SITES[q.get('companyCode')] || (from && SITES[from[1]]) || OCEAN;
    const group = site.meta.groups.find((g) => g.code === q.get('productGroupCode')) || site.meta.group;
    const product = site.meta.products.find((p) => p.code === q.get('productCode'));
    const bad = sc.fail && url.startsWith('/company/') && await sc.fail(name, product && product.code, now());
    const mark = bad ? ` → ${bad}` : '';
    if (name === 'selectProductGroupList' || name === 'selectProductList') ev('요청', `${name}${name === 'selectProductList' ? ` ${group.code}` : ''}${mark}`);
    const free = name === 'selectSubProductListForClassLimit' ? freeIn(group.code, product.code) : {};
    if (name === 'selectSubProductListForClassLimit') ev('표', `${group.code} ${product.code}${Object.keys(free).length ? ` · 자리: ${Object.keys(free).join(', ')}` : ''}${mark}`);
    if (bad === 'hang') return;
    if (bad) { send(Number(bad), 'text/plain', 'error'); return; }
    switch (name) {
      case 'selectProductGroupList': html(site.page('groups.html')); return;
      // 어린이 모집에는 성인강습(초 · 중 · 고급) 모양의 상품분류만 둔다
      case 'selectProductList': html(site.page('products.html').split(/(?=<div class="col-lg-3 col-md-6)/).filter((x) => group.code === site.meta.group.code || !/'B10[4-9]', 'productCard'/.test(x)).join('')); return;
      case 'selectSubProductListForClassLimit': html(tableHtml(site, group, product, free)); return;
      case 'selectAvailableCntForEducationReserve': { const yn = sc.available ? await sc.available(now(), product.code) : 'Y'; ev('신청확인', `${group.code} ${product.code} ${q.get('subProductCode')} ${yn}`); json({ availableYN: yn }); return; }
      case 'insertTfOrderLogReqData': ev('입장', `${group.code} ${product.code} ${q.get('productSubName')}`); json({ resInsResult: 1 }); return;
      case 'sendOTP': {
        const n = api.sent = (api.sent || 0) + 1;
        if (sc.otpDelay) await sleep(sc.otpDelay(n));
        api.otp = String(100000 + Math.floor(Math.random() * 899999));
        api.otpOf[site.key] = api.otp;   // 사이트마다 마지막으로 보낸 번호
        api.otpBy[q.get('userName') || ''] = api.otp;   // 신청인마다(같은 사이트에서 함께 신청할 때)
        ev('인증발송', `${n}번째${site === OCEAN ? '' : ` · ${site.key}`}`);
        json({ resultFlag: '0', otpCode: api.otp });
        return;
      }
      case 'insertTfOrderLogOnlyRes': {
        const r = sc.save ? await sc.save(api.saves = (api.saves || 0) + 1) : 1;
        ev('예약저장', `${group.code} ${product.code} 이름 ${q.get('userName') ? '있음' : '없음'} · 연락처 ${q.get('userPhoneNumber') ? '있음' : '없음'} → ${r}`);
        if (r === 'hang') return;
        if (r === '500') send(500, 'text/plain', 'error');
        else if (r === 'html') html('<html><body><h1>시스템 점검 중입니다</h1></body></html>');
        else json({ resInsResult: r });
        return;
      }
      default: send(404, 'text/plain', '');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return server;
}

// ── 한 번 돌리기 ───────────────────────────────────────────
const removeDir = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* 임시 폴더라 남아도 된다 */ } };

/**
 * 시나리오 하나를 돌리고 { log, errors } 를 준다. 위의 서버 · 확장 설정에 더해:
 *  seconds: 가장 오래 도는 시간, on(api, e): 일이 일어날 때마다(api.say 로 답장, api.cmd 로 신청 화면이 떠 있는 사이트 탭에서 실행, api.finish 로 끝냄),
 *  drive({ ctx, api }): 화면을 직접 눌러 보는 시험(playwright). 디버거가 붙으므로 워커 수명을 보는 시험에는 쓰지 않는다
 */
export async function run(sc, { echo = false } = {}) {
  const log = new Log();
  const api = sc.api = { t0: Date.now(), log, updates: [], waiters: [], cmd: '', otp: '', otpOf: {}, otpBy: {}, over: false, seen: {}, kakaoMsgs: [] };
  api.ev = (kind, text) => {
    const e = { at: (Date.now() - api.t0) / 1000, kind, text: String(text ?? '') };
    log.events.push(e);
    if (echo) console.log(line(e));
    if (sc.on) sc.on(api, e);
  };
  api.say = (text, chat = { id: 1, first_name: '홍길동' }, replyTo = 0) => {   // 사용자가 텔레그램에 답장(replyTo: 봇의 그 메시지에 「답장」으로)
    api.ev('답장', replyTo ? `${text} (메시지 ${replyTo}에 답장)` : text);
    api.updates.push({ update_id: 1000 + api.updates.length, message: { chat, text, date: Math.floor(Date.now() / 1000), ...(replyTo ? { reply_to_message: { message_id: replyTo } } : {}) } });
    api.waiters.splice(0).forEach((answer) => answer());
  };
  api.finish = (ms = 1000) => setTimeout(() => { api.over = true; }, ms);
  /** 신청인이 운영자 카톡으로 보낸 글(myLore 가 모은 것). 카톡 중계 모의(/__kakao)가 준다. ago: 몇 초 전에 보냈나,
   *  source: 'kakaotalk' 이면 대화 원문(시각은 분까지 — 같은 글이 알림 사본 뒤에 원문으로 다시 들어오는 것) */
  api.kakao = (sender, text, { ago = 0, source = 'notification' } = {}) => {
    const t = Date.now() - ago * 1000;
    const exact = source === 'notification';
    api.ev('카톡', `${sender}: ${text}${exact ? '' : ' (원문)'}`);
    api.kakaoMsgs.push({ key: `${source}:${api.kakaoMsgs.length + 1}`, sender, text, exact, at: exact ? t : t - (t % 60000) });
  };

  const server = await startServer(sc, api);
  const { port } = server.address();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'os-rig-'));
  const ext = makeExt(sc);
  const hosts = ['reserv.tfunkorea.co.kr', 'api.telegram.org', ...(sc.hangJquery ? ['code.jquery.com'] : [])].map((h) => `MAP ${h} 127.0.0.1:${port}`);
  const args = [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--no-first-run', '--no-default-browser-check', '--disable-sync', '--ignore-certificate-errors', '--test-type',
    `--host-resolver-rules=${[...hosts, `MAP * ~NOTFOUND${sc.hangJquery ? '' : ',EXCLUDE code.jquery.com'}`].join(',')}`,
    // 마지막 것: 새 프로필은 개발자 모드가 꺼져 있어, 확장을 새로 읽으면(↻) 크로미움이 확장을 꺼 버린다
    '--disable-features=LocalNetworkAccessChecks,DisableLoadExtensionCommandLineSwitch,ExtensionDisableUnsupportedDeveloper'];
  const errors = [];
  try {
    if (sc.drive) {
      const { chromium } = await import('playwright-core');
      const ctx = await chromium.launchPersistentContext(profile, {
        executablePath: CHROME, headless: true, args, ignoreDefaultArgs: ['--disable-extensions'], viewport: { width: 1400, height: 900 }, ignoreHTTPSErrors: true,
      });
      ctx.on('weberror', (e) => errors.push(String(e.error())));
      try { await sc.drive({ ctx, api }); } catch (e) { errors.push(`시험이 끊김: ${String(e.message || e).split('\n')[0]}`); }
      await ctx.close();
    } else {
      const chrome = spawn(CHROME, [`--user-data-dir=${profile}`, '--headless=new', '--window-size=1400,900', ...args, (sc.urls || [SITE_URL])[0]], { stdio: 'ignore' });
      const until = Date.now() + sc.seconds * 1000;
      while (Date.now() < until && !api.over) await sleep(200);
      try { execFileSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* 이미 끝남 */ }
      await sleep(800);
    }
  } finally {
    server.closeAllConnections();
    server.close();
    removeDir(profile);
    removeDir(ext);
  }
  return { log, errors, api };
}

export const line = (e) => `${e.at.toFixed(1).padStart(6)}s  ${e.kind.padEnd(6, '　')} ${e.text.replace(/\n/g, ' ⏎ ').slice(0, 260)}`;
