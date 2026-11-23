// 🔁 Vòng sửa clip (⑩ Tạo video — Trường 20/11/2026, thay "Ghi kết quả" + "Ghi một lần sinh"):
// clip đặt vào thư mục media đúng mã → tách khung (ffmpeg) hoặc dán ảnh khung → nêu vấn đề → AI xem khung + prompt của cảnh,
// chỉ ra lỗi và viết lại TIỂU MỤC video → tác giả bấm "Áp vào" → tiểu mục trong <X>_prompt.md được thay. Phần thuần (không vscode) ở đây.
import { findSection } from './markdown';
import { splitScene } from './sceneParts';

export const PROPOSAL_OPEN = '<<<TIEU-MUC';
export const PROPOSAL_CLOSE = 'TIEU-MUC>>>';

export type Verdict = 'ĐẠT' | 'SỬA' | 'BỎ';

export interface ParsedReview {
  /** phần nhận xét (bỏ khối đề xuất) */
  analysis: string;
  verdict?: Verdict;
  /** tiểu mục video viết lại — bắt đầu bằng dòng "### …" */
  proposal?: string;
}

const STATUS_LEAD = /^(\s*(?:[✅❌⬜⏸⭐]️?\s*)*)/u;

/** tiêu đề tiểu mục bỏ dấu trạng thái đầu dòng — để so khớp */
export function bareTitle(title: string): string {
  return title.replace(/^#+\s*/, '').replace(STATUS_LEAD, '').trim();
}

export function parseReview(text: string): ParsedReview {
  const i = text.indexOf(PROPOSAL_OPEN);
  const j = i >= 0 ? text.indexOf(PROPOSAL_CLOSE, i) : -1;
  let proposal: string | undefined;
  let analysis = text;
  if (i >= 0 && j > i) {
    proposal = text.slice(i + PROPOSAL_OPEN.length, j).replace(/^\s*\n/, '').replace(/\s+$/, '');
    analysis = (text.slice(0, i) + text.slice(j + PROPOSAL_CLOSE.length)).replace(/\n{3,}/g, '\n\n').trim();
    if (!/^###\s/.test(proposal)) proposal = undefined;
  }
  const v = /Kết luận[^\n]*?\b(ĐẠT|SỬA|BỎ)\b/u.exec(analysis)?.[1] as Verdict | undefined;
  return { analysis, verdict: v, proposal };
}

/** Vị trí (dòng, tính từ 0) của tiểu mục `title` trong mục cảnh `scene` */
export function locateSubsection(fileText: string, scene: string, title: string): { start: number; end: number; title: string } | undefined {
  const sec = findSection(fileText, scene);
  if (!sec) return undefined;
  const sp = splitScene(sec.text);
  const want = bareTitle(title);
  const k = sp.parts.findIndex((p) => bareTitle(p.title) === want);
  if (k < 0) return undefined;
  const p = sp.parts[k];
  const start = sec.start + p.line;
  const end = sec.start + p.line + p.text.split('\n').length;   // không gồm dòng trống sau tiểu mục
  return { start, end, title: p.title };
}

/** Thay tiểu mục bằng bản AI viết lại. Tiêu đề mới bỏ dấu ✅ / ❌ (bản mới là bản chưa thử). */
export function replaceSubsection(fileText: string, scene: string, title: string, proposal: string): string | undefined {
  const loc = locateSubsection(fileText, scene, title);
  if (!loc) return undefined;
  const lines = fileText.split('\n');
  const level = /^(#+)/.exec(lines[loc.start])?.[1] ?? '###';
  const next = proposal.replace(/\s+$/, '').split('\n');
  next[0] = `${level} ${bareTitle(next[0])}`;
  lines.splice(loc.start, loc.end - loc.start, ...next);
  return lines.join('\n');
}

export interface ReviewPromptInput {
  scene: string;
  seconds?: number | string;
  sceneRow?: string;
  promptFile?: string;
  sceneSection?: string;
  partTitle?: string;
  frameLabels: string[];
  criteria: string[];
  guides: { rel: string; text: string }[];
  history: { role: 'user' | 'ai'; text: string }[];
  note: string;
}

export function buildReviewPrompt(x: ReviewPromptInput): string {
  const out: string[] = [];
  out.push(`# 🔁 ĐÁNH GIÁ CLIP → SỬA PROMPT VIDEO · cảnh ${x.scene}${x.seconds ? ` · ${x.seconds} s` : ''}`);
  if (x.sceneRow) out.push(`## Cảnh trong bảng phân cảnh\n\n${x.sceneRow}`);
  out.push(x.sceneSection
    ? `## Mục prompt của cảnh — \`${x.promptFile ?? ''}\`\n\n${x.sceneSection}`
    : `## Mục prompt của cảnh\n\n(chưa có mục ${x.scene} trong file prompt)`);
  out.push(`## Tiểu mục video đang đánh giá\n\n${x.partTitle ? `### ${bareTitle(x.partTitle)}` : '(chưa chọn — đánh giá theo tiểu mục video đầu tiên)'}`);
  out.push(x.frameLabels.length
    ? `## Khung ảnh gửi kèm\n\n${x.frameLabels.length} khung, đặt ở đầu tin này theo đúng thứ tự dưới đây:\n${x.frameLabels.map((l, i) => `${i + 1}. ${l}`).join('\n')}`
    : '## Khung ảnh gửi kèm\n\nKhông có — chỉ dựa vào mô tả của tác giả.');
  if (x.criteria.length) out.push(`## Tiêu chí soát\n\n${x.criteria.map((c) => `- ${c}`).join('\n')}`);
  if (x.guides.length) out.push(`## Hướng dẫn tham khảo\n\n${x.guides.map((g) => `<file path="${g.rel}">\n${g.text}\n</file>`).join('\n\n')}`);
  if (x.history.length) out.push(`## Các lượt trước của vòng sửa này\n\n${x.history.map((t) => `**${t.role === 'user' ? 'Tác giả' : 'AI'}:** ${t.text}`).join('\n\n')}`);
  out.push(`## Tác giả nêu\n\n${x.note.trim() || '(không nêu gì thêm — tự soát theo tiêu chí và câu "Chấm" của tiểu mục)'}`);
  out.push([
    '## Cách trả lời',
    '1. `## Nhận xét` — mỗi vấn đề một dòng: thấy ở khung nào → vì sao (câu nào trong prompt / ảnh nạp / giới hạn model) → sửa gì. Khung không cho thấy được (chuyển động giữa hai khung, âm thanh) thì nói rõ là chưa soát được.',
    '2. Một dòng `## Kết luận: ĐẠT` hoặc `SỬA` hoặc `BỎ`.',
    `3. Nếu SỬA: viết lại TOÀN BỘ tiểu mục video đang đánh giá — giữ dòng tiêu đề \`### …\`, các dòng **Cách** / **Nạp** / **Cài đặt**, khối \`\`\` prompt, dòng Chấm — đặt giữa hai dòng \`${PROPOSAL_OPEN}\` và \`${PROPOSAL_CLOSE}\`. Giữ đúng quy ước của file prompt. Chỉ sửa chỗ gây lỗi, không viết lại phần đang đạt.`,
    '4. Lỗi gốc ở khung đầu (ảnh ⑨) hay ảnh tham chiếu thì nói rõ ảnh nào cần làm lại và sửa gì — không viết lại tiểu mục ảnh.',
  ].join('\n'));
  return out.join('\n\n');
}
