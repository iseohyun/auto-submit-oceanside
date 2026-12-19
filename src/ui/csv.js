/*
 * 잔여석 기록을 엑셀(CSV)로 내보내고, 내보낸 파일을 지금 기록에 더하고, 기록을 지운다.
 * 엑셀에서 열어 다시 저장한 파일도 읽는다: 시각의 초가 잘리거나 모양이 바뀌어도 「정확한 시각」 칸으로 맞추고, 글자 방식(EUC-KR)도 알아본다.
 */
(function (OSU) {
  const { $, num } = OSU;
  const EXACT = '정확한 시각';   // 1765861385123ms — 뒤에 글자가 있어 엑셀이 숫자로 바꾸지 않는다
  const COLUMNS = [
    ['시각', (r) => new Date(r.t).toLocaleString('sv-SE')],   // YYYY-MM-DD HH:mm:ss (이 컴퓨터 시각)
    ['출처', (r) => r.source || '감시'],
    ['모집 분류', (r) => r.group],
    ['상품분류', (r) => r.product],
    ['권종', (r) => r.kind],
    ['강습명', (r) => r.name],
    ['정원', (r) => r.capacity],
    ['잔여', (r) => r.left],
    ['직전 잔여', (r) => r.prevLeft],
    ['신청 확인', (r) => r.live],
    ['직전 신청 확인', (r) => r.prevLive],
    [EXACT, (r) => `${r.t}ms`],
  ];
  const NEED = ['시각', '모집 분류', '상품분류', '강습명', '잔여'];
  const NUMBER_RE = /^-?\d+(\.\d+)?$/;

  // ── 내보내기 ──────────────────────────────────────────────
  function cellText(v) {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s) && !NUMBER_RE.test(s)) s = `'${s}`;   // 엑셀이 수식으로 읽지 않게. 불러올 때 뗀다
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  async function exportCsv() {
    const site = OSU.site;
    const rows = await OSDB.all(site);
    if (!rows.length) { alert('아직 기록이 없습니다.'); return; }
    const lines = [COLUMNS.map(([name]) => name), ...rows.map((r) => COLUMNS.map(([, get]) => get(r)))];
    const blob = new Blob([`﻿${lines.map((line) => line.map(cellText).join(',')).join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${OS.SITES[site].name}_잔여석_${new Date().toLocaleString('sv-SE').replace(/[-: ]/g, '').slice(0, 12)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  // 기록을 읽지 못하거나 파일을 만들지 못하면 아무 일도 없이 끝나지 않게 알린다
  $('exportCsv').onclick = () => exportCsv().catch((err) => alert(`내보내지 못했습니다: ${err.message || err}`));

  // ── 불러오기: 지금 기록에 더한다(지우지 않음, 같은 줄은 건너뜀) ──
  /** 파일의 글. UTF-8 이 아니면 엑셀의 「CSV(쉼표로 분리)」가 쓰는 EUC-KR 로 읽는다 */
  async function readText(file) {
    const bytes = await file.arrayBuffer();
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('euc-kr').decode(bytes); }
  }

  /** CSV 글을 줄 · 칸으로 나눈다(따옴표 안의 쉼표 · 줄바꿈 · "" 처리) */
  function parseCsv(text) {
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch !== '"') cell += ch;
        else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cell);
        rows.push(row);
        row = [];
        cell = '';
      } else cell += ch;
    }
    if (cell || row.length) rows.push([...row, cell]);
    return rows.filter((r) => r.some((c) => c !== ''));
  }

  /** 「2026-12-16 14:03:05」 · 「2026-12-16 14:03」 · 「2026/12/16 오후 2:03:05」 · 「2026. 12. 16. 14:03」 → { t, unit: 얼마까지 맞는가(ms) } */
  function parseTime(text) {
    const m = text.match(/^\s*(\d{4})\D+(\d{1,2})\D+(\d{1,2})[^\d오AP]*(오전|오후|AM|PM)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i);
    if (!m) return null;
    const half = (m[4] || m[8] || '').toUpperCase();
    const hour = half ? (Number(m[5]) % 12) + (half === '오후' || half === 'PM' ? 12 : 0) : Number(m[5]);
    const t = new Date(m[1], m[2] - 1, m[3], hour, m[6], m[7] || 0).getTime();
    return Number.isFinite(t) ? { t, unit: m[7] ? 1000 : 60 * 1000 } : null;
  }

  /** CSV 줄들 → { recs: [{ rec, unit }], bad: 시각을 읽지 못한 줄 수 } */
  function toRecords([head = [], ...rows]) {
    const at = new Map(head.map((name, i) => [name.trim(), i]));
    if (NEED.some((name) => !at.has(name))) throw new Error('이 도우미가 내보낸 잔여석 CSV가 아닙니다(머리줄이 다름).');
    const recs = [];
    let bad = 0;
    rows.forEach((row) => {
      const text = (name) => (row[at.get(name)] ?? '').replace(/^'(?=[=+\-@\t\r])/, '');
      const value = (name) => { const s = text(name); return s === '' ? null : NUMBER_RE.test(s) ? Number(s) : s; };
      const exact = text(EXACT).match(/^(\d{12,14})ms$/);
      const when = exact ? { t: Number(exact[1]), unit: 1000 } : parseTime(text('시각'));
      if (!when) { bad++; return; }
      const rec = {
        t: when.t, source: text('출처') || '감시', group: text('모집 분류'), product: text('상품분류'), kind: value('권종'), name: text('강습명'),
        capacity: value('정원'), left: value('잔여'), prevLeft: value('직전 잔여'),
      };
      if (value('신청 확인') !== null) Object.assign(rec, { live: value('신청 확인'), prevLive: value('직전 신청 확인') });
      recs.push({ rec, unit: when.unit });
    });
    return { recs, bad };
  }

  /** 같은 기록인지 보는 열쇠. unit(초 · 분)까지만 시각을 맞춘다 */
  const recKey = (r, unit) => [unit, Math.floor(r.t / unit), r.source || '감시', r.group, r.product, r.name, r.left, r.live ?? ''].join('|');
  const keysOf = (r) => [recKey(r, 1000), recKey(r, 60 * 1000)];

  $('importCsv').onclick = () => $('importFile').click();
  $('importFile').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const site = OSU.site;   // 보는 사이트의 기록에 더한다
    try {
      const { recs, bad } = toRecords(parseCsv((await readText(file)).replace(/^﻿/, '')));
      const have = new Set((await OSDB.all(site)).flatMap(keysOf));
      const add = [];
      recs.forEach(({ rec, unit }) => {
        const key = recKey(rec, unit);
        if (have.has(key)) return;
        if (unit === 1000) have.add(key);   // 파일 안에 같은 줄이 또 있으면 한 번만(분까지만 아는 줄은 서로 다를 수 있어 그대로)
        add.push(rec);
      });
      if (add.length) await OSDB.addChanges(site, add);
      alert(`${OS.SITES[site].name} 기록에 불러왔습니다: ${num(add.length)}줄 더함 · ${num(recs.length - add.length)}줄은 이미 있어 건너뜀${bad ? ` · ${num(bad)}줄은 시각을 읽지 못함` : ''}`);
      OSU.render();
    } catch (err) {
      alert(`불러오지 못했습니다: ${err.message || err}`);
    }
  };

  // ── 지우기 ────────────────────────────────────────────────
  $('clearLog').onclick = async () => {
    if (!confirm(`${OSU.siteInfo().name}의 잔여석 기록을 모두 지울까요? 되돌릴 수 없습니다.`)) return;
    try { await OSU.call({ type: 'clearRecords', site: OSU.site }); } catch (e) { alert(`지우지 못했습니다. ${e.message}`); }
    OSU.render();
  };
})(OSU);
