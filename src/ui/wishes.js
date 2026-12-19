/*
 * 수강신청: 신청인 등록 팝업, 강습 추가 팝업(권종 → 시간 → 난이도 + 신청인), 수강신청 목록.
 * 목록 한 줄 = 강습 + 신청인, 위가 우선이고 끌어서 순서를 바꾼다.
 */
(function (OSU) {
  const { $, esc, uniq, state, paint, iconBtn, options } = OSU;
  const STATUS_LABEL = { pending: '기다림', done: '신청 완료', hold: '대기' };

  // ── 팝업 ──────────────────────────────────────────────────
  document.querySelectorAll('dialog').forEach((d) => {
    d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });   // 바깥이나 × 를 누르면 닫기
  });
  $('openApplicants').onclick = () => { $('applicantDlg').showModal(); $('newName').focus(); };
  $('openPicker').onclick = () => {
    if (!state.applicants.length) { alert('먼저 「수강신청 인원등록」에서 신청인을 넣어 주세요.'); return; }
    if (!state.catalog) { alert('먼저 강습 목록을 불러와 주세요(강습 목록 옆 새로고침 단추).'); return; }
    fillPicker();
    $('pickerDlg').showModal();
  };

  // ── 신청인 ────────────────────────────────────────────────
  // 카톡 이름: 카톡 중계가 이 신청인이 보낸 인증번호로 볼 이름(운영자 카톡에 보이는 이름, 쉼표로 여럿). 비우면 성명으로 본다
  const kakaoOf = (text) => String(text || '').split(',').map((n) => n.trim()).filter(Boolean).join(', ');
  $('addApplicant').onsubmit = (e) => {
    e.preventDefault();
    const phone = $('newPhone').value.replace(/\D/g, '');
    if (!/^01\d{8,9}$/.test(phone)) { alert('휴대폰 번호를 숫자로 확인해 주세요.'); return; }
    const name = $('newName').value.replace(/\s/g, '');
    if (!name) { alert('성명을 넣어 주세요.'); return; }   // 공백만 넣으면 빈 이름으로 저장된다
    const a = { id: OS.uid(), name, phone, kakao: kakaoOf($('newKakao').value) };
    $('newName').value = '';
    $('newPhone').value = '';
    $('newKakao').value = '';
    OSU.saved(OSS.update('applicants', ({ applicants = [] }) => ({ applicants: [...applicants, a] })));
  };

  function renderApplicants(force) {
    paint($('applicants'), state.applicants.map((a) => `
      <li>
        <strong>${esc(a.name)}</strong><span class="muted">${esc(a.phone)}</span>
        <input class="kakao" data-kakao="${a.id}" data-f="kakao:${a.id}" value="${esc(a.kakao || '')}" placeholder="카톡 이름(비우면 성명)"
          title="카톡 중계: 운영자 카톡에 보이는 이 사람 이름(여럿이면 쉼표로). 바꾸면 바로 저장합니다">
        ${iconBtn('trash', '삭제', `data-app="${a.id}" data-f="app:${a.id}"`)}
      </li>`).join('') || '<li class="muted">신청인이 없습니다.</li>', force);
  }

  $('applicants').addEventListener('change', (e) => {
    const el = e.target.closest('input[data-kakao]');
    if (!el) return;
    const kakao = kakaoOf(el.value);
    OSU.saved(OSS.update('applicants', ({ applicants = [] }) => ({ applicants: applicants.map((a) => (a.id === el.dataset.kakao ? { ...a, kakao } : a)) })));
  });

  $('applicants').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-app]');
    const app = btn && state.applicants.find((a) => a.id === btn.dataset.app);
    if (!app) return;
    // 신청인은 모든 사이트가 함께 쓴다 — 어느 사이트의 줄이든 그 신청인 것은 함께 지운다
    const bySite = OS.SITE_KEYS.map((site) => [site, OSU.wishesOf(site).filter((w) => w.applicantId === app.id)]).filter(([, l]) => l.length);
    const count = bySite.reduce((n, [, l]) => n + l.length, 0);
    const where = bySite.length > 1 || (bySite[0] && bySite[0][0] !== OSU.site) ? `(${bySite.map(([site, l]) => `${OS.SITES[site].name} ${l.length}줄`).join(' · ')})` : '';
    if (!confirm(`${app.name} 신청인을 지울까요?${count ? ` 수강신청 목록의 ${count}줄${where}도 함께 지워집니다.` : ''}`)) return;
    if (count && !(await OSU.mayStop(bySite.flatMap(([, l]) => l.map((w) => w.id)), '지우면', bySite.map(([site]) => site)))) return;
    const keys = OS.SITE_KEYS.map((site) => OS.k(site, 'wishes'));
    OSU.saved(OSS.update(['applicants', ...keys], (got) => ({
      applicants: (got.applicants || []).filter((a) => a.id !== app.id),
      ...Object.fromEntries(keys.filter((k) => Array.isArray(got[k])).map((k) => [k, got[k].filter((w) => w.applicantId !== app.id)])),
    })));
  });

  // ── 강습 추가 ──────────────────────────────────────────────
  /** 불러온 강습 목록을 한 줄씩: 권종(성인 · 실버 …) · 시간 · 난이도. 예전 목록(강습명만)은 상품분류 이름을 권종으로 본다 */
  const classList = () => (state.catalog ? state.catalog.products : []).flatMap((p) => (p.classes || []).map((x) => {
    const c = typeof x === 'string' ? { name: x } : x;
    return { ...c, ...OS.splitName(c.name), kind: c.kind || p.name, productCode: p.code, productName: p.name, key: `${p.code}|${c.name}` };
  }));

  /** 앞 칸을 고르면 뒤 칸의 메뉴를 그에 맞는 것만 남긴다. 다시 그려도 고른 값은 그대로 둔다 */
  function fillPicker() {
    const fill = (id, list) => {   // list: [[값, 글]]
      const sel = $(id);
      const now = list.some(([v]) => v === sel.value) ? sel.value : (list[0] || [''])[0];
      paint(sel, options(list), true);
      sel.value = now;
      return now;
    };
    const all = classList();
    const kind = fill('pickKind', uniq(all.map((x) => x.kind)).map((k) => [k, k]));
    const byKind = all.filter((x) => x.kind === kind);
    const time = fill('pickTime', uniq(byKind.map((x) => x.time)).sort().map((t) => [t, OSU.timeLabel(t)]));
    const levels = byKind.filter((x) => x.time === time);
    const level = fill('pickLevel', levels.map((x) => {
      const dup = levels.filter((y) => y.level === x.level).length > 1;
      return [x.key, `${x.level}${dup ? ` (${x.productName})` : ''}${seatText(x)}`];
    }));
    const who = fill('pickApplicant', state.applicants.map((a) => [a.id, a.name]));
    $('addWish').disabled = !level || !who;
    $('pickerHint').textContent = `${state.catalog ? `「${OS.shortGroup(state.catalog.group.name)}」 강습입니다(다른 모집은 강습 목록에서 바꿉니다). ` : ''}추가하면 목록 맨 아래(가장 낮은 순위)에 붙습니다. 끌어서 순서를 바꿀 수 있습니다.`;
  }
  /** 최근 10분 안에 본 잔여석만. 오래된 값은 지금 자리로 잘못 읽히므로 적지 않는다 */
  function seatText(x) {
    const r = OSU.seat(state.catalog.group.code, x.productCode, x.name);
    return OSU.isFresh(r) && r.left != null ? ` · 잔여 ${r.left}${r.live ? ` · 확인 ${r.live}` : ''}` : '';
  }
  $('picker').addEventListener('change', fillPicker);

  $('addWish').onclick = async () => {
    const x = classList().find((c) => c.key === $('pickLevel').value);
    const applicantId = $('pickApplicant').value;
    if (!x || !applicantId) return;
    const { code: groupCode, name: groupName } = state.catalog.group;
    const same = (w) => w.applicantId === applicantId && w.groupCode === groupCode && w.productCode === x.productCode && w.className === x.name;
    if (state.wishes.some(same)) { alert('이미 목록에 있습니다.'); return; }
    const wish = { id: OS.uid(), applicantId, groupCode, groupName, productCode: x.productCode, productName: x.productName, className: x.name, status: 'pending' };
    await OSU.saved(OSS.wishes(OSU.site, (wishes) => [...wishes, wish]));
    $('pickerDlg').close();
  };

  // ── 목록 ──────────────────────────────────────────────────
  let dragId = null;   // 끌고 있는 줄 — 그동안은 다시 그리지 않는다

  /** 모집 분류 글: 모집이 여럿 섞였을 때만. 사이트에서 없어진 모집이면 신청하지 않는다고 알린다 */
  function groupNote(w, mixed) {
    const name = OS.shortGroup(w.groupName || '');
    if (state.catalog && w.groupCode && !OS.groupOf(state.catalog, w.groupCode)) return `<span class="badge ended" title="${esc(name)} — 사이트에 없는 모집이라 신청하지 않습니다. 강습 목록을 새로 불러오면 다시 확인합니다.">모집 끝남</span>`;
    return mixed ? `<span class="muted group">${esc(name)}</span>` : '';
  }

  function renderWishes(force) {
    const now = Date.now();
    const mixed = uniq(state.wishes.map((w) => w.groupCode)).length > 1;
    const people = state.applicants.map((a) => [a.id, a.name]);
    // 한 줄: 끌기 · 신청 여부 체크(순번 자리) · 강습 · 신청인 · (신청 완료 · 대기일 때만 배지) · 다시 · 삭제
    paint($('wishes'), state.wishes.map((w) => {
      const on = w.enabled !== false;
      const again = w.status !== 'pending' || w.pausedUntil > now;
      return `
      <li class="st-${w.status}${on ? '' : ' off'}" draggable="true" data-id="${w.id}" title="${esc([OS.shortGroup(w.groupName || ''), w.note].filter(Boolean).join('\n'))}">
        <span class="grip" title="끌어서 순서 바꾸기">⠿</span>
        <input type="checkbox" data-act="on" data-f="on:${w.id}" ${on ? 'checked' : ''} title="체크한 줄만 신청합니다">
        <span class="what">${esc(OS.shortProduct(w.productName))} · <b>${esc(w.className)}</b></span>
        ${groupNote(w, mixed)}
        <select class="who" data-act="who" data-f="who:${w.id}" title="신청인">${options(people, w.applicantId)}</select>
        ${w.status !== 'pending' ? `<span class="badge">${STATUS_LABEL[w.status] || esc(w.status)}</span>` : ''}
        <span class="tools">
          ${again ? iconBtn('undo', '다시 신청 대상으로', `data-act="resume" data-f="resume:${w.id}"`) : ''}
          ${iconBtn('trash', '삭제', `data-act="del" data-f="del:${w.id}"`)}
        </span>
      </li>`;
    }).join('') || '<li class="muted">목록이 비어 있습니다.</li>', force);
  }

  const idOf = (el) => el.closest('li[data-id]').dataset.id;
  const patch = (id, values) => OSU.saved(OSS.patchWish(OSU.site, id, values));

  $('wishes').addEventListener('change', async (e) => {
    const t = e.target;
    const id = idOf(t);
    if (t.dataset.act === 'on') {
      if (!t.checked && !(await OSU.mayStop([id], '체크를 풀면'))) { t.checked = true; return; }
      patch(id, { enabled: t.checked });
    } else if (t.dataset.act === 'who') {
      const w = state.wishes.find((x) => x.id === id);
      // 강습 추가 때와 같이, 같은 신청인 + 같은 강습인 줄이 둘이 되지 않게 한다
      const twice = w && state.wishes.some((x) => x.id !== id && x.applicantId === t.value && x.groupCode === w.groupCode && x.productCode === w.productCode && x.className === w.className);
      if (twice) { alert('그 신청인은 같은 강습이 이미 목록에 있습니다.'); t.value = w.applicantId; return; }
      if (w && !(await OSU.mayStop([id], '신청인을 바꾸면'))) { t.value = w.applicantId; return; }
      patch(id, { applicantId: t.value });
    }
  });

  $('wishes').addEventListener('click', async (e) => {
    const t = e.target.closest('button[data-act]');
    if (!t) return;
    const id = idOf(t);
    if (t.dataset.act === 'resume') patch(id, { status: 'pending', pausedUntil: 0, contestedAt: 0, fail: null, note: '' });
    else if (await OSU.mayStop([id], '지우면')) OSU.saved(OSS.wishes(OSU.site, (wishes) => wishes.filter((w) => w.id !== id)));
  });

  // 끌어서 놓기: 끄는 동안 줄을 바로 옮겨 보여 주고, 놓으면 그 순서로 저장한다
  $('wishes').addEventListener('dragstart', (e) => {
    const li = e.target.closest && e.target.closest('li[data-id]');
    if (!li) return;
    dragId = li.dataset.id;
    li.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragId);
  });
  $('wishes').addEventListener('dragover', (e) => {
    if (!dragId) return;
    e.preventDefault();
    const li = e.target.closest('li[data-id]');
    const moving = $('wishes').querySelector('li.dragging');
    if (!li || !moving || li === moving) return;
    const r = li.getBoundingClientRect();
    li[e.clientY > r.top + r.height / 2 ? 'after' : 'before'](moving);
  });
  $('wishes').addEventListener('drop', (e) => { if (dragId) e.preventDefault(); });
  $('wishes').addEventListener('dragend', () => {
    if (!dragId) return;
    $('wishes').querySelector('li.dragging')?.classList.remove('dragging');
    const order = [...$('wishes').querySelectorAll('li[data-id]')].map((li) => li.dataset.id);
    dragId = null;
    const at = (w) => { const i = order.indexOf(w.id); return i < 0 ? order.length : i; };   // 끄는 사이에 새로 생긴 줄은 맨 뒤
    OSU.saved(OSS.wishes(OSU.site, (wishes) => [...wishes].sort((a, b) => at(a) - at(b))));
  });

  OSU.views.push((force) => {
    if (dragId) return;
    renderApplicants(force);
    renderWishes(force);
    if ($('pickerDlg').open && !$('picker').contains(document.activeElement)) fillPicker();
  });
})(OSU);
