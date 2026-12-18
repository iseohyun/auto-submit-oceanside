/*
 * 카톡 중계(relay/host.mjs)를 크롬에 등록한다(Windows 의 크롬). 명령 창에서: node relay/install.mjs <확장 ID>
 *  - relay/host.cmd: 지금 쓰는 node 로 host.mjs 를 띄우는 배치 파일(크롬은 이것을 띄운다)
 *  - relay/kakao_relay.json: 크롬 네이티브 메시징 설정. 이 확장(ID)만 부를 수 있다
 *  - 레지스트리 HKCU\Software\Google\Chrome\NativeMessagingHosts\com.swimhelper.kakao_relay → 위 설정 파일
 * 등록한 뒤 한 번 띄워 myLore 자료를 읽을 수 있는지 본다. 크롬을 다시 켤 필요는 없다.
 * 지우기: node relay/install.mjs --remove (등록만 지운다. 만든 두 파일은 지워도 된다)
 * 폴더를 옮기면 다시 등록한다(설정 파일에 host.cmd 의 전체 경로가 들어간다).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NAME = 'com.swimhelper.kakao_relay';
const KEY = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NAME}`;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST = path.join(HERE, 'kakao_relay.json');
const LAUNCHER = path.join(HERE, 'host.cmd');

function fail(text) {
  console.error(text);
  process.exit(1);
}

if (process.platform !== 'win32') fail('지금은 Windows 의 크롬만 지원합니다.');
const arg = (process.argv[2] || '').trim();
if (arg === '--remove') {
  const r = spawnSync('reg', ['delete', KEY, '/f'], { stdio: 'ignore' });
  console.log(r.status === 0 ? '크롬에서 카톡 중계 등록을 지웠습니다.' : '지울 등록이 없습니다.');
  process.exit(0);
}
if (!/^[a-p]{32}$/.test(arg)) fail('사용법: node relay/install.mjs <확장 ID>\n확장 ID(영문 소문자 32자)는 대시보드 「카톡 중계」의 ? 안내에 있습니다.');

// node:sqlite 는 Node 22.13 · 23.4 부터 플래그 없이 쓴다
try {
  await import('node:sqlite');
} catch {
  fail(`이 Node(${process.version})에는 node:sqlite 가 없습니다. Node 22.13 이상(LTS)을 설치한 뒤 다시 해 주세요.`);
}

fs.writeFileSync(LAUNCHER, `@echo off\r\n"${process.execPath}" --no-warnings "%~dp0host.mjs" %*\r\n`);
fs.writeFileSync(MANIFEST, `${JSON.stringify({
  name: NAME,
  description: '수강신청 도우미 카톡 중계(myLore 자료를 읽기 전용으로 읽음)',
  path: LAUNCHER,
  type: 'stdio',
  allowed_origins: [`chrome-extension://${arg}/`],
}, null, 2)}\n`);
execFileSync('reg', ['add', KEY, '/ve', '/t', 'REG_SZ', '/d', MANIFEST, '/f'], { stdio: 'ignore' });
console.log(`크롬에 등록했습니다(${NAME}).\n설정 파일: ${MANIFEST}`);

// 크롬처럼 띄워 한 번 물어본다(4바이트 길이 + JSON)
const body = Buffer.from(JSON.stringify({ id: 1, type: 'ping' }));
const head = Buffer.alloc(4);
head.writeUInt32LE(body.length, 0);
const r = spawnSync('cmd.exe', ['/d', '/c', LAUNCHER], { input: Buffer.concat([head, body]), timeout: 15000 });
const out = r.stdout || Buffer.alloc(0);
let res = null;
try {
  res = out.length >= 4 ? JSON.parse(out.subarray(4, 4 + out.readUInt32LE(0)).toString('utf8')) : null;
} catch { /* 아래에서 알린다 */ }
if (!res) fail(`중계 프로그램이 답하지 않았습니다. ${String(r.stderr || r.error || '').trim()}`);
if (!res.ok) fail(`중계 프로그램이 myLore 자료를 읽지 못했습니다: ${res.error}`);
const last = res.lastAt ? new Date(res.lastAt).toLocaleString('ko-KR') : '없음';
console.log(`myLore 자료를 읽었습니다. myLore에 마지막으로 들어온 카톡 알림: ${last}`);
console.log('이제 대시보드 「카톡 중계」에서 켜고 「연결 확인」을 눌러 보세요.');
