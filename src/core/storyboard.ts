// 🃏 Xếp thẻ (2.1.0, 01/12/2026 — Trường): "paper edit" trên màn hình. Mỗi cảnh của tập = một thẻ (mã · hình · lời · giây dựng),
// kéo thả giữa các cột (cold open · hồi 1 · hồi 2 · …), nhiều phương án để so, chấm năng lượng 1–5, đếm giây.
// Lưu: <tập>/xep-the.json (máy đọc) + <tập>/xep-the.md (người đọc, sinh lại mỗi lần lưu). KHÔNG đổi mã cảnh, không sửa _canh.md.
// Phần lõi thuần (không vscode) — test ở test/smoke.ts.
import * as fs from 'fs';
import * as path from 'path';
import { columnIndex, findTable, isStruck, stripMd } from './markdown';
import { Episode, ProjectModel } from './scanner';

export interface StoryboardConfig {
  /** file JSON trong thư mục tập (mặc định xep-the.json) */
  file?: string;
  /** file markdown xuất ra (mặc định xep-the.md) */
  exportFile?: string;
  /** tổng giây mục tiêu khi tạo bảng mới (mặc định 150 = 2′30″) */
  targetSeconds?: number;
  /** ✨ AI đề xuất: file mẫu prompt trong .studio/ (luật xếp thẻ của dự án) */
  prompt?: string;
  /** ✨ AI đề xuất: tài liệu nạp kèm (kiến thức trailer, sườn tập…) — placeholder {episodeDir} {ep} */
  inputs?: import('./config').FileRef[];
}

export interface CardLine { code: string; kind: string; speaker: string; text: string }

/** Thẻ cảnh — đọc từ bảng cảnh + bảng lời, không lưu vào JSON */
export interface SceneCard {
  id: string;
  seg: string;
  segName: string;
  segIndex: number;
  /** tiêu đề ngắn: cụm **đậm** đầu ô Hình, không có thì vài chữ đầu */
  title: string;
  /** ô Hình (bỏ markdown) */
  desc: string;
  /** giây clip phải sinh (cột Giây) */
  clipSeconds?: number;
  /** giây dựng — "dựng N s" trong ô Hình */
  editSeconds?: number;
  status: string;
  approved: boolean;
  lines: CardLine[];
  file: string;
  line: number;
}

export type CustomKind = 'chu' | 'den' | 'loi' | 'ghi';
export const CUSTOM_KINDS: Record<CustomKind, { label: string; icon: string; seconds: number }> = {
  chu: { label: 'Thẻ chữ', icon: '🔤', seconds: 2 },
  den: { label: 'Màn đen', icon: '⬛', seconds: 1.5 },
  loi: { label: 'Lời mới', icon: '🎙', seconds: 3 },
  ghi: { label: 'Ghi chú', icon: '📝', seconds: 0 },
};

export interface CustomCard { kind: CustomKind; text: string; seconds?: number }
export interface BoardColumn { id: string; title: string; hint?: string }
export interface BoardPlan {
  id: string;
  name: string;
  columns: BoardColumn[];
  /** cột → danh sách id thẻ theo thứ tự */
  cells: Record<string, string[]>;
  /** đống "để dành cho phim / bỏ khỏi trailer" */
  parked: string[];
  note?: string;
  /** giây dựng sửa tay RIÊNG phương án này (2.0.2) — trước tiên lấy ở đây, rồi Board.seconds (bản cũ), rồi "dựng N s" */
  seconds?: Record<string, number>;
  /** nguồn: "AI · <model> · <ngày>" khi AI đề xuất */
  source?: string;
}
export interface Board {
  version: 1;
  targetSeconds: number;
  /** năng lượng 1–5 theo id thẻ — dùng chung mọi phương án */
  energy: Record<string, number>;
  /** giây dựng sửa tay theo id thẻ — bản 2.0.1, dùng chung mọi phương án (2.0.2: sửa mới ghi vào BoardPlan.seconds) */
  seconds: Record<string, number>;
  custom: Record<string, CustomCard>;
  nextCustom: number;
  active: string;
  nextPlan: number;
  plans: BoardPlan[];
}

