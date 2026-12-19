/*
 * 대시보드(사이트 탭의 서랍 · 새 탭)와 사이트 화면을 직접 눌러 보는 시나리오. playwright 로 조작한다.
 * drive 가 화면을 누르며 api.seen 에 본 것을 남기고, check 가 그것을 본다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { CATALOG, GROUPS, KAKAO, SITE, SITE_URL, wish } from './rig.mjs';

const TG = '텔레그램';
const [ADULT, CHILD] = GROUPS;
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 확장의 서비스 워커를 준다. 시험이 주는 처음 값(rig.mjs 의 makeExt)이 저장된 뒤에 준다.
 *  그 값은 확장이 설치된 바로 뒤에 저장되므로, 기다리지 않고 화면을 열면 가끔 빈 화면(신청인 · 강습 목록 · 텔레그램 설정이 없는)을 누르게 된다
 *  (목록이 비어 있어도 #wishes li 는 있어서 그것만 기다려서는 알 수 없다). 처음 값에는 settings 가 늘 들어 있다 */
async function seeded(ctx) {
  const end = Date.now() + 15000;
  for (;;) {
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    if (await worker.evaluate(() => chrome.storage.local.get('settings').then((x) => !!x.settings)).catch(() => false)) return worker;
    if (Date.now() > end) throw new Error('시험의 처음 값이 저장되지 않았습니다');
    await sleep(50);
  }
}
/** 사이트 탭을 열고 { page: 사이트 화면, dash: 서랍 안 대시보드 } 를 준다.
 *  서랍이 막 열린 때(0.2초쯤) 누른 것은 크로미움이 서랍이 아니라 바깥 화면에 주기도 하므로, 사람이 누를 만큼 뒤에 시작한다 */
async function openSite(ctx) {
  await seeded(ctx);
  const page = await ctx.newPage();
  await page.goto(SITE_URL);
  for (;;) {
    const dash = page.frames().find((f) => /dashboard\.html/.test(f.url()));
    if (dash) { await dash.waitForSelector('#wishes li'); await sleep(700); return { page, dash }; }
    await sleep(100);
  }
}
/** 대시보드를 새 탭으로 연다 */
async function openTab(ctx) {
  const worker = await seeded(ctx);
  const page = await ctx.newPage();
  await page.goto(new URL('src/ui/dashboard.html', worker.url()).href);
  await page.waitForSelector('#wishes li');
  return page;
}
const text = (f, sel) => f.locator(sel).innerText();
const stored = (f, key) => f.evaluate((k) => chrome.storage.local.get(k).then((x) => x[k]), key);
const unfold = async (f, name) => { if (await f.locator(`section[data-fold="${name}"].closed`).count()) await f.locator(`section[data-fold="${name}"] .fold-btn`).click(); };
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await sleep(200); } };
const idle = { openAt: Infinity };   // 자리가 나지 않는 시험

