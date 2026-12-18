/*
 * 잔여석 기록(IndexedDB). 서비스 워커가 쓰고 대시보드가 읽어 그래프를 그리고 엑셀(CSV)로 내보낸다.
 *  - 변경 기록: 5초마다 모든 줄을 쌓지 않고 잔여·정원이 바뀐 줄만 쌓는다(바뀌지 않은 동안은 직전 값과 같다).
 *  - 감시한 구간: 상품분류마다 표를 이어서 받은 [처음, 끝]. 바뀌지 않은 것과 보지 않은 것을 가르는 데 쓴다.
 * 사이트마다 DB가 따로다(오션사이드: oceanside · oceanside-watch, 반다비: bandabi · bandabi-watch). 함수는 모두 사이트 열쇠를 먼저 받는다.
 */
var OSDB = globalThis.OSDB || (globalThis.OSDB = {});
(function (OSDB) {
  const changesOf = (site) => [site, 'seatChanges'];
  const spansOf = (site) => [`${site}-watch`, 'spans'];   // 예전 판이 여는 DB(oceanside)의 판 번호를 올리지 않으려고 따로 둔다

  function open([name, store]) {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(store, { autoIncrement: true });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  /** fn(저장소) 이 돌려준 요청(또는 요청 배열)의 결과를 준다. 저장이 중단되면(디스크 부족 등) 오류로 끝난다 */
  async function tx(where, mode, fn) {
    const db = await open(where);
    try {
      return await new Promise((resolve, reject) => {
        const t = db.transaction(where[1], mode);
        const out = fn(t.objectStore(where[1]));
        t.oncomplete = () => resolve(Array.isArray(out) ? out.map((r) => r.result) : out && out.result);
        t.onerror = t.onabort = () => reject(t.error || new Error('기록 저장이 중단되었습니다'));
      });
    } finally {
      db.close();
    }
  }

  OSDB.addChanges = (site, rows) => tx(changesOf(site), 'readwrite', (s) => { rows.forEach((r) => s.add(r)); });
  /** 시각 순. 불러온(CSV) 옛 기록은 나중에 쌓이므로 쌓인 순서를 믿지 않는다 */
  OSDB.all = async (site) => (await tx(changesOf(site), 'readonly', (s) => s.getAll())).sort((a, b) => a.t - b.t);
  /** last 열쇠 뒤에 쌓인 줄만 읽는다(없으면 전부). { rows, last: 마지막 열쇠, count: 지금 줄 수 } */
  OSDB.after = async (site, last) => {
    const range = last === undefined ? undefined : IDBKeyRange.lowerBound(last, true);
    const [rows, keys, count] = await tx(changesOf(site), 'readonly', (s) => [s.getAll(range), s.getAllKeys(range), s.count()]);
    return { rows, last: keys.length ? keys[keys.length - 1] : last, count };
  };

  OSDB.addSpans = (site, spans) => tx(spansOf(site), 'readwrite', (s) => { spans.forEach((x) => s.add(x)); });
  OSDB.spans = (site) => tx(spansOf(site), 'readonly', (s) => s.getAll());

  OSDB.clear = async (site) => { await tx(changesOf(site), 'readwrite', (s) => s.clear()); await tx(spansOf(site), 'readwrite', (s) => s.clear()); };
})(OSDB);
