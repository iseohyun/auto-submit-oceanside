/*
 * 카톡 중계 프로그램(relay/host.mjs) 시험. 임시 myLore 자료(lifelog_messages)를 만들고, 크롬처럼 4바이트 길이 + JSON 으로 묻는다.
 * 실제 myLore 자료는 읽지 않는다. node dev/test/relay-host.mjs (Node 22.13 이상)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const HOST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'relay', 'host.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kakao-relay-'));
const file = path.join(dir, 'mylore_meta.db');

const pad = (n) => String(n).padStart(2, '0');
const day = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const hms = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const ampm = (ms) => { const d = new Date(ms); const h = d.getHours(); return `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}:${pad(d.getMinutes())}`; };
const hm = (ms) => hms(ms).slice(0, 5);

// myLore 와 같은 표(앱은 WAL 로 쓰고, 읽는 동안에도 열어 둔다)
const db = new DatabaseSync(file);
db.exec(`PRAGMA journal_mode = WAL;
  CREATE TABLE lifelog_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, room_or_sender TEXT NOT NULL, sender TEXT NOT NULL,
    message TEXT NOT NULL, sent_date TEXT NOT NULL, sent_time TEXT NOT NULL, attachment_uuid TEXT, dedup_key TEXT NOT NULL UNIQUE);`);
let n = 0;
const add = (source, room, sender, message, ms, time = hms(ms)) => db.prepare(`INSERT INTO lifelog_messages
  (source, room_or_sender, sender, message, sent_date, sent_time, dedup_key) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(source, room, sender, message, day(ms), time, `k${++n}`).lastInsertRowid;

const MIN = 60000;
const since = Math.floor((Date.now() - 10 * MIN) / MIN) * MIN + 30000;   // 인증번호를 받은 때: 10분쯤 전, 분의 가운데(중계 프로그램은 하루보다 오래된 since 를 받지 않는다)
const s = (sec) => since + sec * 1000;
const KT = 'com.kakao.talk';
const LONG = `${'가'.repeat(400)} 번호는 901234 입니다`;   // 번호가 300자 뒤에 있는 긴 글
const id = {
  ancient: add('notification', KT, '홍길동', '111222', since - 2 * 24 * 60 * MIN),   // 이틀 전
  before: add('notification', KT, '홍길동', '123456', s(-60)),
  plain: add('notification', KT, '홍길동', '인증번호 234567 입니다', s(10)),
  group: add('notification', KT, '가족 (홍길동)', '345678', s(20)),
  other: add('notification', KT, '김철수', '456789', s(30)),
  otherApp: add('notification', 'com.samsung.android.messaging', '홍길동', '567890', s(40)),
  sms: add('sms', '01000000000', '홍길동', '678901', s(45)),
  minute: add('kakaotalk', '홍길동', '홍길동', '789012', s(0), ampm(s(0))),                  // 「오후 7:20」 꼴 → 그 분 안에 since
  minuteOld: add('kakaotalk', '홍길동', '홍길동', '890123', s(-60), ampm(s(-60))),           // 지난 분
  clock: add('kakaotalk', '홍길동', '홍길동', '번호<br/>012345', s(30), hm(s(30))),           // 「19:21」 꼴(다음 분)
  seven: add('notification', KT, '홍길동', '1234567', s(50)),
  none: add('notification', KT, '홍길동', '번호가 안 와요', s(55)),
  long: add('notification', KT, '홍길동', LONG, s(60)),
  last: add('notification', KT, '이영희', '고마워요', s(70)),
};

/** 중계 프로그램을 띄워 부탁들을 보내고(한 번에 쓴다), 답들과 끝난 코드를 받는다.
 *  open: 다 쓴 뒤에도 stdin 을 닫지 않는다(크롬처럼) — 스스로 끝나지 않으면 5초 뒤 끊고 hung 으로 알린다 */
function ask(requests, env = { KAKAO_RELAY_DB: file }, raw = null, open = false) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--no-warnings', HOST], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = Buffer.alloc(0);
    let err = '';
    let hung = false;
    p.stdout.on('data', (c) => { out = Buffer.concat([out, c]); });
    p.stderr.on('data', (c) => { err += c; });
    p.stdin.on('error', () => { /* 프로그램이 먼저 끝나 닫힌 stdin */ });
    p.on('error', reject);
    const timer = setTimeout(() => { hung = true; p.kill(); if (!open) reject(new Error('답이 없음')); }, open ? 5000 : 10000);
    p.on('close', (code) => {
      clearTimeout(timer);
      const answers = [];
      for (let at = 0; at + 4 <= out.length;) { const len = out.readUInt32LE(at); answers.push(JSON.parse(out.subarray(at + 4, at + 4 + len).toString('utf8'))); at += 4 + len; }
      resolve({ answers, code, err, hung });
    });
    const frames = requests.map((r) => { const b = Buffer.from(JSON.stringify(r)); const h = Buffer.alloc(4); h.writeUInt32LE(b.length, 0); return Buffer.concat([h, b]); });
    if (raw) frames.push(raw);
    if (open) p.stdin.write(Buffer.concat(frames)); else p.stdin.end(Buffer.concat(frames));
  });
}

