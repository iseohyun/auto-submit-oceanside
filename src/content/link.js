/*
 * 사이트 탭의 스크립트가 확장(서비스 워커)과 주고받는 길. 이 탭이 어느 사이트인지도 여기서 정한다(OSC.site).
 * 사이트 탭의 파일은 sites → site → link → drawer → screen → watch → stage → otp → booking → content 차례로 읽히고(manifest.json), OSC 로 서로 이어진다.
 */
var OSC = globalThis.OSC || (globalThis.OSC = {});
(function (OSC) {
  /** 이 탭의 사이트 열쇠(oceanside · bandabi). 우리 사이트가 아니면 null — 그때는 아무것도 하지 않는다 */
  OSC.site = OS.siteOfUrl(location.href);
  if (OSC.site) OS.useSite(OSC.site);
  const K = (name) => OS.k(OSC.site, name);

  OSC.sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /** 확장을 새로 읽으면(chrome://extensions 의 ↻) 이 탭에 남은 옛 스크립트는 확장과 끊긴다(Extension context invalidated) */
  OSC.alive = () => { try { return !!chrome.runtime.id; } catch { return false; } };

  /** 서비스 워커에 보내고 답을 받는다. 끊겼거나 답이 없으면 null */
  OSC.send = (msg) => {
    if (!OSC.alive()) return Promise.resolve(null);
    try { return chrome.runtime.sendMessage(msg).catch(() => null); } catch { return Promise.resolve(null); }
  };

  /** 텔레그램으로 알린다. told { id, at }: 알렸다고 적어 둔 실패 기록. 보내지 못하면 서비스 워커가 고쳐 적는다(이 탭은 그 사이 다른 화면으로 넘어갈 수 있다).
   *  신청 중이면 그 신청(줄 id)도 알려 준다 — 그 메시지에 단 답장을 이 신청에 주게 */
  OSC.tell = (text, told) => OSC.send({ type: 'notify', text, told, job: OSC.job && OSC.job() ? OSC.job().id : null });

  /** 수강신청 목록의 한 줄을 고친다. others 가 있으면 같은 신청인의 기다리는 다른 줄(이 사이트 것만)에도 적용. 답이 없으면 두 번 더 부탁한다 */
  OSC.patchWish = async (id, patch, others) => {
    for (let k = 0; k < 3 && OSC.alive(); k++) {
      const r = await OSC.send({ type: 'patchWish', id, patch, others });
      if (r && r.ok) return;
      await OSC.sleep(1000);
    }
  };

  /** 이 사이트의 저장된 값 { settings(함께 쓰는 것 + 이 사이트 것), applicants, wishes, catalog }.
   *  예전 저장이면 지금 꼴로 읽는다(옮겨 적는 것은 서비스 워커가 한다) */
  OSC.load = async () => {
    const got = await chrome.storage.local.get(['settings', 'applicants', K('settings'), K('wishes'), K('catalog')]);
    const catalog = got[K('catalog')] || null;
    return { settings: { ...got.settings, ...got[K('settings')] }, catalog, ...OS.wishesFrom(got.applicants, got[K('wishes')], catalog) };
  };
  OSC.K = K;
})(OSC);