export const TRAILER_COLUMNS: BoardColumn[] = [
  { id: 'cold', title: 'Cold open', hint: '5–15 s · một khoảnh khắc gây câu hỏi, cần ít bối cảnh' },
  { id: 'h1', title: 'Hồi 1 · Giới thiệu', hint: '~25 % · thế giới + câu hỏi · cảnh 3–5 s' },
  { id: 'h2', title: 'Hồi 2 · Leo thang', hint: '~35 % · đối thủ lộ ra · kế hoạch · cảnh 2–3 s' },
  { id: 'h3', title: 'Hồi 3 · Cao trào', hint: '~30 % · montage nhanh 0,5–1,5 s · dừng ở đỉnh' },
  { id: 'lang', title: 'Lặng', hint: '1–2 s đen / hình tĩnh' },
  { id: 'ten', title: 'Tên phim', hint: '3–5 s' },
  { id: 'button', title: 'Button', hint: '3–8 s · khoảnh khắc cuối sau tên phim' },
];

export function boardPaths(ep: Episode, cfg?: StoryboardConfig): { json: string; md: string } {
  return { json: path.join(ep.dir, cfg?.file ?? 'xep-the.json'), md: path.join(ep.dir, cfg?.exportFile ?? 'xep-the.md') };
}

function shortTitle(rawCell: string, plain: string): string {
  const bold = /\*\*(.+?)\*\*/.exec(rawCell);
  let t = bold ? stripMd(bold[1]) : plain.split(/[.·:—]/)[0];
  t = t.replace(/\s+/g, ' ').replace(/[\s:：·—-]+$/, '').trim();
  if (t.length < 4) t = plain;
  return t.length > 70 ? t.slice(0, 68).replace(/\s+\S*$/, '') + '…' : t;
}

export function parseEditSeconds(cell: string): number | undefined {
  const all = [...stripMd(cell).matchAll(/dựng\s*(?:≈\s*)?(\d+(?:[.,]\d+)?)\s*s\b/gi)];
  const m = all[all.length - 1];
  return m ? Number(m[1].replace(',', '.')) : undefined;
}

/** Câu lời của phân đoạn theo cảnh: bảng có cột Mã + Lời; bỏ câu gạch / ⛔ */
export function parseLines(text: string): Map<string, CardLine[]> {
  const out = new Map<string, CardLine[]>();
  const t = findTable(text, ['Mã', 'Lời']);
  if (!t) return out;
  const ci = columnIndex(t, 'Mã'), li = columnIndex(t, 'Lời'), ki = columnIndex(t, 'Loại'), pi = columnIndex(t, 'Người nói'), si = columnIndex(t, 'Trạng thái');
  for (const r of t.rows) {
    const rawCode = r.cells[ci] ?? '';
    const code = stripMd(rawCode);
    const m = /^([A-Z]\d{2})_L\d+/.exec(code);
    if (!m || isStruck(rawCode) || (si >= 0 && /⛔/.test(r.cells[si] ?? ''))) continue;
    const text = stripMd(r.cells[li] ?? '').trim();
    if (!text) continue;
    const arr = out.get(m[1]) ?? [];
    arr.push({ code, kind: ki >= 0 ? stripMd(r.cells[ki] ?? '') : '', speaker: pi >= 0 ? stripMd(r.cells[pi] ?? '') : '', text });
    out.set(m[1], arr);
  }
  return out;
}

/** Thẻ cảnh của tập, theo thứ tự phân đoạn + bảng cảnh. Bỏ phân đoạn bỏ, cảnh ❌ / gạch. */
export function sceneCards(model: ProjectModel, ep: Episode): SceneCard[] {
  const st = model.config.project.sceneTable;
  const cards: SceneCard[] = [];
  const live = ep.segments.filter((s) => !s.dropped);
  live.forEach((seg, segIndex) => {
    const sf = seg.files[st.file];
    const text = sf && fs.existsSync(sf) ? fs.readFileSync(sf, 'utf8') : '';
    const lf = seg.files['loi'];
    const lines = lf && fs.existsSync(lf) ? parseLines(fs.readFileSync(lf, 'utf8')) : new Map<string, CardLine[]>();
    const raw = new Map<string, string>();
    if (text) {
      const t = findTable(text, [st.codeColumn]);
      const ci = t ? columnIndex(t, st.codeColumn) : -1;
      const ni = t ? columnIndex(t, st.nameColumn) : -1;
      for (const r of t?.rows ?? []) if (ci >= 0 && ni >= 0) raw.set(stripMd(r.cells[ci] ?? ''), r.cells[ni] ?? '');
    }
    for (const sc of seg.scenes) {
      if (sc.status === 'dropped') continue;
      const cell = raw.get(sc.code) ?? sc.title;
      const desc = stripMd(cell).replace(/\s+/g, ' ');
      cards.push({
        id: sc.code, seg: seg.code, segName: seg.name, segIndex,
        title: shortTitle(cell, desc), desc,
        clipSeconds: sc.seconds, editSeconds: parseEditSeconds(cell),
        status: sc.statusText, approved: sc.status === 'done',
        lines: lines.get(sc.code) ?? [], file: sc.file, line: sc.line,
      });
    }
  });
  return cards;
}

