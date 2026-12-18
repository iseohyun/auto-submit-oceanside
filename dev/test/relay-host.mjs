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

const since = new Date(2026, 11, 18, 19, 20, 30).getTime();   // 인증번호를 받은 때(분의 가운데)
const s = (sec) => since + sec * 1000;
const KT = 'com.kakao.talk';
const id = {
  before: add('notification', KT, '홍길동', '123456', s(-60)),
  plain: add('notification', KT, '홍길동', '인증번호 234567 입니다', s(10)),
  group: add('notification', KT, '가족 (홍길동)', '345678', s(20)),
  other: add('notification', KT, '김철수', '456789', s(30)),
  otherApp: add('notification', 'com.samsung.android.messaging', '홍길동', '567890', s(40)),
  sms: add('sms', '01000000000', '홍길동', '678901', s(45)),
  minute: add('kakaotalk', '홍길동', '홍길동', '789012', s(0), ampm(s(0))),                  // 19:20 → 그 분 안에 since
  minuteOld: add('kakaotalk', '홍길동', '홍길동', '890123', s(-60), ampm(s(-60))),           // 19:19 → 지난 분
  clock: add('kakaotalk', '홍길동', '홍길동', '번호<br/>012345', s(30), hm(s(30))),           // 「19:21」 꼴
  seven: add('notification', KT, '홍길동', '1234567', s(50)),
  none: add('notification', KT, '홍길동', '번호가 안 와요', s(55)),
  last: add('notification', KT, '이영희', '고마워요', s(70)),
};

/** 중계 프로그램을 띄워 부탁들을 보내고(한 번에 쓴다), 답들과 끝난 코드를 받는다 */
function ask(requests, env = { KAKAO_RELAY_DB: file }, raw = null) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--no-warnings', HOST], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = Buffer.alloc(0);
    let err = '';
    p.stdout.on('data', (c) => { out = Buffer.concat([out, c]); });
    p.stderr.on('data', (c) => { err += c; });
    p.on('error', reject);
    const timer = setTimeout(() => { p.kill(); reject(new Error('답이 없음')); }, 10000);
    p.on('close', (code) => {
      clearTimeout(timer);
      const answers = [];
      for (let at = 0; at + 4 <= out.length;) { const len = out.readUInt32LE(at); answers.push(JSON.parse(out.subarray(at + 4, at + 4 + len).toString('utf8'))); at += 4 + len; }
      resolve({ answers, code, err });
    });
    const frames = requests.map((r) => { const b = Buffer.from(JSON.stringify(r)); const h = Buffer.alloc(4); h.writeUInt32LE(b.length, 0); return Buffer.concat([h, b]); });
    if (raw) frames.push(raw);
    p.stdin.end(Buffer.concat(frames));
  });
}

const results = [];
const check = (name, ok, more = '') => results.push([name, !!ok, more]);
const before = fs.statSync(file).mtimeMs;

const { answers: [ping, got, empty, nobody, strange, bad], code } = await ask([
  { id: 1, type: 'ping' },
  { id: 2, type: 'codes', names: ['홍길동'], since },
  { id: 3, type: 'codes', names: [], since },
  { id: 4, type: 'codes', names: ['없는사람'], since },
  { id: 5, type: 'what' },
], undefined, Buffer.concat([Buffer.from([3, 0, 0, 0]), Buffer.from('{x}')]));

check('한 번에 쓴 부탁마다 답(순서 · id 그대로)', [ping, got, empty, nobody, strange].map((a) => a && a.id).join() === '1,2,3,4,5');
check('ping: 마지막 카톡 알림 시각', ping && ping.ok && ping.lastAt === s(70), JSON.stringify(ping));
const keys = (got && got.messages || []).map((m) => m.key).join(' ');
const want = [`kakaotalk:${id.minute}`, `notification:${id.plain}`, `notification:${id.group}`, `kakaotalk:${id.clock}`].join(' ');
check('그 사람이 since 뒤에 보낸 6자리 글만, 보낸 차례로', keys === want, `${keys}\n    바람: ${want}`);
const by = Object.fromEntries((got && got.messages || []).map((m) => [m.key, m]));
check('단체방 제목 「가족 (홍길동)」은 이름 홍길동으로', by[`notification:${id.group}`] && by[`notification:${id.group}`].sender === '홍길동');
check('알림은 초까지(exact) · 원문은 분까지', by[`notification:${id.plain}`] && by[`notification:${id.plain}`].exact === true && by[`kakaotalk:${id.minute}`] && by[`kakaotalk:${id.minute}`].exact === false);
check('「오후 7:20」 · 「19:21」 시각을 읽음', by[`kakaotalk:${id.minute}`] && by[`kakaotalk:${id.minute}`].at === new Date(2026, 11, 18, 19, 20).getTime()
  && by[`kakaotalk:${id.clock}`] && by[`kakaotalk:${id.clock}`].at === new Date(2026, 11, 18, 19, 21).getTime());
check('원문의 <br/> 는 줄바꿈으로', by[`kakaotalk:${id.clock}`] && by[`kakaotalk:${id.clock}`].text === '번호\n012345');
check('이름이 없거나 모르는 이름이면 빈 목록', empty && empty.ok && !empty.messages.length && nobody && nobody.ok && !nobody.messages.length);
check('모르는 부탁 · 깨진 부탁은 ok:false', strange && strange.ok === false && bad && bad.ok === false);
check('stdin 이 닫히면 스스로 끝남(0)', code === 0, `code ${code}`);

const missing = await ask([{ id: 9, type: 'ping' }], { KAKAO_RELAY_DB: path.join(dir, 'none.db') });
check('자료가 없으면 까닭을 답함', missing.answers[0] && missing.answers[0].ok === false && /찾지 못했습니다/.test(missing.answers[0].error), JSON.stringify(missing.answers[0]));

check('myLore 자료를 고치지 않음', fs.statSync(file).mtimeMs === before);
db.close();
fs.rmSync(dir, { recursive: true, force: true });

let bad2 = 0;
for (const [name, ok, more] of results) {
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${ok || !more ? '' : `\n    ${more}`}`);
  if (!ok) bad2++;
}
console.log(bad2 ? `불합격 ${bad2} / ${results.length}` : `합격 ${results.length} / ${results.length}`);
process.exit(bad2 ? 1 : 0);
