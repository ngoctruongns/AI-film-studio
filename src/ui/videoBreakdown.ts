// 🎞 Phân tích video mẫu (2.0.0, 30/11/2026 — học từ ComfyReel "Shot breakdown"): chuột phải một video trong Explorer
// (hoặc lệnh "AI Film Studio: 🎞 Phân tích video mẫu…") → ffmpeg dò cắt cảnh + màn đen, đo từng shot, tách khung →
// hỏi trước (số shot, số khung, model) → AI xem khung + số đo → bảng shot theo mã cỡ / góc / máy của dự án + nhịp + bài học.
// Kết quả không tự ghi: mở bản đề xuất để xem, bấm "Ghi" mới vào file (videoBreakdown.outDir, mặc định 01_RESEARCH/video-mau/).
// Khung ảnh + prompt + câu trả lời ở .studio/runs/<id>/ (ngoài git).
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { coreContext, resolveRef } from '../core/context';
import { STUDIO_DIR } from '../core/config';
import { ChatImage, estimateCost } from '../core/providers';
import { RunRecord, newRunId, runPath, writeRun } from '../core/runs';
import { FramePick, Measured, breakdownDoc, breakdownSlug, buildBreakdownPrompt, clock, measureVideo, pickFrames, runFfmpeg } from '../core/videoBreakdown';
import { ModelRegistry } from './models';
import { Studio, openPreview } from './studio';

const VIDEO_EXT = ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'];
const STEP = 'phan-tich-video';

/** ffmpeg: setting aiFilmStudio.ffmpegPath → `ffmpeg` trên PATH → bản đi kèm imageio-ffmpeg (Python) nếu có */
export function findFfmpeg(studio: Studio): string {
  const conf = studio.settings.get<string>('ffmpegPath') || '';
  if (conf) return conf;
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  for (const d of (process.env.PATH ?? '').split(path.delimiter)) if (d && fs.existsSync(path.join(d, exe))) return path.join(d, exe);
  const lib = path.join(os.homedir(), '.local', 'lib');
  try {
    for (const py of fs.readdirSync(lib).filter((x) => /^python3/.test(x))) {
      const bin = path.join(lib, py, 'site-packages', 'imageio_ffmpeg', 'binaries');
      const f = fs.existsSync(bin) ? fs.readdirSync(bin).find((x) => /^ffmpeg/.test(x)) : undefined;
      if (f) return path.join(bin, f);
    }
  } catch {
    /* không có */
  }
  return 'ffmpeg';
}

export function registerVideoBreakdown(context: vscode.ExtensionContext, studio: Studio, models: ModelRegistry): void {
  context.subscriptions.push(vscode.commands.registerCommand('aiFilmStudio.analyzeVideo', (uri?: vscode.Uri) => analyzeVideo(studio, models, uri)));
}

