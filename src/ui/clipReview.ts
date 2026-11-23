// 🔁 Vòng sửa clip ở ⑩ Tạo video của tab cảnh (Trường 20/11/2026 — thay "Ghi kết quả" + "Ghi một lần sinh"):
// ① clip đặt vào thư mục media đúng tên tool chỉ → ② tách khung bằng ffmpeg, hoặc dán / kéo thả / chọn ảnh khung →
// ③ nêu vấn đề (tùy chọn) → ✨ AI xem khung + prompt của cảnh → nhận xét + tiểu mục video viết lại → ④ "Áp vào" thay tiểu mục trong <X>_prompt.md.
// Hỏi tiếp được nhiều lượt (giữ lịch sử). Log + khung ảnh ở .studio/runs/review/<tập>_<cảnh>/ (ngoài git).
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { bareTitle, buildReviewPrompt, parseReview, replaceSubsection, locateSubsection, Verdict } from '../core/clipReview';
import { coreContext, resolveRef } from '../core/context';
import { STUDIO_DIR } from '../core/config';
import { findSection } from '../core/markdown';
import { ChatImage } from '../core/providers';
import { ModelRegistry } from './models';
import { Studio } from './studio';
import { renderMarkdown } from './webview';

export interface ReviewContext {
  show: boolean;
  ep?: string;
  scene?: string;
  seconds?: number | string;
  /** file prompt của phân đoạn (tuyệt đối) */
  promptFile?: string;
  /** dòng của cảnh trong bảng phân cảnh (markdown) */
  sceneRow?: string;
  /** clip _V của cảnh trong thư mục media */
  videos: { name: string; abs: string }[];
  /** thư mục + tên file kế tiếp tool chỉ định cho clip mới */
  dest?: { dir: string; name: string };
}

interface Frame {
  /** đường dẫn tương đối trong thư mục review của cảnh */
  file: string;
  label: string;
}

interface Turn {
  role: 'user' | 'ai' | 'error';
  text: string;
  at: string;
  model?: string;
  frames?: string[];
  part?: string;
  verdict?: Verdict;
  proposal?: string;
  applied?: string;
}

interface ReviewState {
  frames: Frame[];
  turns: Turn[];
  part?: string;
}

const IMG_EXT: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const MAX_HISTORY = 6;

export class ClipReviewController {
  static models?: ModelRegistry;
  private st: ReviewState = { frames: [], turns: [] };
  private loadedKey?: string;
  private busy = '';
  private abort?: AbortController;
  private modelId?: string;
  private htmlCache = new Map<string, string>();

  constructor(
    private studio: Studio,
    private webview: vscode.Webview,
    private ctx: () => ReviewContext,
    /** danh sách tiểu mục video của cảnh (tiêu đề + trạng thái) */
    private parts: () => { title: string; status: string }[],
  ) {}

  // ------------------------------------------------------------------ lưu trữ
  private key(c: ReviewContext): string | undefined {
    return c.ep && c.scene ? `${c.ep}_${c.scene}` : undefined;
  }
  private dir(key: string): string {
    return path.join(this.studio.root ?? '.', STUDIO_DIR, 'runs', 'review', key);
  }
  private load(key: string): void {
    if (this.loadedKey === key) return;
    this.loadedKey = key;
    this.htmlCache.clear();
    try {
      this.st = JSON.parse(fs.readFileSync(path.join(this.dir(key), 'log.json'), 'utf8'));
      this.st.frames = (this.st.frames ?? []).filter((f) => fs.existsSync(path.join(this.dir(key), f.file)));
      this.st.turns ??= [];
    } catch {
      this.st = { frames: [], turns: [] };
    }
  }
  private save(): void {
    if (!this.loadedKey) return;
    fs.mkdirSync(this.dir(this.loadedKey), { recursive: true });
    fs.writeFileSync(path.join(this.dir(this.loadedKey), 'log.json'), JSON.stringify(this.st, null, 1), 'utf8');
  }

