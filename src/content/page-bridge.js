/*
 * 페이지 쪽(MAIN world)에서 도는 작은 다리. 사이트의 창 · 요청을 콘텐츠 스크립트와 이어 준다. 요청을 새로 보내지는 않는다.
 *  - 화면을 누르는 일(신청 · 미리 열어 두기 · 흐름 시험)을 하는 동안에만(os-flow) 사이트의 alert / confirm 을 대신 받는다.
 *    alert 은 창을 띄우지 않고 글만 넘긴다(os-alert). confirm 은 「예약하시겠습니까?」에만 「확인」으로 답한다. 처음 보는 물음이면
 *    사람이 화면 앞에 있을 때는(방금 직접 누름) 원래 창을 띄우고, 아니면 「취소」로 답한 뒤 글을 넘긴다.
 *    그때는 요청이 끝날 때마다 성공 · 오류와 보낸 때도 알린다(os-xhr-end) — 그 단계에서 보낸 요청이 오류로 끝났을 때만 다시 누르기 위해서다.
 *    그동안 보낸 요청의 답이 그 일이 끝난 뒤에 와서 띄우는 알림도, 사람이 방금 누른 것이 아니면 창 대신 글로 넘긴다
 *    (창이 뜨면 누가 닫을 때까지 이 탭이 멈추고, 감시도 멈춘다).
 *  - 미리 열어 둔 강습 표를 감시가 받아 온 같은 응답으로 바꿔 넣는다(os-fill-table).
 *  - 화면을 처음부터 다시 열기 전에, 아직 답이 오지 않은 목록 요청을 끊는다(os-abort) — 늦은 답이 새로 연 화면을 바꾸지 않게.
 *  - 사이트가 스스로 받아 오는 강습 표 · 신청 확인 응답을 넘긴다(os-xhr) — 직접 검색할 때 나온 잔여석도 기록한다.
 * 알아 둘 한계: 이 다리와 콘텐츠 스크립트는 document 의 이벤트(os-*)로 말을 주고받고, 사이트의 스크립트도 같은 이벤트를 낼 수 있다(막을 길이 없다).
 * 사이트가 os-alert 를 꾸며 내면 「신청 완료」로 잘못 적힐 수 있다. 예약을 받는 것도 그 화면을 그리는 것도 사이트이므로 새 권한을 주는 것은 아니다.
 * 그래서 이 이벤트로는 글만 받고, 요청을 보낼 곳 · 누를 곳은 받지 않는다.
 */
(function () {
  const PRESENT_MS = 60 * 1000;   // 이 안에 사람이 페이지를 직접 눌렀으면 화면 앞에 있는 것으로 본다
  let flowOn = false;
  let handAt = 0;
  const present = () => Date.now() - handAt < PRESENT_MS;
  const ours = new Set();   // 화면을 누르는 동안 보냈고 아직 끝나지 않은 요청
  const origAlert = window.alert;
  const origConfirm = window.confirm;
  const signal = (name, detail) => document.dispatchEvent(new CustomEvent(name, { detail }));

  document.addEventListener('os-flow', (e) => { flowOn = e.detail === 'on'; });
  ['pointerdown', 'keydown'].forEach((name) => document.addEventListener(name, (e) => { if (e.isTrusted) handAt = Date.now(); }, true));

  // 사이트가 표를 받았을 때 하는 것과 똑같이 넣는다(서버 요청 없음)
  document.addEventListener('os-fill-table', (e) => {
    const html = String(e.detail || '');
    if (window.jQuery) window.jQuery('#productSubCardListArea').html(html);
    else { const el = document.getElementById('productSubCardListArea'); if (el) el.innerHTML = html; }
  });

  // 화면을 누르는 동안 보낸 요청의 답은 그 일이 끝난 뒤에 올 수도 있다(60초를 기다리다 그만둔 요청 등). 그 답이 띄우는 알림을 창으로 띄우면
  // 누가 닫을 때까지 이 탭이 멈춘다. 그런 요청이 남아 있고 사람이 방금 누른 것이 아니면, 일이 끝난 뒤에도 창 대신 글만 넘긴다
  window.alert = function (msg) {
    if (!flowOn && (!ours.size || present())) return origAlert.apply(this, arguments);
    signal('os-alert', String(msg));
  };

  const YES_RE = /(예약|신청)\s*하시겠습니까/;
  const NO_RE = /취소|삭제|환불|바로\s*결제/;
  window.confirm = function (msg) {
    if (!flowOn) return origConfirm.apply(this, arguments);
    const text = String(msg);
    if (YES_RE.test(text) && !NO_RE.test(text)) { signal('os-alert', `[확인창] ${text}`); return true; }
    if (present()) return origConfirm.apply(this, arguments);
    signal('os-alert', `[모르는 확인창] ${text}`);
    return false;
  };

  // 사이트(jQuery)는 XMLHttpRequest로 요청한다. 응답은 글 그대로 넘기고 바꾸지 않는다
  const WATCH = /\/company\/(selectSubProductListForClassLimit|selectAvailableCntForEducationReserve)/;
  const LIST = /\/company\/select/;
  const flying = new Set();   // 답을 기다리는 목록 요청
  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__osUrl = String(url || '');
    return open.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const path = (this.__osUrl || '').split('?')[0];
    const sent = Date.now();
    if (LIST.test(path)) flying.add(this);
    if (flowOn) ours.add(this);
    this.addEventListener('loadend', () => {   // 성공 · 오류 · 시간 초과 · 끊음 모두. 사이트의 처리(결과 알림 포함)가 끝난 뒤에 불린다
      flying.delete(this);
      ours.delete(this);
      if (flowOn) signal('os-xhr-end', JSON.stringify({ path, sent, ok: this.status >= 200 && this.status < 400, status: this.status || 0 }));
    });
    const m = WATCH.exec(path);
    if (m) {
      const params = typeof body === 'string' ? body : '';
      this.addEventListener('load', () => {
        if (this.status === 200) signal('os-xhr', JSON.stringify({ kind: m[1], params, text: String(this.responseText || '') }));
      });
    }
    return send.apply(this, arguments);
  };
  document.addEventListener('os-abort', () => { [...flying].forEach((x) => x.abort()); });
})();