async function analyzeVideo(studio: Studio, models: ModelRegistry, uri?: vscode.Uri): Promise<void> {
  const pm = studio.model;
  const root = studio.root;
  if (!pm || !root) return void vscode.window.showWarningMessage(studio.error ?? 'Chưa nạp dự án.');
  if (!uri) {
    const pick = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: 'Phân tích', filters: { Video: VIDEO_EXT }, defaultUri: vscode.Uri.file(root) });
    uri = pick?.[0];
  }
  if (!uri) return;
  const abs = uri.fsPath;
  const name = path.basename(abs);
  const cfg = pm.config.project.videoBreakdown ?? {};
  const ffmpeg = findFfmpeg(studio);

  // ① đo
  let measured: Measured;
  try {
    measured = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `🎞 ${name}: dò cắt cảnh bằng ffmpeg…` },
      () => measureVideo(ffmpeg, abs, cfg.threshold ?? 0.3));
  } catch (e: any) {
    const msg = String(e?.message ?? e);
    return void vscode.window.showErrorMessage(/ENOENT/.test(msg)
      ? 'Không thấy ffmpeg trên máy này — cài ffmpeg, hoặc đặt "aiFilmStudio.ffmpegPath" trong Settings.'
      : `Dò cắt cảnh lỗi: ${msg}`);
  }
  const live = measured.shots.filter((s) => !s.black);
  const frames = pickFrames(measured.shots, Math.max(4, Math.min(90, cfg.maxFrames ?? 40)));
  const m = models.forStep(STEP);
  const width = cfg.frameWidth ?? 512;
  const estTok = Math.round(frames.length * ((width * width * 9) / 16 / 750) + 4000);
  const cost = m ? estimateCost(m, estTok, 3000) : undefined;
  const sendLabel = m ? `✨ Gửi AI (${m.id})` : undefined;
  const onlyLabel = 'Chỉ ghi số đo';
  const choice = await vscode.window.showInformationMessage(
    `🎞 ${name}: ${clock(measured.duration)} · ${live.length} shot · ${measured.shots.length - live.length} đoạn màn đen.\n`
      + (m ? `Gửi ${frames.length} khung (${width} px) + số đo cho ${m.id} — ước ~${Math.round(estTok / 1000)}k token vào${cost !== undefined ? ` (~$${cost.toFixed(2)})` : ''}.` : 'Chưa có model AI — chỉ ghi được số đo.'),
    { modal: true, detail: 'Kết quả hiện ra để xem trước, bấm Ghi mới lưu vào file.' },
    ...(sendLabel ? [sendLabel] : []), onlyLabel,
  );
  if (!choice) return;

  const slug = breakdownSlug(name);
  const outDir = cfg.outDir ?? '01_RESEARCH/video-mau';
  const target = path.join(root, outDir, `${slug}.md`);
  const when = new Date().toLocaleDateString('vi-VN');
  const source = studio.inRepo(abs) ? studio.rel(abs) : abs.replace(os.homedir(), '~');
  let analysis: string | undefined;
  let rec: RunRecord | undefined;

  if (choice === sendLabel && m) {
    const provider = models.provider(m);
    const apiKey = await models.apiKey(m);
    if (provider.needsKey && !apiKey) return void vscode.window.showErrorMessage(`Model ${m.id} cần khóa API — mở Cài đặt AI để dán khóa.`);
    const note = (await vscode.window.showInputBox({ prompt: 'Muốn AI chú ý gì thêm? (bỏ trống = phân tích đủ mục)', placeHolder: 'vd. cách mở đầu bằng câu hỏi · nhịp trước tên phim · cách đặt chữ' })) ?? '';
    const id = newRunId(STEP, slug);
    const dir = runPath(root, id);
    fs.mkdirSync(dir, { recursive: true });
    const vocab = pm.config.project.sceneTable.suggest ?? {};
    const guides = (cfg.inputs ?? []).map((ref) => resolveRef(pm, ref, { root }, 'input')).filter((r) => r.text).map((r) => ({ rel: r.rel, text: r.text! }));
    const prompt = buildBreakdownPrompt({ video: name, measured, frames, vocab: { Cỡ: vocab['Cỡ'] ?? [], Góc: vocab['Góc'] ?? [], Máy: vocab['Máy'] ?? [] }, guides, note });
    const tplFile = cfg.prompt ? path.join(root, STUDIO_DIR, cfg.prompt) : undefined;
    const tpl = tplFile && fs.existsSync(tplFile) ? fs.readFileSync(tplFile, 'utf8') : '';
    const core = provider.loadsProjectInstructions ? '' : coreContext(pm);
    const system = [
      `Bạn phân tích ngôn ngữ điện ảnh của một video mẫu cho dự án phim "${pm.config.project.name}" trong tool AI Film Studio: xem các khung cắt từ từng shot cùng số đo ffmpeg, gán cỡ cảnh / góc / chuyển động máy theo mã của dự án, phân tích nhịp dựng, rút ra cách làm dùng được cho phim. Trả lời tiếng Việt, markdown, ngắn gọn.`,
      tpl,
      core ? `\n## LÕI DỰ ÁN\n${core}` : '',
    ].filter(Boolean).join('\n\n');
    rec = { id, step: STEP, target: name, modelId: m.id, provider: m.provider, machine: os.hostname(), startedAt: new Date().toISOString(), estInputTokens: estTok, status: 'running' };
    writeRun(root, rec, { 'prompt.md': `# SYSTEM\n\n${system}\n\n# PROMPT\n\n${prompt}` });
    try {
      const res = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `🎞 ${name}`, cancellable: true }, async (prog, tok) => {
        const images: ChatImage[] = [];
        for (let i = 0; i < frames.length; i++) {
          if (tok.isCancellationRequested) throw new Error('đã hủy');
          prog.report({ message: `tách khung ${i + 1}/${frames.length}…` });
          images.push(await grab(ffmpeg, abs, frames[i], i, width, dir));
        }
        const ac = new AbortController();
        tok.onCancellationRequested(() => ac.abort());
        prog.report({ message: `${m.id} đang xem ${images.length} khung…` });
        return provider.complete({ model: m, system, prompt, images, cwd: root, apiKey, signal: ac.signal, onProgress: (p) => prog.report({ message: `${m.id}: ${p}` }) });
      });
      analysis = res.text.trim();
      Object.assign(rec, { status: 'done', finishedAt: new Date().toISOString(), inputTokens: res.inputTokens, outputTokens: res.outputTokens, costUsd: res.costUsd, costReported: res.costReported });
      writeRun(root, rec, { 'answer.md': analysis });
    } catch (e: any) {
      Object.assign(rec, { status: 'error', finishedAt: new Date().toISOString(), error: String(e?.message ?? e) });
      writeRun(root, rec);
      return void vscode.window.showErrorMessage(`Phân tích video lỗi: ${e?.message ?? e}`);
    }
  }

  // ② xem trước → Ghi
  const doc = breakdownDoc({ video: name, source, when, model: analysis ? m?.id : undefined, measured, analysis });
  const proposal = rec ? runPath(root, rec.id, 'proposal.md') : path.join(root, STUDIO_DIR, 'runs', `video-mau_${slug}.md`);
  fs.mkdirSync(path.dirname(proposal), { recursive: true });
  fs.writeFileSync(proposal, doc, 'utf8');
  if (fs.existsSync(target)) await vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(target), vscode.Uri.file(proposal), `${path.basename(target)} ↔ bản phân tích mới`);
  else await openPreview(proposal);
  const rel = studio.rel(target);
  const ok = await vscode.window.showInformationMessage(`Ghi phân tích vào ${rel}?${fs.existsSync(target) ? ' (thay bản cũ)' : ''}`, 'Ghi', 'Bỏ');
  if (rec) {
    rec.status = ok === 'Ghi' ? 'applied' : 'discarded';
    rec.outputFile = ok === 'Ghi' ? rel : undefined;
    writeRun(root, rec);
  }
  if (ok !== 'Ghi') return;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, doc, 'utf8');
  await openPreview(target);
}

async function grab(ffmpeg: string, abs: string, f: FramePick, i: number, width: number, dir: string): Promise<ChatImage> {
  const file = path.join(dir, `k${String(i + 1).padStart(3, '0')}_shot${f.shot}.jpg`);
  await runFfmpeg(ffmpeg, ['-y', '-v', 'error', '-ss', f.t.toFixed(3), '-i', abs, '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '4', file], 120000);
  return { mime: 'image/jpeg', data: fs.readFileSync(file).toString('base64'), label: `Khung ${i + 1} · shot ${f.shot} · ${f.pos} · ${f.t.toFixed(2).replace('.', ',')} s` };
}
