/*
 * 사이트 탭에 얹는 우리 화면: 왼쪽 서랍(대시보드)과 아래 안내 글.
 * 서랍을 열면 사이트 본문을 오른쪽으로 밀어 둘이 나란히 보이게 한다(사이트의 고정 요소는 서랍 아래로 가릴 수 있음).
 * 열림 · 폭은 drawer 에 남긴다(서비스 워커가 저장). 서랍을 쓰는 동안에는 이 탭을 저절로 새로 열지 않는다(입력하던 것이 사라지지 않게).
 */
(function (OSC) {
  const DRAWER_W = 440;   // 처음 폭
  const DRAWER_MIN = 300;
  const DRAWER_BUSY_MS = 60 * 1000;
  let width = DRAWER_W;
  let opened = false;
  let box = null;
  let handle = null;
  let bannerEl = null;
  let bannerText = '';    // 안내 글에 지금 적힌 글
  let usedAt = 0;         // 서랍 안을 마지막으로 누르거나 입력한 때
  let kept = '';          // 안내 글 아래에 계속 남기는 알림(이 화면이 새로 읽힐 때까지)
  let storedRoutine = false;   // 저장소에 남아 있는 진행 글이 감시가 늘 쓰는 글인가(다른 탭이 남긴 것도 따라간다)

  OSC.runner = false;   // 이 탭이 감시를 맡았는가

  // ── 안내 글 (대시보드 「감시」 아래에도 같은 글) ─────────────────
  const placeBanner = () => { if (bannerEl) bannerEl.style.left = `${(opened ? width : 0) + 8}px`; };
  OSC.banner = function (text) {
    if (!bannerEl) {
      bannerEl = document.createElement('div');
      bannerEl.style.cssText = 'position:fixed;left:8px;right:8px;bottom:8px;z-index:2147483646;' +
        'background:#002555;color:#fff;font:14px/1.5 sans-serif;padding:8px 12px;border-radius:8px;' +
        'box-shadow:0 4px 16px rgba(0,0,0,.3);white-space:pre-wrap';
      document.documentElement.appendChild(bannerEl);
      placeBanner();
    }
    bannerEl.textContent = `[수강신청 도우미] ${text}${kept}`;
    bannerText = text;
    // 대시보드 「감시」 아래에는 신청 진행 · 알림 같은 일만 보인다. 감시가 늘 쓰는 글(표 확인 · 감시 중 …)은 앞의 글을 지울 때 한 번만 남기고,
    // 그 뒤로는 바퀴마다 저장소에 쓰지 않는다(쓸 때마다 대시보드와 서비스 워커가 깨어난다)
    const routine = OS.ROUTINE_RE.test(text);
    if (!OSC.runner || !OSC.alive() || (routine && storedRoutine)) return;
    storedRoutine = routine;
    chrome.storage.local.set({ [OSC.K('progress')]: { t: Date.now(), text } }).catch(() => {});
  };
  if (OSC.site) {
    chrome.storage.onChanged.addListener((ch, area) => {
      const p = area === 'local' && ch[OSC.K('progress')];
      if (p) storedRoutine = OS.ROUTINE_RE.test((p.newValue || {}).text || '');
    });
  }
  /** 안내 글 아래에 계속 남길 알림을 더한다(뒤에 오는 안내 글이 덮지 않게). 같은 알림은 한 번만 */
  OSC.keepNote = (note) => {
    if (kept.includes(note)) return;
    kept += `\n※ ${note}`;
    OSC.banner(bannerText);
  };
  OSC.hasBanner = () => !!bannerEl;
  /** 지금 떠 있는 안내 글(없으면 빈 글) */
  OSC.bannerText = () => bannerText;

  /** 우리가 얹은 화면(서랍 · 손잡이 · 안내 글)인가 */
  OSC.ours = (el) => [box, handle, bannerEl].some((x) => x && x.contains(el));

  // ── 서랍 ──────────────────────────────────────────────────
  OSC.drawerBusy = () => Date.now() - usedAt < DRAWER_BUSY_MS;

  OSC.setupDrawer = function () {
    if (window.top !== window) return;
    const css = document.createElement('style');
    document.documentElement.appendChild(css);
    const clamp = (w) => Math.round(Math.max(DRAWER_MIN, Math.min(window.innerWidth * 0.85, Number(w) || DRAWER_W)));

    box = document.createElement('div');
    box.style.cssText = 'position:fixed;top:0;bottom:0;left:0;z-index:2147483647;' +
      'background:#f4f6f9;box-shadow:2px 0 12px rgba(0,0,0,.25);transition:transform .2s;';
    const frame = document.createElement('iframe');
    frame.src = chrome.runtime.getURL(`src/ui/dashboard.html?drawer=1&site=${OSC.site}`);
    frame.title = '수강신청 도우미 대시보드';
    frame.style.cssText = 'border:0;width:100%;height:100%;display:block;';
    box.appendChild(frame);
    window.addEventListener('message', (e) => { if (e.source === frame.contentWindow) usedAt = Date.now(); });   // dashboard.js 가 보낸다

    // 오른쪽 끝을 끌어 폭을 바꾼다(끄는 동안은 서랍 안 화면이 마우스를 가져가지 않게 막는다)
    const grip = document.createElement('div');
    grip.title = '끌어서 서랍 폭 바꾸기';
    grip.style.cssText = 'position:absolute;top:0;right:-4px;width:8px;height:100%;cursor:ew-resize;z-index:1;';
    box.appendChild(grip);

    handle = document.createElement('button');
    handle.type = 'button';
    handle.title = '수강신청 도우미 서랍 열기 / 닫기';
    handle.style.cssText = 'position:fixed;top:40%;z-index:2147483647;width:28px;padding:12px 0;border:0;' +
      'border-radius:0 8px 8px 0;background:#002555;color:#fff;font:bold 13px/1.3 sans-serif;cursor:pointer;' +
      'writing-mode:vertical-rl;letter-spacing:2px;box-shadow:2px 2px 8px rgba(0,0,0,.25);transition:left .2s;';

    const layout = () => {
      box.style.width = `${width}px`;
      box.style.transform = opened ? 'none' : `translateX(-${width + 16}px)`;
      handle.style.left = `${opened ? width : 0}px`;
      handle.textContent = opened ? '◀ 닫기' : '도우미 ▶';
      css.textContent = `html.os-drawer-open { padding-left: ${width}px !important; box-sizing: border-box !important; }`;
      document.documentElement.classList.toggle('os-drawer-open', opened);
      placeBanner();
    };
    const save = (patch) => OSC.send({ type: 'drawer', patch });

    handle.onclick = () => { opened = !opened; layout(); save({ open: opened }); };

    let dragging = false;
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      dragging = true;
      grip.setPointerCapture(e.pointerId);
      frame.style.pointerEvents = 'none';
      box.style.transition = handle.style.transition = 'none';
    });
    grip.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      width = clamp(e.clientX);
      layout();
    });
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      frame.style.pointerEvents = '';
      box.style.transition = 'transform .2s';
      handle.style.transition = 'left .2s';
      save({ width });
    };
    grip.addEventListener('pointerup', endDrag);
    grip.addEventListener('pointercancel', endDrag);
    window.addEventListener('resize', () => { width = clamp(width); layout(); });

    const apply = (drawer) => {
      opened = drawer.open !== false;
      if (!dragging) width = clamp(drawer.width);
      layout();
    };
    document.documentElement.append(box, handle);
    chrome.storage.local.get('drawer').then(({ drawer }) => apply(drawer || {}));
    chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.drawer) apply(ch.drawer.newValue || {}); });
  };
})(OSC);