  // ------------------------------------------------------------------ vẽ
  async render(): Promise<void> {
    const c = this.ctx();
    const key = this.key(c);
    if (!c.show || !key) return void this.webview.postMessage({ type: 'review', show: false });
    this.load(key);
    const reg = ClipReviewController.models;
    const models = reg?.list().map((m) => ({ id: m.id, title: m.title ?? m.id })) ?? [];
    const model = this.modelId ?? reg?.forStep('danh-gia-clip')?.id ?? models[0]?.id;
    const parts = this.parts();
    if (!this.st.part || !parts.some((p) => bareTitle(p.title) === bareTitle(this.st.part!))) this.st.part = parts.find((p) => p.status !== 'dropped')?.title ?? parts[0]?.title;
    const d = this.dir(key);
    const turns: string[] = [];
    for (let i = 0; i < this.st.turns.length; i++) {
      const t = this.st.turns[i];
      const ck = `${i}|${t.applied ?? ''}|${t.text.length}`;
      let h = this.htmlCache.get(ck);
      if (h === undefined) {
        const body = t.role === 'error' ? `> ❌ ${t.text}` : t.text;
        h = await renderMarkdown(this.studio, body, path.join(this.studio.root ?? '.', 'x.md'));
        this.htmlCache.set(ck, h);
      }
      turns.push(JSON.stringify({ i, role: t.role, at: t.at, model: t.model, frames: t.frames?.length ?? 0, part: t.part, verdict: t.verdict, hasProposal: !!t.proposal, applied: t.applied, html: h }));
    }
    this.webview.postMessage({
      type: 'review',
      show: true,
      scene: c.scene,
      dest: c.dest,
      videos: c.videos,
      frames: this.st.frames.map((f) => ({ label: f.label, src: this.webview.asWebviewUri(vscode.Uri.file(path.join(d, f.file))).toString() })),
      parts: parts.map((p) => ({ title: p.title, status: p.status })),
      part: this.st.part,
      turns: turns.map((x) => JSON.parse(x)),
      busy: this.busy,
      models,
      model,
    });
  }