/** Phương án "theo phân đoạn" = thứ tự hiện tại của tập */
export function segmentPlan(ep: Episode, cards: SceneCard[], id: string, name: string): BoardPlan {
  const columns: BoardColumn[] = [];
  const cells: Record<string, string[]> = {};
  for (const seg of ep.segments.filter((s) => !s.dropped)) {
    const cid = 'seg' + seg.code;
    columns.push({ id: cid, title: `${seg.code} · ${seg.name}` });
    cells[cid] = cards.filter((c) => c.seg === seg.code).map((c) => c.id);
  }
  return { id, name, columns, cells, parked: [] };
}

export function trailerPlan(id: string, name: string): BoardPlan {
  const columns = TRAILER_COLUMNS.map((c) => ({ ...c }));
  return { id, name, columns, cells: Object.fromEntries(columns.map((c) => [c.id, []])), parked: [] };
}

export function newBoard(ep: Episode, cards: SceneCard[], cfg?: StoryboardConfig): Board {
  return {
    version: 1,
    targetSeconds: cfg?.targetSeconds ?? 150,
    energy: {}, seconds: {}, custom: {}, nextCustom: 1,
    active: 'p1', nextPlan: 3,
    plans: [segmentPlan(ep, cards, 'p1', 'Thứ tự hiện tại (theo phân đoạn)'), trailerPlan('p2', 'Phương án 1 · cấu trúc trailer')],
  };
}

export function loadBoard(file: string): Board | undefined {
  try {
    const b = JSON.parse(fs.readFileSync(file, 'utf8')) as Board;
    if (!b || !Array.isArray(b.plans)) return undefined;
    b.energy ??= {}; b.seconds ??= {}; b.custom ??= {};
    b.nextCustom ??= 1; b.nextPlan ??= b.plans.length + 1; b.targetSeconds ??= 150;
    for (const p of b.plans) { p.cells ??= {}; p.parked ??= []; for (const c of p.columns) p.cells[c.id] ??= []; }
    if (!b.plans.some((p) => p.id === b.active)) b.active = b.plans[0]?.id ?? '';
    return b;
  } catch {
    return undefined;
  }
}

/** id thẻ chưa nằm ở cột nào / đống để dành của phương án — thẻ cảnh theo thứ tự tập, rồi thẻ thêm */
export function unplaced(plan: BoardPlan, cards: SceneCard[], board: Board): string[] {
  const used = new Set([...Object.values(plan.cells).flat(), ...plan.parked]);
  return [...cards.map((c) => c.id), ...Object.keys(board.custom)].filter((id) => !used.has(id));
}

export function cardSeconds(id: string, board: Board, byId: Map<string, SceneCard>, plan?: BoardPlan): number {
  if (plan?.seconds?.[id] !== undefined) return plan.seconds[id];
  if (board.seconds[id] !== undefined) return board.seconds[id];
  const cu = board.custom[id];
  if (cu) return cu.seconds ?? CUSTOM_KINDS[cu.kind]?.seconds ?? 0;
  const c = byId.get(id);
  return c?.editSeconds ?? c?.clipSeconds ?? 0;
}

function fmt(sec: number): string {
  const s = Math.round(sec * 10) / 10;
  const m = Math.floor(s / 60);
  const r = Math.round((s - m * 60) * 10) / 10;
  return m ? `${m}′${(r < 10 ? '0' : '') + String(r).replace('.', ',')}″` : `${String(r).replace('.', ',')} s`;
}

const cellText = (s: string) => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();

