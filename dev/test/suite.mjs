// 시나리오를 여러 개씩 함께 돌리고 조건을 본다.
//   node suite.mjs               전부
//   node suite.mjs late quit-    이름이 이것으로 시작하는 것만. 하나뿐이면 일어난 일을 바로 보여 준다
//   JOBS=3 node suite.mjs        한 번에 3개씩(기본 5)
import fs from 'node:fs';
import path from 'node:path';
import { line, run } from './rig.mjs';
import scenarios from './scenarios.mjs';
import ui from './ui.mjs';

const only = process.argv.slice(2);
const todo = [...scenarios, ...ui].filter((s) => !only.length || only.some((x) => s.name.startsWith(x)));
const echo = todo.length === 1;
const logs = path.join(import.meta.dirname, 'logs');
fs.mkdirSync(logs, { recursive: true });

async function one(sc) {
  let r;
  let tries = 0;
  do {   // 가끔 시험용 크로미움이 첫 주소를 열지 않는다(확장 탓이 아님). 그때만 다시 돌린다
    r = await run(sc, { echo });
    tries++;
  } while (tries < 3 && !sc.drive && !r.log.count('페이지'));
  let checks = r.errors.map((e) => [e, false]);
  try { checks.unshift(...sc.check(r.log, r.api)); } catch (e) { checks.push([`조건을 보다 멈춤: ${e.message}`, false]); }
  const bad = checks.filter(([, ok]) => !ok).map(([text]) => text);
  fs.writeFileSync(path.join(logs, `${sc.name}.log`), `${sc.title}\n${r.log.events.map(line).join('\n')}\n\n${checks.map(([text, ok]) => `${ok ? '맞음' : '틀림'}  ${text}`).join('\n')}\n`);
  return `${bad.length ? '불합격' : '합격  '}  ${sc.name.padEnd(16)} ${sc.title}${tries > 1 ? ` (${tries}번째)` : ''}${bad.map((b) => `\n            ✗ ${b}`).join('')}`;
}

const t0 = Date.now();
const out = [];
const queue = todo.map((sc, i) => [i, sc]);
await Promise.all(Array.from({ length: Math.min(Number(process.env.JOBS) || 5, todo.length) }, async (_, k) => {
  await new Promise((r) => setTimeout(r, k * 1500));   // 크로미움이 한꺼번에 뜨지 않게
  for (let next; (next = queue.shift());) {
    const [i, sc] = next;
    try { out[i] = await one(sc); } catch (e) { out[i] = `불합격  ${sc.name.padEnd(16)} ${sc.title}\n            ✗ ${e.stack}`; }
    if (!echo) console.log(out[i]);
  }
}));
const bad = out.filter((x) => x.startsWith('불합격'));
console.log(`\n${echo ? `${out[0]}\n` : ''}합격 ${out.length - bad.length} / ${out.length} · ${Math.round((Date.now() - t0) / 1000)}초${bad.length && !echo ? `\n\n${bad.join('\n')}` : ''}`);
process.exitCode = bad.length ? 1 : 0;
