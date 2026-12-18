/*
 * 저장 값(chrome.storage.local)을 고치는 곳. 확장 쪽(서비스 워커 · 대시보드)만 쓴다.
 * 늘 지금 저장된 값을 읽어 고쳐 쓰고 한 번에 하나씩 한다. 자물쇠(Web Locks)는 확장의 모든 화면과 워커가 같은 것을 본다.
 * 사이트 탭의 스크립트는 사이트 쪽 자물쇠를 보므로 직접 고치지 않고 서비스 워커에 부탁한다(patchWish · drawer 메시지).
 */
var OSS = globalThis.OSS || (globalThis.OSS = {});
(function (OSS) {
  const local = chrome.storage.local;

  /** keys 를 읽어 fn 에 넘기고, 돌려준 것({ 열쇠: 새 값 })을 저장한다. 돌려준 것이 없으면 저장하지 않는다 */
  OSS.update = (keys, fn) => navigator.locks.request('os-store', async () => {
    const patch = fn(await local.get(keys));
    if (patch) await local.set(patch);
    return patch || null;
  });

  /** 설정 몇 가지만 바꾼다. patch 는 객체이거나 지금 설정을 받아 객체를 돌려주는 함수 */
  OSS.settings = (patch) => OSS.update('settings', ({ settings = {} }) => ({ settings: { ...settings, ...(typeof patch === 'function' ? patch(settings) : patch) } }));

  /** 수강신청 목록을 고친다. fn(지금 목록) 이 새 목록을 돌려주면 저장한다 */
  OSS.wishes = (fn) => OSS.update(['applicants', 'wishes', 'catalog'], (got) => {
    const m = OS.wishesFrom(got.applicants, got.wishes, got.catalog);
    const wishes = fn(m.wishes);
    return wishes ? { wishes, ...(m.migrated ? { applicants: m.applicants } : {}) } : null;
  });

  /** 한 줄을 고친다. others 가 있으면 같은 신청인의 기다리는 다른 줄에도 적용 */
  OSS.patchWish = (id, patch, others) => OSS.wishes((wishes) => {
    const w = wishes.find((x) => x.id === id);
    if (!w) return null;
    return wishes.map((x) => (x === w ? { ...x, ...patch }
      : others && x.applicantId === w.applicantId && x.status === 'pending' ? { ...x, ...others } : x));
  });

  /** 예전 저장을 지금 꼴로 한 번 옮긴다(수강신청 목록의 모집 분류, 설정에 섞여 있던 서랍 상태) */
  OSS.migrate = () => OSS.update(['settings', 'drawer', 'applicants', 'wishes', 'catalog'], (got) => {
    const patch = {};
    const m = OS.wishesFrom(got.applicants, got.wishes, got.catalog);
    if (m.migrated) Object.assign(patch, { applicants: m.applicants, wishes: m.wishes });
    const { drawerOpen, drawerWidth, ...settings } = got.settings || {};
    if (drawerOpen !== undefined || drawerWidth !== undefined) {
      patch.settings = settings;
      patch.drawer = { open: drawerOpen !== false, ...(drawerWidth ? { width: drawerWidth } : {}), ...got.drawer };
    }
    return Object.keys(patch).length ? patch : null;
  });
})(OSS);