/** Bản markdown của mọi phương án — thứ tự dựng để đọc / gửi người dựng */
export function boardMarkdown(board: Board, cards: SceneCard[], epId: string, when: string): string {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const out: string[] = [
    `# XẾP THẺ — ${epId}`,
    '',
    `> ⚙️ Tool AI Film Studio sinh từ \`xep-the.json\` (tab 🃏 Xếp thẻ) — **đừng sửa tay file này**. Cập nhật ${when}.`,
    '> Mã cảnh giữ nguyên như bảng cảnh; file này chỉ ghi **thứ tự dựng** của từng phương án. NL = năng lượng 1–5 (1 lặng — 5 bùng nổ).',
    '',
  ];
  const ordered = [...board.plans.filter((p) => p.id === board.active), ...board.plans.filter((p) => p.id !== board.active)];
  for (const plan of ordered) {
    let total = 0;
    const rows: string[] = [];
    const curve: string[] = [];
    let n = 0;
    const colSum: string[] = [];
    for (const col of plan.columns) {
      const ids = plan.cells[col.id] ?? [];
      let cs = 0;
      for (const id of ids) {
        const sec = cardSeconds(id, board, byId, plan);
        cs += sec;
        const c = byId.get(id), cu = board.custom[id];
        const e = board.energy[id];
        curve.push(e ? String(e) : '·');
        const hinh = c ? `${c.title}` : cu ? `${CUSTOM_KINDS[cu.kind]?.icon ?? ''} ${CUSTOM_KINDS[cu.kind]?.label ?? ''}${cu.kind === 'loi' || !cu.text ? '' : ': ' + cu.text}` : '⚠ (thẻ không còn trong bảng cảnh)';
        const loi = c ? c.lines.map((l) => `${l.speaker ? l.speaker + ': ' : ''}"${l.text}"`).join(' / ') : cu?.kind === 'loi' ? `"${cu.text}" ⬜ lời mới` : '';
        rows.push(`| ${++n} | ${cellText(col.title)} | ${c || !cu ? id : '—'} | ${cellText(hinh)} | ${cellText(loi)} | ${sec ? String(sec).replace('.', ',') : ''} | ${e ?? ''} |`);
      }
      total += cs;
      colSum.push(`${col.title} ${fmt(cs)}`);
    }
    out.push(`## ${plan.id === board.active ? '⭐ ' : ''}${plan.name}`, '');
    out.push(`**Tổng dựng ≈ ${fmt(total)}** / mục tiêu ${fmt(board.targetSeconds)} · ${n} thẻ · ${colSum.join(' · ')}`, '');
    out.push(`Đường năng lượng: \`${curve.join(' ') || '—'}\``, '');
    if (plan.source) out.push(`*${plan.source}*`, '');
    if (plan.note) out.push(plan.note, '');
    out.push('| # | Phần | Mã | Hình | Lời | Dựng s | NL |', '|---|---|---|---|---|---|---|', ...rows, '');
    if (plan.parked.length) out.push(`**Để dành / bỏ khỏi phương án này:** ${plan.parked.map((id) => (board.custom[id] ? `${CUSTOM_KINDS[board.custom[id].kind]?.icon ?? ''} ${board.custom[id].text}` : id)).join(' · ')}`, '');
    const free = unplaced(plan, cards, board);
    if (free.length) out.push(`*Chưa xếp:* ${free.map((id) => (board.custom[id] ? `${CUSTOM_KINDS[board.custom[id].kind]?.icon ?? ''} ${board.custom[id].text}` : id)).join(' · ')}`, '');
  }
  return out.join('\n');
}

// ------------------------------------------------------------------ ✨ AI đề xuất (2.0.2)
export const SUGGEST_MARK = '# 🃏 XẾP THẺ — AI ĐỀ XUẤT';

export interface SuggestInput {
  epId: string;
  cards: SceneCard[];
  board: Board;
  /** phương án đang xem — gửi kèm khi người dùng muốn AI dựa vào */
  base?: BoardPlan;
  note: string;
  guides: { label: string; text: string }[];
}

