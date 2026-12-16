/*
 * 오션사이드 예약 사이트(reserv.tfunkorea.co.kr)와 주고받는 부분.
 * 콘텐츠 스크립트와 대시보드가 함께 쓴다(둘 다 DOMParser가 있음).
 * 사이트가 화면을 그릴 때 부르는 요청을 그대로 쓴다: 상품그룹 → 상품분류 → 강습 표.
 */
var OS = globalThis.OS || (globalThis.OS = {});
(function (OS) {
  const ORIGIN = 'https://reserv.tfunkorea.co.kr';
  const COMPANY = 'OCEANSIDE';
  const PATH = 'oceanside';

  OS.ORIGIN = ORIGIN;
  OS.SITE_URL = `${ORIGIN}/sale/siteDetail/OCEANSIDE?indivimall=oceanside`;

  const jsp = (name) => `t-fun/sale/indivimall/${PATH}/ajax/${name}`;

  async function post(path, data) {
    const res = await fetch(ORIGIN + path, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: new URLSearchParams(data),
    });
    if (!res.ok) throw new Error(`${path} 응답 ${res.status}`);
    return res.text();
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

  /** 모집 분류 목록. 예: 2027년 1분기 성인, 실버, 아쿠아, 자유수영 회원모집 */
  OS.listGroups = async function () {
    const doc = parse(await post('/company/selectProductGroupList', {
      jsp: jsp('tfun-sale-productGroupListAjax'),
      companyCode: COMPANY,
    }));
    return [...doc.querySelectorAll('[onclick*="productGroupCard"]')]
      .map((el) => {
        // cooldownClick(this, 'A150', 'productGroupCard', '', '이름', '', '', '01,02,03', '2027')
        const q = quoted(el.getAttribute('onclick'));
        const range = dateRange(q[6], q[7]);
        return range && { code: q[0], name: q[3], from: range.from, to: range.to };
      })
      .filter(Boolean);
  };

  /** 상품분류 목록. 예: 성인강습(초급) / 성인강습(고급) / 자유수영 */
  OS.listProducts = async function (group) {
    const doc = parse(await post('/company/selectProductList', {
      jsp: jsp('tfun-sale-productListAjax'),
      companyCode: COMPANY,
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
  };

  /** 강습명 「0530 초급」 → 시간 0530 · 난이도 초급. 시간이 없으면 이름 전체를 난이도로 본다(예: 자유수영) */
  OS.splitName = function (name) {
    const m = String(name || '').match(/^(\d{4})\s*(.*)$/);
    return m ? { time: m[1], level: m[2] || m[1] } : { time: '', level: String(name || '') };
  };

  /** 강습 표의 한 줄 → 정보. 머리줄이면 null. 칸: 대분류·상품분류·권종명·강습명·기간·가격·정원·잔여·선택 */
  OS.rowInfo = function (tr) {
    const cells = [...tr.children].map(text);
    if (cells.length < 9 || cells[0] === '대분류') return null;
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

  /** 상품분류 이름을 특징만: 「성인강습(초급)」 → 「초급」, 「실버강습」 → 「실버」, 「자유수영」 → 「자유수영」 */
  OS.shortProduct = function (name) {
    const n = String(name || '').trim();
    const m = n.match(/\(([^)]+)\)\s*$/);
    if (m) return m[1].trim();
    return n.replace(/강습$/, '') || n;
  };

  /** 강습 특징을 짧게: 「아쿠아로빅」 → 「아쿠아」, 「자유수영」 → 「자수」 */
  const LEVEL_SHORT = { 아쿠아로빅: '아쿠아', 자유수영: '자수' };
  OS.shortLevel = (level) => LEVEL_SHORT[String(level || '').trim()] || String(level || '').trim();

  /** 강습 목록의 한 줄 = 상품분류 안의 특징 하나(초급 · 골드초급 · 연수 · 마스터 …). 열쇠는 「상품분류코드|특징」 */
  OS.watchKey = (productCode, level) => `${productCode}|${level}`;
  OS.levelsOf = function (product) {
    const names = (product.classes || []).map((x) => (typeof x === 'string' ? x : x.name));
    return [...new Set(names.map((n) => OS.splitName(n).level))];
  };

  /** 감시할 줄(강습 목록의 체크). 고른 적이 없으면 이름에 「성인」이 든 상품분류의 모든 줄, 그것도 없으면 전부.
   *  예전 저장(상품분류 코드만)은 그 상품분류의 모든 줄로 읽는다 */
  OS.watchedKeys = function (catalog, settings) {
    const products = (catalog && catalog.products) || [];
    const group = catalog && catalog.group;
    const all = (p) => OS.levelsOf(p).map((lv) => OS.watchKey(p.code, lv));
    const picked = group && settings && settings.watch && settings.watch[group.code];
    if (Array.isArray(picked)) {
      return new Set(picked.flatMap((k) => {
        if (k.includes('|')) return [k];
        const p = products.find((x) => x.code === k);
        return p ? all(p) : [];
      }));
    }
    const adult = products.filter((p) => /성인/.test(p.name));
    return new Set((adult.length ? adult : products).flatMap(all));
  };

  /** 감시할 상품분류(체크한 줄이 하나라도 있는 상품분류). 강습 표는 상품분류 단위로 받는다 */
  OS.watchedProducts = function (catalog, settings) {
    const products = (catalog && catalog.products) || [];
    const keys = [...OS.watchedKeys(catalog, settings)];
    return products.filter((p) => keys.some((k) => k.startsWith(`${p.code}|`))).map((p) => p.code);
  };

  /** 자리가 있어 고를 수 있는 줄인가 */
  OS.hasSeat = (row) => !!row && row.open && (row.left === null || row.left > 0);

  /** 강습 표 HTML(사이트가 그리는 그대로) → 줄 정보 목록 */
  OS.parseClasses = (html) => [...parse(html).querySelectorAll('tr')].map(OS.rowInfo).filter(Boolean);

  /** 강습 표(잔여석). 화면에 그리지 않고 같은 요청으로 받아 읽기만 한다. */
  OS.listClasses = async function (group, productCode) {
    return OS.parseClasses(await OS.classesHtml(group, productCode));
  };

  /** 강습 표 HTML 그대로(사이트가 화면에 넣는 것과 같은 응답) */
  OS.classesHtml = async function (group, productCode) {
    return (await post('/company/selectSubProductListForClassLimit', {
      jsp: jsp('tfun-sale-productSubListAjax'),
      companyCode: COMPANY,
      productGroupCode: group.code,
      productCode,
      validDateFrom: group.from,
      validDateTo: group.to,
      bundleFlag: 'N',
    }));
  };

  /**
   * 신청 확인: 사이트가 「예약하기」 직전에 묻는 요청으로, 신청 진행 중인 사람까지 셈해 지금 신청할 수 있는지(Y/N)를 받는다.
   * 표의 잔여와 다를 수 있다(다른 사람이 인증 중이면 표에는 자리가 있어도 N). 권종코드(row.sub)가 있는 줄만 물을 수 있다.
   */
  OS.liveAvailable = async function (group, productCode, sub) {
    const res = await fetch(ORIGIN + '/company/selectAvailableCntForEducationReserve', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
      body: new URLSearchParams({
        companyCode: COMPANY, subCompanyCode: `${COMPANY}_0`, productGroupCode: group.code, productCode,
        subProductCode: sub, checkInDate: group.from, checkOutDate: group.to,
      }),
    });
    if (!res.ok) throw new Error(`신청 확인 응답 ${res.status}`);
    const json = await res.json().catch(() => ({}));
    return json.availableYN === 'Y' ? 'Y' : json.availableYN === 'N' ? 'N' : null;
  };

  /**
   * 수강신청 목록(wishes): 한 줄에 강습 하나 + 신청인 하나, 목록 순서가 곧 우선순위.
   * 예전 저장(신청인마다 items)이 있으면 순위끼리 섞어(모두의 1순위 → 2순위 …) 한 목록으로 옮긴다.
   */
  OS.wishesFrom = function (applicants, wishes) {
    applicants = applicants || [];
    if (Array.isArray(wishes)) return { applicants, wishes, migrated: false };
    const out = [];
    const max = Math.max(0, ...applicants.map((a) => (a.items || []).length));
    for (let r = 0; r < max; r++) applicants.forEach((a) => { const it = (a.items || [])[r]; if (it) out.push({ ...it, applicantId: a.id }); });
    return { applicants: applicants.map(({ items, ...a }) => a), wishes: out, migrated: true };
  };

  OS.uid = () => Math.random().toString(36).slice(2, 10);
})(OS);
