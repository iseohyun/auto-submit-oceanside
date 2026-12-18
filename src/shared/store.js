/*
 * 저장 값(chrome.storage.local)을 고치는 곳. 확장 쪽(서비스 워커 · 대시보드)만 쓴다.
 * 늘 지금 저장된 값을 읽어 고쳐 쓰고 한 번에 하나씩 한다. 자물쇠(Web Locks)는 확장의 모든 화면과 워커가 같은 것을 본다.
 * 사이트 탭의 스크립트는 사이트 쪽 자물쇠를 보므로 직접 고치지 않고 서비스 워커에 부탁한다(patchWish · drawer 메시지).
 * 자리: 함께 쓰는 것(settings · drawer · applicants · tgError)과 사이트마다의 것(OS.k(사이트, 이름): settings · catalog · wishes · status …).
 */
var OSS = globalThis.OSS || (globalThis.OSS = {});
(function (OSS) {
  const local = chrome.storage.local;
  const K = OS.k;
  const LOCK = 'os-store';

  /** keys 를 읽어 fn 에 넘기고, 돌려준 것({ 열쇠: 새 값 })을 저장한다. 돌려준 것이 없으면 저장하지 않는다 */
  OSS.update = (keys, fn) => navigator.locks.request(LOCK, async () => {
    const patch = fn(await local.get(keys));
    if (patch && Object.keys(patch).length) await local.set(patch);
    return patch || null;
  });

  /** 그 사이트의 값 names 를 { 이름: 값 } 으로 fn 에 넘기고, 돌려준 { 이름: 새 값 } 을 그 사이트 자리에 저장한다 */
  OSS.site = (site, names, fn) => OSS.update(names.map((n) => K(site, n)), (got) => {
    const out = fn(Object.fromEntries(names.map((n) => [n, got[K(site, n)]])));
    return out ? Object.fromEntries(Object.entries(out).map(([n, v]) => [K(site, n), v])) : null;
  });

  /** 설정 몇 가지만 바꾼다. patch 는 객체이거나 지금 설정(함께 쓰는 것 + 그 사이트 것)을 받아 객체를 돌려주는 함수.
   *  사이트 것(OS.SITE_FIELDS: 감시 켜기 · 볼 줄)은 site 자리에, 나머지는 함께 쓰는 자리에 둔다 */
  OSS.settings = (patch, site) => OSS.update(['settings', ...(site ? [K(site, 'settings')] : [])], (got) => {
    const all = got.settings || {};
    const mine = (site && got[K(site, 'settings')]) || {};
    const p = typeof patch === 'function' ? patch({ ...all, ...mine }) : patch;
    const split = [{}, {}];
    Object.entries(p || {}).forEach(([k, v]) => { split[OS.SITE_FIELDS.includes(k) ? 1 : 0][k] = v; });
    if (Object.keys(split[1]).length && !site) throw new Error(`사이트를 정하지 않고 사이트 설정(${Object.keys(split[1]).join(', ')})을 바꾸려 했습니다`);
    return {
      ...(Object.keys(split[0]).length ? { settings: { ...all, ...split[0] } } : {}),
      ...(Object.keys(split[1]).length ? { [K(site, 'settings')]: { ...mine, ...split[1] } } : {}),
    };
  });

  /** 그 사이트의 수강신청 목록을 고친다. fn(지금 목록) 이 새 목록을 돌려주면 저장한다 */
  OSS.wishes = (site, fn) => OSS.update(['applicants', K(site, 'wishes'), K(site, 'catalog')], (got) => {
    const m = OS.wishesFrom(got.applicants, got[K(site, 'wishes')], got[K(site, 'catalog')]);
    const wishes = fn(m.wishes);
    return wishes ? { [K(site, 'wishes')]: wishes, ...(m.migrated ? { applicants: m.applicants } : {}) } : null;
  });

  /** 한 줄을 고친다. others 가 있으면 같은 사이트 · 같은 신청인의 기다리는 다른 줄에도 적용(다른 사이트 줄은 그대로) */
  OSS.patchWish = (site, id, patch, others) => OSS.wishes(site, (wishes) => {
    const w = wishes.find((x) => x.id === id);
    if (!w) return null;
    return wishes.map((x) => (x === w ? { ...x, ...patch }
      : others && x.applicantId === w.applicantId && x.status === 'pending' ? { ...x, ...others } : x));
  });

  // ── 예전 저장 옮기기 ──────────────────────────────────────
  // 사이트가 오션사이드 하나뿐이던 때는 열쇠에 사이트 이름이 없었다. 그 값은 모두 오션사이드 것이다
  const LEGACY = ['catalog', 'wishes', 'progress', 'status', 'latest', 'lastSeen', 'watching', 'stall'];
  const OLD_SITE = 'oceanside';

  /** 예전 꼴을 지금 꼴로 한 번 옮긴다: 사이트 이름 없는 열쇠 → oceanside.*, 설정의 사이트 것 → oceanside.settings,
   *  설정에 섞여 있던 서랍 상태 → drawer, 신청인마다 나뉘어 있던 희망 줄 → 한 목록. 새 자리에 이미 값이 있으면 새 것을 둔다.
   *  새 자리에 먼저 쓰고 옛 열쇠를 지우므로 도중에 멈춰도 다음에 이어서 한다. 옮긴 것이 있으면 true */
  OSS.migrate = () => navigator.locks.request(LOCK, async () => {
    const mine = K(OLD_SITE, 'settings');
    const got = await local.get(['settings', 'drawer', 'applicants', mine, ...LEGACY, ...LEGACY.map((n) => K(OLD_SITE, n))]);
    const patch = {};
    const drop = [];
    let settings = got.settings || {};
    const { drawerOpen, drawerWidth, ...rest } = settings;
    if (drawerOpen !== undefined || drawerWidth !== undefined) {
      settings = rest;
      patch.drawer = { open: drawerOpen !== false, ...(drawerWidth ? { width: drawerWidth } : {}), ...got.drawer };
    }
    const siteFields = OS.SITE_FIELDS.filter((k) => k in settings);
    if (siteFields.length) {
      patch[mine] = { ...Object.fromEntries(siteFields.map((k) => [k, settings[k]])), ...got[mine] };
      settings = Object.fromEntries(Object.entries(settings).filter(([k]) => !OS.SITE_FIELDS.includes(k)));
    }
    if (patch.drawer || siteFields.length) patch.settings = settings;
    LEGACY.forEach((n) => {
      if (got[n] === undefined) return;
      if (got[K(OLD_SITE, n)] === undefined) patch[K(OLD_SITE, n)] = got[n];
      drop.push(n);
    });
    const wishesKey = K(OLD_SITE, 'wishes');
    const catalogKey = K(OLD_SITE, 'catalog');
    const m = OS.wishesFrom(got.applicants, wishesKey in patch ? patch[wishesKey] : got[wishesKey], catalogKey in patch ? patch[catalogKey] : got[catalogKey]);
    if (m.migrated) Object.assign(patch, { applicants: m.applicants, [wishesKey]: m.wishes });
    if (Object.keys(patch).length) await local.set(patch);
    if (drop.length) await local.remove(drop);
    return Object.keys(patch).length > 0 || drop.length > 0;
  });
})(OSS);
