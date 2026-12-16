/*
 * 페이지 쪽(MAIN world)에서 도는 작은 다리.
 * 신청을 진행하는 동안에만 사이트의 alert / confirm 창을 대신 받는다.
 *  - alert: 창을 띄우지 않고 글을 콘텐츠 스크립트로 넘긴다(결과 판단용).
 *  - confirm: 「예약하시겠습니까?」에 「확인」으로 답한다.
 * 진행 중이 아닐 때는 원래 창이 그대로 뜬다.
 * 미리 열어 둔 강습 표는 감시가 받아 온 같은 응답으로 바꿔 넣는다(os-fill-table).
 * 또, 사이트가 스스로 받아 오는 강습 표 · 신청 확인 응답을 콘텐츠 스크립트로 넘긴다(직접 검색할 때 나온 잔여석도 기록).
 * 신청을 진행하는 동안에는 사이트의 모든 요청이 끝날 때마다(성공 · 오류) 알려 준다 — 화면이 바뀌기를 기다리다가
 * 요청이 오류로 끝났을 때만 그 단계를 다시 누르기 위해서다(요청을 더 보내지는 않는다).
 */
(function () {
  let flowOn = false;
  const origAlert = window.alert;
  const origConfirm = window.confirm;
  const emit = (msg) => document.dispatchEvent(new CustomEvent('os-alert', { detail: String(msg) }));

  document.addEventListener('os-flow', (e) => { flowOn = e.detail === 'on'; });

  // 미리 열어 둔 강습 표를 감시가 받아 온 최신 응답으로 바꾼다 — 사이트가 표를 받았을 때 하는 것과 똑같이 넣는다(서버 요청 없음)
  document.addEventListener('os-fill-table', (e) => {
    const html = String(e.detail || '');
    if (window.jQuery) window.jQuery('#productSubCardListArea').html(html);
    else { const el = document.getElementById('productSubCardListArea'); if (el) el.innerHTML = html; }
  });

  window.alert = function (msg) {
    if (!flowOn) return origAlert.apply(this, arguments);
    emit(msg);
  };

  window.confirm = function (msg) {
    if (!flowOn) return origConfirm.apply(this, arguments);
    emit(`[확인창] ${msg}`);
    return true;
  };

  // 사이트(jQuery)는 XMLHttpRequest로 요청한다. 강습 표 · 신청 확인 응답만 골라 글 그대로 넘긴다(바꾸지 않음)
  const WATCH = /\/company\/(selectSubProductListForClassLimit|selectAvailableCntForEducationReserve)/;
  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__osUrl = String(url || '');
    return open.apply(this, arguments);
  };
  const endOf = (xhr, ok) => document.dispatchEvent(new CustomEvent('os-xhr-end', {
    detail: JSON.stringify({ path: String(xhr.__osUrl || '').split('?')[0], ok, status: xhr.status || 0 }),
  }));
  XMLHttpRequest.prototype.send = function (body) {
    if (flowOn) {
      this.addEventListener('load', () => endOf(this, this.status >= 200 && this.status < 400));
      this.addEventListener('error', () => endOf(this, false));
      this.addEventListener('timeout', () => endOf(this, false));
    }
    const m = WATCH.exec(this.__osUrl || '');
    if (m) {
      const params = typeof body === 'string' ? body : '';
      this.addEventListener('load', () => {
        if (this.status !== 200) return;
        document.dispatchEvent(new CustomEvent('os-xhr', { detail: JSON.stringify({ kind: m[1], params, text: String(this.responseText || '') }) }));
      });
    }
    return send.apply(this, arguments);
  };
})();
