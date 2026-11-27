// 🖼 Ảnh tham chiếu dùng chung của một tập (1.9.0): danh bạ `@[TÊN]` ↔ khối prompt `**@[TÊN]**` ↔ cảnh nạp ảnh ↔ file ảnh trên máy.
// Cấp dự án (1.9.3): ảnh `REF_<TÊN>` (không mã tập) dùng từ hai tập trở lên — danh bạ + prompt ở 03_ART/tham-chieu/, cảnh dùng quét mọi tập.
// Nguồn sự thật vẫn là file .md của tập (danh bạ + file prompt dùng chung) — tool chỉ đọc, đối chiếu, báo thiếu.
import * as fs from 'fs';
import * as path from 'path';
import { parseHeadings, parseTables, splitLines } from './markdown';
import { Episode } from './scanner';
import { sceneSection, sharedPromptIndex } from './scenePrompts';

/** tên chuẩn: chữ hoa, gạch nối → gạch dưới (`@[KHO-DO]` ↔ `EP00_REF_KHO_DO`) */
export const normRef = (s: string) => s.trim().toUpperCase().replace(/-/g, '_');

/** `@[TÊN]` (chấp cả gạch nối) hoặc tên file `EP01_REF_TÊN` */
const USE_RE = /@\[([A-Za-z0-9_-]+)\]|(?<![A-Za-z0-9_])EP\d+_REF_([A-Z0-9_]+)/g;
/** ảnh cấp dự án: `@[REF_TÊN]` · `@REF_TÊN` · tên file `REF_TÊN` (không đứng sau mã tập) */
const PROJ_USE_RE = /@\[(REF_[A-Za-z0-9_-]+)\]|(?<![A-Za-z0-9_])(REF_[A-Z0-9][A-Z0-9_]*)/g;
const isProj = (n: string) => /^REF_/i.test(n);

export interface ProjectRefConfig {
  /** danh bạ ảnh tham chiếu cấp dự án */
  registry?: string;
  /** file prompt ảnh cấp dự án (khối `**@[REF_TÊN]**` hoặc `**\`REF_TÊN\`**`) */
  prompts?: string[];
}
export const PROJECT_REF_DEFAULTS = { registry: '03_ART/tham-chieu/danh-ba-tham-chieu.md', prompts: ['03_ART/tham-chieu/anh-tham-chieu_prompt.md'] };

export interface RefKhung {
  ratio?: string;
  res?: string;
  /** dòng gốc sau "Cỡ ảnh:" */
  text: string;
}

export interface RegistryEntry {
  name: string;
  group: string;
  what: string;
  line: number;
  status: string;
  dropped: boolean;
}

export interface RefRow {
  /** tên ảnh (đã chuẩn) */
  name: string;
  /** tên file đầy đủ để gọi trong prompt / lưu ảnh: EP00_REF_DCT_GOC (1.9.4) */
  full: string;
  /** ảnh mạng `W_…` — tải theo sổ link (tab 🌐), không cần prompt / danh bạ (1.9.4) */
  web?: boolean;
  /** dòng danh bạ ảnh này thuộc về (tên trùng, hoặc tiền tố dài nhất: DCT ← DCT_GOC) */
  entry?: RegistryEntry;
  prompt?: { file: string; line: number; text: string };
  khung?: RefKhung;
  usedIn: string[];
  media: { name: string; abs: string }[];
}

export interface RefIssue {
  severity: 'warning' | 'info';
  message: string;
  name?: string;
}

export interface RefReport {
  registryFile?: string;
  promptFiles: string[];
  rows: RefRow[];
  issues: RefIssue[];
}

