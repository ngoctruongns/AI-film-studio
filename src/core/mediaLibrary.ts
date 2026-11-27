// 📦 Tài nguyên tải từ mạng (1.9.3) — ảnh · video · âm thanh · tài liệu, cấp TẬP và cấp DỰ ÁN.
// Gốc là sổ link CSV (01_RESEARCH/tai-nguyen-mang.csv, chung với script tai_tai_nguyen.py); tiểu mục "### Ảnh mạng … `EPxx_A01_W1`"
// trong <X>_prompt.md của cảnh cũng góp dòng (link ở dòng "- `…jpg` · <url> · trang: <url>"). Khi cả hai có link → sổ CSV thắng.
// File tải về nằm ở thư mục tài nguyên (mặc định 99_INBOX/tai-nguyen-mang/, gitignore) — tên file = mã.
import * as fs from 'fs';
import * as path from 'path';
import { findSection } from './markdown';
import { Episode } from './scanner';
import { splitScene } from './sceneParts';
import { LinkRow, parseCsv, parseWebPart, readLinkRegistry } from './webAssets';

export type MediaKind = 'anh' | 'video' | 'am' | 'tai-lieu' | 'khac';
export const KIND_LABEL: Record<MediaKind, string> = { anh: '🖼 ảnh', video: '🎞 video', am: '🔊 âm thanh', 'tai-lieu': '📄 tài liệu', khac: '· khác' };
const EXT: [MediaKind, RegExp][] = [
  ['anh', /\.(jpe?g|png|webp|gif|tiff?|svg|bmp|avif)$/i],
  ['video', /\.(mp4|webm|mov|mkv|avi|m4v|ogv)$/i],
  ['am', /\.(mp3|wav|ogg|oga|flac|m4a|aac|opus|wma)$/i],
  ['tai-lieu', /\.(pdf|epub|djvu|docx?|txt)$/i],
];

/** loại theo đuôi file (không có đuôi → ảnh: tiểu mục ảnh mạng mặc định .jpg) */
export function mediaKind(file: string): MediaKind {
  if (!/\.[a-z0-9]+$/i.test(file)) return 'anh';
  return EXT.find(([, re]) => re.test(file))?.[0] ?? 'khac';
}

export const stripExt = (f: string) => f.replace(/\.[a-z0-9]{2,5}$/i, '');

export interface LibRow {
  /** mã = tên file bỏ đuôi (EP00_A01_W1 · REF_W_… · 1883-07-19_tran-Nam-Dinh) */
  name: string;
  /** tên file tải về (có đuôi) */
  file: string;
  kind: MediaKind;
  url?: string;
  page?: string;
  license?: string;
  usedFor?: string;
  note?: string;
  /** mô tả từ tiêu đề tiểu mục ảnh mạng */
  desc?: string;
  /** tập (mã bắt đầu EPnn_) */
  ep?: string;
  /** cảnh có tiểu mục ảnh mạng này */
  scene?: string;
  /** tiểu mục trong file prompt cảnh */
  prompt?: { file: string; line: number };
  /** ✅ đạt · ❌ loại · ⬜ chưa (của tiểu mục) */
  status?: string;
  /** dòng (0-based) trong sổ CSV; undefined = chưa vào sổ */
  csvLine?: number;
  /** file đã tải trên máy này */
  local?: string;
  size?: number;
}

/** dòng trong sổ CSV (0-based) của từng tên file — dòng nối nhiều dòng (ô có xuống dòng) lấy dòng đầu */
function csvLines(text: string): Map<string, number> {
  const out = new Map<string, number>();
  text.split(/\r?\n/).forEach((l, i) => {
    if (!i) return;
    const first = l.startsWith('"') ? /^"((?:[^"]|"")*)"/.exec(l)?.[1]?.replace(/""/g, '"') : l.split(',')[0];
    if (first && !out.has(first.trim())) out.set(first.trim(), i);
  });
  return out;
}

/** dòng tải tay (không tên file): tìm theo trang nguồn */
function pageLine(text: string, page?: string): number | undefined {
  if (!page) return undefined;
  const i = text.split(/\r?\n/).findIndex((l, k) => k > 0 && l.includes(page));
  return i > 0 ? i : undefined;
}

/** file trong thư mục tài nguyên (một cấp + thư mục con một cấp) — theo mã (bỏ đuôi) */
export function localFiles(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string, depth: number) => {
    let es: fs.Dirent[] = [];
    try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 1) walk(abs, depth + 1); continue; }
      if (e.name.endsWith('.part') || e.name.startsWith('.')) continue;
      if (!out.has(e.name)) out.set(e.name, abs);
      const k = stripExt(e.name);
      if (!out.has(k)) out.set(k, abs);
    }
  };
  walk(dir, 0);
  return out;
}

export interface LibOptions {
  root: string;
  registry: string;
  dir: string;
  /** tập để quét tiểu mục ảnh mạng của cảnh; không có → chỉ sổ CSV */
  episodes: Episode[];
}

