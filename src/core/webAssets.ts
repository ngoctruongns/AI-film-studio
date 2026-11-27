// 🌐 Ảnh mạng (tài nguyên tải từ mạng) — 1.9.2: đọc tiểu mục "### Ảnh mạng k · `EP00_A01_W3` — …" thành một dòng bảng,
// link lấy từ dòng "- `EP00_A01_W3.jpg` · <url> · trang: <url>" của tiểu mục hoặc từ sổ link CSV (01_RESEARCH/tai-nguyen-mang.csv);
// tool tự tải về thư mục tài nguyên (mặc định 99_INBOX/tai-nguyen-mang/, gitignore) — cùng chỗ script tai_tai_nguyen.py ghi.
import * as fs from 'fs';
import * as https from 'https';
import * as http from 'http';
import * as path from 'path';
import { splitLines } from './markdown';

export interface WebAssetConfig {
  /** sổ link CSV (cột ten_file, url_tai, trang_nguon, quyen, dung_cho, ghi_chu) */
  registry?: string;
  /** thư mục file tải về (tương đối gốc dự án) */
  dir?: string;
  /** ảnh Commons Special:FilePath lấy bản rộng tối đa (px) — 0 = bản gốc */
  maxWidth?: number;
}
export const WEB_DEFAULTS = { registry: '01_RESEARCH/tai-nguyen-mang.csv', dir: '99_INBOX/tai-nguyen-mang', maxWidth: 4000 };

export interface LinkRow { file: string; url?: string; page?: string; license?: string; usedFor?: string; note?: string }

/** CSV đơn giản có ngoặc kép (RFC 4180) */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

export function readLinkRegistry(text: string): LinkRow[] {
  const [head, ...rows] = parseCsv(text);
  if (!head) return [];
  const ix = (n: string) => head.findIndex((h) => h.trim() === n);
  const [f, u, p, l, d, g] = ['ten_file', 'url_tai', 'trang_nguon', 'quyen', 'dung_cho', 'ghi_chu'].map(ix);
  return rows.map((r) => ({ file: (r[f] ?? '').trim(), url: r[u]?.trim() || undefined, page: r[p]?.trim() || undefined, license: r[l]?.trim() || undefined, usedFor: r[d]?.trim() || undefined, note: r[g]?.trim() || undefined }));
}

export interface WebFile { name: string; file?: string; url?: string; page?: string; license?: string }
export interface WebPart {
  /** mã trong tiêu đề (EP00_A01_W3) */
  code: string;
  desc: string;
  /** các file tiểu mục này cần tải (thường 1; có tiểu mục gom cả nhóm) */
  files: WebFile[];
  fields: Record<string, string>;
}

const FIELD_RE = /^\*\*([^*:]+):\*\*\s*(.*)$/;
const FILE_LINE = /^\s*-\s*`([A-Za-z0-9_.-]+)`\s*·\s*(\S+)(?:\s*·\s*trang:\s*(\S+))?/;

/** Tiểu mục ảnh mạng → mã, mô tả, file + link, các trường **Nguồn:** **Dùng cho:** **Sửa:** … */
export function parseWebPart(title: string, body: string, registry: LinkRow[] = []): WebPart {
  const code = /`([A-Za-z0-9_]+)`/.exec(title)?.[1] ?? '';
  const desc = title.split(/\s[—–]\s/).slice(1).join(' — ').trim();
  const fields: Record<string, string> = {};
  const files: WebFile[] = [];
  let cur: string | undefined;
  for (const l of splitLines(body)) {
    const fl = FILE_LINE.exec(l);
    if (fl) {
      files.push({ name: fl[1].replace(/\.[a-z0-9]+$/i, ''), file: fl[1], url: /^https?:/.test(fl[2]) ? fl[2] : undefined, page: fl[3] });
      continue;
    }
    const m = FIELD_RE.exec(l.trim());
    if (m) { cur = m[1].trim(); fields[cur] = m[2].trim(); }
    else if (cur && l.trim() && !l.startsWith('#')) fields[cur] += ' ' + l.trim();
  }
  // chỉ giữ file của chính mã này (dòng "Tải" có thể liệt kê cả nhóm); không có dòng nào → lấy từ sổ link
  let own = files.filter((x) => x.name === code);
  if (!own.length && code) own = [{ name: code }];
  for (const x of own) {
    const r = registry.find((k) => k.file.replace(/\.[a-z0-9]+$/i, '') === x.name);
    // sổ CSV là gốc (1.9.3): có link trong sổ thì thắng dòng Tải của tiểu mục
    if (r) Object.assign(x, { file: r.file || x.file, url: r.url ?? x.url, page: r.page ?? x.page, license: r.license });
  }
  return { code, desc, files: own, fields };
}

/** URL tải thật: Commons Special:FilePath → thêm ?width= để khỏi kéo bản 7–11 nghìn px */
export function downloadUrl(url: string, maxWidth = WEB_DEFAULTS.maxWidth): string {
  if (maxWidth && /commons\.wikimedia\.org\/wiki\/Special:FilePath\//.test(url) && !/[?&]width=/.test(url)) return url + (url.includes('?') ? '&' : '?') + 'width=' + maxWidth;
  return url;
}

/** Tải một file (theo redirect, User-Agent theo yêu cầu Wikimedia). Ghi file tạm rồi đổi tên — lỗi giữa chừng không để lại file hỏng. */
export function downloadFile(url: string, dest: string, opts: { userAgent?: string; timeoutMs?: number; redirects?: number } = {}): Promise<number> {
  const ua = opts.userAgent ?? 'AI-Film-Studio/1.9 (non-commercial film research)';
  return new Promise((resolve, reject) => {
    const get = (u: string, left: number) => {
      const lib = u.startsWith('https:') ? https : http;
      const req = lib.get(u, { headers: { 'User-Agent': ua } }, (res) => {
        const code = res.statusCode ?? 0;
        if (code >= 300 && code < 400 && res.headers.location) {
          res.resume();
          if (left <= 0) return reject(new Error('quá nhiều lần chuyển hướng'));
          return get(new URL(res.headers.location, u).toString(), left - 1);
        }
        if (code !== 200) { res.resume(); return reject(new Error(`HTTP ${code}`)); }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const tmp = dest + '.part';
        const out = fs.createWriteStream(tmp);
        let n = 0;
        res.on('data', (c: Buffer) => { n += c.length; });
        res.pipe(out);
        out.on('finish', () => out.close(() => { fs.renameSync(tmp, dest); resolve(n); }));
        out.on('error', (e) => { try { fs.unlinkSync(tmp); } catch { /* bỏ */ } reject(e); });
      });
      req.setTimeout(opts.timeoutMs ?? 60000, () => req.destroy(new Error('hết giờ chờ')));
      req.on('error', reject);
    };
    get(url, opts.redirects ?? 5);
  });
}