const read = (f?: string) => (f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');

/** Danh bạ: mọi dòng bảng có `@[TÊN]` ở ô đầu. Nhóm = tiêu đề ## gần nhất. Dòng gạch ~~ hoặc trạng thái ❌ / ⏸ = đã bỏ. */
export function parseRegistry(text: string): RegistryEntry[] {
  const heads = parseHeadings(text);
  const out: RegistryEntry[] = [];
  for (const t of parseTables(text)) {
    const si = t.headers.findIndex((h) => /trạng thái/i.test(h));
    const group = [...heads].reverse().find((h) => h.line < t.line)?.text.replace(/\s*—.*$/, '').replace(/^\d+\.\s*/, '').trim() ?? '';
    for (const r of t.rows) {
      const first = r.cells[0] ?? '';
      const names = [...first.matchAll(/@\[([A-Za-z0-9_-]+)\]/g)].map((m) => normRef(m[1]));
      if (!names.length) continue;
      const status = (si >= 0 ? r.cells[si] : r.cells[r.cells.length - 1]) ?? '';
      const dropped = /~~/.test(first) || /❌|⛔|⏸/.test(status + first);
      const what = (r.cells[1] ?? '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
      for (const name of names) out.push({ name, group, what, line: r.line, status: status.trim(), dropped });
    }
  }
  return out;
}

/** "**Cỡ ảnh:** 16:9 · 4K" — dòng nhắc tên ảnh thì của riêng ảnh đó, không nhắc tên nào thì là mặc định của khối */
export function parseKhung(block: string, name: string): RefKhung | undefined {
  let dflt: RefKhung | undefined;
  for (const l of splitLines(block)) {
    const m = /Cỡ ảnh:\**\s*(.+)$/.exec(l);
    if (!m) continue;
    const text = m[1].replace(/\*\*/g, '').split(/\s·\s(?=[A-ZĐ][a-zà-ỹ]+:)/)[0].trim();
    const k: RefKhung = { text, ratio: /(\d+(?:[.,]\d+)?:\d+)/.exec(text)?.[1], res: /\b(\d+K)\b/i.exec(text)?.[1]?.toUpperCase() };
    const owner = firstMention(l);
    if (owner === name) return k;
    if (!owner && !dflt) dflt = k;
  }
  return dflt;
}

/** tên ảnh nhắc ĐẦU TIÊN trên dòng — dòng "**`EP00_REF_DCT_MAT`** — … **Nạp:** `EP00_REF_DCT_GOC`" là của DCT_MAT */
function firstMention(l: string): string | undefined {
  const m = /EP\d+_REF_([A-Z0-9_]+)|@\[([A-Za-z0-9_-]+)\]|(?<![A-Za-z0-9_])(REF_[A-Z0-9_]+)/.exec(l);
  return m ? normRef(m[1] ?? m[2] ?? m[3]) : undefined;
}

/** Khối code (prompt để chép) của một ảnh: khối ``` đầu tiên sau dòng cuối cùng (ngoài khối code) mà tên ảnh đứng đầu */
export function refPromptCode(block: string, name: string): string | undefined {
  const lines = splitLines(block);
  let inFence = false, start = -1, owned = -1;
  const fences: { from: number; text: string }[] = [];
  lines.forEach((l, i) => {
    if (/^\s*```/.test(l)) {
      if (!inFence) start = i;
      else fences.push({ from: start, text: lines.slice(start + 1, i).join('\n') });
      inFence = !inFence;
      return;
    }
    if (!inFence && firstMention(l) === name) owned = i;
  });
  return (fences.find((f) => f.from > owned) ?? fences[0])?.text;
}

/** ảnh trên máy: <prefix><TÊN>[_R<n>][-v<n>].png|jpg|webp — prefix "EP01_REF_" (tập) hoặc "" (dự án, tên đã có REF_) */
export function findRefMedia(dirs: string[], prefix: string, names: string[]): Map<string, { name: string; abs: string }[]> {
  const out = new Map<string, { name: string; abs: string }[]>();
  const res = names.map((n) => ({ n, re: new RegExp(`^${prefix}${n}(?:_R\\d+)?(?:-v\\d+)?\\.(png|jpe?g|webp)$`, 'i') }));
  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs, depth + 1);
      else for (const { n, re } of res) if (re.test(e.name)) out.set(n, [...(out.get(n) ?? []), { name: e.name, abs }]);
    }
  };
  for (const d of dirs) walk(d, 0);
  return out;
}

/** cảnh nào nạp ảnh nào: mục cảnh trong <X>_prompt.md + dòng cảnh trong <X>_canh.md. Ảnh cấp dự án REF_… không tính ở đây. */
export function refUsage(ep: Episode): Map<string, Set<string>> {
  const use = new Map<string, Set<string>>();
  scanUsage(ep, USE_RE, (n, scene) => { const k = normRef(n); if (isProj(k)) return; if (!use.has(k)) use.set(k, new Set()); use.get(k)!.add(scene); });
  return use;
}

/** ảnh cấp dự án REF_… được cảnh nào của tập nào nạp — "EP01 A03" */
export function projectRefUsage(episodes: Episode[]): Map<string, Set<string>> {
  const use = new Map<string, Set<string>>();
  for (const ep of episodes) {
    if (ep.dropped || ep.legacy) continue;
    scanUsage(ep, PROJ_USE_RE, (n, scene) => { const k = normRef(n).replace(/_+$/, ''); if (!use.has(k)) use.set(k, new Set()); use.get(k)!.add(`${ep.id} ${scene}`); });
  }
  return use;
}

function scanUsage(ep: Episode, re: RegExp, add: (name: string, scene: string) => void): void {
  for (const s of ep.segments) {
    if (s.dropped) continue;
    const pt = read(s.files['prompt']);
    const live = s.scenes.filter((c) => c.status !== 'dropped');
    for (const c of live) {
      const sec = pt ? sceneSection(pt, c.code) : undefined;
      if (sec) for (const m of sec.text.matchAll(re)) add(m[1] ?? m[2], c.code);
    }
    const ct = read(s.files['canh']);
    if (ct) for (const t of parseTables(ct)) for (const r of t.rows) {
      const code = (r.cells[0] ?? '').replace(/\*/g, '').trim();
      if (!live.some((c) => c.code === code)) continue;
      for (const cell of r.cells) for (const m of cell.matchAll(re)) add(m[1] ?? m[2], code);
    }
  }
}

/** Báo cáo đầy đủ của tập. sharedFiles: tương đối gốc dự án (đã thay {episodeDir}). mediaDirs: tuyệt đối. */
export function refReport(root: string, ep: Episode, sharedFiles: string[], mediaDirs: string[], aliasPrefixes: string[] = ['DON_', 'DC_']): RefReport {
  return buildReport(root, ep.files['references'], sharedFiles, refUsage(ep), mediaDirs, `${ep.id}_REF_`, aliasPrefixes, (n) => !isProj(n));
}

/** Báo cáo ảnh tham chiếu cấp dự án REF_<TÊN> (1.9.3) — danh bạ + prompt ở 03_ART/tham-chieu/, cảnh dùng quét mọi tập */
export function projectRefReport(root: string, episodes: Episode[], cfg: ProjectRefConfig | undefined, mediaDirs: string[]): RefReport {
  const c = { ...PROJECT_REF_DEFAULTS, ...(cfg ?? {}) };
  return buildReport(root, path.join(root, c.registry), c.prompts, projectRefUsage(episodes), mediaDirs, '', [], isProj, (n) => (isProj(n) ? n : 'REF_' + n));
}

function buildReport(root: string, regAbs: string | undefined, sharedFiles: string[], usage: Map<string, Set<string>>, mediaDirs: string[], mediaPrefix: string,
  aliasPrefixes: string[], keep: (n: string) => boolean, norm: (n: string) => string = (n) => n): RefReport {
  const rel = (f: string) => path.relative(root, f).replace(/\\/g, '/');
  const registry = parseRegistry(read(regAbs)).map((r) => ({ ...r, name: norm(r.name) }));
  const prompts = new Map<string, { file: string; line: number; text: string }>();
  for (const f of sharedFiles) {
    for (const [n, b] of sharedPromptIndex(read(path.join(root, f)))) {
      const k = norm(normRef(n));
      if (keep(k) && !prompts.has(k)) prompts.set(k, { file: f, line: b.line, text: b.text });
    }
  }
  // tên ảnh: có prompt, có cảnh dùng, hoặc dòng danh bạ chưa có ảnh biến thể nào
  const names = new Set<string>([...prompts.keys(), ...usage.keys()]);
  const entryOf = (n: string) => registry.filter((r) => n === r.name || n.startsWith(r.name + '_')).sort((a, b) => b.name.length - a.name.length)[0];
  for (const r of registry) if (![...names].some((n) => entryOf(n)?.name === r.name)) names.add(r.name);
  // cảnh gọi tên gốc trong danh bạ (`@[DCT]`) mà ảnh có biến thể (DCT_GOC, DCT_MAT): lượt dùng tính cho các biến thể, bỏ dòng tên gốc
  for (const r of registry) {
    const variants = [...names].filter((n) => n !== r.name && entryOf(n)?.name === r.name);
    if (!variants.length || !names.has(r.name)) continue;
    const base = usage.get(r.name);
    if (base) for (const v of variants) { if (!usage.has(v)) usage.set(v, new Set()); base.forEach((c) => usage.get(v)!.add(c)); }
    names.delete(r.name);
  }
  const media = findRefMedia(mediaDirs, mediaPrefix, [...names]);
  // ảnh cắt / tấm đối chiếu (DON_, DC_) chưa có prompt riêng → dùng prompt tên gốc (như bước ⑨)
  const viaAlias = (name: string) => {
    let base = name;
    for (const a of aliasPrefixes) if (base.startsWith(a)) base = base.slice(a.length);
    return [name, ...aliasPrefixes.map((a) => a + base), base].map((n) => prompts.get(n)).find(Boolean);
  };
  const fullOf = (n: string) => (mediaPrefix && !n.startsWith(mediaPrefix) ? mediaPrefix + n : n);
  const isWeb = (n: string) => /^(REF_)?W_/.test(n);
  const rows: RefRow[] = [...names].map((name) => {
    const p = viaAlias(name);
    return {
      name,
      full: fullOf(name),
      web: isWeb(name) || undefined,
      entry: entryOf(name),
      prompt: p,
      khung: p ? parseKhung(p.text, name) : undefined,
      usedIn: [...(usage.get(name) ?? [])].sort(),
      media: media.get(name) ?? [],
    };
  });
  const gi = (r: RefRow) => (r.entry ? registry.findIndex((x) => x.name === r.entry!.name) : 1e6);
  rows.sort((a, b) => gi(a) - gi(b) || a.name.localeCompare(b.name));
  const issues: RefIssue[] = [];
  for (const r of rows) {
    const f = r.full;
    if (r.entry?.dropped) {
      if (r.usedIn.length) issues.push({ severity: 'warning', name: r.name, message: `${f} đã bỏ trong danh bạ nhưng cảnh ${r.usedIn.join(', ')} vẫn nạp` });
      continue;
    }
    if (r.web) continue;   // ảnh mạng: kiểm ở tab 🌐 Tài nguyên mạng (sổ link), không cần prompt / danh bạ
    if (!r.entry && r.usedIn.length) issues.push({ severity: 'warning', name: r.name, message: `${f} — cảnh ${r.usedIn.join(', ')} nạp nhưng danh bạ chưa có` });
    if (!r.prompt && r.usedIn.length) issues.push({ severity: 'warning', name: r.name, message: `${f} — cảnh ${r.usedIn.join(', ')} nạp nhưng chưa có prompt` });
    if (r.prompt && !r.khung) issues.push({ severity: 'info', name: r.name, message: `${f} — prompt chưa ghi **Cỡ ảnh:** (tỉ lệ · độ phân giải)` });
    if (r.entry && !r.usedIn.length && (r.prompt || r.entry.name === r.name)) issues.push({ severity: 'info', name: r.name, message: `${f} — không cảnh nào nạp` });
  }
  return { registryFile: regAbs && fs.existsSync(regAbs) ? rel(regAbs) : undefined, promptFiles: sharedFiles, rows, issues };
}

/** Bảng chữ cho prompt AI: ảnh còn thiếu prompt / khung, kèm danh bạ + cảnh dùng */
export function refReportText(rep: RefReport): string {
  const live = rep.rows.filter((r) => !r.entry?.dropped);
  const line = (r: RefRow) => `| ${r.name} | ${r.entry ? `${r.entry.group} — ${r.entry.what.slice(0, 160)}` : '(chưa vào danh bạ)'} | ${r.usedIn.join(', ') || '—'} | ${r.prompt ? `có (${r.prompt.file})` : '**THIẾU**'} | ${r.khung ? r.khung.text : '—'} | ${r.entry?.status ?? ''} |`;
  return ['| Ảnh | Danh bạ | Cảnh dùng | Prompt | Khung | Trạng thái |', '|---|---|---|---|---|---|', ...live.map(line)].join('\n');
}

/** D-29: khối prompt của ảnh đã duyệt (✅ trong danh bạ) giữ nguyên văn — AI có sửa thì khôi phục */
export function protectRefBlocks(original: string, proposed: string, locked: string[]): { text: string; restored: string[] } {
  const oldIx = sharedPromptIndex(original);
  let text = proposed;
  const restored: string[] = [];
  for (const [n, ob] of oldIx) {
    if (!locked.includes(normRef(n))) continue;
    const nb = sharedPromptIndex(text).get(n);
    if (nb && nb.text !== ob.text) { text = text.replace(nb.text, ob.text); restored.push(n); }
  }
  return { text, restored: [...new Set(restored)] };
}
