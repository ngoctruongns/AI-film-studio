// 🎞 Phân tích video mẫu (2.0.0 — học từ ComfyReel "Shot breakdown", 30/11/2026): một trailer / đoạn phim mẫu →
// ffmpeg dò điểm cắt (scene score) + đoạn màn đen (blackdetect) → bảng shot đo bằng máy (giờ bắt đầu, độ dài) → tách 1–2 khung mỗi shot →
// AI có thị giác xem khung, gán cỡ cảnh / góc / chuyển động theo mã của dự án, phân tích nhịp dựng, rút bài học cho phim mình.
// Phần không vscode ở đây (kể cả chạy ffmpeg đo shot) — ui/videoBreakdown.ts tách khung, gọi AI, ghi file.
import { execFile } from 'child_process';
import * as path from 'path';

export interface VideoBreakdownConfig {
  /** thư mục ghi kết quả (tương đối gốc repo) — mặc định 01_RESEARCH/video-mau */
  outDir?: string;
  /** mẫu prompt trong .studio/ (luật riêng của dự án) */
  prompt?: string;
  /** hướng dẫn nạp kèm (ngôn ngữ điện ảnh…) */
  inputs?: import('./config').FileRef[];
  /** ngưỡng scene score của ffmpeg (0–1, mặc định 0.3 — thấp hơn = dò nhiều cắt hơn) */
  threshold?: number;
  /** trần số khung gửi AI (mặc định 40) */
  maxFrames?: number;
  /** bề ngang khung gửi AI, px (mặc định 512) */
  frameWidth?: number;
}

export interface BlackRun {
  start: number;
  end: number;
}

export interface Shot {
  /** số thứ tự 1… */
  n: number;
  start: number;
  end: number;
  /** gần như cả shot là màn đen */
  black: boolean;
}

export interface FramePick {
  shot: number;
  t: number;
  /** 'đầu' · 'cuối' · 'giữa' */
  pos: string;
}

export interface Measured {
  duration: number;
  shots: Shot[];
  blacks: BlackRun[];
}

/** "Duration: 00:02:31.04" trong stderr của ffmpeg */
export function parseDuration(stderr: string): number | undefined {
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : undefined;
}

/** pts_time của các khung showinfo in ra (= khung có scene score vượt ngưỡng) */
export function parseCuts(stderr: string): number[] {
  const out: number[] = [];
  for (const l of stderr.split(/\r?\n/)) {
    if (!/Parsed_showinfo/.test(l)) continue;
    const m = /pts_time:\s*(-?\d+(?:\.\d+)?)/.exec(l);
    if (m) out.push(Number(m[1]));
  }
  return out;
}

export function parseBlacks(stderr: string): BlackRun[] {
  const out: BlackRun[] = [];
  const re = /black_start:\s*(\d+(?:\.\d+)?)\s+black_end:\s*(\d+(?:\.\d+)?)/g;
  for (const m of stderr.matchAll(re)) out.push({ start: Number(m[1]), end: Number(m[2]) });
  return out;
}

/** Ranh giới shot = điểm cắt + hai mép đoạn màn đen; gộp ranh giới cách nhau < minGap s (chớp sáng, nhấp nháy) */
export function buildShots(duration: number, cuts: number[], blacks: BlackRun[], minGap = 0.25): Shot[] {
  const raw = [...cuts, ...blacks.flatMap((b) => [b.start, b.end])].filter((t) => t > minGap && t < duration - minGap).sort((a, b) => a - b);
  const bounds: number[] = [0];
  for (const t of raw) if (t - bounds[bounds.length - 1] >= minGap) bounds.push(t);
  bounds.push(duration);
  const shots: Shot[] = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const start = bounds[i], end = bounds[i + 1];
    const len = end - start;
    const covered = blacks.reduce((s, b) => s + Math.max(0, Math.min(end, b.end) - Math.max(start, b.start)), 0);
    shots.push({ n: i + 1, start, end, black: len > 0 && covered / len > 0.8 });
  }
  return shots;
}

/** Chọn khung: đủ trần thì 2 khung (¼ và ¾) cho shot ≥ 1 s để thấy chuyển động máy, shot ngắn 1 khung giữa;
 *  vượt trần thì 1 khung giữa mỗi shot; vẫn vượt thì rải đều theo shot. Shot màn đen không tách. */