/** Prompt cho AI: luật + tài liệu + bảng thẻ + (phương án đang xem) + ý người dùng → trả một khối JSON */
export function buildSuggestPrompt(x: SuggestInput): string {
  const byId = new Map(x.cards.map((c) => [c.id, c]));
  const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const rows = x.cards.map((c) => `| ${c.id} | ${c.seg} | ${cellText(c.title)} | ${cellText(cut(c.desc, 240))} | ${cellText(c.lines.map((l) => `${l.speaker ? l.speaker + ': ' : ''}"${l.text}"`).join(' / '))} | ${String(c.editSeconds ?? c.clipSeconds ?? '').replace('.', ',')} |`);
  const out: string[] = [
    SUGGEST_MARK,
    '',
    `Tập **${x.epId}**. Xếp các thẻ cảnh dưới đây thành **một chuỗi dựng đề xuất** (một "phương án" xếp thẻ), và **chấm năng lượng 1–5 cho MỌI thẻ cảnh** (1 lặng — 3 căng vừa — 5 bùng nổ: tiếng nổ, hô, xung phong, lửa).`,
    `Tổng giây dựng mục tiêu: **${x.board.targetSeconds} s** (lệch ±15 % được).`,
    '',
    '## Luật',
    '- Chỉ dùng **mã thẻ có trong bảng** (cột Mã). Không đổi mã, không bịa cảnh mới. Cảnh không dùng → `parked` (để dành cho phim).',
    '- Được thêm thẻ mới (`newCards`): `chu` = thẻ chữ trên màn hình (copy card) · `den` = màn đen · `loi` = câu lời dẫn mới chưa có cảnh · `ghi` = ghi chú cho người dựng. Lời mới không được thêm sự kiện / số liệu lịch sử không có trong thẻ hoặc tài liệu.',
    '- Mỗi thẻ được đặt **giây dựng riêng** cho phương án (`seconds`, bước 0,5 s, ≥ 0,5) — trailer cắt ngắn hơn phim: hồi cao trào 0,5–2 s; thẻ có lời thì đủ dài cho câu lời (~3 chữ / giây).',
    '- Cột tự đặt tên theo cấu trúc bạn chọn (mặc định: Cold open · Hồi 1 · Hồi 2 · Hồi 3 · Lặng · Tên phim · Button). Mỗi thẻ chỉ xuất hiện một lần.',
    '- Ý của người làm phim (cuối prompt) **ưu tiên hơn** gợi ý trong tài liệu. Tài liệu có thể có sẵn một phương án mẫu — đừng chép nguyên, xếp theo cách bạn thấy hay nhất cho yêu cầu này.',
    '',
  ];
  for (const g of x.guides) out.push(`## Tài liệu: ${g.label}`, '', g.text, '');
  out.push('## Thẻ cảnh (theo thứ tự hiện tại của tập)', '', '| Mã | Đoạn | Tiêu đề | Hình | Lời | Giây dựng gốc |', '|---|---|---|---|---|---|', ...rows, '');
  const customs = Object.entries(x.board.custom);
  if (customs.length) out.push('## Thẻ thêm đã có (dùng lại được bằng mã X…)', '', ...customs.map(([id, c]) => `- ${id} · ${c.kind} · ${c.text}`), '');
  if (x.base) {
    out.push(`## Phương án đang xem: "${x.base.name}" — người làm phim muốn bạn dựa vào đây (giữ ý tốt, sửa chỗ yếu)`, '');
    for (const col of x.base.columns) {
      const ids = x.base.cells[col.id] ?? [];
      out.push(`- **${col.title}**: ${ids.map((id) => `${id} (${String(cardSeconds(id, x.board, byId, x.base)).replace('.', ',')} s${x.board.energy[id] ? ', NL ' + x.board.energy[id] : ''})`).join(' · ') || '—'}`);
    }
    if (x.base.parked.length) out.push(`- *Để dành:* ${x.base.parked.join(' · ')}`);
    if (x.base.note) out.push('', `Ý đồ đã ghi: ${x.base.note}`);
    out.push('');
  }
  out.push('## Ý của người làm phim', '', x.note.trim() || '(bỏ trống — bạn tự quyết)', '');
  out.push(
    '## Trả lời',
    'Chỉ trả **một khối ```json** (không viết gì ngoài khối), đúng dạng:',
    '```json',
    '{',
    '  "name": "tên ngắn của phương án (≤ 60 ký tự)",',
    '  "rationale": "3–6 câu: ý đồ — mở bằng gì, câu hỏi gì, đỉnh ở đâu, kết / payoff ra sao, vì sao bỏ các cảnh để dành",',
    '  "energy": { "A01": 3, "A02": 2 },',
    '  "newCards": [ { "key": "N1", "kind": "chu", "text": "…", "seconds": 2 } ],',
    '  "columns": [ { "title": "Cold open", "hint": "việc của cột (ngắn)", "cards": [ { "id": "G03", "seconds": 4 }, { "id": "N1" } ] } ],',
    '  "parked": [ "A02" ]',
    '}',
    '```',
    '`energy` phải có đủ mọi mã thẻ cảnh trong bảng (cả thẻ để dành). Thẻ trong `columns` gọi bằng mã cảnh, mã `X…` có sẵn, hoặc `key` của thẻ mới.',
  );
  return out.join('\n');
}