/** Mọi dòng tài nguyên: sổ CSV + tiểu mục ảnh mạng của các cảnh (gộp theo mã) */
export function libraryRows(o: LibOptions): LibRow[] {
  const regAbs = path.join(o.root, o.registry);
  const regText = fs.existsSync(regAbs) ? fs.readFileSync(regAbs, 'utf8') : '';
  const reg = regText ? readLinkRegistry(regText) : [];
  const lines = csvLines(regText);
  const local = localFiles(path.join(o.root, o.dir));
  const rows = new Map<string, LibRow>();
  const epOf = (n: string) => /^(EP\d+)_/.exec(n)?.[1];
  for (const r of reg) {
    if (!r.file && !r.page) continue;
    const file = r.file || '';
    const name = file ? stripExt(file) : `(tải tay) ${r.usedFor ?? ''} ${r.note ?? ''}`.trim();
    rows.set(file ? name : name + '#' + rows.size, {
      name, file, kind: file ? mediaKind(file) : 'khac', url: r.url, page: r.page, license: r.license, usedFor: r.usedFor, note: r.note,
      ep: epOf(name), csvLine: file ? lines.get(file) : pageLine(regText, r.page),
    });
  }
  // tiểu mục ảnh mạng của cảnh
  for (const ep of o.episodes) {
    if (ep.legacy || ep.dropped) continue;
    for (const seg of ep.segments) {
      const pf = seg.files['prompt'];
      if (seg.dropped || !pf || !fs.existsSync(pf)) continue;
      const text = fs.readFileSync(pf, 'utf8');
      const rel = path.relative(o.root, pf).replace(/\\/g, '/');
      for (const sc of seg.scenes) {
        const sec = findSection(text, sc.code);
        if (!sec) continue;
        for (const p of splitScene(sec.text).parts.filter((x) => x.kind === 'web')) {
          const w = parseWebPart(p.title, p.text.split('\n').slice(1).join('\n'), reg);
          for (const f of w.files) {
            const old = rows.get(f.name);
            const file = old?.file || f.file || f.name + '.jpg';
            rows.set(f.name, {
              ...(old ?? { name: f.name, kind: mediaKind(file), ep: epOf(f.name) ?? ep.id }),
              file,
              url: old?.url ?? f.url, page: old?.page ?? f.page, license: old?.license ?? f.license,
              desc: w.desc, usedFor: old?.usedFor ?? w.fields['Dùng cho'],
              scene: sc.code, ep: epOf(f.name) ?? ep.id,
              prompt: { file: rel, line: sec.start + p.line },
              status: p.status,
            });
          }
        }
      }
    }
  }
  for (const r of rows.values()) {
    const abs = (r.file && local.get(r.file)) || local.get(r.name);
    if (abs) { r.local = abs; try { r.size = fs.statSync(abs).size; } catch { /* bỏ */ } }
  }
  return [...rows.values()];
}

/** Một ô CSV (có ngoặc kép khi cần) */
export const csvCell = (s: string | undefined) => (s && /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s ?? '');
export const REGISTRY_HEADER = 'ten_file,url_tai,trang_nguon,quyen,dung_cho,ghi_chu';

/** Thêm dòng vào sổ CSV (tạo file + dòng tiêu đề nếu chưa có). Trả về văn bản mới. */
export function appendRegistry(text: string, rows: LinkRow[]): string {
  let t = text.trim() ? text.replace(/\s*$/, '\n') : REGISTRY_HEADER + '\n';
  for (const r of rows) t += [r.file, r.url, r.page, r.license, r.usedFor, r.note].map(csvCell).join(',') + '\n';
  return t;
}

/** Đồng bộ một chiều: link ở tiểu mục prompt cảnh mà sổ chưa có → thêm dòng vào sổ */
export function syncRows(rows: LibRow[]): LinkRow[] {
  return rows.filter((r) => r.csvLine === undefined && r.prompt && r.file && (r.url || r.page)).map((r) => ({
    file: r.file, url: r.url, page: r.page, license: r.license,
    usedFor: [r.scene ? `${r.ep ?? ''} ${r.scene}`.trim() : '', r.usedFor ? r.usedFor.slice(0, 120) : ''].filter(Boolean).join(' · '),
    note: r.desc,
  }));
}

/** Tên file hợp lệ cho sổ (mã + đuôi) */
export const validFileName = (f: string) => /^[A-Za-z0-9][A-Za-z0-9_.-]*\.[a-z0-9]{2,5}$/i.test(f);

/** đuôi file thật để lưu: theo tên trong sổ; tiểu mục không đuôi thì theo URL; còn lại .jpg */
export function saveName(r: Pick<LibRow, 'file' | 'name' | 'url'>): string {
  if (r.file && /\.[a-z0-9]{2,5}$/i.test(r.file)) return r.file;
  let ext = '';
  try { ext = r.url ? path.extname(new URL(r.url).pathname).toLowerCase() : ''; } catch { /* bỏ */ }
  return r.name + (ext && mediaKind(ext) !== 'khac' ? ext : '.jpg');
}

export { parseCsv };
