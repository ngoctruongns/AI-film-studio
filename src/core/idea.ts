// Bước ① Ý tưởng + phong cách: một file .md, mỗi ô của form là một mục "## <nhãn>".
// Sửa trong tool là chính; sửa tay cũng được — giữ nguyên các tiêu đề ##.
import * as fs from 'fs';
import * as path from 'path';
import { splitLines } from './markdown';

export interface IdeaField {
  /** tiêu đề mục ## trong file — cũng là nhãn ô trong form */
  label: string;
  /** text = ô chữ nhiều dòng · line = ô một dòng (vd. tên phim) · choice = chọn một (vẫn gõ được giá trị khác) */
  kind?: 'text' | 'line' | 'choice';
  choices?: string[];
  hint?: string;
  /** tên biến cho prompt AI: {{key}} = nội dung ô (vd. thoiLuong) — tool cũng đọc ô key 'thoiLuong' làm khung thời lượng tập */
  key?: string;
  /** nút ✨ Gợi ý cạnh ô: AI đọc các ô khác của form (kể cả chưa lưu) + kịch bản tóm tắt → danh sách phương án, bấm "Dùng" điền vào ô.
   *  true = prompt mặc định · { prompt: 'prompts/goi-y-ten-phim.md' } = mẫu riêng trong .studio/ · label = chữ trên nút */
  suggest?: boolean | { prompt?: string; label?: string; count?: number };
}

export interface IdeaConfig {
  file: string;
  title?: string;
  fields: IdeaField[];
}

/** mục ## → nội dung (đã cắt khoảng trắng đầu cuối) */
export function readIdea(text: string, cfg: IdeaConfig): Record<string, string> {
  const out: Record<string, string> = {};
  let cur: string | undefined;
  let buf: string[] = [];
  const flush = () => {
    if (cur !== undefined) out[cur] = buf.join('\n').trim();
  };
  for (const line of splitLines(text)) {
    const m = /^##\s+(.+?)\s*$/.exec(line);
    if (m && !line.startsWith('###')) {
      flush();
      cur = cfg.fields.find((f) => f.label.toLowerCase() === m[1].toLowerCase())?.label ?? m[1];
      buf = [];
    } else if (cur !== undefined) buf.push(line);
  }
  flush();
  return out;
}

