/*
 * 카톡 중계(특별 프로그램). 크롬 확장이 인증번호를 기다리는 동안 크롬 네이티브 메시징으로 띄운다.
 * myLore가 휴대폰에서 모은 카톡을 myLore 자료(메타 DB)에서 읽기 전용으로 찾아, 정한 사람이 보낸 글 가운데 6자리 번호가 든 것만 돌려준다.
 * myLore에는 아무것도 쓰지 않고, myLore에 일을 시키지도 않는다(myLore는 저장소로만 쓴다).
 *  - 휴대폰 알림으로 들어온 카톡(알림 사본): source='notification', room_or_sender='com.kakao.talk', sender = 알림 제목
 *    (1:1 대화는 상대 이름, 단체방은 「방 (보낸 사람)」), 시각은 「HH:MM:SS」
 *  - 대화 원문으로 들어온 카톡: source='kakaotalk', sender = 말한 사람, 시각은 분까지(「오전 7:09」 · 「19:05」).
 *    알림 사본이 원문과 맞으면 myLore가 사본을 지우므로 같은 글이 출처를 바꿔 다시 보일 수 있다(확장이 같은 번호를 두 번 넣지 않는다)
 * 부탁 · 답(크롬이 4바이트 길이 + UTF-8 JSON 으로 주고받는다. 부탁의 id 를 답에 그대로 붙인다):
 *  { type: 'ping' } → { ok, version, lastAt }   lastAt: myLore에 마지막으로 들어온 카톡 알림 시각(ms, 없으면 0)
 *  { type: 'codes', names: [카톡 이름 …], since: ms } → { ok, messages: [{ key, sender, at, exact, text, code }] }
 *     since 뒤에 보낸 글만(분까지만 적힌 글은 그 분이 since 를 지나면). since 는 꼭 있어야 하고, 하루보다 오래전이면 하루 전으로 본다
 *     (없이 받으면 지난 글을 모두 뒤지게 된다). key: 출처:id, sender: names 가운데 맞은 이름,
 *     at: 보낸 시각(ms), exact: 시각이 초까지 적혔는가, text: 글(앞부분), code: 글 전체에서 찾은 6자리
 *  잘못되면 { ok: false, error } — error 에는 이 컴퓨터의 경로를 넣지 않는다(대시보드와 텔레그램으로 가는 글이다)
 * 자료 위치: 환경 변수 KAKAO_RELAY_DB(시험용) → myLore MCP 설정(mcp_config.json)의 dbPath → %APPDATA%\com.iseohyun.mylore\mylore_meta.db
 * 설치: node relay/install.mjs <확장 ID> (Node 22.13 이상, node:sqlite). 시험: node dev/test/relay-host.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const VERSION = 1;
const CODE_RE = /(?<!\d)\d{6}(?!\d)/;
const MAX_ROWS = 500;      // 출처마다 최근 것부터 이만큼만 읽는다
const MAX_MESSAGES = 50;   // 한 번에 돌려주는 글 수(최근 것)
const MAX_TEXT = 300;      // 글은 이만큼만(번호와 사이트 이름을 찾는 데만 쓴다)
const MAX_NAMES = 50;      // 한 번에 묻는 이름 수
const MAX_BACK_MS = 24 * 60 * 60 * 1000;   // since 는 이만큼 전까지만(확장은 인증 창이 열린 때를 준다. 답장 대기는 길어야 3시간)
const MAX_FRAME = 1024 * 1024;             // 부탁 하나의 크기(바이트). 넘으면 길이가 깨진 것으로 본다

/** 오류 글에서 이 컴퓨터의 경로(사용자 이름이 든다)를 뺀다 */
function hidePaths(text) {
  const known = [process.env.KAKAO_RELAY_DB, process.env.APPDATA, process.env.LOCALAPPDATA, process.env.USERPROFILE]
    .filter(Boolean).sort((a, b) => b.length - a.length);
  let out = String(text);
  for (const p of known) out = out.split(p).join('(경로)');
  return out.replace(/[A-Za-z]:[\\/][^\s'"()]*/g, '(경로)');
}

function dbPath() {
  if (process.env.KAKAO_RELAY_DB) return process.env.KAKAO_RELAY_DB;
  const dir = path.join(process.env.APPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Roaming'), 'com.iseohyun.mylore');
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'mcp_config.json'), 'utf8').replace(/^﻿/, ''));
    if (typeof cfg.dbPath === 'string' && cfg.dbPath.trim()) return cfg.dbPath.trim();
  } catch { /* 설정 파일이 없으면 기본 자리 */ }
  return path.join(dir, 'mylore_meta.db');
}

let db = null;
function open() {
  if (db) return db;
  const file = dbPath();
  if (!fs.existsSync(file)) {
    console.error(`[카톡 중계] myLore 자료가 없습니다: ${file}`);   // 경로는 여기(표준 오류)에만 남긴다. 등록할 때(install.mjs) 화면에 보인다
    throw new Error('myLore 자료를 찾지 못했습니다(myLore를 설치해 한 번 실행했는지 확인)');
  }
  db = new DatabaseSync(file, { readOnly: true });
  db.exec('PRAGMA busy_timeout = 3000;');   // myLore가 쓰는 중이면 잠깐 기다린다(WAL 이라 보통은 기다리지 않음)
  return db;
}

