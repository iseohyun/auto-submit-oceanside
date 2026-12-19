/*
 * 티펀코리아 예약 사이트(reserv.tfunkorea.co.kr)와 주고받는 부분과, 강습 목록 · 희망 강습을 읽는 규칙.
 * 콘텐츠 스크립트 · 대시보드 · 서비스 워커가 함께 쓴다(표 읽기는 DOMParser 가 있는 앞의 둘만 부른다).
 * 사이트가 화면을 그릴 때 부르는 요청을 그대로 쓴다: 모집 분류 → 상품분류 → 강습 표.
 * 요청과 이름 줄이기는 OS.useSite 로 정한 사이트(sites.js)를 따른다. 사이트 탭은 제 사이트로, 대시보드는 고른 사이트로 정한다.
 * 보는 사이트를 바꿀 수 있는 대시보드는 요청을 시작할 때 OS.api(사이트) 로 사이트를 정해 둔다(도중에 바꿔도 다른 사이트로 묻지 않게).
 * 끝에는 여러 곳이 함께 쓰는 값도 둔다: 설정 숫자의 기본값 · 범위(OS.NUMBERS), 조회 사이 간격(OS.ASK_GAP_MS), 시간을 글로(OS.span),
 * 감시가 늘 쓰는 진행 글(OS.ROUTINE_RE).
 */