export function pickFrames(shots: Shot[], maxFrames: number): FramePick[] {
  const live = shots.filter((s) => !s.black);
  const two = (s: Shot) => s.end - s.start >= 1;
  const mid = (s: Shot): FramePick => ({ shot: s.n, t: (s.start + s.end) / 2, pos: 'giữa' });
  const need2 = live.reduce((k, s) => k + (two(s) ? 2 : 1), 0);
  if (need2 <= maxFrames) {
    return live.flatMap((s) => {
      const len = s.end - s.start;
      return two(s) ? [{ shot: s.n, t: s.start + len * 0.25, pos: 'đầu' }, { shot: s.n, t: s.start + len * 0.75, pos: 'cuối' }] : [mid(s)];
    });
  }
  if (live.length <= maxFrames) return live.map(mid);
  const out: FramePick[] = [];
  for (let k = 0; k < maxFrames; k++) out.push(mid(live[Math.floor((k * live.length) / maxFrames)]));
  return out;
}

const fx = (t: number) => t.toFixed(2).replace('.', ',');
export const clock = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0').replace('.', ',')}`;

/** Số đo thuần máy: độ dài TB, trung vị, số shot màn đen, nhịp theo từng phần tư thời lượng */
export function measureSummary(m: Measured): string {
  const live = m.shots.filter((s) => !s.black);
  const lens = live.map((s) => s.end - s.start).sort((a, b) => a - b);
  const avg = lens.reduce((a, b) => a + b, 0) / (lens.length || 1);
  const med = lens.length ? lens[Math.floor(lens.length / 2)] : 0;
  const q = [0, 1, 2, 3].map((k) => {
    const a = (m.duration * k) / 4, b = (m.duration * (k + 1)) / 4;
    const inq = live.filter((s) => (s.start + s.end) / 2 >= a && (s.start + s.end) / 2 < b);
    const l = inq.reduce((x, s) => x + s.end - s.start, 0) / (inq.length || 1);
    return `${clock(a)}–${clock(b)}: ${inq.length} shot, TB ${fx(l)} s`;
  });
  return [
    `- Thời lượng: **${clock(m.duration)}** · ${live.length} shot (+ ${m.shots.length - live.length} đoạn màn đen) · độ dài shot TB **${fx(avg)} s**, trung vị ${fx(med)} s, ngắn nhất ${fx(lens[0] ?? 0)} s, dài nhất ${fx(lens[lens.length - 1] ?? 0)} s`,
    `- Nhịp theo phần tư thời lượng: ${q.join(' · ')}`,
  ].join('\n');
}

export function shotTable(m: Measured): string {
  const rows = m.shots.map((s) => `| ${s.n} | ${clock(s.start)} | ${fx(s.end - s.start)} | ${s.black ? '⬛ màn đen' : ''} |`);
  return ['| Shot | Bắt đầu | Giây | |', '|---|---|---|---|', ...rows].join('\n');
}

export interface BreakdownPromptInput {
  video: string;
  measured: Measured;
  frames: FramePick[];
  /** mã cỡ / góc / máy của dự án (sceneTable.suggest) */
  vocab: Record<string, string[]>;
  guides: { rel: string; text: string }[];
  note: string;
}

