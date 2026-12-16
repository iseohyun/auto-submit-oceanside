/*
 * 대시보드: 감시(켜고 끄기 · 지금 진행), 강습 목록(감시할 상품분류 체크 · 요약 표), 수강신청(인원등록 · 강습 추가 팝업, 끌어서 순서 = 우선순위),
 * 텔레그램 설정, 잔여석 현황·엑셀 내보내기.
 * 모든 값은 이 컴퓨터의 chrome.storage.local에만 저장된다(성명·연락처·봇 토큰 포함).
 * 예약 사이트 탭 왼쪽 서랍(content.js)에 ?drawer=1 로 열리면 좁은 배치로 그린다. 새 탭으로도 열 수 있다.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const store = chrome.storage.local;
  const STATUS_LABEL = { pending: '기다림', done: '신청 완료', hold: '대기' };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtTime = (t) => (t ? new Date(t).toLocaleString() : '-');

  // 선형 아이콘(stroke 만, 24칸). 단추는 data-icon 으로 고르고 글은 title · aria-label 로 둔다
  const ICON_PATHS = {
    play: '<path d="M7 4.5v15l12-7.5z"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6"/><path d="M12 17.2v.1"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="1.5"/>',
    refresh: '<path d="M20 12a8 8 0 1 1-2.6-5.9L20 8.5"/><path d="M20 3.5v5h-5"/>',
    external: '<path d="M14 4h6v6"/><path d="M10 14 20 4"/><path d="M19 14v6H4V5h6"/>',
    test: '<path d="M9 3h6"/><path d="M10 3v6l-5.5 10a1.3 1.3 0 0 0 1.2 2h12.6a1.3 1.3 0 0 0 1.2-2L14 9V3"/><path d="M7.5 15h9"/>',
    userPlus: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M19 8v6"/><path d="M16 11h6"/>',
    plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
    save: '<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4"/><path d="M8 20v-6h8v6"/>',
    send: '<path d="M21 3 10 14"/><path d="M21 3l-6.5 18-4.5-7-7-4.5z"/>',
    download: '<path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/>',
    trash: '<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/>',
    close: '<path d="M6 6l12 12"/><path d="M18 6 6 18"/>',
    undo: '<path d="M4 12a8 8 0 1 0 2.6-5.9L4 8.5"/><path d="M4 3.5v5h5"/>',
  };
  const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON_PATHS[name] || ''}</svg>`;
  function setIcon(btn, name, label) {
    btn.dataset.icon = name;
    btn.innerHTML = icon(name);
    if (label) btn.title = label;
    btn.setAttribute('aria-label', btn.title);
    btn.classList.add('icon');
  }
  document.querySelectorAll('button[data-icon]').forEach((b) => setIcon(b, b.dataset.icon));
  const iconBtn = (name, label, attrs = '') => `<button type="button" class="icon small" title="${label}" aria-label="${label}" ${attrs}>${icon(name)}</button>`;

  // ── 접기 · 펼치기: 제목줄을 누르면 그 항목의 fold-body 를 접는다. 상태는 이 확장의 localStorage 에(서랍 · 새 탭 같이 씀) ──
  const FOLD_KEY = 'os.folds';
  const FOLD_DEFAULT = { monitor: true, catalog: true };   // 처음엔 감시 · 강습 목록을 접어 둔다
  const FOLD_ICONS = { open: '<path d="M5 12h14"/>', closed: '<path d="M12 5v14"/><path d="M5 12h14"/>' };
  function readFolds() { try { return { ...FOLD_DEFAULT, ...JSON.parse(localStorage.getItem(FOLD_KEY) || '{}') }; } catch { return { ...FOLD_DEFAULT }; } }
  function applyFold(sec, closed) {
    sec.classList.toggle('closed', closed);
    const ic = sec.querySelector('.fold-icon');
    ic.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${closed ? FOLD_ICONS.closed : FOLD_ICONS.open}</svg>`;
    sec.querySelector('.head').setAttribute('aria-expanded', String(!closed));
  }
  document.querySelectorAll('section.fold').forEach((sec) => {
    const head = sec.querySelector('.head');
    const icon = document.createElement('span');
    icon.className = 'fold-icon';
    head.querySelector('h2').after(icon);
    head.title = '눌러서 접기 / 펼치기';
    applyFold(sec, !!readFolds()[sec.dataset.fold]);
    head.addEventListener('click', (e) => {
      if (e.target.closest('.actions')) return;   // 제목줄의 단추 · 고르기 칸은 접기와 상관없이
      const folds = readFolds();
      folds[sec.dataset.fold] = !sec.classList.contains('closed');
      localStorage.setItem(FOLD_KEY, JSON.stringify(folds));
      applyFold(sec, folds[sec.dataset.fold]);
    });
  });

  const inDrawer = new URLSearchParams(location.search).has('drawer');
  document.body.classList.add(inDrawer ? 'in-drawer' : 'in-tab');

  let state = { settings: {}, applicants: [], wishes: [], catalog: null, latest: null, status: {}, progress: null };

  async function reload() {
    const got = await store.get(['settings', 'applicants', 'wishes', 'catalog', 'latest', 'status', 'progress']);
    const m = OS.wishesFrom(got.applicants, got.wishes);
    if (m.migrated) await store.set({ applicants: m.applicants, wishes: m.wishes });
    state = { ...state, ...got, applicants: m.applicants, wishes: m.wishes };
    state.settings = state.settings || {};
    render();
  }

  const saveSettings = (patch) => store.set({ settings: { ...state.settings, ...patch } });
  const saveApplicants = () => store.set({ applicants: state.applicants });
  const saveWishes = () => store.set({ wishes: state.wishes });

  // ── 감시 (지금 진행 포함) ────────────────────────────────
  const pad = (n) => String(n).padStart(2, '0');
  /** YYYY.MM.DD HH:mm:ss */
  const fmtStamp = (t) => {
    if (!t) return '-';
    const d = new Date(t);
    return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };
  // 감시가 늘 쓰는 글(감시 중 · 표 확인 · 신청 확인 · 미리 열어 두기)은 위 한 줄로 대신하고, 신청 진행 · 알림 같은 일만 보인다
  const ROUTINE_RE = /^(감시 중|감시 꺼짐|강습 표 확인|신청 확인 \d|다른 탭에서 감시|미리 열어 두기 \d)/;

  /** 감시하는 강의: 체크한 상품분류 + 수강신청 목록의 상품분류를 특징만(예: 초급/고급) */
  function watchLabel() {
    const c = state.catalog;
    if (!c) return '';
    const keys = [...OS.watchedKeys(c, state.settings)];
    state.wishes.filter((w) => w.status === 'pending' && w.enabled !== false)
      .forEach((w) => keys.push(OS.watchKey(w.productCode, OS.splitName(w.className).level)));
    return [...new Set(keys.map((k) => OS.shortLevel(k.split('|').slice(1).join('|')).slice(0, 3)))].join('/');   // 표와 같은 세 글자
  }

  function renderMonitor() {
    const s = state.settings;
    const st = state.status || {};
    const on = !!s.monitoring;
    const btn = $('toggleMonitor');
    if (btn.dataset.icon !== (on ? 'stop' : 'play')) setIcon(btn, on ? 'stop' : 'play', on ? '감시 멈추기' : '감시 시작');
    btn.classList.toggle('on', on);
    if (document.activeElement !== $('interval')) $('interval').value = s.intervalSec || 5;
    $('monitorBadge').textContent = on ? `(감시 중: ${(st.polls || 0).toLocaleString('ko-KR')}회)` : '(꺼짐)';
    $('monitorBadge').classList.toggle('on', on);
    $('monitorStatus').textContent = on
      ? `${fmtStamp(st.lastPoll)} · ${(st.polls || 0).toLocaleString('ko-KR')}회 · ${watchLabel() || '감시할 강습 없음'}`
      : '꺼짐';
    const p = state.progress;
    const lines = [];
    if (p && !ROUTINE_RE.test(p.text)) lines.push(`${p.text}\n${fmtStamp(p.t)}`);
    if (st.lastError && (st.lastErrorAt || 0) > (st.lastPoll || 0)) lines.push(`오류: ${st.lastError} (${fmtStamp(st.lastErrorAt)})`);
    $('progressText').textContent = lines.join('\n');
    $('progressText').hidden = !lines.length;
  }

  $('toggleMonitor').onclick = async () => {
    if (!state.settings.monitoring && !(state.catalog && state.catalog.group)) {
      alert('먼저 강습 목록을 불러와 주세요(강습 목록 옆 새로고침 단추).');
      return;
    }
    await saveSettings({ monitoring: !state.settings.monitoring });
    if (!state.settings.monitoring) openSite(true);
  };
  $('interval').onchange = (e) => saveSettings({ intervalSec: Math.max(3, Math.min(60, Number(e.target.value) || 5)) });

  async function openSite(onlyIfMissing) {
    const tabs = await chrome.tabs.query({ url: `${OS.ORIGIN}/sale/siteDetail/OCEANSIDE*` });
    if (tabs.length && onlyIfMissing) return;
    if (tabs.length) chrome.tabs.update(tabs[0].id, { active: true });
    else chrome.tabs.create({ url: OS.SITE_URL, active: false });
  }
  $('openSite').onclick = () => openSite(false);

  // 흐름 시험: 사이트 탭(감시 중인 탭 우선)에서 강습 표가 열리는 데까지 눌러 보인다. 신청은 하지 않는다
  $('flowTest').onclick = async () => {
    const c = state.catalog;
    if (!(c && c.group && c.products && c.products.length)) { alert('먼저 강습 목록을 불러와 주세요(강습 목록 옆 새로고침 단추).'); return; }
    const wish = state.wishes.find((w) => w.status === 'pending');
    const product = (wish && c.products.find((p) => p.code === wish.productCode)) || c.products[0];
    const tabs = await chrome.tabs.query({ url: `${OS.ORIGIN}/sale/siteDetail/OCEANSIDE*` });
    if (!tabs.length) { alert('예약 사이트 탭이 없습니다. 「예약 사이트 열기」로 연 뒤 다시 눌러 주세요.'); return; }
    const runner = (state.status || {}).runnerTab;
    const tab = tabs.find((t) => t.id === runner) || tabs[0];
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    const r = await chrome.tabs.sendMessage(tab.id, { type: 'flowTest', group: c.group, product: { code: product.code, name: product.name } })
      .catch((e) => ({ ok: false, error: e.message || String(e) }));
    if (!r || !r.ok) alert(`흐름 시험을 시작하지 못했습니다: ${(r && r.error) || '사이트 탭이 응답하지 않습니다. 탭을 새로고침해 주세요.'}`);
  };

  // ── 강습 목록: 접어 두고, 펼치면 감시할 상품분류를 표로(줄 = 특징 + 체크, 칸 = 시간별 지금 잔여석) ──
  function renderCatalog() {
    const c = state.catalog;
    const sel = $('groupSelect');
    sel.innerHTML = c && c.groups ? c.groups.map((g) => `<option value="${esc(g.code)}">${esc(short(g.name))}</option>`).join('') : '';
    if (c && c.group) sel.value = c.group.code;
    if (!catalogLoading) {
      $('catalogStatus').textContent = c
        ? `감시 ${watchLabel() || '없음'} · 상품분류 ${c.products.length}개 · 불러온 때 ${fmtStamp(c.at)}`
        : '아직 불러오지 않았습니다. 새로고침 단추를 눌러 주세요.';
    }
    renderWatchTable();
  }

  /** 줄 이름은 세 글자까지: 「골드초급」 → 「골드초」, 「실버초급」 → 「실버초」.
   *  같은 특징이 두 상품분류에 있으면, 특징 이름에 상품분류 이름이 들어 있는 쪽(성인강습(초급)의 골드초급)은 상품분류를 앞에 둔다 → 「초급골」 */
  function rowLabel(level, productName, dup) {
    const lv = OS.shortLevel(level);
    const ps = OS.shortProduct(productName);
    if (dup && ps && lv !== ps && lv.includes(ps)) return (ps + lv.replace(ps, '')).slice(0, 3);
    return lv.slice(0, 3);
  }

  /** 강습 목록 줄: 상품분류 안의 특징마다 한 줄. 이름은 rowLabel(세 글자, 겹치면 초급골 / 골드초) */
  function watchRows(c) {
    const rows = c.products.flatMap((p) => OS.levelsOf(p).map((level) => ({ p, level, key: OS.watchKey(p.code, level), label: OS.shortLevel(level) })));
    rows.forEach((r) => { r.label = rowLabel(r.level, r.p.name, rows.some((x) => x !== r && x.level === r.level)); });
    return rows;
  }
  const classesOf = (p) => (p.classes || []).map((x) => (typeof x === 'string' ? { name: x } : x)).map((x) => ({ ...x, ...OS.splitName(x.name) }));
  /** 지금 신청 중인 강습(수강신청 목록에서 체크된 기다림 줄) — 표에서 붉은 테두리 */
  const applying = (productCode, className) => state.wishes.some((w) => w.status === 'pending' && w.enabled !== false && w.productCode === productCode && w.className === className);
  // 표 머리칸(시간)은 data-t 에 원래 값을 두고, 표가 패널보다 넓으면 05:30 → 530 → 5 로 줄인다(fitTables)
  const timeHead = (t) => (t ? timeLabel(t) : 'Any');
  const TIME_SHORT = [(t) => `${t.slice(0, 2)}:${t.slice(2)}`, (t) => `${+t.slice(0, 2)}${t.slice(2)}`, (t) => `${+t.slice(0, 2)}`];
  const timeTh = (t) => (t ? `<th data-t="${esc(t)}" title="${timeLabel(t)}">${timeLabel(t)}</th>` : '<th>Any</th>');
  function fitTable(table) {
    const wrap = table.closest('.table-wrap');
    if (!wrap || !wrap.clientWidth) return;
    const ths = [...table.querySelectorAll('th[data-t]')];
    for (let lv = 0; lv < TIME_SHORT.length; lv++) {
      ths.forEach((th) => { th.textContent = TIME_SHORT[lv](th.dataset.t); });
      table.classList.toggle('tight', lv > 0);
      if (table.scrollWidth <= wrap.clientWidth) break;
    }
  }
  const fitTables = () => document.querySelectorAll('.table-wrap > table.watch').forEach(fitTable);

  function renderWatchTable() {
    const c = state.catalog;
    const table = $('watchTable');
    if (!c) { table.innerHTML = ''; return; }
    const watched = OS.watchedKeys(c, state.settings);
    const latest = ((state.latest && state.latest.rows) || []).filter((r) => !r.groupCode || r.groupCode === c.group.code);
    const seat = (productCode, name) => latest.find((r) => r.productCode === productCode && r.name === name);
    const times = [...new Set(c.products.flatMap((p) => classesOf(p).map((x) => x.time)))].sort((a, b) => (a || '9999').localeCompare(b || '9999'));
    const head = `<tr><th></th>${times.map(timeTh).join('')}</tr>`;
    const body = watchRows(c).map((row) => {
      const cells = times.map((t) => {
        const x = classesOf(row.p).find((k) => k.time === t && k.level === row.level);
        if (!x) return '<td class="none">-</td>';
        const r = seat(row.p.code, x.name);
        const cls = [r && OS.hasSeat(r) ? 'free' : '', applying(row.p.code, x.name) ? 'applying' : ''].join(' ').trim();
        return `<td class="${cls}" title="${esc(row.p.name)} · ${esc(x.name)}${applying(row.p.code, x.name) ? ' · 신청 중' : ''}">${r && r.left != null ? r.left : '·'}</td>`;
      }).join('');
      return `<tr><th><label class="check"><input type="checkbox" data-watch="${esc(row.key)}" ${watched.has(row.key) ? 'checked' : ''}> ${esc(row.label)}</label></th>${cells}</tr>`;
    }).join('');
    table.innerHTML = `<thead>${head}</thead><tbody>${body}</tbody>`;
    fitTable(table);
  }

  $('watchTable').addEventListener('change', async (e) => {
    const t = e.target.closest('input[data-watch]');
    if (!t || !state.catalog) return;
    const keys = [...$('watchTable').querySelectorAll('input[data-watch]:checked')].map((x) => x.dataset.watch);
    await saveSettings({ watch: { ...(state.settings.watch || {}), [state.catalog.group.code]: keys } });
  });

  let catalogLoading = false;
  async function loadCatalog(groupCode) {
    catalogLoading = true;
    $('loadCatalog').classList.add('spin');
    $('catalogStatus').textContent = '불러오는 중…';
    try {
      const groups = await OS.listGroups();
      if (!groups.length) throw new Error('모집 분류가 없습니다(접수 기간이 아닐 수 있음)');
      const group = groups.find((g) => g.code === groupCode) || groups[0];
      const products = await OS.listProducts(group);
      for (const p of products) {
        p.classes = (await OS.listClasses(group, p.code)).map((r) => ({ name: r.name, kind: r.kind }));
      }
      catalogLoading = false;
      await store.set({ catalog: { groups, group, products, at: Date.now() } });
    } catch (e) {
      catalogLoading = false;
      $('catalogStatus').textContent = `불러오지 못했습니다: ${e.message || e}`;
    } finally {
      $('loadCatalog').classList.remove('spin');
    }
  }
  $('loadCatalog').onclick = () => loadCatalog(state.catalog && state.catalog.group && state.catalog.group.code);
  $('groupSelect').onchange = (e) => loadCatalog(e.target.value);

  // ── 팝업: 수강신청 인원등록 · 수강신청 ─────────────────────
  document.querySelectorAll('dialog [data-close]').forEach((b) => { b.onclick = () => b.closest('dialog').close(); });
  document.querySelectorAll('dialog').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));   // 바깥을 누르면 닫기
  $('openApplicants').onclick = () => { renderApplicants(); $('applicantDlg').showModal(); $('newName').focus(); };
  $('openPicker').onclick = () => {
    if (!state.applicants.length) { alert('먼저 「수강신청 인원등록」에서 신청인을 넣어 주세요.'); return; }
    if (!(state.catalog && state.catalog.products)) { alert('먼저 강습 목록을 불러와 주세요(강습 목록 옆 새로고침 단추).'); return; }
    fillPicker();
    $('pickerDlg').showModal();
  };

  // ── 신청인 ────────────────────────────────────────────────
  let force = false;   // 단추로 바꾼 뒤에는 초점이 어디 있든 목록을 다시 그린다
  let dragId = null;   // 끌고 있는 줄 — 그동안은 다시 그리지 않는다

  $('addApplicant').onsubmit = async (e) => {
    e.preventDefault();
    const phone = $('newPhone').value.replace(/\D/g, '');
    if (!/^01\d{8,9}$/.test(phone)) { alert('휴대폰 번호를 숫자로 확인해 주세요.'); return; }
    state.applicants.push({ id: OS.uid(), name: $('newName').value.replace(/\s/g, ''), phone });
    $('newName').value = '';
    $('newPhone').value = '';
    force = true;
    await saveApplicants();
  };

  function renderApplicants() {
    $('applicants').innerHTML = state.applicants.map((a) => `
      <li>
        <strong>${esc(a.name)}</strong><span class="muted">${esc(a.phone)}</span>
        ${iconBtn('trash', '삭제', `data-act="delApp" data-app="${a.id}"`)}
      </li>`).join('') || '<li class="muted">신청인이 없습니다.</li>';
  }

  $('applicants').addEventListener('click', async (e) => {
    const t = e.target.closest('button[data-act="delApp"]');
    if (!t) return;
    const app = state.applicants.find((a) => a.id === t.dataset.app);
    if (!app) return;
    const n = state.wishes.filter((w) => w.applicantId === app.id).length;
    if (!confirm(`${app.name} 신청인을 지울까요?${n ? ` 수강신청 목록의 ${n}줄도 함께 지워집니다.` : ''}`)) return;
    state.applicants = state.applicants.filter((a) => a !== app);
    state.wishes = state.wishes.filter((w) => w.applicantId !== app.id);
    force = true;
    await store.set({ applicants: state.applicants, wishes: state.wishes });
  });

  // ── 수강신청: 권종 → 시간 → 난이도 + 신청인 ──────────────────
  /** 불러온 강습 목록을 한 줄씩: 권종(성인 · 실버 …) · 시간 · 난이도. 예전 목록(강습명만)은 상품분류 이름을 권종으로 본다 */
  function classList() {
    const c = state.catalog;
    if (!c) return [];
    return c.products.flatMap((p) => (p.classes || []).map((x) => {
      const cl = typeof x === 'string' ? { name: x, kind: p.name } : x;
      return { ...cl, ...OS.splitName(cl.name), kind: cl.kind || p.name, productCode: p.code, productName: p.name };
    }));
  }
  const uniq = (arr) => [...new Set(arr)];
  const timeLabel = (t) => (t ? `${t.slice(0, 2)}:${t.slice(2)}` : '시간 없음');
  const options = (list) => list.map(([v, label]) => `<option value="${esc(v)}">${esc(label)}</option>`).join('');

  /** 앞 칸을 고르면 뒤 칸의 메뉴를 그에 맞는 것만 남긴다. 다시 그려도 고른 값은 그대로 둔다 */
  function fillPicker() {
    const ks = $('pickKind'), ts = $('pickTime'), ls = $('pickLevel'), as = $('pickApplicant');
    const keep = (sel, values) => (values.includes(sel.value) ? sel.value : values[0] || '');
    const all = classList();

    const kinds = uniq(all.map((x) => x.kind));
    const kind = keep(ks, kinds);
    ks.innerHTML = options(kinds.map((k) => [k, k]));
    ks.value = kind;

    const byKind = all.filter((x) => x.kind === kind);
    const times = uniq(byKind.map((x) => x.time)).sort();
    const time = keep(ts, times);
    ts.innerHTML = options(times.map((t) => [t, timeLabel(t)]));
    ts.value = time;

    const levels = byKind.filter((x) => x.time === time);
    const dup = (lv) => levels.filter((x) => x.level === lv).length > 1;
    const values = levels.map((x) => `${x.productCode}|${x.name}`);
    const level = keep(ls, values);
    ls.innerHTML = options(levels.map((x) => {
      const seat = seatOf({ productCode: x.productCode, className: x.name });
      return [`${x.productCode}|${x.name}`, `${x.level}${dup(x.level) ? ` (${x.productName})` : ''}${seat ? ` · ${seat}` : ''}`];
    }));
    ls.value = level;

    const ids = state.applicants.map((a) => a.id);
    const who = keep(as, ids);
    as.innerHTML = options(state.applicants.map((a) => [a.id, a.name]));
    as.value = who;
    $('addWish').disabled = !level || !who;
    $('pickerHint').textContent = '추가하면 수강신청 목록 맨 아래(가장 낮은 순위)에 붙습니다. 목록에서 끌어 순서를 바꿀 수 있습니다.';
  }
  $('picker').addEventListener('change', fillPicker);

  $('addWish').onclick = async () => {
    const x = classList().find((c) => `${c.productCode}|${c.name}` === $('pickLevel').value);
    const applicantId = $('pickApplicant').value;
    if (!x || !applicantId) return;
    if (state.wishes.some((w) => w.applicantId === applicantId && w.productCode === x.productCode && w.className === x.name)) {
      alert('이미 목록에 있습니다.');
      return;
    }
    state.wishes.push({ id: OS.uid(), applicantId, productCode: x.productCode, productName: x.productName, className: x.name, status: 'pending' });
    force = true;
    await saveWishes();
    $('pickerDlg').close();
  };

  function seatOf(item) {
    const rows = (state.latest && state.latest.rows) || [];
    const g = state.catalog && state.catalog.group && state.catalog.group.code;
    const r = rows.find((x) => (!x.groupCode || x.groupCode === g) && x.productCode === item.productCode && x.name === item.className);
    if (!r) return '';
    return `잔여 ${r.left}${r.live ? ` · 확인 ${r.live}` : ''}`;
  }

  // ── 수강신청 목록: 한 줄 = 강습 + 신청인, 위가 우선. 끌어서 순서를 바꾼다 ──
  function renderWishes() {
    const now = Date.now();
    const people = (sel) => options(state.applicants.map((a) => [a.id, a.name])).replace(`value="${esc(sel)}"`, `value="${esc(sel)}" selected`);
    // 한 줄: 끌기 · 신청 여부 체크(순번 자리) · 강습 · 신청인 · (신청 완료 · 대기일 때만 배지) · 다시 · 삭제
    $('wishes').innerHTML = state.wishes.map((w) => {
      const paused = w.pausedUntil > now;
      const on = w.enabled !== false;
      return `
      <li class="st-${w.status}${on ? '' : ' off'}" draggable="true" data-id="${w.id}" title="${esc(w.note || '')}">
        <span class="grip" title="끌어서 순서 바꾸기">⠿</span>
        <input type="checkbox" data-act="on" data-id="${w.id}" ${on ? 'checked' : ''} title="체크한 줄만 신청합니다">
        <span class="what">${esc(OS.shortProduct(w.productName))} · <b>${esc(w.className)}</b></span>
        <select class="who" data-act="who" data-id="${w.id}" title="신청인">${people(w.applicantId)}</select>
        ${w.status !== 'pending' ? `<span class="badge">${STATUS_LABEL[w.status] || w.status}</span>` : ''}
        <span class="tools">
          ${w.status !== 'pending' || paused ? iconBtn('undo', '다시 신청 대상으로', `data-act="resume" data-id="${w.id}"`) : ''}
          ${iconBtn('trash', '삭제', `data-act="del" data-id="${w.id}"`)}
        </span>
      </li>`;
    }).join('') || '<li class="muted">목록이 비어 있습니다.</li>';
  }

  const wishOf = (id) => state.wishes.find((w) => w.id === id);

  $('wishes').addEventListener('change', async (e) => {
    const t = e.target;
    if (t.dataset.act !== 'who' && t.dataset.act !== 'on') return;
    const w = wishOf(t.dataset.id);
    if (!w) return;
    if (t.dataset.act === 'on') w.enabled = t.checked;
    else w.applicantId = t.value;
    force = true;
    await saveWishes();
  });

  $('wishes').addEventListener('click', async (e) => {
    const t = e.target.closest('button[data-act]');
    if (!t) return;
    const w = wishOf(t.dataset.id);
    if (!w) return;
    if (t.dataset.act === 'resume') Object.assign(w, { status: 'pending', pausedUntil: 0, note: '' });
    else if (t.dataset.act === 'del') state.wishes = state.wishes.filter((x) => x !== w);
    else return;
    force = true;
    await saveWishes();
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
  $('wishes').addEventListener('dragend', async () => {
    if (!dragId) return;
    $('wishes').querySelector('li.dragging')?.classList.remove('dragging');
    const order = [...$('wishes').querySelectorAll('li[data-id]')].map((li) => li.dataset.id);
    dragId = null;
    state.wishes.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    force = true;
    await saveWishes();
  });

  // ── 텔레그램 ──────────────────────────────────────────────
  function renderTelegram() {
    const tg = state.settings.telegram || {};
    if (document.activeElement !== $('tgToken')) $('tgToken').value = tg.token || '';
    if (document.activeElement !== $('tgChat')) $('tgChat').value = tg.chatId || '';
    if (!$('tgStatus').dataset.busy) $('tgStatus').textContent = tg.token && tg.chatId ? '(설정됨)' : '(설정 안 됨)';
  }
  const tgStatus = (msg) => { $('tgStatus').dataset.busy = '1'; $('tgStatus').textContent = msg; setTimeout(() => { delete $('tgStatus').dataset.busy; }, 4000); };

  $('tgSave').onclick = async () => {
    await saveSettings({ telegram: { token: $('tgToken').value.trim(), chatId: $('tgChat').value.trim() } });
    tgStatus('저장했습니다.');
  };
  // ? 단추: 제목줄 아래로 등록 방법 서랍을 열고 닫는다(텔레그램 항목이 접혀 있어도 열림)
  $('tgHelp').onclick = () => {
    const g = $('tgGuide');
    g.hidden = !g.hidden;
    const sec = g.closest('section.fold');
    if (!g.hidden && sec.classList.contains('closed')) sec.querySelector('.head h2').click();   // 열 때 입력 칸도 보이게 항목을 펼친다
    $('tgHelp').classList.toggle('on', !g.hidden);
    $('tgHelp').setAttribute('aria-expanded', String(!g.hidden));
  };
  $('tgFind').onclick = async () => {
    const token = $('tgToken').value.trim();
    if (!token) { tgStatus('봇 토큰을 먼저 넣어 주세요.'); return; }
    const r = await chrome.runtime.sendMessage({ type: 'tgFindChat', token });
    if (r && r.ok) { $('tgChat').value = r.chatId; tgStatus(`대화를 찾았습니다: ${r.name}. 「저장」을 눌러 주세요.`); }
    else tgStatus(r && r.error ? `찾지 못했습니다: ${r.error}` : '봇에게 먼저 아무 말이나 보낸 뒤 다시 눌러 주세요.');
  };
  $('tgTest').onclick = async () => {
    const r = await chrome.runtime.sendMessage({ type: 'tgTest' });
    tgStatus(r && r.ok ? '보냈습니다. 텔레그램을 확인해 주세요.' : '보내지 못했습니다. 토큰과 대화 ID를 저장했는지 확인해 주세요.');
  };

  // ── 잔여석 현황 · 기록 ────────────────────────────────────
  // 막대 하나의 폭: 5초(최근 12분) · 10분(최근 24시간) · 1시간(최근 3일) · 3시간(최근 7일) · 12시간(14일) · 24시간(30일) · 전체. 「잔여석 현황」의 단추로 바꾸고 settings.chartBucket 에 남긴다.
  // 범례 표의 숫자는 맨 오른쪽 막대와 같은 값 = 최근 그 시간(5초 · 10분 · 1시간 · 3시간) 안의 최고 잔여
  const CHART_MODES = {
    '5s': { ms: 5 * 1000, n: 144, label: '5초' },
    '10m': { ms: 10 * 60 * 1000, n: 144, label: '10분' },
    '1h': { ms: 60 * 60 * 1000, n: 72, label: '1시간' },
    '3h': { ms: 3 * 60 * 60 * 1000, n: 56, label: '3시간' },
    '12h': { ms: 12 * 60 * 60 * 1000, n: 28, label: '12시간' },   // 최근 14일
    '24h': { ms: 24 * 60 * 60 * 1000, n: 30, label: '24시간' },   // 최근 30일
    all: { ms: 0, n: 144, label: '전체' },                        // 첫 기록부터 지금까지를 막대 144개로(폭은 기록 길이에 맞춤)

  };
  let BUCKET_MS = CHART_MODES['10m'].ms;
  let CHART_BUCKETS = CHART_MODES['10m'].n;
  const SEEN_GRACE_MS = 30 * 1000;   // 강습 표는 두 바퀴(약 10초)에 한 번 받으므로, 마지막으로 본 뒤 30초까지는 같은 값으로 본다
  let chartPick = null;   // 그래프에서 고른 강습(「상품분류|강습명」). 고르면 그 강습만 그린다
  const short = (g) => String(g || '').replace(/\s*회원모집$/, '').replace(/^\d{4}년\s*/, '');
  const hhmm = (t) => new Date(t).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
  /** 그래프 눈금: 24시간 안이면 시:분, 넘으면 월/일 시:분 */
  const tickLabel = (t) => (BUCKET_MS * CHART_BUCKETS > 24 * 3600e3 ? `${new Date(t).getMonth() + 1}/${new Date(t).getDate()} ${hhmm(t)}` : hhmm(t));

  /** 기록: 가장 최근 한 줄과 전체 줄 수만 */
  function renderLogLine(rows) {
    const last = rows[rows.length - 1];
    $('logStatus').textContent = last
      ? `기록 ${rows.length}줄 · 최근 ${fmtTime(last.t)} · ${last.source || '감시'} · ${short(last.group)} ${last.product} ${last.name} · 잔여 ${last.prevLeft ?? '-'} → ${last.left}${last.live ? ` · 확인 ${last.live}` : ''}`
      : '기록 0줄';
  }

  /** 강습마다 10분 칸의 최고 잔여석. 기록은 바뀐 때만 쌓이므로 칸 처음 값은 직전 값을 이어 받는다 */
  /** lastObs: 강습마다 감시가 마지막으로 표를 받아 본 때(latest). 그 뒤로는 값을 이어 그리지 않는다
   *  (감시를 멈췄거나 체크를 풀어 더 보지 않는 강습의 마지막 잔여가 계속 남아 보이지 않게) */
  /** 첫 막대가 시작하는 때. 칸 경계는 이 컴퓨터 시각 기준(12시간 · 24시간 막대가 자정 · 정오에 맞게) */
  function chartStart(now) {
    const tz = new Date(now).getTimezoneOffset() * 60000;
    const end = Math.floor((now - tz) / BUCKET_MS) * BUCKET_MS + tz;
    return end - (CHART_BUCKETS - 1) * BUCKET_MS;
  }

  function seatSeries(rows, now, lastObs = new Map()) {
    const start = chartStart(now);
    const by = new Map();
    rows.forEach((r) => {
      if (typeof r.left !== 'number') return;
      const key = `${r.group}|${r.product}|${r.name}`;
      if (!by.has(key)) by.set(key, { group: r.group, product: r.product, name: r.name, recs: [], everMax: -Infinity, everAt: 0 });
      const c = by.get(key);
      c.recs.push(r);
      if (r.left > c.everMax) { c.everMax = r.left; c.everAt = r.t; }
    });
    const out = [];
    for (const c of by.values()) {
      if (c.everMax <= 0) continue;   // 잔여석이 난 적이 없는 강습은 뺀다
      c.recs.sort((a, b) => a.t - b.t);
      const bars = new Array(CHART_BUCKETS).fill(null);
      let i = 0;
      let cur = null;
      while (i < c.recs.length && c.recs[i].t < start) cur = c.recs[i++].left;
      const seenUntil = Math.max(lastObs.get(`${c.group}|${c.product}|${c.name}`) || 0, c.recs[c.recs.length - 1].t);
      for (let b = 0; b < CHART_BUCKETS; b++) {
        const bEnd = start + (b + 1) * BUCKET_MS;
        if (bEnd - BUCKET_MS > seenUntil + SEEN_GRACE_MS) break;   // 마지막으로 본 뒤의 칸은 비워 둔다(감시 한 바퀴 정도는 이어 그림)
        let max = cur;
        while (i < c.recs.length && c.recs[i].t < bEnd) {
          cur = c.recs[i++].left;
          max = max === null ? cur : Math.max(max, cur);
        }
        bars[b] = max;   // null = 아직 기록 전
      }
      out.push({ ...c, ...OS.splitName(c.name), bars, start });
    }
    return out.sort((a, b) => b.everMax - a.everMax || String(a.name).localeCompare(String(b.name)));
  }

  // 색: 난이도는 초급 → 고급으로 갈수록 파랑 → 초록 → 노랑 → 빨강, 같은 난이도 안에서는 이른 시간일수록 짙게
  function levelRank(level) {
    const l = String(level || '');
    if (/마스터/.test(l)) return 4;
    if (/연수/.test(l)) return 3;
    if (/고급|상급/.test(l)) return 2;
    if (/중급/.test(l)) return 1;
    if (/초급/.test(l)) return 0;
    return null;   // 아쿠아 · 자수처럼 난이도가 없는 것은 회색
  }
  function seriesColor(c, times) {
    const k = times.length > 1 ? times.indexOf(c.time) / (times.length - 1) : 0;
    const light = Math.round(30 + k * 38);
    const r = levelRank(c.level);
    if (r === null) return { bg: `hsl(220 8% ${light}%)`, fg: light > 55 ? '#1d2433' : '#fff' };
    const p = r / 4;   // 0 파랑(220) → 1/3 초록(130) → 2/3 노랑(50) → 1 빨강(0)
    const hue = p < 1 / 3 ? 220 - 90 * (p * 3) : p < 2 / 3 ? 130 - 80 * ((p - 1 / 3) * 3) : 50 - 50 * ((p - 2 / 3) * 3);
    return { bg: `hsl(${Math.round(hue)} 75% ${light}%)`, fg: light > 55 ? '#1d2433' : '#fff' };
  }

  /** 한 그래프에 강습을 쌓는다: 10분 칸마다 강습별 최고 잔여석을 색을 달리해 위로 쌓는다(높이 = 그 칸의 합) */
  function stackedSvg(list, start, colors = []) {
    // 폭은 패널에 맞춘다(글씨 크기는 그대로, 막대만 늘고 줄어듦). 아직 안 보이면 600
    const W = Math.max(240, Math.round(($('seatCharts').clientWidth || 618) - 18)), H = 170, padL = 26, padB = 18, n = CHART_BUCKETS;
    const sums = new Array(n).fill(0);
    list.forEach((c) => c.bars.forEach((v, k) => { sums[k] += Math.max(0, v || 0); }));
    const top = Math.max(1, ...sums);
    const bw = (W - padL) / n;
    const h = (v) => (v / top) * (H - padB - 8);
    const base = new Array(n).fill(H - padB);
    const rects = list.map((c, i) => c.bars.map((v, k) => {
      if (!(v > 0)) return '';
      const y = base[k] - h(v);
      const r = `<rect x="${(padL + k * bw).toFixed(2)}" y="${y.toFixed(1)}" width="${Math.max(bw - 0.4, 0.6).toFixed(2)}" height="${h(v).toFixed(1)}" fill="${(colors[i] || {}).bg || 'var(--ok)'}" data-key="${esc(`${c.product}|${c.name}`)}"><title>${esc(c.product)} ${esc(c.name)} · ${tickLabel(start + k * BUCKET_MS)}~ 최고 ${v}석</title></rect>`;
      base[k] = y;
      return r;
    }).join('')).join('');
    const last = n - 1;
    const fr = W < 420 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1];   // 좁으면 눈금 셋
    const ticks = fr.map((f) => Math.round(f * last)).map((k) => `<text x="${padL + k * bw}" y="${H - 4}" text-anchor="${k === 0 ? 'start' : k === last ? 'end' : 'middle'}">${tickLabel(start + k * BUCKET_MS)}</text>`).join('');
    return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img">
      <line class="axis" x1="${padL}" y1="${H - padB}" x2="${W}" y2="${H - padB}"/>
      <text x="${padL - 4}" y="12" text-anchor="end">${top}</text><text x="${padL - 4}" y="${H - padB}" text-anchor="end">0</text>
      ${rects}${ticks}</svg>`;
  }

  function renderCharts(rows) {
    const mode = CHART_MODES[state.settings.chartBucket] ? state.settings.chartBucket : '10m';
    ({ ms: BUCKET_MS, n: CHART_BUCKETS } = CHART_MODES[mode]);
    if (mode === 'all') {   // 전체: 첫 기록부터 지금까지가 막대 수에 들어가도록 폭을 정한다(5초 단위로 올림)
      const first = rows.reduce((m, r) => Math.min(m, r.t || Infinity), Infinity);
      const span = Number.isFinite(first) ? Date.now() - first : 24 * 3600e3;
      BUCKET_MS = Math.max(5000, Math.ceil(span / (CHART_BUCKETS - 1) / 5000) * 5000);
    }
    const seg = `<div class="seg" role="group" aria-label="막대 폭">${Object.entries(CHART_MODES).map(([k, m]) =>
      `<button type="button" data-bucket="${k}" class="${k === mode ? 'on' : ''}">${m.label}</button>`).join('')}</div>`;
    const lastObs = new Map(((state.latest && state.latest.rows) || []).map((r) => [`${r.groupName}|${r.product}|${r.name}`, r.t || 0]));
    const list = seatSeries(rows, Date.now(), lastObs);
    const start = chartStart(Date.now());
    if (!list.length) {
      $('seatCharts').innerHTML = `<figure class="chart empty">${seg}<figcaption>잔여석이 난 강습이 아직 없습니다.</figcaption>${stackedSvg([], start)}</figure>`;
      return;
    }
    // 아래에서부터 초급 → 고급, 같은 난이도는 이른 시간부터 쌓는다
    list.sort((a, b) => (levelRank(a.level) ?? 9) - (levelRank(b.level) ?? 9) || String(a.level).localeCompare(String(b.level)) || String(a.time).localeCompare(String(b.time)));
    const times = [...new Set(list.map((c) => c.time))].sort();
    const colors = list.map((c) => seriesColor(c, times));
    const keyOf = (c) => `${c.product}|${c.name}`;
    if (chartPick && !list.some((c) => keyOf(c) === chartPick)) chartPick = null;
    // 강습을 고르면 그래프는 그 강습만, 색은 그대로
    const shown = chartPick ? list.map((c, i) => [c, colors[i]]).filter(([c]) => keyOf(c) === chartPick) : list.map((c, i) => [c, colors[i]]);
    // 범례는 표로: 줄 = 특징, 칸 = 시간, 칸 색 = 그래프 색, 숫자 = 맨 오른쪽 막대(최근 그 막대 폭 안의 최고 잔여). 칸을 누르면 그 강습만
    const labelOf = (c) => rowLabel(c.level, c.product, list.some((x) => x.level === c.level && x.product !== c.product));
    const labels = [...new Set(list.map(labelOf))];
    const head = `<tr><th></th>${times.map(timeTh).join('')}</tr>`;
    const body = labels.map((lb) => `<tr><th>${esc(lb)}</th>${times.map((t) => {
      const i = list.findIndex((c) => labelOf(c) === lb && c.time === t);
      if (i < 0) return '<td class="none"></td>';
      const now = list[i].bars[CHART_BUCKETS - 1];   // 맨 오른쪽 막대 = 최근 그 시간 안의 잔여(마지막으로 본 뒤면 비움)
      const on = state.wishes.some((w) => w.status === 'pending' && w.enabled !== false && w.productName === list[i].product && w.className === list[i].name);
      const cls = [on ? 'applying' : '', chartPick === keyOf(list[i]) ? 'picked' : chartPick ? 'faded' : ''].join(' ').trim();
      return `<td class="${cls}" data-key="${esc(keyOf(list[i]))}" style="background:${colors[i].bg};color:${colors[i].fg}" title="${esc(list[i].product)} · ${esc(list[i].name)}${on ? ' · 신청 중' : ''} — ${mode === 'all' ? '마지막 막대' : `최근 ${CHART_MODES[mode].label}`} 안 잔여 · 누르면 이 강습만">${now == null ? '' : now}</td>`;
    }).join('')}</tr>`).join('');
    const pickNote = chartPick ? `<p class="pick-note">${esc(chartPick.replace('|', ' · '))}만 보는 중 <button type="button" data-key="">전체 보기</button></p>` : '';
    $('seatCharts').innerHTML = `<figure class="chart">${seg}${pickNote}${stackedSvg(shown.map(([c]) => c), start, shown.map(([, col]) => col))}<div class="table-wrap"><table class="watch legend">${head}${body}</table></div></figure>`;
    fitTables();
  }

  // 패널 폭이 바뀌면(서랍 끌기 · 창 크기 · 접힌 항목 펼치기) 그래프를 그 폭으로 다시 그리고 표 머리칸을 다시 줄인다
  const lastW = new WeakMap();
  const ro = new ResizeObserver((entries) => {
    let charts = false;
    entries.forEach(({ target }) => {
      const w = target.clientWidth;
      if (lastW.get(target) === w) return;   // 높이만 바뀐 것은 무시(다시 그려서 생기는 되풀이 막기)
      lastW.set(target, w);
      if (target.id === 'seatCharts') charts = true;
    });
    if (charts) renderSeats(); else fitTables();
  });
  ro.observe($('seatCharts'));
  ro.observe($('watchTable').closest('.table-wrap'));

  // 그래프: 막대 폭 단추, 막대 · 범례 칸을 누르면 그 강습만(다시 누르면 전체)
  $('seatCharts').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-bucket]');
    if (b) { await saveSettings({ chartBucket: b.dataset.bucket }); return; }
    const k = e.target.closest('[data-key]');
    if (!k) return;
    chartPick = !k.dataset.key || chartPick === k.dataset.key ? null : k.dataset.key;
    renderSeats();
  });

  /** 지금 빈 자리: 감시가 마지막으로 받은 강습 표(latest)에서 자리가 있는 줄을 글로 */
  const NOW_FRESH_MS = 10 * 60 * 1000;
  function renderSeatNow() {
    const latest = state.latest;
    const el = $('seatNow');
    if (!latest || !latest.rows || !latest.rows.length) { el.textContent = '지금 빈 자리: 아직 감시 기록이 없습니다.'; return; }
    const g = state.catalog && state.catalog.group && state.catalog.group.code;
    const free = latest.rows
      .filter((r) => latest.t - (r.t || 0) < NOW_FRESH_MS && r.open && (r.left === null || r.left > 0))
      .sort((a, b) => String(a.product).localeCompare(String(b.product)) || String(a.name).localeCompare(String(b.name)));
    const head = `지금 빈 자리 (${hhmm(latest.t)} 기준)`;
    if (!free.length) { el.innerHTML = `<b>${head}</b>: 없음`; return; }
    el.innerHTML = `<b>${head}</b>: ${free.length}개 강습<ul>${free.map((r) => `<li>${r.groupCode && r.groupCode !== g ? `${esc(short(r.groupName))} · ` : ''}${esc(r.product)} · <b>${esc(r.name)}</b> — ${r.left === null ? '자리 있음' : `${r.left}석`}${r.live ? ` · 신청 확인 ${esc(r.live)}` : ''}</li>`).join('')}</ul>`;
  }

  let seatsBusy = false;
  async function renderSeats() {
    if (seatsBusy) return;
    seatsBusy = true;
    try {
      const rows = await OSDB.all();
      renderLogLine(rows);
      renderCharts(rows);
    } catch (e) {
      $('logStatus').textContent = `기록을 읽지 못했습니다: ${e.message || e}`;
    } finally {
      seatsBusy = false;
    }
  }

  const csvCell = (v) => {
    const s = String(v == null ? '' : v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };

  $('exportCsv').onclick = async () => {
    const rows = await OSDB.all();
    if (!rows.length) { alert('아직 기록이 없습니다.'); return; }
    const head = ['시각', '출처', '모집 분류', '상품분류', '권종', '강습명', '정원', '잔여', '직전 잔여', '신청 확인', '직전 신청 확인'];
    const lines = rows.map((r) => [new Date(r.t).toLocaleString('sv-SE'), r.source || '감시', r.group, r.product, r.kind ?? '', r.name,
      r.capacity, r.left, r.prevLeft ?? '', r.live ?? '', r.prevLive ?? ''].map(csvCell).join(','));
    const blob = new Blob(['﻿' + [head.join(','), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const stamp = new Date().toLocaleString('sv-SE').replace(/[-: ]/g, '').slice(0, 12);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `오션사이드_잔여석_${stamp}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };

  $('clearLog').onclick = async () => {
    if (!confirm('잔여석 기록을 모두 지울까요? 되돌릴 수 없습니다.')) return;
    await OSDB.clear();
    await store.remove('lastSeen');
    renderSeats();
  };

  // ── 그리기 ────────────────────────────────────────────────
  function render() {
    renderMonitor();
    renderCatalog();
    renderTelegram();
    renderSeats();
    renderSeatNow();
    // 글을 넣거나 드롭다운을 여는 중 · 줄을 끄는 중에는 목록을 다시 그리지 않는다(단추로 바꾼 뒤에는 그린다)
    const a = document.activeElement;
    const busy = (el) => a && el.contains(a) && a.tagName !== 'BUTTON';
    if (!dragId && (force || !busy($('applicants')))) renderApplicants();
    if (!dragId && (force || !busy($('wishes')))) renderWishes();
    if (force || !busy($('picker'))) fillPicker();
    force = false;
  }

  $('version').textContent = `v${chrome.runtime.getManifest().version}`;
  // 감시 중에는 진행 글이 자주 바뀐다 — 그것만 바뀌면 그 칸만 다시 그린다
  chrome.storage.onChanged.addListener((ch) => {
    const keys = Object.keys(ch || {});
    if (keys.length === 1 && keys[0] === 'progress') { state.progress = ch.progress.newValue; renderMonitor(); return; }
    reload();
  });
  reload();
})();
