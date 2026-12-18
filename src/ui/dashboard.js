/*
 * 대시보드의 시작점과 「감시」: 켜고 끄기, 지금 진행, 간격 · 답장 대기, 흐름 시험.
 * 예약 사이트 탭 왼쪽 서랍(src/content/drawer.js)에 ?drawer=1 로 열리면 좁은 배치로 그린다. 새 탭으로도 열 수 있다.
 * 다른 항목은 catalog.js(강습 목록) · wishes.js(수강신청) · seats.js(잔여석 현황) · csv.js(내보내기 · 불러오기) · telegram.js, 함께 쓰는 것은 common.js.
 */
(function (OSU) {
  const { $, num, state, setIcon, stamp } = OSU;
  const NO_CATALOG = '먼저 강습 목록을 불러와 주세요(강습 목록 옆 새로고침 단추).';

  const inDrawer = new URLSearchParams(location.search).has('drawer');
  document.body.classList.add(inDrawer ? 'in-drawer' : 'in-tab');
  // 서랍을 쓰는 중이라고 사이트 탭에 알린다(그동안 그 탭을 저절로 새로 열지 않게)
  if (inDrawer) ['pointerdown', 'keydown', 'dragend'].forEach((type) => document.addEventListener(type, () => parent.postMessage('os-drawer', new URL(OS.SITE_URL).origin), true));
  $('version').textContent = `v${chrome.runtime.getManifest().version}`;

  // 숫자 칸: [칸, 설정 이름, 기본값, 최소, 최대]
  const NUMBERS = [['interval', 'intervalSec', 5, 3, 60], ['holdMin', 'holdMin', 30, 5, 180]];
  NUMBERS.forEach(([id, key, base, min, max]) => {
    $(id).onchange = (e) => {
      const v = Math.max(min, Math.min(max, Math.round(Number(e.target.value)) || base));
      e.target.value = v;
      OSU.saved(OSS.settings({ [key]: v }));
    };
  });

  // 감시가 늘 쓰는 글(감시 중 · 표 확인 · 신청 확인 · 미리 열어 두기)은 상태 한 줄로 대신하고, 신청 진행 · 알림 같은 일만 보인다
  const ROUTINE_RE = /^(감시 중|감시 꺼짐|강습 표 확인|신청 확인 \d|다른 탭에서 감시|미리 열어 두기 \d|오류: )/;   // 오류는 아래 lastError 줄로 한 번만

  OSU.views.push(() => {
    const { settings: s, status: st, progress: p } = state;
    const on = !!s.monitoring;
    const stall = on && state.stall;   // 켜져 있는데 돌지 않음(background.js 가 1분마다 살핀다)
    const btn = $('toggleMonitor');
    if (btn.dataset.icon !== (on ? 'stop' : 'play')) setIcon(btn, on ? 'stop' : 'play', on ? '감시 멈추기' : '감시 시작');
    btn.classList.toggle('on', on);
    NUMBERS.forEach(([id, key, base]) => { if (document.activeElement !== $(id)) $(id).value = s[key] || base; });
    const badge = $('monitorBadge');
    badge.textContent = stall ? '(멈춤)' : on ? `(감시 중: ${num(st.polls)}회)` : '(꺼짐)';
    badge.classList.toggle('on', on && !stall);
    badge.classList.toggle('bad', !!stall);
    $('monitorStatus').textContent = on ? `${stamp(st.lastPoll)} · ${num(st.polls)}회 · ${OSU.watchLabel() || '감시할 강습 없음'}` : '꺼짐';
    const lines = [];
    if (stall) lines.push(`감시가 멈췄습니다(마지막 확인 ${stamp(stall.since)}).\n${stall.why}`);
    if (p && !ROUTINE_RE.test(p.text)) lines.push(`${p.text}\n${stamp(p.t)}`);
    if (!stall && st.lastError && (st.lastErrorAt || 0) > (st.lastPoll || 0)) lines.push(`오류: ${st.lastError} (${stamp(st.lastErrorAt)})`);
    $('progressText').textContent = lines.join('\n');
    $('progressText').hidden = !lines.length;
  });

  $('toggleMonitor').onclick = async () => {
    const on = !state.settings.monitoring;
    if (on && !(state.catalog && state.catalog.group)) { alert(NO_CATALOG); return; }
    if (!on && !(await OSU.mayStop(null, '감시를 끄면'))) return;
    await OSU.saved(OSS.settings({ monitoring: on }));
    if (on && !(await OSU.siteTab())) chrome.tabs.create({ url: OS.SITE_URL, active: false });
  };

  async function show(tab) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  }
  $('openSite').onclick = async () => {
    const tab = await OSU.siteTab();
    if (tab) show(tab); else chrome.tabs.create({ url: OS.SITE_URL });
  };

  // 흐름 시험: 사이트 탭(감시 중인 탭 우선)에서 강습 표가 열리는 데까지 눌러 보인다. 신청은 하지 않는다
  $('flowTest').onclick = async () => {
    const c = state.catalog;
    if (!(c && c.group && c.products.length)) { alert(NO_CATALOG); return; }
    const w = state.wishes.find((x) => OS.isWaiting(x) && OS.groupOf(c, x.groupCode));
    const group = w ? OS.groupOf(c, w.groupCode) : c.group;
    const product = w ? { code: w.productCode, name: w.productName } : { code: c.products[0].code, name: c.products[0].name };
    const tab = await OSU.siteTab();
    if (!tab) { alert('예약 사이트 탭이 없습니다. 「예약 사이트 열기」로 연 뒤 다시 눌러 주세요.'); return; }
    await show(tab);
    const r = await chrome.tabs.sendMessage(tab.id, { type: 'flowTest', group, product }).catch(() => null);
    if (!r || !r.ok) alert(`흐름 시험을 시작하지 못했습니다: ${(r && r.error) || '사이트 탭이 응답하지 않습니다. 탭을 새로고침해 주세요.'}`);
  };

  OSU.start();
})(OSU);