export function buildBreakdownPrompt(x: BreakdownPromptInput): string {
  const m = x.measured;
  const out: string[] = [];
  out.push(`# 🎞 PHÂN TÍCH VIDEO MẪU · \`${x.video}\``);
  out.push(`## Số đo bằng ffmpeg (chính xác — dùng nguyên, không ước lại)\n\n${measureSummary(m)}\n\n${shotTable(m)}`);
  out.push('Lưu ý: ffmpeg dò cắt theo độ khác giữa hai khung — có thể **sót** chuyển cảnh hòa tan / máy lia nhanh, hoặc **tách thừa** ở chớp lửa, nổ, đèn flash. Hai khung của một shot khác hẳn nhau thì nói rõ là có thể có cắt bị sót.');
  out.push(x.frames.length
    ? `## Khung ảnh gửi kèm\n\n${x.frames.length} khung, đặt ở đầu tin theo đúng thứ tự:\n${x.frames.map((f, i) => `${i + 1}. shot ${f.shot} · ${f.pos} · ${fx(f.t)} s`).join('\n')}${new Set(x.frames.map((f) => f.shot)).size < m.shots.filter((s) => !s.black).length ? '\n\n(Video nhiều shot — chỉ một phần shot có khung; shot không có khung ghi "—" ở các cột hình.)' : ''}`
    : '## Khung ảnh gửi kèm\n\nKhông có.');
  const voc = Object.entries(x.vocab).filter(([, v]) => v?.length);
  if (voc.length) out.push(`## Mã ngôn ngữ hình của dự án — dùng đúng các mã này\n\n${voc.map(([k, v]) => `- **${k}:** ${v.join(' · ')}`).join('\n')}`);
  if (x.guides.length) out.push(`## Hướng dẫn tham khảo\n\n${x.guides.map((g) => `<file path="${g.rel}">\n${g.text}\n</file>`).join('\n\n')}`);
  out.push(`## Người làm phim hỏi thêm\n\n${x.note.trim() || '(không — phân tích đủ các mục dưới đây)'}`);
  out.push([
    '## Cách trả lời (markdown, tiếng Việt, ngắn gọn)',
    '1. `## Bảng shot` — một bảng | Shot | Giây | Cỡ | Góc | Máy | Hình | Vai trò |. Giây lấy từ số đo. Cỡ / Góc / Máy dùng mã ở trên (chỉ mã, vd. `MS`, `HL`, `ĐẨY`); Máy suy từ hai khung đầu / cuối, không chắc ghi `?`. Hình: một câu thấy gì. Vai trò: shot này làm gì trong nhịp (mở thế giới, giới thiệu nhân vật, đặt mối đe dọa, dồn nhịp, đỉnh, nghỉ, tên phim…).',
    '2. `## Cấu trúc và nhịp` — chia video thành các nhịp (hồi) theo mốc thời gian; mỗi nhịp: dài bao lâu, shot TB bao nhiêu giây, cảm xúc, chuyển nhịp bằng gì (màn đen, cắt cứng, âm thanh giả định). Chỉ ra chỗ nhịp tăng tốc / chững lại.',
    '3. `## Kỹ thuật đáng học` — 3–6 gạch đầu dòng, mỗi dòng gắn với shot cụ thể (vd. "shot 12–15: …").',
    '4. `## Áp vào phim mình` — 3–5 gạch đầu dòng: dùng được gì cho phim của dự án (đúng đề tài, giới hạn clip AI ≥ 4 s rồi cắt khi dựng, không để AI sinh chữ). Không chép nội dung / nhân vật của video mẫu — chỉ học cách làm.',
    'Không nghe được âm thanh — đừng đoán lời thoại hay nhạc; chỉ nói về âm thanh khi suy ra được từ hình (màn đen, chữ trên hình).',
  ].join('\n'));
  return out.join('\n\n');
}

/** File kết quả: đầu file = số đo máy (sự thật) · thân = phân tích của AI */
export function breakdownDoc(x: { video: string; source: string; when: string; model?: string; measured: Measured; analysis?: string }): string {
  return [
    `# 🎞 Phân tích video mẫu — ${x.video}`,
    '',
    `> Nguồn: \`${x.source}\` · phân tích ${x.when}${x.model ? ` · AI: ${x.model}` : ''} · số đo shot: ffmpeg (scene + blackdetect).`,
    '> Video mẫu chỉ để **học cách làm** (nhịp, cỡ cảnh, chuyển động máy) — không chép nội dung, nhân vật, hình ảnh.',
    '',
    '## Số đo',
    '',
    measureSummary(x.measured),
    '',
    x.analysis?.trim() || '_(chỉ số đo — chưa gửi AI)_',
    '',
    '<details><summary>Bảng shot đo bằng máy</summary>',
    '',
    shotTable(x.measured),
    '',
    '</details>',
    '',
  ].join('\n');
}

export function breakdownSlug(name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .replace(/\.[a-z0-9]+$/i, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 60) || 'video';
}

export function runFfmpeg(cmd: string, args: string[], timeout = 600000): Promise<{ out: string; err: string }> {
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { timeout, maxBuffer: 64 << 20 }, (e, out, err) =>
      e ? reject(new Error(`${path.basename(cmd)}: ${(String(err) || e.message).slice(-500)}`)) : resolve({ out: String(out), err: String(err) })),
  );
}

/** Một lượt ffmpeg: thu nhỏ → blackdetect → chọn khung có scene score > ngưỡng → showinfo in thời điểm. Đọc luôn Duration. */
export async function measureVideo(ffmpeg: string, abs: string, threshold: number): Promise<Measured> {
  const vf = `scale=320:-2,blackdetect=d=0.15:pix_th=0.10,select='gt(scene\\,${threshold})',showinfo`;
  const { err } = await runFfmpeg(ffmpeg, ['-hide_banner', '-nostats', '-i', abs, '-vf', vf, '-an', '-f', 'null', '-']);
  const duration = parseDuration(err);
  if (!duration) throw new Error('không đọc được thời lượng video');
  const blacks = parseBlacks(err);
  return { duration, blacks, shots: buildShots(duration, parseCuts(err), blacks) };
}
