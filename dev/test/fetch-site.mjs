// 예약 사이트의 지금 화면을 site/ 에 받아 둔다(시험할 때 모의 서버가 그대로 돌려준다).
//   node fetch-site.mjs           오션사이드 → site/
//   node fetch-site.mjs bandabi   반다비 → site/bandabi/
// 확장이 감시할 때 보내는 것과 같은 조회 요청을 1초 간격으로 한 번씩만 보낸다. 신청 · 인증 요청은 없다.
import fs from 'node:fs';
import path from 'node:path';

const ORIGIN = 'https://reserv.tfunkorea.co.kr';
const KEY = process.argv[2] === 'bandabi' ? 'bandabi' : 'oceanside';
const COMPANY = KEY.toUpperCase();
const DIR = path.join(import.meta.dirname, 'site', ...(KEY === 'oceanside' ? [] : [KEY]));
const jsp = (name) => `t-fun/sale/indivimall/${KEY}/ajax/${name}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quoted = (s) => [...s.matchAll(/'([^']*)'/g)].map((m) => m[1]);
const save = (name, text) => { fs.writeFileSync(path.join(DIR, name), text); console.log(`${name} ${text.length}자`); };

async function get(url, data) {
  await sleep(1000);
  const res = await fetch(ORIGIN + url, data && {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
    body: new URLSearchParams(data),
  });
  if (!res.ok) throw new Error(`${url} 응답 ${res.status}`);
  return res.text();
}

fs.mkdirSync(DIR, { recursive: true });
save('page.html', await get(`/sale/siteDetail/${COMPANY}?indivimall=${KEY}`));

const groupsHtml = await get('/company/selectProductGroupList', { jsp: jsp('tfun-sale-productGroupListAjax'), companyCode: COMPANY });
save('groups.html', groupsHtml);
const groups = [...groupsHtml.matchAll(/onclick="([^"]*productGroupCard[^"]*)"/g)].map((m) => quoted(m[1])).map((q) => {
  const months = q[6].split(',');
  const last = months.at(-1);
  const end = ['01', '03', '05', '07', '08', '10', '12'].includes(last) ? '31' : '30';
  return { code: q[0], name: q[3], from: `${q[7]}${months[0]}01`, to: `${q[7]}${last}${end}` };
});
const group = groups.find((g) => /성인/.test(g.name)) || groups[0];
if (!group) throw new Error('모집 분류가 없습니다(접수 기간이 아닐 수 있음)');

const productsHtml = await get('/company/selectProductList', { jsp: jsp('tfun-sale-productListAjax'), companyCode: COMPANY, productGroupCode: group.code });
save('products.html', productsHtml);
const products = [...productsHtml.matchAll(/onclick="([^"]*productCard[^"]*)"/g)].map((m) => quoted(m[1])).map((q) => ({ code: q[0], name: q[3] }));
for (const p of products) {
  save(`classes-${p.code}.html`, await get('/company/selectSubProductListForClassLimit', {
    jsp: jsp('tfun-sale-productSubListAjax'), companyCode: COMPANY, productGroupCode: group.code, productCode: p.code,
    validDateFrom: group.from, validDateTo: group.to, bundleFlag: 'N',
  }));
}
save('meta.json', JSON.stringify({ groups, group, products }, null, 1));