var OS = globalThis.OS || (globalThis.OS = {});
(function (OS) {
  let cur = null;   // 지금 사이트(sites.js 의 OS.SITES 하나)
  /** 요청 · 이름 줄이기에 쓸 사이트를 정한다 */
  OS.useSite = (key) => { cur = OS.isSite(key) ? OS.SITES[key] : null; OS.cur = cur; return cur; };
  const site = () => { if (!cur) throw new Error('어느 사이트인지 정하지 않았습니다'); return cur; };

  // ── 요청 ──────────────────────────────────────────────────
  // 답이 없는 요청은 끊는다(끊지 않으면 그 요청에 붙잡혀 감시가 멈춘다). 사이트의 평소 응답은 0.1초 안팎이다.
  // 시간 초과가 나면 다음 요청은 더 기다리고(몰리는 날 늦게라도 받게), 다시 빨라지면 처음 값으로 돌아간다
  const LIMIT_MS = 10 * 1000;
  const LIMIT_MAX_MS = 30 * 1000;
  let limit = LIMIT_MS;

  /** wait: 이 요청만 따로 정한 시간 제한(ms). 시간 초과면 오류에 timeout: true 가 붙는다 */
  async function post(url, data, wait) {
    const ms = wait || limit;
    const signal = AbortSignal.timeout(ms);
    const t0 = Date.now();
    try {
      const res = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: new URLSearchParams(data),
        signal,
      });
      if (!res.ok) throw new Error(`응답 ${res.status}`);
      const body = await res.text();   // 본문을 받는 동안에도 같은 시간 제한이 걸린다
      if (Date.now() - t0 < LIMIT_MS / 3) limit = LIMIT_MS;
      return body;
    } catch (e) {
      if (signal.aborted) {
        if (!wait) limit = Math.min(LIMIT_MAX_MS, limit + LIMIT_MS);
        throw Object.assign(new Error(`${Math.round(ms / 1000)}초 동안 답이 없음`), { timeout: true });
      }
      throw e instanceof TypeError ? new Error('사이트에 연결하지 못함') : e;
    }
  }

  /** onclick="fn('A150', 'x', ...)" 의 따옴표 인자들 */
  const quoted = (s) => [...String(s || '').matchAll(/'([^']*)'/g)].map((m) => m[1]);
  const parse = (html) => new DOMParser().parseFromString(html, 'text/html');
  const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');

  /** 사이트의 fn_cardStyle과 같은 방식으로 사용 기간을 만든다(2월도 30일로 계산하는 것까지 같게). */
  function dateRange(months, year) {
    const arr = String(months || '').split(',').filter(Boolean);
    if (!arr.length || !year) return null;
    const last = arr[arr.length - 1];
    const end = ['01', '03', '05', '07', '08', '10', '12'].includes(last) ? '31' : '30';
    return { from: `${year}${arr[0]}01`, to: `${year}${last}${end}` };
  }

  /** 그 사이트에 묻는 요청들 { listGroups, listProducts, classesHtml, liveAvailable } */
  OS.api = function (key) {
    if (!OS.isSite(key)) throw new Error(`모르는 사이트: ${key}`);
    const s = OS.SITES[key];
    const jsp = (name) => `t-fun/sale/indivimall/${s.path}/ajax/${name}`;
    const call = (path, data, wait) => post(s.origin + path, data, wait);
    return {
      /** 모집 분류 목록. 예: 2027년 1분기 성인, 실버, 아쿠아, 자유수영 회원모집 */
      async listGroups() {
        const doc = parse(await call('/company/selectProductGroupList', {
          jsp: jsp('tfun-sale-productGroupListAjax'),
          companyCode: s.company,
        }));
        return [...doc.querySelectorAll('[onclick*="productGroupCard"]')]
          .map((el) => {
            // cooldownClick(this, 'A150', 'productGroupCard', '', '이름', '', '', '01,02,03', '2027')
            const q = quoted(el.getAttribute('onclick'));
            const range = dateRange(q[6], q[7]);
            return range && { code: q[0], name: q[3], from: range.from, to: range.to };
          })
          .filter(Boolean);
      },

      /** 상품분류 목록. 예: 성인강습(초급) / 성인강습(고급) / 자유수영 */
      async listProducts(group) {
        const doc = parse(await call('/company/selectProductList', {
          jsp: jsp('tfun-sale-productListAjax'),
          companyCode: s.company,
          productGroupCode: group.code,
        }));
        return [...doc.querySelectorAll('[onclick*="productCard"]')]
          .map((el) => {
            // fn_productClick.fn_cardStyle('B101', 'productCard', 'N', '성인강습(초급)', ...)
            const q = quoted(el.getAttribute('onclick'));
            const name = q[3];
            const sub = text(el).replace(name, '').trim();
            return q[0] && { code: q[0], name, sub };
          })
          .filter(Boolean);
      },

      /** 강습 표 HTML 그대로(사이트가 화면에 넣는 것과 같은 응답). 점검 안내처럼 표가 아닌 화면이 오면 오류로 본다(감시한 것으로 치지 않게) */
      async classesHtml(group, productCode, wait) {
        const html = await call('/company/selectSubProductListForClassLimit', {
          jsp: jsp('tfun-sale-productSubListAjax'),
          companyCode: s.company,
          productGroupCode: group.code,
          productCode,
          validDateFrom: group.from,
          validDateTo: group.to,
          bundleFlag: 'N',
        }, wait);
        if (!html.includes(HEAD) && !OS.parseClasses(html).length) throw new Error('강습 표가 아닌 화면이 옴(점검 중일 수 있음)');
        return html;
      },

      /**
       * 신청 확인: 사이트가 「예약하기」 직전에 묻는 요청으로, 신청 진행 중인 사람까지 셈해 지금 신청할 수 있는지(Y/N)를 받는다.
       * 표의 잔여와 다를 수 있다(다른 사람이 인증 중이면 표에는 자리가 있어도 N). 권종코드(row.sub)가 있는 줄만 물을 수 있다.
       */
      async liveAvailable(group, productCode, sub, wait) {
        const body = await call('/company/selectAvailableCntForEducationReserve', {
          companyCode: s.company, subCompanyCode: `${s.company}_0`, productGroupCode: group.code, productCode,
          subProductCode: sub, checkInDate: group.from, checkOutDate: group.to,
        }, wait);
        return OS.readYN(body);
      },
    };
  };
  // 사이트 탭은 제 사이트(OS.useSite)로 묻는다: OS.classesHtml(…) · OS.liveAvailable(…). 모집 · 상품분류 목록은 대시보드만 묻는다(OS.api)
  ['classesHtml', 'liveAvailable'].forEach((name) => {
    OS[name] = (...a) => OS.api(site().key)[name](...a);
  });
  /** 신청 확인 응답 글 → 'Y' · 'N' · null(읽을 수 없음) */
  OS.readYN = (body) => { try { const yn = JSON.parse(body).availableYN; return yn === 'Y' || yn === 'N' ? yn : null; } catch { return null; } };

  // ── 강습 표 읽기 ──────────────────────────────────────────
  /** 강습명 「0530 초급」 → 시간 0530 · 난이도 초급. 시간이 없으면 이름 전체를 난이도로 본다(예: 자유수영) */
  OS.splitName = function (name) {
    const m = String(name || '').match(/^(\d{4})\s*(.*)$/);
    return m ? { time: m[1], level: m[2] || m[1] } : { time: '', level: String(name || '') };
  };

  const HEAD = '대분류';   // 머리줄의 첫 칸. 강습이 하나도 없는 표에도 있다
  /** 강습 표의 한 줄 → 정보. 머리줄이면 null. 칸: 대분류·상품분류·권종명·강습명·기간·가격·정원·잔여·선택 */
  OS.rowInfo = function (tr) {
    const cells = [...tr.children].map(text);
    if (cells.length < 9 || cells[0] === HEAD) return null;
    const radio = tr.querySelector('input[type="radio"]');
    const left = parseInt(cells[7].replace(/[^\d-]/g, ''), 10);
    // 자리가 있는 줄에만 fn_selectedTr.saveItem('회사', '모집', '모집이름', '상품', '상품이름', '권종코드', …)이 붙는다.
    // 권종코드는 「신청 확인」(실제로 신청할 수 있는지 묻는 요청)에 쓴다
    const save = [tr, ...tr.querySelectorAll('[onclick]')].map((el) => el.getAttribute('onclick') || '')
      .find((s) => s.includes('saveItem'));
    const sq = save ? quoted(save) : [];
    return {
      groupName: cells[0],
      product: cells[1],
      kind: cells[2],
      name: cells[3],
      ...OS.splitName(cells[3]),
      period: cells[4],
      price: cells[5],
      capacity: cells[6],
      left: Number.isNaN(left) ? null : left,
      open: !!radio && !radio.disabled,
      sub: sq[5] || '',
    };
  };

  /** 강습 표 HTML(사이트가 그리는 그대로) → 줄 정보 목록 */
  OS.parseClasses = (html) => [...parse(html).querySelectorAll('tr')].map(OS.rowInfo).filter(Boolean);

  /** 자리가 있어 고를 수 있는 줄인가 */
  OS.hasSeat = (row) => !!row && row.open && (row.left === null || row.left > 0);

  /** 줄 하나를 가리키는 열쇠: 모집|상품분류|강습명 */
  OS.rowKey = (groupCode, productCode, name) => `${groupCode}|${productCode}|${name}`;
  /** 받은 줄(r)의 열쇠. 한 상품분류 안에 같은 이름의 강습이 둘이면 가르지 못한다(지금 두 사이트에는 없다) */
  OS.keyOfRow = (r) => OS.rowKey(r.groupCode, r.productCode, r.name);

  // ── 이름 줄이기 ───────────────────────────────────────────
  /** 「2027년 1분기(1~3월) 어린이 회원모집」 → 「1분기(1~3월) 어린이」, 「수영강습(2027년 1분기)」 → 「수영강습(1분기)」 */
  OS.shortGroup = (name) => String(name || '').replace(/\s*회원모집$/, '').replace(/(^|\()\d{4}년\s*/, '$1');

  /** 상품분류 이름을 짧게(사이트마다 다름). 오션: 「성인강습(초급)」 → 「초급」, 반다비: 「월수금 성인」 → 「월수금」 */
  OS.shortProduct = function (name) {
    const n = String(name || '').trim();
    return (cur || OS.SITES[OS.DEFAULT_SITE]).shortProduct(n) || n;
  };

  /** 강습 특징을 짧게: 「아쿠아로빅」 → 「아쿠아」, 「자유수영」 → 「자수」 */
  const LEVEL_SHORT = { 아쿠아로빅: '아쿠아', 자유수영: '자수' };
  OS.shortLevel = (level) => LEVEL_SHORT[String(level || '').trim()] || String(level || '').trim();

  // ── 강습 목록(catalog) ────────────────────────────────────
  // { groups: 사이트에 있는 모집 분류, group · products · at: 지금 보고 있는 모집, byGroup: { 모집코드: { products, at } } }
  /** 모집 분류 하나. 강습 목록을 불러온 때 사이트에 없던(끝난) 모집이면 null */
  OS.groupOf = (catalog, code) => ((catalog && catalog.groups) || []).find((g) => g.code === code) || null;

  /** 그 모집의 상품분류 목록. 보고 있지 않은 모집이면 전에 불러온 것 */
  OS.productsOf = function (catalog, code) {
    if (!catalog) return [];
    if (catalog.group && catalog.group.code === code) return catalog.products || [];
    return ((catalog.byGroup || {})[code] || {}).products || [];
  };

  // ── 감시할 줄(강습 목록의 체크) ───────────────────────────
  /** 강습 목록의 한 줄 = 상품분류 안의 특징 하나(초급 · 골드초급 · 연수 · 마스터 …). 열쇠는 「상품분류코드|특징」 */
  OS.watchKey = (productCode, level) => `${productCode}|${level}`;
  OS.levelsOf = function (product) {
    const names = (product.classes || []).map((x) => (typeof x === 'string' ? x : x.name));
    return [...new Set(names.map((n) => OS.splitName(n).level))];
  };

  /** 사이트에 있는 모집 중 체크를 고쳐 본 모집(settings.watch 에 있는 것) */
  OS.pickedGroups = (catalog, settings) => ((catalog && catalog.groups) || [])
    .filter((g) => Array.isArray(((settings && settings.watch) || {})[g.code])).map((g) => g.code);

  /** 그 모집에서 감시할 줄. 아직 어느 모집도 고른 적이 없으면(처음 쓰거나 모집이 모두 바뀐 때) 보고 있는 모집의 기본값:
   *  이름에 「성인」이 든 상품분류의 모든 줄, 그것도 없으면 전부. 예전 저장(상품분류 코드만)은 그 상품분류의 모든 줄로 읽는다 */
  OS.watchedKeys = function (catalog, settings, groupCode) {
    const products = OS.productsOf(catalog, groupCode);
    const all = (p) => OS.levelsOf(p).map((lv) => OS.watchKey(p.code, lv));
    const picked = ((settings && settings.watch) || {})[groupCode];
    if (Array.isArray(picked)) {
      return new Set(picked.flatMap((k) => {
        if (k.includes('|')) return [k];
        const p = products.find((x) => x.code === k);
        return p ? all(p) : [];
      }));
    }
    if (!catalog || !catalog.group || catalog.group.code !== groupCode || OS.pickedGroups(catalog, settings).length) return new Set();
    const adult = products.filter((p) => /성인/.test(p.name));
    return new Set((adult.length ? adult : products).flatMap(all));
  };

  /** 감시하는 곳 전부: 모집마다 체크한 줄이 하나라도 있는 상품분류. [{ group, product }] (강습 표는 상품분류 단위로 받는다) */
  OS.watchedPlaces = (catalog, settings) => ((catalog && catalog.groups) || []).flatMap((group) => {
    const keys = [...OS.watchedKeys(catalog, settings, group.code)];
    return OS.productsOf(catalog, group.code).filter((p) => keys.some((k) => k.startsWith(`${p.code}|`))).map((product) => ({ group, product }));
  });

  // ── 수강신청 목록(wishes) ─────────────────────────────────
  /**
   * 한 줄에 강습 하나 + 신청인 하나, 목록 순서가 곧 우선순위. 예전 저장을 지금 꼴로 읽는다.
   *  - 신청인마다 items 로 나뉘어 있던 것은 순위끼리 섞어(모두의 1순위 → 2순위 …) 한 목록으로
   *  - 모집 분류가 없는 줄은 지금 보고 있는 모집의 것으로(그때는 늘 그 모집에 신청했다)
   */
  OS.wishesFrom = function (applicants, wishes, catalog) {
    let migrated = false;
    applicants = applicants || [];
    if (!Array.isArray(wishes)) {
      const out = [];
      const max = Math.max(0, ...applicants.map((a) => (a.items || []).length));
      for (let r = 0; r < max; r++) applicants.forEach((a) => { const it = (a.items || [])[r]; if (it) out.push({ ...it, applicantId: a.id }); });
      migrated = applicants.some((a) => a.items);   // 아무것도 없으면(처음 설치) 옮겨 적을 것도 없다
      applicants = applicants.map(({ items, ...a }) => a);
      wishes = out;
    }
    const g = catalog && catalog.group;
    if (g && wishes.some((w) => !w.groupCode)) {
      wishes = wishes.map((w) => (w.groupCode ? w : { ...w, groupCode: g.code, groupName: g.name }));
      migrated = true;
    }
    return { applicants, wishes, migrated };
  };

  /** 신청을 기다리는 줄인가(체크를 푼 줄 · 끝난 줄은 아님) */
  OS.isWaiting = (w) => w.status === 'pending' && w.enabled !== false;

  /** 카톡 중계에서 이 신청인이 보낸 글로 볼 카톡 이름들. 「카톡 이름」(쉼표로 여럿)이 없으면 성명 */
  OS.kakaoNames = (a) => (a ? String(a.kakao || a.name || '').split(',').map((n) => n.trim()).filter(Boolean) : []);

  OS.uid = () => Math.random().toString(36).slice(2, 10);

  // ── 여러 곳이 함께 쓰는 값 ────────────────────────────────
  /** 설정의 숫자: 기본값 · 가장 작은 값 · 가장 큰 값. 대시보드의 입력 칸 · 사이트 탭 · 서비스 워커가 같은 값을 쓴다 */
  OS.NUMBERS = {
    intervalSec: { base: 5, min: 3, max: 60 },   // 감시 간격(초)
    holdMin: { base: 30, min: 5, max: 180 },     // 답장 대기(분): 입장한 뒤 자리를 붙잡고 인증번호를 기다리는 시간
  };
  /** 설정에서 그 숫자를 읽는다. 비었거나 숫자가 아니면 기본값 */
  OS.numberOf = (settings, name) => Number((settings || {})[name]) || OS.NUMBERS[name].base;
  /** 감시가 보내는 조회(강습 표 · 신청 확인)와 조회 사이의 최소 간격(ms) — 1분 60회 이하. 탭이나 사이트가 여럿이어도 서비스 워커가
   *  한 줄로 세워 지킨다(tabs.js 의 turnToAsk). 줄이지 않는다 */
  OS.ASK_GAP_MS = 1000;

  /** 시간(ms)을 글로: 15000 → 「15초」, 90000 → 「1분 30초」, 600000 → 「10분」 */
  OS.span = function (ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    const m = Math.floor(s / 60);
    return [m ? `${m}분` : '', s % 60 || !m ? `${s % 60}초` : ''].filter(Boolean).join(' ');
  };

  /** 감시가 늘 쓰는 진행 글(감시 중 · 표 확인 · 신청 확인 · 미리 열어 두기 …). 대시보드는 이런 글을 상태 한 줄로 대신하고(오류는 lastError 줄로 한 번만),
   *  사이트 탭은 바퀴마다 저장소에 남기지 않는다(drawer.js) */
  OS.ROUTINE_RE = /^(감시 중|감시 꺼짐|강습 표 확인|신청 확인 \d|다른 탭에서 감시|미리 열어 두기 \d|오류: )/;
})(OS);
