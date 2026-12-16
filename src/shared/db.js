/*
 * 잔여석 변경 기록(IndexedDB). 서비스 워커가 쓰고 대시보드가 읽어 엑셀(CSV)로 내보낸다.
 * 5초마다 모든 줄을 쌓지 않고, 잔여·정원이 바뀐 줄만 쌓는다(바뀌지 않은 동안은 직전 값과 같다).
 */
var OSDB = globalThis.OSDB || (globalThis.OSDB = {});
(function (OSDB) {
  const NAME = 'oceanside';
  const STORE = 'seatChanges';

  function open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { autoIncrement: true });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function tx(mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const out = fn(t.objectStore(STORE));
      t.oncomplete = () => { db.close(); resolve(out && 'result' in out ? out.result : undefined); };
      t.onerror = () => { db.close(); reject(t.error); };
    });
  }

  OSDB.addChanges = (rows) => tx('readwrite', (s) => { rows.forEach((r) => s.add(r)); });
  OSDB.all = () => tx('readonly', (s) => s.getAll());
  OSDB.count = () => tx('readonly', (s) => s.count());
  OSDB.clear = () => tx('readwrite', (s) => s.clear());
})(OSDB);
