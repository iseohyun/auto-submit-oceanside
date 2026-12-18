/*
 * 텔레그램: 봇 토큰 · 대화 ID 넣기, 대화 찾기, 시험 메시지, 등록 방법. 보내거나 듣지 못하고 있으면 까닭을 제목 아래에 보인다.
 */
(function (OSU) {
  const { $, esc, state, paint } = OSU;
  const FIELDS = [['tgToken', 'token'], ['tgChat', 'chatId']];

  // 넣는 중인 칸은 저장할 때까지 저장된 값으로 덮지 않는다(감시 중에는 몇 초마다 다시 그린다)
  const touch = (el) => { el.dataset.dirty = '1'; };
  FIELDS.forEach(([id]) => $(id).addEventListener('input', (e) => touch(e.target)));

  let said = '';   // 방금 누른 단추의 결과. 잠깐 보이고 사라진다
  let timer = null;
  function say(text, ms = 6000) {
    said = text;
    clearTimeout(timer);
    timer = setTimeout(() => { said = ''; render(); }, ms);
    render();
  }

  function render() {
    const tg = state.settings.telegram || {};
    FIELDS.forEach(([id, key]) => { if (!$(id).dataset.dirty) $(id).value = tg[key] || ''; });
    const on = !!(tg.token && tg.chatId);
    const bad = on && state.tgError;
    $('tgStatus').textContent = said || (bad ? `(${bad.what === '보내기' ? '보내지' : '답장을 듣지'} 못함)` : on ? '(설정됨)' : '(설정 안 됨)');
    $('tgStatus').classList.toggle('bad', !said && !!bad);
    $('tgProblem').textContent = bad ? `${OSU.mdhm(bad.t)} 텔레그램 ${bad.what} 실패: ${bad.why}` : '';
    $('tgProblem').hidden = !bad;
  }
  OSU.views.push(render);

  $('tgSave').onclick = async () => {
    const telegram = Object.fromEntries(FIELDS.map(([id, key]) => [key, $(id).value.trim()]));
    FIELDS.forEach(([id]) => { delete $(id).dataset.dirty; });
    await OSU.saved(OSS.update('settings', ({ settings = {} }) => ({ settings: { ...settings, telegram }, tgError: null })));   // 앞의 실패는 예전 값의 것
    paint($('tgChats'), '');
    say('저장했습니다.');
  };

  function choose(chat) {
    $('tgChat').value = chat.id;
    touch($('tgChat'));
    paint($('tgChats'), '');
    say(`대화를 찾았습니다: ${chat.name}. 「저장」을 눌러 주세요.`);
  }
  let chats = [];
  $('tgFind').onclick = async () => {
    const token = $('tgToken').value.trim();
    if (!token) { say('봇 토큰을 먼저 넣어 주세요.'); return; }
    try {
      const r = await OSU.call({ type: 'tgFindChat', token });
      chats = r.chats || (r.chatId ? [{ id: r.chatId, name: r.name }] : []);   // 확장을 새로 읽기 전의 서비스 워커는 하나만 준다
    } catch (e) {
      if (e.message) { say(`찾지 못했습니다: ${e.message}`); return; }
      chats = [];
    }
    if (chats.length === 1) choose(chats[0]);
    else if (!chats.length) say('봇에게 먼저 아무 말이나 보낸 뒤 다시 눌러 주세요.');
    else {   // 봇에게 말을 건 사람이 여럿: 엉뚱한 사람에게 알림이 가지 않게 고르게 한다
      paint($('tgChats'), `알림을 받을 대화를 골라 주세요: ${chats.map((c, i) => `<button type="button" class="small" data-chat="${i}" data-f="chat:${i}">${esc(c.name)}</button>`).join(' ')}`);
      OSU.fold($('tgChats').closest('section.fold'), false);
      say(`대화 ${chats.length}개를 찾았습니다. 아래에서 골라 주세요.`);
    }
  };
  $('tgChats').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-chat]');
    if (b) choose(chats[Number(b.dataset.chat)]);
  });

  $('tgTest').onclick = async () => {
    const { token, chatId } = state.settings.telegram || {};
    if (!token || !chatId) { say('봇 토큰과 대화 ID를 먼저 저장해 주세요.'); return; }
    if (FIELDS.some(([id]) => $(id).dataset.dirty)) { say('바꾼 값을 먼저 저장해 주세요.'); return; }
    say('보내는 중…', 60 * 1000);
    const ok = await OSU.call({ type: 'tgTest' }).then(() => true, () => false);
    say(ok ? '보냈습니다. 텔레그램을 확인해 주세요.' : '보내지 못했습니다. 토큰과 대화 ID를 확인해 주세요.');
  };

  // ? 단추: 제목줄 아래로 등록 방법을 열고 닫는다. 열 때는 입력 칸도 보이게 항목을 펼친다
  $('tgHelp').onclick = () => {
    const guide = $('tgGuide');
    guide.hidden = !guide.hidden;
    if (!guide.hidden) OSU.fold(guide.closest('section.fold'), false);
    $('tgHelp').classList.toggle('on', !guide.hidden);
    $('tgHelp').setAttribute('aria-expanded', String(!guide.hidden));
  };
})(OSU);
