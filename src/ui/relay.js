/*
 * 카톡 중계: 켜고 끄기, 연결 확인(중계 프로그램이 myLore 자료를 읽는지), 쓰는 방법(이 확장 ID 가 든 등록 명령).
 * 묻지 못하고 있으면 까닭을 제목 아래에 보인다. 신청인마다의 카톡 이름은 「수강신청 인원등록」(wishes.js)에서 넣는다.
 * 중계 자체는 서비스 워커(background.js 「카톡 중계」)와 relay/host.mjs 가 한다.
 */
(function (OSU) {
  const { $, esc, state, paint } = OSU;
  const CMD = `node relay/install.mjs ${chrome.runtime.id}`;
  $('kkCmd').textContent = CMD;

  let said = '';   // 방금 누른 단추의 결과. 잠깐 보이고 사라진다
  let timer = null;
  function say(text, ms = 10000) {
    said = text;
    clearTimeout(timer);
    timer = setTimeout(() => { said = ''; render(); }, ms);
    render();
  }

  function render() {
    const on = !!(state.settings.kakao && state.settings.kakao.on);
    const tg = state.settings.telegram || {};
    const noTg = on && !(tg.token && tg.chatId);
    const bad = on && state.relayError;
    $('kkOn').checked = on;
    $('kkStatus').textContent = said || (!on ? '(꺼짐)' : noTg ? '(텔레그램을 먼저 설정해 주세요)' : bad ? '(연결 안 됨)' : '(켜짐)');
    $('kkStatus').classList.toggle('bad', !said && (noTg || !!bad));
    $('kkStatus').classList.toggle('on', !said && on && !noTg && !bad);
    $('kkProblem').textContent = bad ? `${OSU.mdhm(bad.t)} 카톡 중계: ${bad.why}` : '';
    $('kkProblem').hidden = !bad;
    paint($('kkNames'), state.applicants.length
      ? `신청인 카톡 이름: ${state.applicants.map((a) => `${esc(a.name)} → 「${OS.kakaoNames(a).map(esc).join('」 · 「')}」`).join(', ')}`
      : '');
  }
  OSU.views.push(render);

  async function check() {
    say('확인하는 중…', 30 * 1000);
    try {
      const r = await OSU.call({ type: 'relayPing' });
      const ago = r.lastAt ? Math.round((Date.now() - r.lastAt) / 60000) : null;
      say(`연결됨 · myLore에 마지막으로 들어온 카톡 알림: ${r.lastAt ? `${OSU.mdhm(r.lastAt)}(${ago < 1 ? '방금' : `${ago}분 전`})` : '없음'}`, 20 * 1000);
    } catch (e) {
      say(`연결하지 못했습니다: ${e.message || '까닭을 모름'}`, 20 * 1000);
    }
  }

  $('kkOn').onchange = async () => {
    const on = $('kkOn').checked;
    // 끌 때는 앞의 실패도 지운다(켜 둔 동안의 것)
    await OSU.saved(OSS.update('settings', ({ settings = {} }) => ({ settings: { ...settings, kakao: { ...settings.kakao, on } }, ...(on ? {} : { relayError: null }) })));
    if (on) await check();
  };
  $('kkTest').onclick = check;

  // 등록 명령 복사. 서랍(사이트 안의 틀)에서는 클립보드 쓰기가 막힐 수 있어 글을 골라 두는 것으로 대신한다
  $('kkCopy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(CMD);
      say('등록 명령을 복사했습니다. 명령 창에 붙여 넣어 실행해 주세요.');
    } catch {
      const range = document.createRange();
      range.selectNodeContents($('kkCmd'));
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      say(document.execCommand('copy') ? '등록 명령을 복사했습니다. 명령 창에 붙여 넣어 실행해 주세요.' : '명령을 골라 두었습니다. Ctrl+C 로 복사해 주세요.');
    }
  };

  // ? 단추: 제목줄 아래로 쓰는 방법을 열고 닫는다. 열 때는 항목도 펼친다
  $('kkHelp').onclick = () => {
    const guide = $('kkGuide');
    guide.hidden = !guide.hidden;
    if (!guide.hidden) OSU.fold(guide.closest('section.fold'), false);
    $('kkHelp').classList.toggle('on', !guide.hidden);
    $('kkHelp').setAttribute('aria-expanded', String(!guide.hidden));
  };
})(OSU);