export interface SuggestResult {
  name: string;
  rationale: string;
  energy: Record<string, number>;
  newCards: { key: string; card: CustomCard }[];
  columns: { title: string; hint?: string; cards: { id: string; seconds?: number }[] }[];
  parked: string[];
  /** mã cảnh AI không xếp đâu cả (sẽ nằm ở Chưa xếp) */
  missing: string[];
  warnings: string[];
}

const KINDS = Object.keys(CUSTOM_KINDS);

/** Đọc khối JSON AI trả, soát mã: bỏ mã lạ, bỏ trùng, kẹp năng lượng 1–5, giây ≥ 0,5 */
export function parseSuggestion(text: string, cards: SceneCard[], board: Board): SuggestResult {
  const fence = /```(?:json)?\s*\n([\s\S]*?)```/i.exec(text);
  let raw = fence ? fence[1] : text;
  const a = raw.indexOf('{'), b = raw.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('AI không trả khối JSON');
  raw = raw.slice(a, b + 1);
  let j: any;
  try {
    j = JSON.parse(raw);
  } catch (e: any) {
    throw new Error(`JSON của AI hỏng: ${e?.message ?? e}`);
  }
  const ids = new Set(cards.map((c) => c.id));
  const warnings: string[] = [];
  const clampE = (v: any) => Math.max(1, Math.min(5, Math.round(Number(v))));
  const secOk = (v: any) => (v === undefined || v === null || isNaN(Number(v)) ? undefined : Math.max(0.5, Math.round(Number(v) * 2) / 2));
  const energy: Record<string, number> = {};
  for (const [k, v] of Object.entries(j.energy ?? {})) {
    if (ids.has(k) && !isNaN(Number(v))) energy[k] = clampE(v);
    else if (!ids.has(k) && !board.custom[k]) warnings.push(`năng lượng cho mã lạ ${k} — bỏ`);
    else if (board.custom[k] && !isNaN(Number(v))) energy[k] = clampE(v);
  }
  const newCards: SuggestResult['newCards'] = [];
  const keys = new Set<string>();
  for (const n of Array.isArray(j.newCards) ? j.newCards : []) {
    const key = String(n?.key ?? '').trim();
    const kind = KINDS.includes(n?.kind) ? (n.kind as CustomKind) : undefined;
    if (!key || !kind || keys.has(key) || ids.has(key)) { warnings.push(`thẻ mới không hợp lệ ${JSON.stringify(n).slice(0, 80)} — bỏ`); continue; }
    keys.add(key);
    newCards.push({ key, card: { kind, text: String(n.text ?? ''), seconds: secOk(n.seconds) } });
  }
  const used = new Set<string>();
  const valid = (id: string) => ids.has(id) || keys.has(id) || !!board.custom[id];
  const columns: SuggestResult['columns'] = [];
  for (const c of Array.isArray(j.columns) ? j.columns : []) {
    const list: { id: string; seconds?: number }[] = [];
    for (const it of Array.isArray(c?.cards) ? c.cards : []) {
      const id = String(typeof it === 'string' ? it : it?.id ?? '').trim();
      if (!valid(id)) { warnings.push(`mã lạ ${id || '(trống)'} ở cột "${c?.title}" — bỏ`); continue; }
      if (used.has(id)) { warnings.push(`${id} xếp hai lần — giữ chỗ đầu`); continue; }
      used.add(id);
      list.push({ id, seconds: typeof it === 'object' ? secOk(it.seconds) : undefined });
    }
    columns.push({ title: String(c?.title ?? 'Cột').slice(0, 60), hint: c?.hint ? String(c.hint).slice(0, 120) : undefined, cards: list });
  }
  if (!columns.length) throw new Error('AI không xếp cột nào');
  const parked: string[] = [];
  for (const id of Array.isArray(j.parked) ? j.parked.map(String) : []) {
    if (!valid(id) || used.has(id)) continue;
    used.add(id);
    parked.push(id);
  }
  const missing = cards.map((c) => c.id).filter((id) => !used.has(id));
  const noE = cards.map((c) => c.id).filter((id) => energy[id] === undefined);
  if (noE.length) warnings.push(`AI chưa chấm năng lượng ${noE.length} thẻ: ${noE.slice(0, 12).join(' ')}${noE.length > 12 ? '…' : ''}`);
  return { name: String(j.name ?? 'AI đề xuất').slice(0, 80), rationale: String(j.rationale ?? ''), energy, newCards, columns, parked, missing, warnings };
}