export default [
  {
    name: 'ui-fields', title: '감시 중에도 넣던 값과 초점이 그대로', ...idle,
    async drive({ ctx, api }) {
      const { dash } = await openSite(ctx);
      await unfold(dash, 'catalog');
      await dash.locator('#tgToken').fill('');
      await dash.locator('#tgToken').pressSequentially('123:새토큰');
      await sleep(8000);
      const s = api.seen = { token: await dash.locator('#tgToken').inputValue() };
      const box = dash.locator('#watchTable input[data-watch]').first();
      await box.focus();
      const key = await box.getAttribute('data-watch');
      await box.press('Space');   // 체크를 바꾸면 표를 다시 그린다
      await sleep(7000);
      s.focus = await dash.evaluate(() => document.activeElement.dataset.watch) === key;
      s.watch = (await stored(dash, 'oceanside.settings')).watch;
      await dash.locator('#tgSave').click();
      await sleep(500);
      s.saved = (await stored(dash, 'settings')).telegram.token;
    },
    check: (log, { seen: s }) => [['토큰 칸 그대로', s.token === '123:새토큰'], ['저장됨', s.saved === '123:새토큰'], ['체크 칸의 초점 유지', s.focus], ['체크를 푼 줄만 빠짐', s.watch[ADULT.code].length === 5 && !s.watch[ADULT.code].includes('B101|초급')]],
  },
  {
    name: 'ui-fold', title: '제목을 키보드로 접고 펼침 · 접은 동안에도 알릴 일은 보임', ...idle,
    async drive({ ctx, api }) {
      const page = await openTab(ctx);
      const btn = page.locator('section[data-fold="catalog"] .fold-btn');
      const look = async () => [await btn.getAttribute('aria-expanded'), await page.locator('#watchTable').isVisible()];
      const s = api.seen = { first: await look() };
      await btn.focus();
      await btn.press('Enter');
      s.open = await look();
      await page.reload();
      await page.waitForSelector('#wishes li');
      s.kept = await look();
      await btn.press('Space');
      s.closed = await look();
      api.down = true;
      await page.locator('#loadCatalog').click();
      await page.waitForSelector('#catalogError:not([hidden])', { timeout: 15000 });
      s.error = await text(page, '#catalogError');
    },
    fail() { return this.api && this.api.down ? '500' : ''; },
    check: (log, { seen: s }) => [['처음에는 접힘', String(s.first) === 'false,false'], ['펼쳐짐', String(s.open) === 'true,true'], ['새로 읽어도 그대로', String(s.kept) === 'true,true'], ['다시 접힘', String(s.closed) === 'false,false'], ['접혀 있어도 실패가 보임', /불러오지 못했습니다.*응답 500/.test(s.error)]],
  },
  {
    name: 'ui-group', title: '모집 분류를 바꿔 봐도 감시하던 것은 그대로', ...idle,
    async drive({ ctx, api }) {
      const { dash } = await openSite(ctx);
      await unfold(dash, 'catalog');
      await sleep(3000);
      await dash.locator('#groupSelect').selectOption(CHILD.code);
      await until(() => dash.evaluate(() => /상품분류 3개/.test(document.querySelector('#catalogStatus').textContent)));
      api.changedAt = (Date.now() - api.t0) / 1000;
      const s = api.seen = { status: await text(dash, '#catalogStatus'), checked: await dash.locator('#watchTable input:checked').count() };
      await sleep(14000);
      s.settings = await stored(dash, 'oceanside.settings');
      api.down = true;
      await dash.locator('#groupSelect').selectOption(ADULT.code);
      await dash.waitForSelector('#catalogError:not([hidden])', { timeout: 15000 });
      await sleep(300);
      s.select = await dash.locator('#groupSelect').inputValue();
      s.left = (await stored(dash, 'oceanside.catalog')).products.length;
    },
    fail(name) { return this.api && this.api.down && name === 'selectProductList' ? '200' : ''; },   // 상품분류 대신 엉뚱한 화면이 온다
    check: (log, { seen: s, changedAt }) => [['어린이 표가 보임', /상품분류 3개/.test(s.status)], ['어린이 쪽은 체크 없음', s.checked === 0], ['성인 체크를 적어 둠', (s.settings.watch[ADULT.code] || []).length > 5],
      ['성인 표를 계속 받음', log.all('표', /A150 B102/).some((e) => e.at > changedAt + 3)], ['어린이 표는 받지 않음(목록 불러올 때뿐)', !log.all('표', /A151/).some((e) => e.at > changedAt + 1)],
      ['불러오지 못하면 고르기 칸도 보던 모집으로', s.select === CHILD.code], ['그때 목록도 그대로', s.left === 3]],
  },
  {
    name: 'ui-old', title: '오래된 잔여석은 지금 값으로 보이지 않음', ...idle,
    seed: { settings: { monitoring: false }, latest: { t: Date.now() - 2 * HOUR, rows: [{ groupCode: ADULT.code, groupName: ADULT.name, productCode: 'B104', product: '성인강습(연수,마스터)', kind: '성인', name: '0930 연수', time: '0930', level: '연수', capacity: '35 ( 34 )', left: 1, open: true, sub: 'C106', t: Date.now() - 2 * HOUR }] } },
    async drive({ ctx, api }) {
      const page = await openTab(ctx);
      await unfold(page, 'catalog');
      const cell = page.locator('#watchTable td[title*="0930 연수"]');
      const s = api.seen = { cell: await cell.innerText(), tip: await cell.getAttribute('title'), now: await text(page, '#seatNow') };
      await page.locator('#openPicker').click();
      await page.locator('#pickKind').selectOption('성인');
      await page.locator('#pickTime').selectOption('0930');
      s.picker = await page.locator('#pickLevel').evaluate((el) => [...el.options].map((o) => o.textContent).join(' / '));
    },
    check: (log, { seen: s }) => [['표에는 ·', s.cell === '·'], ['마지막 값은 도움말에', /마지막으로 본 값 1 \(/.test(s.tip)], ['빈 자리 글도 지난 것이라고', /^마지막으로 본 빈 자리 \(.*지금은 알 수 없음\): 1개 강습/.test(s.now)], ['고르는 칸에는 없음', /연수/.test(s.picker) && !/잔여/.test(s.picker)]],
  },
  {
    name: 'ui-chart', title: '그래프: 감시한 동안만 값을 이어 그림', ...idle, seed: { settings: { monitoring: false } },
    async drive({ ctx, api }) {
      const page = await openTab(ctx);
      api.seen = await page.evaluate(async ({ group, HOUR: H }) => {
        const now = Date.now();
        const rec = (name, h, left) => ({ t: now - h * H, source: '감시', group, product: '성인강습(초급)', kind: '성인', name, capacity: '20 ( 20 )', left, prevLeft: null });
        // 0530: 구간이 남은 기록 — 10~9시간 전과 2~1시간 전에만 봤고 값은 그대로 1
        // 0630: 구간이 없는 옛 기록 — 22시간 전 2, 21.5시간 전 1, 그 뒤 8시간 넘게 기록이 없다가 13시간 전 0
        await OSDB.addChanges('oceanside', [rec('0530 초급', 10, 1), rec('0630 초급', 22, 2), rec('0630 초급', 21.5, 1), rec('0630 초급', 13, 0)]);
        await OSDB.addSpans('oceanside', [{ key: `${group}|성인강습(초급)`, from: now - 10 * H, to: now - 9 * H }, { key: `${group}|성인강습(초급)`, from: now - 2 * H, to: now - H }]);
        OSU.render();
        await new Promise((r) => setTimeout(r, 800));
        const bars = (name) => [...document.querySelectorAll('#seatCharts rect')].filter((r) => r.dataset.key.endsWith(name)).length;
        return { a: bars('0530 초급'), b: bars('0630 초급'), legend: document.querySelector('#seatCharts table').innerText };
      }, { group: ADULT.name, HOUR });
    },
    check: (log, { seen: s }) => [['본 2시간 · 10분 막대 14개쯤', s.a >= 13 && s.a <= 16], ['옛 기록은 이어진 30분만(막대 4개쯤)', s.b >= 3 && s.b <= 5]],
  },
  {
    name: 'ui-csv', title: '내보내기 → 엑셀에서 다시 저장 → 불러와도 같은 줄이 늘지 않음', ...idle, seed: { settings: { monitoring: false } },
    async drive({ ctx, api }) {
      const page = await openTab(ctx);
      const said = [];
      page.on('dialog', (d) => { said.push(d.message()); d.accept(); });
      const count = () => page.evaluate(() => OSDB.all('oceanside').then((r) => r.length));
      await page.evaluate(async (group) => {
        const t = new Date(2026, 11, 16, 14, 3, 5, 123).getTime();
        const rec = (dt, name, left, more) => ({ t: t + dt, source: '감시', group, product: '성인강습(연수,마스터)', kind: '성인', name, capacity: '35 ( 34 )', left, prevLeft: 0, ...more });
        await OSDB.addChanges('oceanside', [rec(0, '0930 연수', 1), rec(9000, '0930 연수', 0), rec(21000, '0930 연수', 1), rec(30000, '=1+1', -1), rec(40000, '0530 연수', 1, { source: '신청 확인', live: 'N', prevLive: null })]);
      }, ADULT.name);
      const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#exportCsv').click()]);
      const csv = fs.readFileSync(await download.path(), 'utf8');
      const s = api.seen = { csv, first: await count() };
      const load = async (name, body) => {
        const file = path.join(import.meta.dirname, 'logs', name);
        fs.writeFileSync(file, body);
        await page.locator('#importFile').setInputFiles(file);
        await until(() => said.length === load.n);
        return count();
      };
      load.n = 1;
      s.same = await load('same.csv', csv);
      load.n = 2;
      const excel = csv.replace(/(\d{4}-\d\d-\d\d) (\d\d):(\d\d):\d\d/g, '$1 $2:$3');   // 엑셀은 초를 떼고 저장한다
      s.excel = await load('excel.csv', excel);
      load.n = 3;
      s.old = await load('old.csv', excel.replace(/,정확한 시각/, '').replace(/,\d+ms/g, ''));   // 정확한 시각 칸이 없던 예전 파일
      load.n = 4;
      s.more = await load('more.csv', csv.replace(/0530 연수/g, '0630 연수'));
      load.n = 5;
      s.bad = await load('bad.csv', '이름,나이\n가,1\n');
      s.said = said;
      ['same', 'excel', 'old', 'more', 'bad'].forEach((n) => fs.rmSync(path.join(import.meta.dirname, 'logs', `${n}.csv`)));
    },
    check: (log, { seen: s }) => [['수식으로 읽힐 글을 막음', s.csv.includes(",'=1+1,")], ['그대로 불러오면 0줄', s.same === s.first], ['초가 잘려도 0줄', s.excel === s.first], ['예전 파일도 0줄', s.old === s.first], ['새 줄만 1줄', s.more === s.first + 1], ['다른 파일은 까닭을 알림', /머리줄이 다름/.test(s.said[4]) && s.bad === s.more]],
  },
  {
    name: 'ui-telegram', title: '텔레그램: 대화가 여럿이면 고르기 · 보내지 못하면 까닭', ...idle, seed: { settings: { monitoring: false } },
    tgFail: (n, t) => (n <= 1 && /시험 메시지/.test(t) ? '403' : ''),
    async drive({ ctx, api }) {
      const page = await openTab(ctx);
      api.say('안녕', { id: 11, first_name: '홍길동' });
      api.say('안녕', { id: 22, first_name: '김영희' });
      api.say('또 안녕', { id: 11, first_name: '홍길동' });
      await page.locator('#tgFind').click();
      await page.waitForSelector('#tgChats button');
      const s = api.seen = { chats: await page.locator('#tgChats button').allInnerTexts() };
      await page.locator('#tgChats button', { hasText: '김영희' }).click();
      await page.locator('#tgSave').click();
      await sleep(400);
      s.chat = (await stored(page, 'settings')).telegram.chatId;
      await page.locator('#tgTest').click();
      await page.waitForSelector('#tgProblem:not([hidden])');
      s.problem = await text(page, '#tgProblem');
      await until(async () => /보내지 못함\)$/.test(await text(page, '#tgStatus')));
      s.status = await text(page, '#tgStatus');
      await page.locator('#tgTest').click();
      await until(() => page.locator('#tgProblem').isHidden());
      s.fixed = await page.locator('#tgProblem').isHidden();
      await until(async () => (await text(page, '#tgStatus')) === '(설정됨)');
      s.back = await text(page, '#tgStatus');
    },
    check: (log, { seen: s }) => [['대화 둘을 한 번씩', String(s.chats) === '홍길동,김영희'], ['고른 대화를 저장', s.chat === '22'], ['보내지 못한 까닭', /bot was blocked/.test(s.problem)], ['제목에 (보내지 못함)', s.status === '(보내지 못함)'], ['보내지면 지워짐', s.fixed], ['글이 (설정됨)으로 돌아옴', s.back === '(설정됨)']],
  },
  {
    name: 'ui-kakao-late', title: '카톡 중계: 인증번호를 기다리는 도중에 켜도 그 신청의 카톡 번호를 넣음',
    patches: [KAKAO], seed: { applicants: [{ id: 'a1', name: '홍길동', phone: '01000000000', kakao: '엄마' }], settings: { kakao: { on: false } } },
    async drive({ ctx, api }) {
      await openSite(ctx);
      await until(() => api.log.count(TG, /온 인증번호/), 60000);
      await sleep(4000);   // 꺼 둔 동안은 중계 프로그램을 부르지 않는다
      const s = api.seen = { before: api.kakaoPolls || 0 };
      const page = await openTab(ctx);
      await unfold(page, 'relay');
      await page.locator('#kkOn').check();
      await until(async () => /^연결됨/.test(await text(page, '#kkStatus')));
      s.status = await text(page, '#kkStatus');
      api.kakao('엄마', `인증번호 [${api.otp}] 입니다`);
      await until(() => api.log.count(TG, /✅ 신청 완료/), 30000);
    },
    check: (log, { seen: s }) => [['켜기 전에는 중계 프로그램을 부르지 않음', s.before === 0], ['켜면 연결 확인', /^연결됨/.test(s.status || '')],
      ['카톡 번호를 넣었다고 알림', log.count(TG, /카카오톡\(엄마\)으로 온 번호를 넣습니다/) === 1], ['번호는 한 번만 넣음', log.count('번호칸', /^6자리/) === 1],
      ['텔레그램 답장 없이 완료', log.count('답장') === 0 && log.count(TG, /✅ 신청 완료/) === 1]],
  },
  {
    name: 'ui-stop', title: '신청 중에 ■ → 물어보고, 그만두면 자리를 놓음',
    async drive({ ctx, api }) {
      const { page, dash } = await openSite(ctx);
      const asked = [];
      let yes = false;
      page.on('dialog', (d) => { asked.push(d.message()); if (yes) d.accept(); else d.dismiss(); });
      await until(() => api.log.count(TG, /온 인증번호/));
      await dash.locator('#toggleMonitor').click();
      await until(() => asked.length);
      await sleep(1000);
      const s = api.seen = { asked: asked[0], kept: (await stored(dash, 'oceanside.settings')).monitoring };
      yes = true;
      await dash.locator('#toggleMonitor').click();
      await until(() => api.log.count(TG, /그만뒀습니다/));
      await sleep(2500);
      s.off = (await stored(page.frames().find((f) => /dashboard\.html/.test(f.url())), 'oceanside.settings')).monitoring;
    },
    check: (log, { seen: s }) => [['무엇을 신청 중인지 알림', /홍길동.*0930 연수.*신청하고 있습니다[\s\S]*잡은 자리를 놓습니다/.test(s.asked || '')], ['「취소」면 그대로', s.kept === true], ['「확인」이면 꺼짐', s.off === false], ['그만뒀다는 알림', log.count(TG, /감시를 꺼서 신청을 그만뒀습니다/) === 1],
      ['신청 탭을 새로 읽음', log.count('페이지') === 3]],   // 처음(1), 입장하며 감시를 넘겨받은 새 탭(2), 그만둔 신청 탭(3)
  },
  {
    // 대시보드는 예약 사이트 주소 전체에서 끼워 넣을 수 있게 열려 있다(매니페스트는 출처까지만 가른다). 우리 예약 화면의 서랍이 아니면 그리지 않는다
    name: 'ui-framed', title: '예약 화면이 아닌 같은 출처의 페이지가 대시보드를 끼워 넣음 → 그리지 않음(서랍은 그대로)', ...idle,
    async drive({ ctx, api }) {
      const { page, dash } = await openSite(ctx);
      const s = api.seen = { drawer: await dash.locator('#toggleMonitor').isVisible() };
      const worker = await seeded(ctx);
      const src = new URL('src/ui/dashboard.html?drawer=1&site=oceanside', worker.url()).href;
      const look = async (f) => ({ button: await f.locator('#toggleMonitor').isVisible().catch(() => false), text: await f.evaluate(() => document.body.innerText).catch(() => '') });
      // 가: 예약 화면이 아닌 페이지(같은 출처)가 맨 위
      const other = await ctx.newPage();
      await other.goto(`${SITE}/__blank`);
      await other.evaluate((url) => { const f = document.createElement('iframe'); f.src = url; f.style.cssText = 'width:600px;height:600px'; document.body.append(f); }, src);
      const framed = await until(() => other.frames().find((f) => /dashboard\.html/.test(f.url())));
      await sleep(2500);
      s.other = framed ? await look(framed) : null;
      // 나: 예약 화면 안의 다른 프레임이 한 겹 더 끼워 넣음
      await page.evaluate((url) => new Promise((done) => {
        const f = document.createElement('iframe');
        f.src = '/__blank';
        f.style.cssText = 'position:fixed;right:0;bottom:0;width:500px;height:500px';
        f.onload = () => { const g = f.contentDocument.createElement('iframe'); g.src = url; g.style.cssText = 'width:480px;height:480px'; f.contentDocument.body.append(g); done(); };
        document.body.append(f);
      }), src);
      const nested = await until(() => page.frames().find((f) => /dashboard\.html/.test(f.url()) && f.parentFrame() !== page.mainFrame()));
      await sleep(2500);
      s.nested = nested ? await look(nested) : null;
      s.still = await dash.locator('#toggleMonitor').isVisible();
    },
    check: (log, { seen: s }) => [['서랍의 대시보드는 보임', s.drawer === true && s.still === true],
      ['다른 페이지 안에서는 그리지 않음', !!s.other && s.other.button === false && /예약 사이트 탭의 서랍에서만/.test(s.other.text)],
      ['예약 화면 안이라도 한 겹 더 끼우면 그리지 않음', !!s.nested && s.nested.button === false && /예약 사이트 탭의 서랍에서만/.test(s.nested.text)]],
  },
  {
    name: 'ui-double-start', title: '감시 단추를 잇따라 두 번 누름 → 한 번만 켜고 예약 사이트 탭도 하나만 엶', ...idle, seed: { settings: { monitoring: false } },
    async drive({ ctx, api }) {
      const page = await openTab(ctx);
      await page.evaluate(() => { const b = document.getElementById('toggleMonitor'); b.click(); b.click(); });
      await sleep(4000);
      api.seen = { on: (await stored(page, 'oceanside.settings')).monitoring, tabs: ctx.pages().filter((x) => /\/sale\/siteDetail\/OCEANSIDE/.test(x.url())).length };
    },
    check: (log, { seen: s }) => [['감시가 켜짐', s.on === true], ['예약 사이트 탭은 하나', s.tabs === 1]],
  },
  {
    name: 'ui-list', title: '신청인 · 강습 추가, 끌어서 순서 바꾸기, 지우기', ...idle, seed: { settings: { monitoring: false } },
    async drive({ ctx, api }) {
      const page = await openTab(ctx);
      page.on('dialog', (d) => d.accept());
      await page.locator('#openApplicants').click();
      await page.locator('#newName').fill('김 영희');
      await page.locator('#newPhone').fill('010-1111-2222');
      await page.locator('#addApplicant button').click();
      await page.locator('#applicants', { hasText: '김영희' }).waitFor();
      await page.locator('#applicantDlg [data-close]').click();
      await page.locator('#openPicker').click();
      await page.locator('#pickKind').selectOption('실버');
      await page.locator('#pickTime').selectOption('1330');
      await page.locator('#pickLevel').selectOption({ label: '실버중급' });
      await page.locator('#pickApplicant').selectOption({ label: '김영희' });
      await page.locator('#addWish').click();
      await page.locator('#wishes li').nth(1).waitFor();
      const s = api.seen = { added: (await stored(page, 'oceanside.wishes'))[1] };
      await page.locator('#wishes li').nth(1).locator('.grip').dragTo(page.locator('#wishes li').nth(0), { targetPosition: { x: 20, y: 2 } });
      await sleep(500);
      s.order = (await stored(page, 'oceanside.wishes')).map((w) => w.className);
      s.shown = await page.locator('#wishes .what b').allInnerTexts();
      await page.locator('#openApplicants').click();
      await page.locator('#applicants li', { hasText: '김영희' }).locator('button').click();
      await sleep(500);
      s.left = [(await stored(page, 'applicants')).length, (await stored(page, 'oceanside.wishes')).length];
    },
    check: (log, { seen: s }) => [['모집 분류와 함께 추가', s.added.groupCode === ADULT.code && s.added.className === '1330 실버중급'], ['끈 순서대로 저장', String(s.order) === '1330 실버중급,0930 연수' && String(s.shown) === String(s.order)], ['신청인을 지우면 그 줄도', String(s.left) === '1,1']],
  },
  {
    name: 'ui-flow-test', title: '흐름 시험: 감시는 이어지고 10초 뒤 처음 화면으로', ...idle,
    async drive({ ctx, api }) {
      const { page, dash } = await openSite(ctx);
      await sleep(4000);
      await dash.locator('#flowTest').click();
      api.startAt = (Date.now() - api.t0) / 1000;
      const banner = page.locator('div', { hasText: '[수강신청 도우미]' }).last();
      await until(async () => /흐름 시험 끝/.test(await banner.innerText()), 20000);
      api.seen = { end: await banner.innerText() };
      await until(() => api.log.count('페이지') === 2, 20000);
      await sleep(1500);
    },
    check: (log, { seen: s, startAt }) => [['강습 표까지 열림', /강습 표 7줄이 열렸습니다/.test(s.end)], ['처음 화면으로 돌아감', log.count('페이지') === 2], ['들어가지 않음', log.count('입장') === 0], ['시험하는 동안에도 감시', log.all('표', /B101/).filter((e) => e.at > startAt && e.at < startAt + 14).length >= 2]],
  },
  {
    name: 'ui-hands', title: '미리 여는 중에 사이트를 직접 누르면 손을 떼고, 한참 만지지 않으면 다시 엶', ...idle,
    patches: [['src/content/screen.js', 'const HANDS_MS = 3 * 60 * 1000;', 'const HANDS_MS = 12 * 1000;']],
    fail: (name, code, t) => (name === 'selectProductList' && t < 9 ? 'hang' : ''),
    async drive({ ctx, api }) {
      const { page } = await openSite(ctx);
      await until(() => api.log.count('요청', /selectProductList/));
      await sleep(500);
      api.touchAt = (Date.now() - api.t0) / 1000;
      await page.mouse.click(900, 300);
      await sleep(10000);
      api.seen = { quiet: api.log.all('요청', /selectProductGroupList/).filter((e) => e.at > api.touchAt).length };
      await until(() => api.log.all('요청', /selectProductList/).length > 1, 15000);
      await sleep(1500);
      api.seen.open = await page.locator('#productSubCardListArea tr').first().isVisible();
    },
    check: (log, { seen: s }) => [['10초 동안 화면을 누르지 않음', s.quiet === 0], ['그 뒤 다시 열어 둠', s.open]],
  },
  {
    name: 'ui-drawer-busy', title: '서랍에서 1지망을 바꾼 뒤 계속 쓰는 동안에는 화면을 새로 열지 않고, 손을 떼면 새로 엶', ...idle,
    patches: [['src/content/drawer.js', 'const DRAWER_BUSY_MS = 60 * 1000;', 'const DRAWER_BUSY_MS = 8 * 1000;']],
    seed: { wishes: [wish('B104', '0930 연수'), wish('B101', '0530 초급', { id: 'w2' })] },
    async drive({ ctx, api }) {
      const { page, dash } = await openSite(ctx);
      await page.locator('#productSubCardListArea tr').first().waitFor();
      await sleep(1500);
      await dash.locator('#wishes li').nth(0).locator('input[type=checkbox]').uncheck();   // 1지망이 다른 상품분류로 바뀐다
      await dash.locator('#openApplicants').click();
      await dash.locator('#newName').pressSequentially('천천히 적는 이름', { delay: 1500 });
      const s = api.seen = { name: await dash.locator('#newName').inputValue(), loads: api.log.count('페이지') };
      await until(() => api.log.count('페이지') > 1, 25000);
      s.after = api.log.count('페이지');
    },
    check: (log, { seen: s }) => [['적던 이름 그대로', s.name === '천천히 적는 이름'], ['적는 동안 새로 열지 않음', s.loads === 1], ['손을 떼면 새로 엶', s.after === 2]],
  },
  {
    name: 'ui-own-booking', title: '직접 입장해 있는 동안 희망 강습에 자리 → 끼어들지 않고 알리기만', openAt: 25, always: 'B103|0530 고급',
    async drive({ ctx, api }) {
      const { page } = await openSite(ctx);
      await sleep(3000);
      await page.mouse.click(900, 500);
      await page.goto(SITE_URL);   // 처음 화면에서 사람이 차례로 누른다
      await page.mouse.click(1380, 880);
      await page.evaluate(() => fn_callResBtn.startRes());
      await page.locator(`[onclick*="productGroupCard"][onclick*="'${ADULT.code}'"]`).first().click();
      await page.locator(`[onclick*="productCard"][onclick*="'B103'"]`).first().click();
      await page.locator('#agreeCheckBox2').click();
      await page.locator('#productSubCardListArea tr', { hasText: '0530 고급' }).locator('input[type=radio]').click();
      await page.locator('#resInfoArea').waitFor({ state: 'visible' });
      await page.locator('#userName').fill('직접');
      await until(() => api.log.count(TG, /👀/), 40000);
      await sleep(9000);
      api.seen = { name: await page.locator('#userName').inputValue(), tell: api.log.count(TG, /👀/), auto: api.log.count('입장', /B104/) };
      await page.goto(SITE_URL);   // 그만두고 처음으로 → 저절로 신청한다
      await until(() => api.log.count('입장', /B104/), 20000);
    },
    check: (log, { seen: s }) => [['넣던 이름 그대로', s.name === '직접'], ['알림은 한 번', s.tell === 1], ['끼어들지 않음', s.auto === 0], ['그만둔 뒤에는 신청', log.count('입장', /B104/) === 1]],
  },
  {
    name: 'ui-left-entry', title: '다른 강습에 직접 입장해 둔 채 떠난 화면 → 열려 있던 이름 · 연락처 칸을 이번 입장으로 보지 않음', openAt: 20, always: 'B104|0630 연수',
    patches: [['src/content/screen.js', 'const HANDS_MS = 3 * 60 * 1000;', 'const HANDS_MS = 3 * 1000;'], ['src/content/screen.js', 'const ENTERING_MS = 10 * 60 * 1000;', 'const ENTERING_MS = 20 * 1000;']],
    available: async (t) => { if (t > 20) await sleep(1500); return 'Y'; },
    async drive({ ctx, api }) {
      const { page } = await openSite(ctx);
      const row = page.locator('#productSubCardListArea tr', { hasText: '0630 연수' });
      await row.waitFor();
      await sleep(1500);
      await row.locator('input[type=radio]').click();   // 미리 열어 둔 표에서 사람이 다른 강습을 고른다
      await page.locator('#resInfoArea').waitFor({ state: 'visible' });
      await until(() => api.log.count('인증발송') && api.log.count('입장', /0930 연수/), 70000);
    },
    check(log) { const seat = log.at('입장', /0930 연수/); return [['정원 확인의 답을 받은 뒤에 입장으로 봄', log.at(TG, /🎫 입장/) > seat], ['그 뒤에 인증번호를 받음', log.at('인증발송') > seat]]; },
  },
];
