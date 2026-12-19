/*
 * 사이트 목록과 사이트마다 다른 규칙. 콘텐츠 스크립트 · 대시보드 · 서비스 워커가 함께 쓰고, 가장 먼저 읽힌다.
 * 티펀코리아(reserv.tfunkorea.co.kr)의 두 곳은 예약 화면 · 요청이 같고 회사 코드 · 경로 · 이름 모양만 다르다.
 * 저장은 사이트마다 열쇠 앞에 사이트 이름을 붙인다(OS.k('bandabi', 'wishes') → 'bandabi.wishes'). 신청인 · 텔레그램 · 서랍은 함께 쓴다.
 */
var OS = globalThis.OS || (globalThis.OS = {});
(function (OS) {
  const TFUN = 'https://reserv.tfunkorea.co.kr';   // manifest.json 의 주소(host_permissions · content_scripts)도 이 사이트다
  // 예약 화면의 주소: …/sale/siteDetail/회사코드 뒤에 ? # / 가 오거나 거기서 끝난다(BANDABI 와 BANDABI2 를 가른다)
  const SITE_RE = new RegExp(`^${TFUN.replace(/\./g, '\\.')}/sale/siteDetail/([A-Za-z0-9_]+)(?:[?#/]|$)`);

  /** 티펀코리아 사이트 하나 */
  const tfun = (key, o) => ({
    key,
    origin: TFUN,
    base: `${TFUN}/sale/siteDetail/${o.company}`,
    url: `${TFUN}/sale/siteDetail/${o.company}?indivimall=${o.path}`,
    codeFrom: '티펀코리아(tifun)',   // 인증번호 카카오톡을 보내는 곳(당사자 안내문에 씀)
    ...o,
  });

  OS.SITES = {
    oceanside: tfun('oceanside', {
      name: '오션사이드',
      tag: '오션',
      company: 'OCEANSIDE',
      path: 'oceanside',
      // 상품분류가 난이도별(성인강습(초급) …)이라 강습 목록 표의 줄 이름은 특징(초급 · 골드초급 …)만으로 가른다
      sections: false,
      /** 상품분류 이름을 특징만: 「성인강습(초급)」 → 「초급」, 「실버강습」 → 「실버」 */
      shortProduct: (n) => { const m = n.match(/\(([^)]+)\)\s*$/); return m ? m[1].trim() : n.replace(/강습$/, '') || n; },
    }),
    bandabi: tfun('bandabi', {
      name: '반다비',
      tag: '반다비',
      company: 'BANDABI',   // 대관(BANDABI2) · GX(BANDABI3)는 다른 사이트다
      path: 'bandabi',
      // 상품분류가 요일 · 나이별(월수금 성인 …)이고 난이도는 강습명에 붙는다(0600중급A). 강습 목록 표는 상품분류마다 묶는다
      sections: true,
      /** 「월수금 성인」 → 「월수금」, 「토요일 어린이」 → 「토 어린이」, 「아쿠아로빅」 → 「아쿠아」 */
      shortProduct: (n) => n.replace(/\s*성인$/, '').replace(/^토요일/, '토').replace(/^아쿠아로빅$/, '아쿠아') || n,
    }),
  };
  OS.SITE_KEYS = Object.keys(OS.SITES);
  OS.DEFAULT_SITE = 'oceanside';
  /** 우리 사이트의 열쇠인가. OS.SITES[key] 로 보면 'constructor' 같은 말도 있는 것으로 읽힌다 */
  OS.isSite = (key) => OS.SITE_KEYS.includes(key);

  /** 사이트마다 따로 두는 설정(나머지 설정은 모든 사이트가 함께 쓴다) */
  OS.SITE_FIELDS = ['monitoring', 'watch'];
  /** 한 사이트에서 함께 진행하는 신청(자리를 잡고 답장을 기다리는 탭)의 최대 수. 잘못돼도 탭이 끝없이 늘지 않게 */
  OS.BOOK_MAX = 3;

  /** 저장 열쇠: 사이트 이름 + 값 이름 */
  OS.k = (site, name) => `${site}.${name}`;

  /** 주소 → 사이트 열쇠. 우리 사이트가 아니면(BANDABI2 등) null */
  OS.siteOfUrl = function (url) {
    const m = String(url || '').match(SITE_RE);
    return (m && OS.SITE_KEYS.find((k) => OS.SITES[k].company === m[1])) || null;
  };

  /** 알림 앞에 붙이는 사이트 이름: 「[반다비] 」 */
  OS.tagOf = (site) => (OS.isSite(site) ? `[${OS.SITES[site].tag}] ` : '');
})(OS);
