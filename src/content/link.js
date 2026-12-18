/*
 * 사이트 탭의 스크립트가 확장(서비스 워커)과 주고받는 길.
 * 사이트 탭의 파일은 link → drawer → screen → watch → stage → otp → booking → content 차례로 읽히고(manifest.json), OSC 로 서로 이어진다.
 */
var OSC = globalThis.OSC || (globalThis.OSC = {});
(function (OSC) {
  OSC.sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /** 확장을 새로 읽으면(chrome://extensions 의 ↻) 이 탭에 남은 옛 스크립트는 확장과 끊긴다(Extension context invalidated) */
  OSC.alive = () => { try { return !!chrome.runtime.id; } catch { return false; } };

  /** 서비스 워커에 보내고 답을 받는다. 끊겼거나 답이 없으면 null */
  OSC.send = (msg) => {
    if (!OSC.alive()) return Promise.resolve(null);
    try { return chrome.runtime.sendMessage(msg).catch(() => null); } catch { return Promise.resolve(null); }
  };

  /** 텔레그램으로 알린다. told { id, at }: 알렸다고 적어 둔 실패 기록. 보내지 못하면 서비스 워커가 고쳐 적는다(이 탭은 그 사이 다른 화면으로 넘어갈 수 있다) */
  OSC.tell = (text, told) => OSC.send({ type: 'notify', text, told });

  /** 수강신청 목록의 한 줄을 고친다. others 가 있으면 같은 신청인의 기다리는 다른 줄에도 적용. 답이 없으면 두 번 더 부탁한다 */
  OSC.patchWish = async (id, patch, others) => {
    for (let k = 0; k < 3 && OSC.alive(); k++) {
      const r = await OSC.send({ type: 'patchWish', id, patch, others });
      if (r && r.ok) return;
      await OSC.sleep(1000);
    }
  };

  /** 저장된 값 { settings, applicants, wishes, catalog }. 예전 저장이면 지금 꼴로 읽는다(옮겨 적는 것은 서비스 워커가 한다) */
  OSC.load = async () => {
    const got = await chrome.storage.local.get(['settings', 'applicants', 'wishes', 'catalog']);
    return { settings: got.settings || {}, catalog: got.catalog || null, ...OS.wishesFrom(got.applicants, got.wishes, got.catalog) };
  };
})(OSC);
