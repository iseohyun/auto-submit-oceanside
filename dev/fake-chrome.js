/* 대시보드 미리보기(dashboard-preview.html)용 가짜 chrome API 와 가짜 자료. 이름 · 연락처는 지어낸 것이다. */
(function () {
  const MIN = 60 * 1000;
  const HOUR = 60 * MIN;
  const now = Date.now();
  const groups = [
    { code: 'A150', name: '2027년 1분기(1~3월) 성인, 실버, 아쿠아, 자유수영 회원모집', from: '20270101', to: '20270331' },
    { code: 'A151', name: '2027년 1분기(1~3월) 어린이 회원모집', from: '20270101', to: '20270331' },
  ];
  const [adult, child] = groups;
  const product = (code, name, kind, list) => ({ code, name, classes: list.split(' / ').map((x) => ({ name: x, kind })) });
  const products = [
    product('B101', '성인강습(초급)', '성인', '0530 초급 / 0630 초급 / 0730 초급 / 0830 골드초급 / 1830 초급'),
    product('B102', '성인강습(중급)', '성인', '0530 중급 / 0630 중급 / 0730 중급 / 1330 중급'),
    product('B103', '성인강습(고급)', '성인', '0530 고급 / 0630 고급 / 0730 고급 / 1830 고급'),
    product('B104', '성인강습(연수,마스터)', '성인', '0530 연수 / 0830 마스터 / 0930 연수'),
    product('B105', '실버강습', '실버', '0830 골드초급 / 1330 실버초급'),
    product('B106', '아쿠아로빅', '성인', '1430 아쿠아로빅'),
    product('B107', '자유수영', '성인', '자유수영'),
  ];
  const wish = (id, applicantId, group, code, className, more) => ({
    id, applicantId, groupCode: group.code, groupName: group.name, productCode: code, productName: (products.find((p) => p.code === code) || products[0]).name, className, status: 'pending', ...more,
  });
  const seat = (code, name, capacity, left, more) => {
    const p = products.find((x) => x.code === code);
    return { groupCode: adult.code, groupName: adult.name, productCode: code, product: p.name, kind: '성인', name, capacity, left, open: left > 0, t: now - 4000, source: 'poll', ...more };
  };
  const span = (from, to) => Object.fromEntries(products.map((p) => [`${adult.name}|${p.name}`, [now - from, now - to]]));
  // 저장 꼴: 함께 쓰는 것(settings · applicants)과 사이트마다의 것(「oceanside.이름」). 반다비는 감시를 꺼 둔 것으로
  const data = {
    settings: { intervalSec: 5, telegram: { token: 'TEST', chatId: '1' }, kakao: { on: true } },
    'oceanside.settings': { monitoring: true },
    'bandabi.settings': { monitoring: false },
    'oceanside.status': { lastPoll: now - 3000, polls: 11151 },
    'oceanside.progress': { t: now - 3000, text: '감시 중 · 오후 3:12:05 · 강습 표 31줄 확인 · 기다리는 줄 2개' },
    'oceanside.catalog': { at: now - 3 * HOUR, groups, group: adult, products, byGroup: { [child.code]: { products: products.slice(0, 3), at: now - 5 * HOUR } } },
    applicants: [{ id: 'a1', name: '홍길동', phone: '01000000000', kakao: '엄마' }, { id: 'a2', name: '김영희', phone: '01011112222' }],
    'oceanside.wishes': [
      wish('w1', 'a1', adult, 'B103', '0630 고급'),
      wish('w2', 'a2', child, 'B101', '1830 초급'),
      wish('w3', 'a1', adult, 'B103', '0730 고급', { status: 'hold', note: '다른 희망 강습이 신청되어 대기' }),
      wish('w4', 'a2', { code: 'A149', name: '2026년 4분기(10~12월) 성인 회원모집' }, 'B105', '1330 실버초급', { enabled: false }),
    ],
    'oceanside.latest': { t: now, rows: [
      seat('B101', '0530 초급', '20 ( 20 )', 0), seat('B101', '0630 초급', '20 ( 19 )', 1), seat('B103', '0630 고급', '20 ( 21 )', -1), seat('B103', '0730 고급', '20 ( 19 )', 1, { live: 'N', liveAt: now - 2000 }),
      seat('B104', '0930 연수', '35 ( 33 )', 2), seat('B105', '1330 실버초급', '10 ( 9 )', 1, { t: now - 40 * MIN }),
    ] },
    'oceanside.watching': span(6 * HOUR, 3000),
    bookings: [{ tabId: 7, site: 'oceanside', wishId: 'w1', who: 'a1', label: '홍길동 · 성인강습(연수,마스터) 0930 연수', place: '', at: now - 70 * 1000 }],
  };

  // 최근 하루의 잔여석 변화(늘 같은 모양). 10~6시간 전은 감시하지 않은 시간
  function records() {
    let seed = 7;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    return products.flatMap((p) => p.classes.map((c) => c.name).filter(() => rand() < 0.6).flatMap((name) => {
      const out = [];
      let left = 0;
      for (let h = 23; h > 0; h -= 0.3 + rand() * 2) {
        if (h < 10 && h > 6) continue;
        const next = left ? 0 : 1 + Math.floor(rand() * 2);
        out.push({ t: now - h * HOUR, source: '감시', group: adult.name, product: p.name, kind: '성인', name, capacity: '20 ( 20 )', left: next, prevLeft: left });
        left = next;
      }
      return out;
    }));
  }
  document.addEventListener('DOMContentLoaded', async () => {
    await OSDB.clear('oceanside');
    await OSDB.addChanges('oceanside', records());
    await OSDB.addSpans('oceanside', Object.entries(span(23 * HOUR, 10 * HOUR)).map(([key, [from, to]]) => ({ key, from, to })));
    OSU.render();
  });

  const listeners = [];
  const copy = (v) => JSON.parse(JSON.stringify(v));
  const changed = (keys) => listeners.forEach((f) => f(Object.fromEntries(keys.map((k) => [k, { newValue: data[k] }])), 'local'));
  window.chrome = {
    storage: {
      local: {
        get: async (keys) => copy(Object.fromEntries([].concat(keys || Object.keys(data)).filter((k) => k in data).map((k) => [k, data[k]]))),
        set: async (o) => { Object.assign(data, copy(o)); changed(Object.keys(o)); },
        remove: async (keys) => { [].concat(keys).forEach((k) => delete data[k]); changed([].concat(keys)); },
      },
      session: {   // 진행 중인 신청 탭(data.bookings)이 인증번호를 기다리는 중(미리보기용)
        get: async () => ({ otpWaits: [{ tabId: 7, site: 'oceanside', until: Date.now() + 150 * 1000 }] }),
      },
      onChanged: { addListener: (f) => listeners.push(f) },
    },
    runtime: { id: 'abcdefghijklmnopabcdefghijklmnop', getManifest: () => ({ version: '미리보기' }), sendMessage: async (m) => { if (m.type === 'clearRecords') await OSDB.clear(m.site); return { ok: true, chats: [{ id: 11, name: '홍길동' }, { id: 22, name: '김영희' }], lastAt: Date.now() - 3 * 60 * 1000 }; } },
    tabs: { query: async () => [], create() {}, update: async () => {}, sendMessage: async () => null },
    windows: { update: async () => {} },
  };
})();