/** Ghi lại file: mục có trong form thay nội dung, mục lạ (người tự thêm) giữ nguyên ở cuối. Phần đầu file (trước mục ## đầu) giữ nguyên. */
export function writeIdea(original: string | undefined, values: Record<string, string>, cfg: IdeaConfig): string {
  const lines = splitLines(original ?? '');
  const first = lines.findIndex((l) => /^##\s/.test(l) && !l.startsWith('###'));
  let head = (first >= 0 ? lines.slice(0, first) : lines).join('\n').trim();
  if (!head) head = `# ${cfg.title ?? 'Ý tưởng + phong cách'}`;   // hướng dẫn dùng tool ở 📖 Tài liệu hướng dẫn, không ghi vào file nội dung
  const old = readIdea(original ?? '', cfg);
  const known = new Set(cfg.fields.map((f) => f.label));
  const parts = [head];
  for (const f of cfg.fields) parts.push(`## ${f.label}\n\n${(values[f.label] ?? old[f.label] ?? '').trim()}`);
  for (const [k, v] of Object.entries(old)) if (!known.has(k)) parts.push(`## ${k}\n\n${v}`);
  return parts.join('\n\n') + '\n';
}

/** "15–20 phút" · "15-20′" · "20 phút" · "45'" · "1 giờ" → giây. Hai số = khung min–max; một số = trần. */
export function parseDuration(text: string): { min?: number; max?: number } {
  const t = (text ?? '').toLowerCase().replace(',', '.');
  const unit = /giờ|tiếng|\bh\b/.test(t) ? 3600 : /giây|\bs\b|″|"/.test(t) && !/phút|′|'/.test(t) ? 1 : 60;
  const n = [...t.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Math.round(Number(m[0]) * unit));
  if (!n.length) return {};
  if (n.length === 1) return { max: n[0] };
  return { min: Math.min(n[0], n[1]), max: Math.max(n[0], n[1]) };
}

/** Giá trị các ô có key trong file ý tưởng (đọc lại mỗi lần — file nhỏ) */
export function ideaVars(root: string, cfg: IdeaConfig | undefined): Record<string, string> {
  if (!cfg) return {};
  const f = path.join(root, cfg.file);
  const v = readIdea(fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '', cfg);
  const out: Record<string, string> = {};
  for (const x of cfg.fields) if (x.key) out[x.key] = (v[x.label] ?? '').trim();
  return out;
}

/** Khung thời lượng một tập: ô "thoiLuong" của form ① — chưa đặt thì dùng episodeCapSeconds (trần) của project.yaml */
export function episodeDuration(root: string, cfg: IdeaConfig | undefined, fallbackCap?: number): { text: string; min?: number; max?: number } {
  const text = ideaVars(root, cfg)['thoiLuong'] ?? '';
  const d = parseDuration(text);
  return { text, min: d.min, max: d.max ?? fallbackCap };
}

/** Mẫu prompt mặc định của nút ✨ Gợi ý (khi project không có file mẫu riêng). Biến: {{field}} {{form}} {{current}} {{synopsis}} {{request}} {{count}} */
export const DEFAULT_SUGGEST_PROMPT = `# ✨ GỢI Ý "{{field}}"

Tác giả đang điền form ① Ý tưởng + phong cách của dự án phim. Dựa vào **mọi thông tin đã nhập** dưới đây, đề xuất **{{count}} phương án** cho ô **{{field}}**.

## Form ① (các ô đã nhập)
{{form}}

## Kịch bản tóm tắt
{{synopsis}}

## Giá trị hiện tại của ô
{{current}}

## Yêu cầu thêm của tác giả
{{request}}

**Trả về đúng một danh sách đánh số, mỗi phương án một dòng, không gì khác:**
\`1. **<phương án>** — <một câu: vì sao hợp, gợi hướng phong cách / cảm xúc gì>\``;

export function suggestLabel(f: IdeaField): string {
  return (typeof f.suggest === 'object' && f.suggest.label) || `✨ Gợi ý ${f.label.toLowerCase()}`;
}

/** Ghép prompt gợi ý cho ô thứ k. values = giá trị theo nhãn (lấy từ form đang mở, kể cả chưa lưu). */
export function suggestPrompt(tpl: string | undefined, cfg: IdeaConfig, k: number, values: Record<string, string>, synopsis: string, request: string): string {
  const f = cfg.fields[k];
  const count = (typeof f.suggest === 'object' && f.suggest.count) || 8;
  const form = cfg.fields
    .filter((x, i) => i !== k)
    .map((x) => `### ${x.label}\n${(values[x.label] ?? '').trim() || '(trống)'}`)
    .join('\n\n');
  const vars: Record<string, string> = {
    field: f.label,
    count: String(count),
    form,
    current: (values[f.label] ?? '').trim() || '(trống)',
    synopsis: synopsis.trim() || '(chưa có)',
    request: request.trim() || '(không có)',
  };
  return (tpl || DEFAULT_SUGGEST_PROMPT).replace(/\{\{(\w+)\}\}/g, (all, x) => vars[x] ?? all);
}

/** Đọc danh sách AI trả về: "1. **Tên** — lý do" · "- Tên — lý do" · "1) Tên: lý do". Bỏ dòng không phải mục danh sách. */
export function parseSuggestions(text: string): { value: string; why: string }[] {
  const out: { value: string; why: string }[] = [];
  for (const raw of splitLines(text)) {
    const m = /^\s*(?:\d+[.)]|[-*•])\s+(.+)$/.exec(raw);
    if (!m) continue;
    const body = m[1].trim();
    let value: string, why: string;
    const b = /^\*\*(.+?)\*\*\s*(?:[—–:-]\s*)?(.*)$/.exec(body);
    if (b) [value, why] = [b[1], b[2]];
    else {
      const d = /^(.+?)\s+[—–]\s+(.*)$/.exec(body) ?? /^(.+?):\s+(.*)$/.exec(body);
      [value, why] = d ? [d[1], d[2]] : [body, ''];
    }
    value = value.replace(/^[*_"“]+|[*_"”]+$/g, '').trim();
    if (value) out.push({ value, why: why.trim() });
  }
  return out;
}
