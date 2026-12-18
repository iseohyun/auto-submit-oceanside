/*
 * 강습 목록: 모집 분류를 골라 보고, 감시할 줄(특징)을 체크하는 표(줄 = 특징 + 체크, 칸 = 시간별 지금 잔여석).
 * 모집 분류를 바꾸는 것은 보기만 바꾼다. 감시는 어느 모집이든 체크한 줄 모두와 수강신청 목록의 강습이다.
 * 보는 사이트의 것만 다룬다. 상품분류마다 같은 난이도가 되풀이되는 사이트(반다비: 요일 · 나이별)는 상품분류마다 묶어 보인다.
 */
(function (OSU) {
  const { $, esc, uniq, state, paint } = OSU;

  const classesOf = (p) => (p.classes || []).map((x) => (typeof x === 'string' ? { name: x } : x)).map((x) => ({ ...x, ...OS.splitName(x.name) }));
  /** 지금 신청 중인 강습(수강신청 목록에서 체크된 기다림 줄) — 표에서 붉은 테두리 */
  const applying = (groupCode, productCode, className) => state.wishes
    .some((w) => OS.isWaiting(w) && w.groupCode === groupCode && w.productCode === productCode && w.className === className);

  /** 상품분류마다 묶어 보이는 사이트인가(sites.js 의 sections) */
  const sectioned = () => !!(OSU.siteInfo() && OSU.siteInfo().sections);
  OSU.sectioned = sectioned;

  /** 표의 줄: 상품분류 안의 특징마다 하나 { p, level, key, label }. 묶어 보이면 이름은 그 묶음 안에서만 가른다 */
  function rowsOf(products) {
    const rows = products.flatMap((p) => OS.levelsOf(p).map((level) => ({ p, level, key: OS.watchKey(p.code, level) })));
    const dup = (r) => !sectioned() && rows.some((x) => x !== r && x.level === r.level);
    return rows.map((r) => ({ ...r, label: OSU.rowLabel(r.level, r.p.name, dup(r)) }));
  }
  /** 그 강습이 강습 목록 표에서 쓰는 줄 이름. 목록에 없으면(끝난 모집) undefined */
  OSU.labelIn = function (groupName, productName, level) {
    const g = ((state.catalog && state.catalog.groups) || []).find((x) => x.name === groupName);
    const row = g && rowsOf(OS.productsOf(state.catalog, g.code)).find((r) => r.p.name === productName && r.level === level);
    return row && row.label;
  };

  /** 감시하는 강의를 표의 줄 이름으로(예: 초급/초급골/고급). 모집이 여럿이면 모집마다 */
  OSU.watchLabel = function () {
    const c = state.catalog;
    const by = ((c && c.groups) || []).map((g) => {
      const rows = rowsOf(OS.productsOf(c, g.code));
      const wished = state.wishes.filter((w) => OS.isWaiting(w) && w.groupCode === g.code).map((w) => OS.watchKey(w.productCode, OS.splitName(w.className).level));
      const keys = new Set([...OS.watchedKeys(c, state.settings, g.code), ...wished]);
      const gone = wished.filter((k) => !rows.some((r) => r.key === k)).map((k) => OS.shortLevel(k.split('|')[1]).slice(0, 3));   // 희망 강습이 목록에서 사라졌어도 그 표는 계속 본다
      const on = rows.filter((r) => keys.has(r.key));
      const text = sectioned()   // 월수금 초급·중급A / 화목 상급
        ? [...uniq(on.map((r) => r.p)).map((p) => `${OS.shortProduct(p.name)} ${on.filter((r) => r.p === p).map((r) => r.label).join('·')}`), ...uniq(gone)].join(' / ')
        : uniq([...on.map((r) => r.label), ...gone]).join('/');
      return { g, text };
    }).filter((x) => x.text);
    return by.map((x) => (by.length > 1 ? `${OS.shortGroup(x.g.name)} ` : '') + x.text).join(' · ');
  };

  // ── 표 ────────────────────────────────────────────────────

  /** 칸 하나: 최근 10분 안에 본 잔여석. 그보다 오래됐으면 · 으로 두고 마지막으로 본 값은 마우스를 올리면 */
  function cell(group, p, x) {
    const r = OSU.seat(group.code, p.code, x.name);
    const on = applying(group.code, p.code, x.name);
    const fresh = OSU.isFresh(r);
    const cls = [fresh && OS.hasSeat(r) ? 'free' : '', on ? 'applying' : ''].join(' ').trim();
    const old = r && !fresh && r.left != null ? ` · 마지막으로 본 값 ${r.left} (${OSU.mdhm(r.t)})` : '';
    return `<td class="${cls}" title="${esc(p.name)} · ${esc(x.name)}${on ? ' · 신청 중' : ''}${old}">${fresh && r.left != null ? r.left : '·'}</td>`;
  }

  function tableHtml(c) {
    const watched = OS.watchedKeys(c, state.settings, c.group.code);
    const times = uniq(c.products.flatMap((p) => classesOf(p).map((x) => x.time))).sort((a, b) => (a || '9999').localeCompare(b || '9999'));
    const line = ({ p, level, key, label }) => {
      const cells = times.map((t) => {
        const x = classesOf(p).find((k) => k.time === t && k.level === level);
        return x ? cell(c.group, p, x) : '<td class="none">-</td>';
      }).join('');
      return `<tr><th><label class="check"><input type="checkbox" data-watch="${esc(key)}" data-f="${esc(key)}" ${watched.has(key) ? 'checked' : ''}> ${esc(label)}</label></th>${cells}</tr>`;
    };
    const rows = rowsOf(c.products);
    const body = sectioned()
      ? c.products.map((p) => {
        const mine = rows.filter((r) => r.p === p);
        return mine.length ? `<tr class="group"><th colspan="${times.length + 1}">${esc(p.name)}</th></tr>${mine.map(line).join('')}` : '';
      }).join('')
      : rows.map(line).join('');
    return `<thead><tr><th></th>${times.map(OSU.timeTh).join('')}</tr></thead><tbody>${body}</tbody>`;
  }

  OSU.views.push((force) => {
    const c = state.catalog;
    paint($('groupSelect'), c ? OSU.options((c.groups || []).map((g) => [g.code, OS.shortGroup(g.name)]), c.group.code) : '', force);
    if (!loading) {
      if (c && force) $('groupSelect').value = c.group.code;   // 고른 모집을 불러오지 못했으면 보던 모집으로 되돌린다
      $('catalogStatus').textContent = c
        ? `감시 ${OSU.watchLabel() || '없음'} · 상품분류 ${c.products.length}개 · 불러온 때 ${OSU.stamp(c.at)}`
        : '아직 불러오지 않았습니다. 새로고침 단추를 눌러 주세요.';
    }
    if (paint($('watchTable'), c ? tableHtml(c) : '', force)) OSU.fitTables();
  });

  $('watchTable').addEventListener('change', (e) => {
    const box = e.target.closest('input[data-watch]');
    if (!box || !state.catalog) return;
    const code = state.catalog.group.code;
    OSU.saved(OSS.site(OSU.site, ['settings', 'catalog'], ({ settings = {}, catalog }) => {
      const keys = OS.watchedKeys(catalog, settings, code);
      if (box.checked) keys.add(box.dataset.watch); else keys.delete(box.dataset.watch);
      return { settings: { ...settings, watch: { ...settings.watch, [code]: [...keys] } } };
    }));
  });

  // ── 불러오기 ──────────────────────────────────────────────
  let loading = false;
  async function load(groupCode) {
    if (loading) return;
    loading = true;
    const site = OSU.site;   // 불러오는 사이에 보는 사이트를 바꿔도 이 사이트의 것으로 묻고 적는다
    const api = OS.api(site);
    $('loadCatalog').classList.add('spin');
    $('catalogStatus').textContent = '불러오는 중…';
    $('catalogError').hidden = true;
    let done = null;
    try {
      const groups = await api.listGroups();
      if (!groups.length) throw new Error('모집 분류가 없습니다(접수 기간이 아닐 수 있음)');
      const group = groups.find((g) => g.code === groupCode) || groups[0];
      const products = await api.listProducts(group);
      if (!products.length) throw new Error('상품분류를 받지 못했습니다');
      for (const p of products) p.classes = OS.parseClasses(await api.classesHtml(group, p.code)).map((r) => ({ name: r.name, kind: r.kind }));
      done = OSS.site(site, ['settings', 'catalog'], ({ settings = {}, catalog: old }) => {
        const at = Date.now();
        // 전에 본 모집의 상품분류도 남긴다(다른 모집을 보는 동안에도 그 모집의 체크를 감시하게). 사이트에서 없어진 모집은 뺀다
        const kept = { ...(old && old.byGroup), ...(old && old.group ? { [old.group.code]: { products: old.products, at: old.at } } : {}) };
        const byGroup = Object.fromEntries(Object.entries(kept).filter(([code]) => code !== group.code && groups.some((g) => g.code === code)));
        const catalog = { groups, group, products, at, byGroup };
        // 처음 불러왔을 때의 기본 체크(성인)를 그 모집의 것으로 적어 둔다 — 다른 모집을 봐도 감시가 따라 바뀌지 않게
        const first = old && OS.groupOf(catalog, old.group && old.group.code) ? old : catalog;
        if (OS.pickedGroups(catalog, settings).length) return { catalog };
        const watch = { ...settings.watch, [first.group.code]: [...OS.watchedKeys(first, settings, first.group.code)] };
        return { catalog, settings: { ...settings, watch } };
      });
      await done;
    } catch (e) {
      if (OSU.site === site) {
        $('catalogError').textContent = `강습 목록을 불러오지 못했습니다(${OSU.hhmm(Date.now())}): ${e.message || e}`;
        $('catalogError').hidden = false;
      }
    } finally {
      loading = false;
      $('loadCatalog').classList.remove('spin');
    }
    await OSU.saved(done && done.catch(() => null));   // 실패했으면 고르기 칸 · 상태 글을 원래대로
  }
  OSU.siteChanged.push(() => { $('catalogError').hidden = true; });   // 앞서 본 사이트의 오류
  $('loadCatalog').onclick = () => load(state.catalog && state.catalog.group.code);
  $('groupSelect').onchange = (e) => load(e.target.value);
})(OSU);
