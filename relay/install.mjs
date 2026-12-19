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
// 윈도우의 프로그램은 이름만 쓰지 않고 자리까지 적어 부른다(이 폴더나 PATH 앞쪽에 같은 이름의 파일이 있어도 그것을 띄우지 않게)
const SYSTEM = path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32');
const REG = path.join(SYSTEM, 'reg.exe');
const CMD = path.join(SYSTEM, 'cmd.exe');

function fail(text) {
  console.error(text);
  process.exit(1);
}

if (process.platform !== 'win32') fail('지금은 Windows 의 크롬만 지원합니다.');
const arg = (process.argv[2] || '').trim();
if (arg === '--remove') {
  const r = spawnSync(REG, ['delete', KEY, '/f'], { stdio: 'ignore' });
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

// 이 파일은 UTF-8 로 적힌다. cmd 는 배치 파일을 그 창의 코드 페이지(한국어 윈도우는 949)로 읽으므로, 먼저 UTF-8(65001)로 바꿔야
// node 의 경로에 한글이 있어도 읽는다. 아무 글도 표준 출력으로 나가면 안 된다(크롬과 주고받는 길이다)
if (process.execPath.includes('%')) fail(`node 가 있는 폴더 이름에 % 가 있어 배치 파일로 띄울 수 없습니다: ${process.execPath}`);
fs.writeFileSync(LAUNCHER, `@echo off\r\n"%SystemRoot%\\System32\\chcp.com" 65001 >nul 2>&1\r\n"${process.execPath}" --no-warnings "%~dp0host.mjs" %*\r\n`);
fs.writeFileSync(MANIFEST, `${JSON.stringify({
  name: NAME,
  description: '수강신청 도우미 카톡 중계(myLore 자료를 읽기 전용으로 읽음)',
  path: LAUNCHER,
  type: 'stdio',
  allowed_origins: [`chrome-extension://${arg}/`],
}, null, 2)}\n`);
execFileSync(REG, ['add', KEY, '/ve', '/t', 'REG_SZ', '/d', MANIFEST, '/f'], { stdio: 'ignore' });
console.log(`크롬에 등록했습니다(${NAME}).\n설정 파일: ${MANIFEST}`);

// 크롬처럼 띄워 한 번 물어본다(4바이트 길이 + JSON)
const body = Buffer.from(JSON.stringify({ id: 1, type: 'ping' }));
const head = Buffer.alloc(4);
head.writeUInt32LE(body.length, 0);
// /s /c ""경로"": 바깥 따옴표만 벗기고 안쪽 따옴표째 띄운다 — 폴더 이름에 공백 · ( ) · & 가 있어도 한 경로로 읽는다
const r = spawnSync(CMD, ['/d', '/s', '/c', `""${LAUNCHER}""`], { input: Buffer.concat([head, body]), timeout: 15000, windowsVerbatimArguments: true });
const out = r.stdout || Buffer.alloc(0);
const errText = String(r.stderr || r.error || '').trim();
let res = null;
try {
  res = out.length >= 4 ? JSON.parse(out.subarray(4, 4 + out.readUInt32LE(0)).toString('utf8')) : null;
} catch { /* 아래에서 알린다 */ }
if (!res) fail(`중계 프로그램이 답하지 않았습니다. ${errText}`);
if (!res.ok) fail(`중계 프로그램이 myLore 자료를 읽지 못했습니다: ${res.error}${errText ? `\n${errText}` : ''}`);
const last = res.lastAt ? new Date(res.lastAt).toLocaleString('ko-KR') : '없음';
console.log(`myLore 자료를 읽었습니다. myLore에 마지막으로 들어온 카톡 알림: ${last}`);
console.log('이제 대시보드 「카톡 중계」에서 켜고 「연결 확인」을 눌러 보세요.');