const results = [];
const check = (name, ok, more = '') => results.push([name, !!ok, more]);
// 중계 프로그램이 자료를 고치지 않았는지: 파일 시각은 쓰지 않는다(WAL 로 쓰면 본 파일의 시각이 그대로다).
// 다른 연결이 무엇이든 적으면(commit) 달라지는 data_version 과, 줄 · 표의 내용을 앞뒤로 견준다
const dataVersion = () => db.prepare('PRAGMA data_version').get().data_version;
const contents = () => JSON.stringify([db.prepare('SELECT * FROM lifelog_messages ORDER BY id').all(), db.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY name').all()]);
const before = { version: dataVersion(), contents: contents() };

const { answers: [ping, got, empty, nobody, strange, noSince, old, bad], code } = await ask([
  { id: 1, type: 'ping' },
  { id: 2, type: 'codes', names: ['홍길동'], since },
  { id: 3, type: 'codes', names: [], since },
  { id: 4, type: 'codes', names: ['없는사람'], since },
  { id: 5, type: 'what' },
  { id: 6, type: 'codes', names: ['홍길동'] },
  { id: 7, type: 'codes', names: ['홍길동'], since: 1 },
], undefined, Buffer.concat([Buffer.from([3, 0, 0, 0]), Buffer.from('{x}')]));

check('한 번에 쓴 부탁마다 답(순서 · id 그대로)', [ping, got, empty, nobody, strange, noSince, old].map((a) => a && a.id).join() === '1,2,3,4,5,6,7');
check('ping: 마지막 카톡 알림 시각', ping && ping.ok && ping.lastAt === s(70), JSON.stringify(ping));
const keys = (got && got.messages || []).map((m) => m.key).join(' ');
const want = [`kakaotalk:${id.minute}`, `notification:${id.plain}`, `notification:${id.group}`, `kakaotalk:${id.clock}`, `notification:${id.long}`].join(' ');
check('그 사람이 since 뒤에 보낸 6자리 글만, 보낸 차례로', keys === want, `${keys}\n    바람: ${want}`);
const by = Object.fromEntries((got && got.messages || []).map((m) => [m.key, m]));
check('단체방 제목 「가족 (홍길동)」은 이름 홍길동으로', by[`notification:${id.group}`] && by[`notification:${id.group}`].sender === '홍길동');
check('알림은 초까지(exact) · 원문은 분까지', by[`notification:${id.plain}`] && by[`notification:${id.plain}`].exact === true && by[`kakaotalk:${id.minute}`] && by[`kakaotalk:${id.minute}`].exact === false);
check('「오후 7:20」 · 「19:21」 꼴 시각을 읽음', by[`kakaotalk:${id.minute}`] && by[`kakaotalk:${id.minute}`].at === s(-30)
  && by[`kakaotalk:${id.clock}`] && by[`kakaotalk:${id.clock}`].at === s(30));
check('원문의 <br/> 는 줄바꿈으로', by[`kakaotalk:${id.clock}`] && by[`kakaotalk:${id.clock}`].text === '번호\n012345');
check('번호는 글 전체에서 찾아 따로(code)', by[`notification:${id.plain}`] && by[`notification:${id.plain}`].code === '234567' && by[`kakaotalk:${id.clock}`] && by[`kakaotalk:${id.clock}`].code === '012345');
const long = by[`notification:${id.long}`];
check('긴 글: 글은 앞 300자만, 번호는 뒤쪽 것도', long && long.text.length === 300 && !long.text.includes('901234') && long.code === '901234', JSON.stringify(long && { n: long.text.length, code: long.code }));
check('이름이 없거나 모르는 이름이면 빈 목록', empty && empty.ok && !empty.messages.length && nobody && nobody.ok && !nobody.messages.length);
check('모르는 부탁 · 깨진 부탁은 ok:false', strange && strange.ok === false && bad && bad.ok === false);
check('since 가 없으면 지난 글을 뒤지지 않고 ok:false', noSince && noSince.ok === false && !noSince.messages, JSON.stringify(noSince));
const oldKeys = (old && old.messages || []).map((m) => m.key);
check('아주 오래전 since 는 하루 전으로 봄(더 옛 글은 주지 않음)', old && old.ok && oldKeys.includes(`notification:${id.before}`) && !oldKeys.includes(`notification:${id.ancient}`), oldKeys.join(' '));
check('stdin 이 닫히면 스스로 끝남(0)', code === 0, `code ${code}`);

const missing = await ask([{ id: 9, type: 'ping' }], { KAKAO_RELAY_DB: path.join(dir, 'none.db') });
const why = missing.answers[0] || {};
check('자료가 없으면 까닭을 답함', why.ok === false && /찾지 못했습니다/.test(why.error), JSON.stringify(why));
check('까닭에 이 컴퓨터의 경로를 넣지 않음(경로는 표준 오류에만)', why.error && !/[A-Za-z]:[\\/]/.test(why.error) && !why.error.includes('none.db') && missing.err.includes('none.db'), `${why.error}\n    stderr: ${missing.err.trim()}`);

// 길이가 깨진 부탁(4GB 라고 적힘): 오지 않을 바이트를 기다리며 멈추지 않고, 알린 뒤 스스로 끝난다
const broken = await ask([{ id: 10, type: 'ping' }], undefined, Buffer.from([0xff, 0xff, 0xff, 0xff, 0x7b]), true);
check('길이가 깨진 부탁: 앞 부탁은 답하고, 알린 뒤 스스로 끝남', !broken.hung && broken.answers.length === 2 && broken.answers[0].id === 10 && broken.answers[1].ok === false, JSON.stringify({ hung: broken.hung, answers: broken.answers }));

check('myLore 자료를 고치지 않음(다른 연결이 적은 것이 없고 줄 · 표가 그대로)', dataVersion() === before.version && contents() === before.contents, `data_version ${before.version} → ${dataVersion()}`);
db.close();
fs.rmSync(dir, { recursive: true, force: true });

let bad2 = 0;
for (const [name, ok, more] of results) {
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${ok || !more ? '' : `\n    ${more}`}`);
  if (!ok) bad2++;
}
console.log(bad2 ? `불합격 ${bad2} / ${results.length}` : `합격 ${results.length} / ${results.length}`);
process.exit(bad2 ? 1 : 0);