  // ------------------------------------------------------------------ tin nhắn
  async onMessage(m: any): Promise<void> {
    const c = this.ctx();
    const key = this.key(c);
    if (!key) return;
    this.load(key);
    switch (m.type) {
      case 'rvReady':
        return this.render();
      case 'rvModel':
        this.modelId = String(m.id);
        return;
      case 'rvPart':
        this.st.part = String(m.title ?? '');
        this.save();
        return this.render();
      case 'rvAddImage':
        this.addDataUrl(String(m.data ?? ''), String(m.name ?? ''));
        this.save();
        return this.render();
      case 'rvPickImages': {
        const picks = await vscode.window.showOpenDialog({ canSelectMany: true, openLabel: 'Thêm khung', filters: { 'Ảnh': ['png', 'jpg', 'jpeg', 'webp'] } });
        for (const u of picks ?? []) this.addFile(u.fsPath, path.basename(u.fsPath));
        this.save();
        return this.render();
      }
      case 'rvExtract':
        return this.extract(String(m.abs ?? ''));
      case 'rvRemove': {
        const f = this.st.frames.splice(Number(m.i), 1)[0];
        if (f) fs.rmSync(path.join(this.dir(key), f.file), { force: true });
        this.save();
        return this.render();
      }
      case 'rvClearFrames':
        for (const f of this.st.frames) fs.rmSync(path.join(this.dir(key), f.file), { force: true });
        this.st.frames = [];
        this.save();
        return this.render();
      case 'rvRevealDest': {
        if (!c.dest) return;
        fs.mkdirSync(c.dest.dir, { recursive: true });
        await vscode.env.clipboard.writeText(c.dest.name);
        vscode.window.showInformationMessage(`Đã chép tên "${c.dest.name}" — đặt clip vào ${c.dest.dir}`);
        return void vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(c.dest.dir));
      }
      case 'rvOpen':
        return void vscode.env.openExternal(vscode.Uri.file(String(m.abs)));
      case 'rvSend':
        return this.send(String(m.text ?? ''), m.model ? String(m.model) : undefined);
      case 'rvStop':
        this.abort?.abort();
        return;
      case 'rvClear':
        this.st.turns = [];
        this.htmlCache.clear();
        this.save();
        return this.render();
      case 'rvCopy': {
        const md = this.st.turns.map((t) => `### ${t.role === 'user' ? '🧑 Tác giả' : t.role === 'ai' ? `✨ AI · ${t.model ?? ''}` : '❌'} *(${t.at})*\n\n${t.text}${t.proposal ? `\n\n${t.proposal}` : ''}`).join('\n\n---\n\n');
        await vscode.env.clipboard.writeText(md);
        return void vscode.window.showInformationMessage(`Đã chép log vòng sửa (${md.length} ký tự).`);
      }
      case 'rvApply':
        return this.apply(Number(m.i));
      case 'rvDiff':
        return this.diff(Number(m.i));
    }
  }

  // ------------------------------------------------------------------ khung ảnh
  private addDataUrl(data: string, name: string): void {
    const mm = /^data:(image\/[\w+.-]+);base64,(.*)$/s.exec(data);
    if (!mm || !this.loadedKey) return;
    const ext = mm[1] === 'image/jpeg' ? '.jpg' : mm[1] === 'image/webp' ? '.webp' : '.png';
    const file = `dan_${Date.now()}_${this.st.frames.length + 1}${ext}`;
    fs.mkdirSync(this.dir(this.loadedKey), { recursive: true });
    fs.writeFileSync(path.join(this.dir(this.loadedKey), file), Buffer.from(mm[2], 'base64'));
    this.st.frames.push({ file, label: name && !/^image\.\w+$/i.test(name) ? `ảnh dán · ${name}` : `ảnh dán ${this.st.frames.length + 1}` });
  }

  private addFile(abs: string, label: string): void {
    const ext = path.extname(abs).toLowerCase();
    if (!IMG_EXT[ext] || !this.loadedKey) return;
    const file = `chon_${Date.now()}_${this.st.frames.length + 1}${ext}`;
    fs.mkdirSync(this.dir(this.loadedKey), { recursive: true });
    fs.copyFileSync(abs, path.join(this.dir(this.loadedKey), file));
    this.st.frames.push({ file, label });
  }

  private ffmpeg(): { ffmpeg: string; ffprobe: string } {
    const conf = this.studio.settings.get<string>('ffmpegPath') || '';
    if (!conf) return { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' };
    const dir = path.dirname(conf);
    const probe = path.join(dir, path.basename(conf).replace(/ffmpeg/i, 'ffprobe'));
    return { ffmpeg: conf, ffprobe: probe };
  }

  private run(cmd: string, args: string[]): Promise<string> {
    return new Promise((resolve, reject) =>
      execFile(cmd, args, { timeout: 120000, maxBuffer: 1 << 20 }, (e, out, err) => (e ? reject(new Error(`${path.basename(cmd)}: ${(err || e.message).toString().slice(-400)}`)) : resolve(String(out)))),
    );
  }

  /** Tách N khung rải đều (giữa từng khoảng) từ clip, thu chiều ngang về `width` px cho rẻ token */
  private async extract(abs: string): Promise<void> {
    if (!abs || !fs.existsSync(abs) || !this.loadedKey) return;
    const cfg = this.studio.config?.project.clipReview ?? {};
    const n = Math.max(1, Math.min(24, cfg.frames ?? 8));
    const width = cfg.frameWidth ?? 768;
    const { ffmpeg, ffprobe } = this.ffmpeg();
    const vname = path.basename(abs, path.extname(abs));
    this.busy = `⏳ tách ${n} khung từ ${vname}…`;
    await this.render();
    try {
      let dur = 0;
      try {
        dur = Number((await this.run(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', abs])).trim());
      } catch {
        dur = 0;
      }
      if (!(dur > 0)) dur = 5;
      const d = this.dir(this.loadedKey);
      fs.mkdirSync(d, { recursive: true });
      for (let i = 0; i < n; i++) {
        const t = (dur * (i + 0.5)) / n;
        const file = `${vname}_k${String(i + 1).padStart(2, '0')}.jpg`;
        await this.run(ffmpeg, ['-y', '-v', 'error', '-ss', t.toFixed(2), '-i', abs, '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '3', path.join(d, file)]);
        this.st.frames = this.st.frames.filter((f) => f.file !== file);
        this.st.frames.push({ file, label: `${vname} · ${t.toFixed(1).replace('.', ',')} s` });
      }
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      vscode.window.showErrorMessage(/ENOENT/.test(msg)
        ? 'Không thấy ffmpeg trên máy này — cài ffmpeg (hoặc đặt "aiFilmStudio.ffmpegPath" trong Settings), hoặc dán / chọn ảnh khung thay thế.'
        : `Tách khung lỗi: ${msg}`);
    } finally {
      this.busy = '';
      this.save();
      await this.render();
    }
  }

  // ------------------------------------------------------------------ AI
  private async send(note: string, modelId?: string): Promise<void> {
    if (this.busy) return;
    const c = this.ctx();
    const reg = ClipReviewController.models;
    const pm = this.studio.model;
    const m = reg && ((modelId && reg.get(modelId)) || reg.forStep('danh-gia-clip'));
    if (!reg || !m || !pm || !c.scene) return void vscode.window.showWarningMessage('Chưa có model AI — mở ⚙ Cài đặt AI.');
    if (!note.trim() && !this.st.frames.length) return void vscode.window.showWarningMessage('Chưa có khung ảnh nào và chưa nêu vấn đề — tách khung / dán ảnh, hoặc gõ vấn đề bạn thấy.');
    this.modelId = m.id;
    const provider = reg.provider(m);
    const apiKey = await reg.apiKey(m);
    if (provider.needsKey && !apiKey) return void vscode.window.showErrorMessage(`Model ${m.id} cần khóa API — mở Cài đặt AI để dán khóa.`);

    const cfg = pm.config.project.clipReview ?? {};
    const fileText = c.promptFile && fs.existsSync(c.promptFile) ? fs.readFileSync(c.promptFile, 'utf8') : '';
    const sec = fileText ? locateSubsection(fileText, c.scene, this.st.part ?? '') : undefined;
    const sceneSection = fileText ? findSection(fileText, c.scene)?.text : undefined;
    const guides = (cfg.inputs ?? []).map((ref) => resolveRef(pm, ref, { root: pm.config.root }, 'input')).filter((r) => r.text).map((r) => ({ rel: r.rel, text: r.text! }));
    const history = this.st.turns.filter((t) => t.role !== 'error').slice(-MAX_HISTORY * 2).map((t) => ({ role: t.role as 'user' | 'ai', text: t.role === 'ai' && t.proposal ? `${t.text}\n\n(đã đề xuất tiểu mục viết lại${t.applied ? ', tác giả đã áp vào file' : ''})` : t.text }));
    const d = this.dir(this.loadedKey!);
    const images: ChatImage[] = this.st.frames.map((f, i) => ({
      mime: IMG_EXT[path.extname(f.file).toLowerCase()] ?? 'image/png',
      data: fs.readFileSync(path.join(d, f.file)).toString('base64'),
      label: `Khung ${i + 1} · ${f.label}`,
    }));
    const prompt = buildReviewPrompt({
      scene: c.scene, seconds: c.seconds, sceneRow: c.sceneRow, promptFile: c.promptFile ? this.studio.rel(c.promptFile) : undefined,
      sceneSection, partTitle: sec?.title ?? this.st.part, frameLabels: this.st.frames.map((f) => f.label),
      criteria: cfg.criteria ?? pm.config.project.attemptLog?.criteria ?? [], guides, history, note,
    });
    const tplFile = cfg.prompt ? path.join(pm.config.root, STUDIO_DIR, cfg.prompt) : undefined;
    const tpl = tplFile && fs.existsSync(tplFile) ? fs.readFileSync(tplFile, 'utf8') : '';
    const core = provider.loadsProjectInstructions ? '' : coreContext(pm);
    const system = [
      `Bạn soát clip video AI của dự án phim "${pm.config.project.name}" trong tool AI Film Studio: xem các khung cắt từ clip, đối chiếu với prompt đã dùng, chỉ ra lỗi và viết lại tiểu mục prompt video. Trả lời tiếng Việt, markdown, ngắn gọn.`,
      tpl,
      core ? `\n## LÕI DỰ ÁN\n${core}` : '',
    ].filter(Boolean).join('\n\n');

    this.st.turns.push({ role: 'user', text: note.trim() || `*(gửi ${images.length} khung — tự soát)*`, at: new Date().toLocaleString('vi-VN'), frames: this.st.frames.map((f) => f.label), part: this.st.part });
    this.save();
    this.abort = new AbortController();
    this.busy = `⏳ ${m.id} đang xem ${images.length} khung…`;
    await this.render();
    try {
      const res = await provider.complete({
        model: m, system, prompt, images, cwd: this.studio.root!, apiKey, signal: this.abort.signal,
        onProgress: (p) => {
          this.busy = `⏳ ${m.id}: ${p}`;
          void this.render();
        },
      });
      const r = parseReview(res.text.trim());
      this.st.turns.push({ role: 'ai', text: r.analysis, at: new Date().toLocaleString('vi-VN'), model: m.id, part: this.st.part, verdict: r.verdict, proposal: r.proposal });
    } catch (e: any) {
      this.st.turns.push({ role: 'error', text: String(e?.message ?? e), at: new Date().toLocaleString('vi-VN') });
    } finally {
      this.abort = undefined;
      this.busy = '';
      this.save();
      await this.render();
    }
  }

  /** Thay tiểu mục video trong file prompt bằng bản AI viết lại */
  private async apply(i: number): Promise<void> {
    const t = this.st.turns[i];
    const c = this.ctx();
    if (!t?.proposal || !c.promptFile || !c.scene) return;
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === c.promptFile);
    if (doc?.isDirty) return void vscode.window.showWarningMessage(`${path.basename(c.promptFile)} đang có thay đổi chưa lưu — lưu trước.`);
    const cur = fs.readFileSync(c.promptFile, 'utf8');
    const title = t.part ?? this.st.part ?? '';
    const loc = locateSubsection(cur, c.scene, title);
    if (loc && /^#+\s*✅/u.test(cur.split('\n')[loc.start] ?? '')) {
      const ok = await vscode.window.showWarningMessage(`Tiểu mục "${bareTitle(title)}" đang ✅ đạt. Vẫn thay bằng bản mới (bỏ dấu ✅)?`, { modal: true }, 'Thay');
      if (ok !== 'Thay') return;
    }
    const next = replaceSubsection(cur, c.scene, title, t.proposal);
    if (next === undefined) return void vscode.window.showErrorMessage(`Không thấy tiểu mục "${bareTitle(title)}" trong mục ${c.scene} của ${path.basename(c.promptFile)} — tiêu đề đã đổi? Dùng "Xem khác biệt" rồi chép tay.`);
    fs.writeFileSync(c.promptFile, next, 'utf8');
    t.applied = new Date().toLocaleString('vi-VN');
    if (t.proposal) this.st.part = `${bareTitle(t.proposal.split('\n')[0])}`;
    this.save();
    vscode.window.showInformationMessage(`Đã thay tiểu mục video của ${c.scene} trong ${this.studio.rel(c.promptFile)} — sinh lại clip rồi đưa khung mới vào vòng sửa.`);
    this.studio.refresh();
    await this.render();
  }

  private async diff(i: number): Promise<void> {
    const t = this.st.turns[i];
    const c = this.ctx();
    if (!t?.proposal || !c.promptFile || !c.scene || !this.loadedKey) return;
    const cur = fs.readFileSync(c.promptFile, 'utf8');
    const loc = locateSubsection(cur, c.scene, t.part ?? this.st.part ?? '');
    const old = loc ? cur.split('\n').slice(loc.start, loc.end).join('\n') : '(không thấy tiểu mục hiện tại)';
    const d = this.dir(this.loadedKey);
    fs.mkdirSync(d, { recursive: true });
    const a = path.join(d, 'hien-tai.md');
    const b = path.join(d, `de-xuat-${i}.md`);
    fs.writeFileSync(a, old + '\n', 'utf8');
    fs.writeFileSync(b, t.proposal + '\n', 'utf8');
    await vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(a), vscode.Uri.file(b), `${c.scene}: tiểu mục hiện tại ↔ AI đề xuất`);
  }
}

/** HTML khung vòng sửa — đặt dưới mục Media của ⑩ */
export const REVIEW_BODY = `
<div id="review" hidden style="margin-top:16px">
<h2>🔁 Đánh giá clip → sửa prompt <span class="muted">— đặt clip vào đúng chỗ, tách khung (hoặc dán ảnh khung), nêu vấn đề; AI xem khung + prompt của cảnh, chỉ lỗi và viết lại tiểu mục video — bấm <b>Áp vào</b> để thay trong file prompt, sinh lại clip, lặp lại</span></h2>
<div id="rvDest" class="row"></div>
<div id="rvVideos" class="row" style="margin-top:6px;align-items:flex-start"></div>
<h3 style="margin-bottom:4px">Khung ảnh gửi AI <span id="rvNF" class="muted"></span></h3>
<div id="rvDrop" tabindex="0" style="border:1px dashed var(--vscode-focusBorder);border-radius:6px;padding:8px;min-height:60px">
<div id="rvFrames" class="row" style="align-items:flex-start;flex-wrap:wrap;gap:6px"></div>
<div class="muted" style="margin-top:4px">Dán ảnh (Ctrl+V) hoặc kéo thả ảnh vào khung này · <button class="link" id="rvPick">chọn ảnh…</button> · <button class="link" id="rvClearFrames">xóa hết khung</button></div>
</div>
<div class="row" style="margin-top:8px"><span class="muted">Tiểu mục video đang đánh giá</span><select id="rvPart" style="max-width:70%"></select></div>
<div id="rvLog" class="col" style="margin-top:8px;max-height:65vh;overflow:auto"></div>
<textarea id="rvText" style="margin-top:6px;min-height:70px" placeholder="Vấn đề bạn thấy trong clip (tùy chọn) — vd. lính đứng như tượng ở giây 2, thang bay lơ lửng, AI thêm người… · hỏi tiếp sau khi AI trả lời (Ctrl+Enter để gửi)"></textarea>
<div class="row" style="margin-top:4px"><button id="rvSend">✨ Phân tích + sửa prompt</button><select id="rvModel" title="model xem ảnh — cần model có thị giác"></select><button class="sec" id="rvStop" hidden>Dừng</button><span id="rvBusy" class="muted"></span>
<span style="flex:1"></span><button class="sec" id="rvCopy" title="chép log vòng sửa">Copy</button><button class="sec" id="rvClear" title="xóa log vòng sửa của cảnh này">Clear</button></div>
</div>`;

/** JS khung vòng sửa — tin gửi đi gắn __review */
export const REVIEW_JS = `(function () {
const $r = (id) => document.getElementById(id);
const post = (m) => vscode.postMessage(Object.assign({ __review: true }, m));
const escR = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
let shown = false;
window.addEventListener('message', (e) => {
  const m = e.data; if (m.type !== 'review') return;
  shown = !!m.show; $r('review').hidden = !m.show; if (!m.show) return;
  $r('rvDest').innerHTML = m.dest
    ? '<span class="muted">Đặt clip mới vào</span> <code>' + escR(m.dest.dir) + '/' + escR(m.dest.name) + '</code> <button class="link" id="rvReveal">mở thư mục + chép tên</button> <span class="muted">(hoặc nút <b>Nhập file…</b> ở mục Media)</span>'
    : '<span class="err">Chưa đặt thư mục media — mở ⚙ Cài đặt AI</span>';
  $r('rvVideos').innerHTML = (m.videos || []).length ? m.videos.map((v) => '<div class="card" style="padding:4px 8px">🎬 <b>' + escR(v.name) + '</b> <button class="link rvExtract" data-abs="' + escR(v.abs) + '">🎞 tách khung</button><button class="link rvOpenV" data-abs="' + escR(v.abs) + '">mở</button></div>').join('')
    : '<span class="muted">Chưa có clip _V của ' + escR(m.scene) + ' trong thư mục media — vẫn dán ảnh khung được.</span>';
  $r('rvNF').textContent = m.frames.length ? '· ' + m.frames.length + ' khung' : '';
  $r('rvFrames').innerHTML = m.frames.map((f, i) => '<div class="card" style="width:150px;padding:3px"><img src="' + escR(f.src) + '" style="width:100%;aspect-ratio:16/9;object-fit:cover;display:block"><div style="font-size:.8em">' + escR(f.label) + ' <button class="link rvRm" data-i="' + i + '" title="bỏ khung này">✕</button></div></div>').join('');
  const sp = $r('rvPart'); sp.innerHTML = (m.parts || []).map((p) => '<option value="' + escR(p.title) + '">' + escR(p.title) + '</option>').join('') || '<option value="">(chưa có tiểu mục video)</option>';
  if (m.part) sp.value = m.part;
  $r('rvLog').innerHTML = (m.turns || []).map((t) => {
    const head = t.role === 'user' ? '🧑 Tác giả' + (t.frames ? ' · ' + t.frames + ' khung' : '') : t.role === 'ai' ? '✨ AI · ' + escR(t.model || '') + (t.verdict ? ' · <b>' + escR(t.verdict) + '</b>' : '') : '❌ Lỗi';
    const acts = t.hasProposal ? '<div class="row" style="margin-top:4px">' + (t.applied ? '<span class="muted">✅ đã áp vào file ' + escR(t.applied) + '</span> <button class="link rvApply" data-i="' + t.i + '">áp lại</button>' : '<button class="rvApply" data-i="' + t.i + '">✅ Áp vào file prompt</button>') + '<button class="sec rvDiff" data-i="' + t.i + '">Xem khác biệt</button></div>' : '';
    return '<div class="card" style="padding:6px 10px"><div class="muted" style="font-size:.85em">' + head + ' · ' + escR(t.at) + '</div><div class="md">' + t.html + '</div>' + acts + '</div>';
  }).join('') || '<p class="muted">Chưa có lượt nào — tách khung hoặc dán ảnh khung của clip, nêu vấn đề rồi bấm ✨.</p>';
  const lg = $r('rvLog'); lg.scrollTop = lg.scrollHeight;
  $r('rvBusy').textContent = m.busy || '';
  $r('rvSend').disabled = !!m.busy; $r('rvStop').hidden = !m.busy;
  const sel = $r('rvModel'), cur = sel.value || m.model;
  sel.innerHTML = (m.models || []).map((x) => '<option value="' + escR(x.id) + '">' + escR(x.title) + '</option>').join('');
  if (cur) sel.value = cur;
});
const send = () => { const t = $r('rvText').value; post({ type: 'rvSend', text: t, model: $r('rvModel').value }); $r('rvText').value = ''; };
const addFiles = (files) => { [...files].filter((f) => /^image\\//.test(f.type)).forEach((f) => { const rd = new FileReader(); rd.onload = () => post({ type: 'rvAddImage', data: rd.result, name: f.name }); rd.readAsDataURL(f); }); };
document.addEventListener('click', (e) => {
  const el = e.target.closest ? e.target : null; if (!el) return;
  if (el.id === 'rvSend') send();
  if (el.id === 'rvStop') post({ type: 'rvStop' });
  if (el.id === 'rvClear') post({ type: 'rvClear' });
  if (el.id === 'rvCopy') post({ type: 'rvCopy' });
  if (el.id === 'rvPick') post({ type: 'rvPickImages' });
  if (el.id === 'rvClearFrames') post({ type: 'rvClearFrames' });
  if (el.id === 'rvReveal') post({ type: 'rvRevealDest' });
  if (el.closest('.rvExtract')) post({ type: 'rvExtract', abs: el.closest('.rvExtract').dataset.abs });
  if (el.closest('.rvOpenV')) post({ type: 'rvOpen', abs: el.closest('.rvOpenV').dataset.abs });
  if (el.closest('.rvRm')) post({ type: 'rvRemove', i: +el.closest('.rvRm').dataset.i });
  if (el.closest('.rvApply')) post({ type: 'rvApply', i: +el.closest('.rvApply').dataset.i });
  if (el.closest('.rvDiff')) post({ type: 'rvDiff', i: +el.closest('.rvDiff').dataset.i });
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'rvModel') post({ type: 'rvModel', id: e.target.value });
  if (e.target.id === 'rvPart') post({ type: 'rvPart', title: e.target.value });
});
document.addEventListener('keydown', (e) => { if (e.target.id === 'rvText' && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } });
// dán ảnh: ở bất kỳ đâu trong trang khi khung vòng sửa đang hiện (trừ khi đang gõ trong ô chữ mà clipboard không có ảnh)
document.addEventListener('paste', (e) => {
  if (!shown || !e.clipboardData) return;
  const files = [...e.clipboardData.items].filter((it) => it.kind === 'file' && /^image\\//.test(it.type)).map((it) => it.getAsFile()).filter(Boolean);
  if (!files.length) return;
  e.preventDefault(); addFiles(files);
});
const drop = $r('rvDrop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.style.background = 'var(--vscode-list-hoverBackground)'; });
drop.addEventListener('dragleave', () => { drop.style.background = ''; });
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.style.background = ''; if (e.dataTransfer && e.dataTransfer.files.length) addFiles(e.dataTransfer.files); });
post({ type: 'rvReady' });
})();`;