const pad = (n) => String(n).padStart(2, '0');
/** ms → 이 컴퓨터 시각의 [YYYY-MM-DD, HH:MM:SS](myLore가 알림을 적는 꼴) */
function localParts(ms) {
  const d = new Date(ms);
  return [`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`];
}
/** myLore 의 시각 글 → { h, m, s, exact }. 「오전 7:09」 · 「19:05」 · 「19:05:33」, 못 읽으면 null */
function parseTime(text) {
  const t = String(text || '').trim();
  let m = /^(오전|오후)\s*(\d{1,2}):(\d{2})/.exec(t);
  if (m) return { h: (Number(m[2]) % 12) + (m[1] === '오후' ? 12 : 0), m: Number(m[3]), s: 0, exact: false };
  m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t);
  if (m) return { h: Number(m[1]), m: Number(m[2]), s: Number(m[3] || 0), exact: m[3] !== undefined };
  return null;
}
/** myLore 의 날짜 · 시각 글 → { at: ms, exact }, 못 읽으면 null */
function when(date, time) {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  const t = parseTime(time);
  if (!d || !t) return null;
  const at = new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), t.h, t.m, t.s).getTime();
  return Number.isFinite(at) ? { at, exact: t.exact } : null;
}

/** 보낸 사람(알림 제목이면 「방 (이름)」 꼴도)이 names 가운데 하나면 그 이름 */
function matchName(sender, names) {
  const s = String(sender || '').trim();
  const inner = (/\(([^()]+)\)\s*$/.exec(s) || [])[1];
  return names.find((n) => n === s || (inner && n === inner.trim())) || null;
}

function codes({ names, since }) {
  const list = [...new Set((Array.isArray(names) ? names : []).map((n) => String(n).trim()).filter(Boolean))].slice(0, MAX_NAMES);
  if (!list.length) return { ok: true, messages: [] };
  if (!Number.isFinite(since) || since <= 0) return { ok: false, error: 'since(이 뒤에 온 글만)가 없습니다' };
  const from = Math.max(since, Date.now() - MAX_BACK_MS);
  const [date, time] = localParts(from);
  const d = open();
  const cols = 'id, source, sender, message, sent_date, sent_time';
  const rows = [
    // 알림 사본: 시각이 0을 채운 HH:MM:SS 라 글자로 견줘도 된다. 단체방 제목(「방 (이름)」)도 있어 이름은 아래에서 가른다
    ...d.prepare(`SELECT ${cols} FROM lifelog_messages WHERE source = 'notification' AND room_or_sender = 'com.kakao.talk'
      AND (sent_date > ? OR (sent_date = ? AND sent_time >= ?)) ORDER BY id DESC LIMIT ${MAX_ROWS}`).all(date, date, time),
    // 대화 원문: 시각이 「오전 7:09」 꼴이라 날짜로만 거르고 시각은 읽어서 견준다
    ...d.prepare(`SELECT ${cols} FROM lifelog_messages WHERE source = 'kakaotalk' AND sender IN (${list.map(() => '?').join(',')})
      AND sent_date >= ? ORDER BY id DESC LIMIT ${MAX_ROWS}`).all(...list, date),
  ];
  const messages = rows.flatMap((r) => {
    const sender = matchName(r.sender, list);
    const text = String(r.message || '').replace(/<br\/>/g, '\n');
    const found = sender && CODE_RE.exec(text);
    const t = found && when(r.sent_date, r.sent_time);
    if (!t || (t.exact ? t.at < from : t.at + 60000 <= from)) return [];   // 분까지만 적힌 글은 since 가 그 분 안이어도 넣는다
    // 번호는 글 전체에서 찾아 따로 준다(text 는 앞부분뿐이라 긴 글 뒤쪽의 번호는 거기에 없다)
    return [{ key: `${r.source}:${r.id}`, sender, at: t.at, exact: t.exact, text: text.slice(0, MAX_TEXT), code: found[0] }];
  }).sort((a, b) => a.at - b.at).slice(-MAX_MESSAGES);
  return { ok: true, messages };
}

function ping() {
  const r = open().prepare(`SELECT sent_date, sent_time FROM lifelog_messages
    WHERE source = 'notification' AND room_or_sender = 'com.kakao.talk' ORDER BY id DESC LIMIT 1`).get();
  const t = r && when(r.sent_date, r.sent_time);
  return { ok: true, version: VERSION, lastAt: t ? t.at : 0 };
}

function answer(msg) {
  try {
    if (msg && msg.type === 'ping') return ping();
    if (msg && msg.type === 'codes') return codes(msg);
    return { ok: false, error: '모르는 부탁' };
  } catch (e) {
    return { ok: false, error: hidePaths((e && e.message) || e) };
  }
}

// ── 크롬과 주고받기(4바이트 길이, 리틀 엔디언 + JSON) ─────────────
function send(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([head, body]));
}

let buf = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 4) {
    const len = buf.readUInt32LE(0);
    if (len > MAX_FRAME) {   // 길이가 깨졌다: 다음 부탁이 어디서 시작하는지 알 수 없다. 오지 않을 바이트를 기다리지 않고 알린 뒤 끝낸다(크롬이 다음에 새로 띄운다)
      send({ ok: false, error: '읽지 못한 부탁(길이가 잘못됨)' });
      buf = Buffer.alloc(0);
      process.stdin.destroy();
      if (db) { db.close(); db = null; }
      return;
    }
    if (buf.length < 4 + len) break;
    let msg = null;
    try { msg = JSON.parse(buf.subarray(4, 4 + len).toString('utf8')); } catch { /* 깨진 부탁 */ }
    buf = buf.subarray(4 + len);
    send(msg ? { id: msg.id, ...answer(msg) } : { ok: false, error: '읽지 못한 부탁' });
  }
});
process.stdin.on('end', () => { if (db) db.close(); });   // 크롬이 끊으면 답을 다 보낸 뒤 저절로 끝난다
