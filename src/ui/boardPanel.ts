// 🃏 Xếp thẻ (2.0.1 · ✨ AI đề xuất 2.0.2, 01/12/2026 — Trường): tab kéo thả thẻ cảnh của một tập — "paper edit" trên màn hình.
// Lõi: core/storyboard.ts. Thẻ đọc từ _canh.md + _loi.md (không sửa hai file đó); bảng lưu ở <tập>/xep-the.json + xep-the.md.
// Webview giữ trạng thái bảng; mỗi thay đổi → tin 'save' (gom 0,5 s) → host ghi file. Bảng cảnh đổi → host gửi lại thẻ, giữ bảng.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { STUDIO_DIR } from '../core/config';
import { coreContext, resolveRef } from '../core/context';
import { estimateCost } from '../core/providers';
import { RunRecord, newRunId, runPath, writeRun } from '../core/runs';
import { fill, findEpisode, placeholdersFor } from '../core/scanner';
import { mediaIndex } from '../core/sceneParts';
import { WEB_DEFAULTS } from '../core/webAssets';
import { Board, BoardPlan, CUSTOM_KINDS, TRAILER_COLUMNS, boardMarkdown, boardPaths, buildSuggestPrompt, loadBoard, newBoard, parseSuggestion, sceneCards } from '../core/storyboard';
import { ModelRegistry } from './models';
import { Studio, openPreview } from './studio';
import { handleOpen, shell } from './webview';

const STEP = 'xep-the';

export class BoardPanel {
  static readonly viewType = 'aiFilmStudio.board';
  private static panels = new Map<string, BoardPanel>();
  private lastWritten = '';
  private disposables: vscode.Disposable[] = [];

  static open(studio: Studio, models: ModelRegistry, epId: string): void {
    const have = BoardPanel.panels.get(epId);
    if (have) return void have.panel.reveal();
    const ep = studio.model && findEpisode(studio.model, epId);
    if (!ep) return void vscode.window.showWarningMessage(`Không thấy tập ${epId}.`);
    const panel = vscode.window.createWebviewPanel(BoardPanel.viewType, `🃏 Xếp thẻ ${ep.release ?? ep.id}`, vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: BoardPanel.roots(studio, epId),
    });
    BoardPanel.panels.set(epId, new BoardPanel(panel, studio, models, epId));
  }

  private static mediaDirs(studio: Studio, epId: string): string[] {
    const model = studio.model;
    const ep = model && findEpisode(model, epId);
    if (!model || !ep) return [];
    const ph = placeholdersFor(model, ep);
    const dirs = [model.mediaRoot, ...(model.config.project.paths.sceneMedia ?? []).map((d) => studio.abs(fill(d, ph))),
      studio.abs((model.config.project.webAssets as { dir?: string } | undefined)?.dir ?? WEB_DEFAULTS.dir)];
    return [...new Set(dirs.filter((d): d is string => !!d && fs.existsSync(d)))];
  }

  private static roots(studio: Studio, epId: string): vscode.Uri[] {
    const r = [studio.root, ...BoardPanel.mediaDirs(studio, epId)].filter((x): x is string => !!x && fs.existsSync(x));
    return r.map((x) => vscode.Uri.file(x));
  }

  private constructor(readonly panel: vscode.WebviewPanel, private studio: Studio, private models: ModelRegistry, private epId: string) {
    panel.webview.html = shell(panel.webview, 'Xếp thẻ', BODY, SCRIPT);
    panel.onDidDispose(() => {
      BoardPanel.panels.delete(epId);
      this.disposables.forEach((d) => d.dispose());
    });
    this.disposables.push(studio.onDidChange(() => this.push(false)));
    panel.webview.onDidReceiveMessage(async (m) => {
      try {
        if (m.type === 'ready') return this.push(true);
        if (m.type === 'open') return handleOpen(m);
        if (m.type === 'save') return this.save(m.board as Board);
        if (m.type === 'reload') return this.push(true);
        if (m.type === 'suggest') return this.suggest(m.board as Board, String(m.note ?? ''), !!m.useBase);
        if (m.type === 'openMd') {
          const p = this.paths();
          if (p && fs.existsSync(p.md)) return openPreview(p.md);
          return;
        }
      } catch (e: any) {
        vscode.window.showErrorMessage(`Xếp thẻ: ${e?.message ?? e}`);
        this.panel.webview.postMessage({ type: 'aiDone' });
      }
    });
  }

  private ep() {
    return this.studio.model ? findEpisode(this.studio.model, this.epId) : undefined;
  }

  private paths() {
    const ep = this.ep();
    return ep ? boardPaths(ep, this.studio.model!.config.project.storyboard) : undefined;
  }

  /** gửi thẻ (+ bảng khi mở lần đầu / bấm Tải lại / file JSON bị đổi từ ngoài, vd. git checkout) */
  private push(withBoard: boolean): void {
    const model = this.studio.model;
    const ep = this.ep();
    if (!model || !ep) return;
    const cards = sceneCards(model, ep);
    const p = boardPaths(ep, model.config.project.storyboard);
    const onDisk = fs.existsSync(p.json) ? fs.readFileSync(p.json, 'utf8') : '';
    let board: Board | undefined;
    if (withBoard || (onDisk && onDisk !== this.lastWritten)) {
      board = onDisk ? loadBoard(p.json) : undefined;
      if (onDisk && !board) vscode.window.showWarningMessage(`${this.studio.rel(p.json)} hỏng (không đọc được JSON) — mở bảng mới; file cũ chỉ bị ghi đè khi bạn kéo thẻ.`);
      board ??= newBoard(ep, cards, model.config.project.storyboard);
      this.lastWritten = onDisk;
    }
    // ảnh khung đầu _I0 của cảnh (nếu máy này có) — xem ở thẻ + ▶ Xem lướt
    const idx = mediaIndex(BoardPanel.mediaDirs(this.studio, this.epId));
    const thumbs: Record<string, string> = {};
    const isImg = (f?: string) => !!f && /\.(png|jpe?g|webp|gif)$/i.test(f);
    for (const c of cards) {
      const exact = idx.get(`${ep.id}_${c.id}_I0`);
      let f = isImg(exact) ? exact : undefined;
      if (!f) for (const [k, v] of idx) if (k.startsWith(`${ep.id}_${c.id}_`) && k.endsWith('_I0') && isImg(v)) { f = v; break; }
      if (f) thumbs[c.id] = this.panel.webview.asWebviewUri(vscode.Uri.file(f)).toString();
    }
    this.panel.webview.postMessage({
      type: 'data', epId: ep.release ?? ep.id, cards, thumbs, board,
      jsonRel: this.studio.rel(p.json), mdRel: this.studio.rel(p.md),
      kinds: CUSTOM_KINDS, trailerColumns: TRAILER_COLUMNS,
    });
  }

  /** ✨ AI đề xuất: nạp luật + tài liệu + thẻ + (phương án đang xem) + ý người dùng → AI chấm năng lượng + xếp một phương án mới.
   *  Kết quả không ghi đè gì: webview thêm phương án mới, cập nhật năng lượng — Ctrl+Z để bỏ. */
  private async suggest(board: Board, note: string, useBase: boolean): Promise<void> {
    const model = this.studio.model;
    const ep = this.ep();
    const root = this.studio.root;
    const done = () => this.panel.webview.postMessage({ type: 'aiDone' });
    if (!model || !ep || !root || !board) return void done();
    const m = this.models.forStep(STEP);
    if (!m) {
      vscode.window.showErrorMessage(`Chưa có model AI cho bước "${STEP}" — gán trong .studio/models.yaml (steps) hoặc ⚙ Cài đặt AI.`);
      return void done();
    }
    const provider = this.models.provider(m);
    const apiKey = await this.models.apiKey(m);
    if (provider.needsKey && !apiKey) {
      vscode.window.showErrorMessage(`Model ${m.id} cần khóa API — mở ⚙ Cài đặt AI để dán khóa.`);
      return void done();
    }
    const cards = sceneCards(model, ep);
    const cfg = model.config.project.storyboard ?? {};
    const ph = { ...placeholdersFor(model, ep), root };
    const guides = (cfg.inputs ?? []).map((ref) => resolveRef(model, ref, ph, 'input')).filter((r) => r.text).map((r) => ({ label: r.ref.label ?? r.label ?? r.rel, text: r.text! }));
    const base = useBase ? board.plans.find((p) => p.id === board.active) : undefined;
    const prompt = buildSuggestPrompt({ epId: ep.release ?? ep.id, cards, board, base, note, guides });
    const tplFile = cfg.prompt ? path.join(root, STUDIO_DIR, cfg.prompt) : undefined;
    const tpl = tplFile && fs.existsSync(tplFile) ? fs.readFileSync(tplFile, 'utf8') : '';
    const core = provider.loadsProjectInstructions ? '' : coreContext(model);
    const system = [
      `Bạn là biên tập viên trailer (trailer editor) cho dự án phim "${model.config.project.name}" trong tool AI Film Studio. Việc: xếp thẻ cảnh thành chuỗi dựng (paper edit) và chấm năng lượng từng thẻ. Trả lời đúng một khối JSON.`,
      tpl,
      core ? `\n## LÕI DỰ ÁN\n${core}` : '',
    ].filter(Boolean).join('\n\n');
    const estTok = Math.round((system.length + prompt.length) / 3.2);
    const cost = estimateCost(m, estTok, 3500);
    const go = `✨ Gửi ${m.id}`;
    const pick = await vscode.window.showInformationMessage(
      `✨ AI đề xuất xếp thẻ ${ep.release ?? ep.id}: ${cards.length} thẻ · ${guides.length} tài liệu${base ? ' · dựa trên "' + base.name + '"' : ''}${note.trim() ? ' · có ý của bạn' : ''}.\n`
        + `Ước ~${Math.round(estTok / 1000)}k token vào${cost !== undefined ? ` (~$${cost.toFixed(2)})` : ''}.`,
      { modal: true, detail: 'Kết quả thành một phương án MỚI + năng lượng các thẻ — không xóa phương án cũ, Ctrl+Z để bỏ.' },
      go,
    );
    if (pick !== go) return void done();
    const id = newRunId(STEP, ep.id);
    const rec: RunRecord = { id, step: STEP, target: ep.id, modelId: m.id, provider: m.provider, machine: os.hostname(), startedAt: new Date().toISOString(), estInputTokens: estTok, status: 'running' };
    writeRun(root, rec, { 'prompt.md': `# SYSTEM\n\n${system}\n\n# PROMPT\n\n${prompt}` });
    let text = '';
    try {
      const res = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `✨ Xếp thẻ ${ep.release ?? ep.id}`, cancellable: true }, async (prog, tok) => {
        const ac = new AbortController();
        tok?.onCancellationRequested(() => ac.abort());
        prog.report({ message: `${m.id} đang xếp ${cards.length} thẻ…` });
        return provider.complete({ model: m, system, prompt, cwd: root, apiKey, signal: ac.signal, onProgress: (p) => prog.report({ message: `${m.id}: ${p}` }) });
      });
      text = res.text.trim();
      Object.assign(rec, { finishedAt: new Date().toISOString(), inputTokens: res.inputTokens, outputTokens: res.outputTokens, costUsd: res.costUsd, costReported: res.costReported });
      writeRun(root, rec, { 'answer.md': text });
      const result = parseSuggestion(text, cards, board);
      rec.status = 'applied';
      writeRun(root, rec);
      const when = new Date().toLocaleDateString('vi-VN');
      this.panel.webview.postMessage({ type: 'suggested', result, source: `AI · ${m.id} · ${when}${note.trim() ? ' · ý: ' + note.trim().replace(/\s+/g, ' ').slice(0, 120) : ''}` });
      if (result.warnings.length || result.missing.length)
        vscode.window.showWarningMessage(`AI đề xuất: ${[...result.warnings, ...(result.missing.length ? [`${result.missing.length} thẻ AI không xếp → nằm ở Chưa xếp: ${result.missing.join(' ')}`] : [])].join(' · ').slice(0, 600)}`);
    } catch (e: any) {
      Object.assign(rec, { status: 'error', finishedAt: rec.finishedAt ?? new Date().toISOString(), error: String(e?.message ?? e) });
      writeRun(root, rec);
      done();
      const look = 'Xem câu trả lời';
      const a = await vscode.window.showErrorMessage(`AI đề xuất lỗi: ${e?.message ?? e}`, ...(text ? [look] : []));
      if (a === look) await openPreview(runPath(root, id, 'answer.md'));
    }
  }

  private save(board: Board): void {
    const model = this.studio.model;
    const ep = this.ep();
    if (!model || !ep || !board || !Array.isArray(board.plans)) return;
    const p = boardPaths(ep, model.config.project.storyboard);
    const json = JSON.stringify(board, null, 1) + '\n';
    if (json === this.lastWritten) return;
    this.lastWritten = json;
    fs.writeFileSync(p.json, json, 'utf8');
    fs.writeFileSync(p.md, boardMarkdown(board, sceneCards(model, ep), ep.release ?? ep.id, new Date().toLocaleString('vi-VN')), 'utf8');
    this.panel.webview.postMessage({ type: 'saved' });
  }
}

// ------------------------------------------------------------------------------------------------ webview
const BODY = `
<style>
body { padding: 0 10px 10px; }
#top { position: sticky; top: 0; z-index: 5; background: var(--vscode-editor-background); padding: 8px 0 6px; border-bottom: 1px solid var(--vscode-panel-border); }
#top h1 { margin: 0 8px 0 0; font-size: 1.15em; }
#top .row { gap: 6px; margin: 3px 0; }
#planName { width: 260px; }
#aiRow { align-items: stretch; }
#noteRow { display: flex; gap: 6px; align-items: center; margin-top: 3px; }
#noteRow textarea { flex: 1; }
#stats { font-size: .92em; }
.bar { position: relative; height: 6px; width: 220px; background: var(--vscode-editorWidget-background); border-radius: 3px; display: inline-block; vertical-align: middle; }
.bar > i { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 3px; background: var(--vscode-progressBar-background); }
.bar.over > i { background: var(--vscode-editorWarning-foreground); }
#curve { width: 100%; height: 54px; display: block; margin-top: 2px; }
#board { display: flex; gap: 8px; align-items: flex-start; overflow-x: auto; padding: 8px 0 4px; }
.col { flex: 0 0 232px; border: 1px solid var(--vscode-panel-border); border-radius: 5px; background: var(--vscode-sideBar-background, var(--vscode-editorWidget-background)); display: flex; flex-direction: column; max-height: calc(100vh - 210px); }
.col.tray { flex-basis: 250px; border-style: dashed; }
.col.park { opacity: .9; border-style: dashed; }
.colHead { padding: 5px 7px 4px; border-bottom: 1px solid var(--vscode-panel-border); }
.colHead input { width: 100%; box-sizing: border-box; font-weight: bold; background: transparent; border: 1px solid transparent; padding: 1px 3px; }
.colHead input:hover, .colHead input:focus { border-color: var(--vscode-input-border, var(--vscode-panel-border)); background: var(--vscode-input-background); }
.colHead .t { font-weight: bold; padding: 1px 3px; }
.colHead .hint { font-size: .8em; color: var(--vscode-descriptionForeground); line-height: 1.3; }
.colHead .sum { font-size: .82em; display: flex; justify-content: space-between; gap: 4px; }
.colHead .x { background: none; color: var(--vscode-descriptionForeground); padding: 0 3px; }
.list { flex: 1; overflow-y: auto; padding: 6px; min-height: 60px; display: flex; flex-direction: column; gap: 5px; }
.list.over { background: var(--vscode-list-dropBackground, rgba(80,140,255,.12)); }
.ph { height: 0; border-top: 3px solid var(--vscode-focusBorder); margin: -1px 0; }
.cd { border: 1px solid var(--vscode-panel-border); border-left: 5px solid var(--seg, #888); border-radius: 4px; background: var(--vscode-editor-background); padding: 4px 6px 4px; cursor: grab; font-size: .9em; line-height: 1.35; }
.cd.dragging { opacity: .35; }
.cd.dim { opacity: .25; }
.cd.hit { outline: 2px solid var(--vscode-focusBorder); }
.cd.cu { border-style: dashed; border-left-style: solid; }
.cd.cu-den { background: #111; color: #ddd; }
.cd.ghost { border-color: var(--vscode-errorForeground); }
.cd .h { display: flex; gap: 4px; align-items: center; }
.cd .code { font-weight: bold; font-family: var(--vscode-editor-font-family); }
.cd .sec { width: 44px; padding: 0 2px; font-size: .9em; }
.cd .st { font-size: .85em; }
.cd .sp { flex: 1; }
.cd .del { background: none; color: var(--vscode-descriptionForeground); padding: 0 2px; }
.cd .ti { font-weight: 600; margin-top: 1px; }
.cd .lo { font-style: italic; color: var(--vscode-descriptionForeground); margin-top: 1px; }
.cd textarea { min-height: 34px; font-size: .95em; padding: 2px 4px; margin-top: 2px; }
.cd img { width: 100%; aspect-ratio: 16/9; object-fit: cover; border-radius: 2px; margin: 3px 0 1px; display: block; }
.en { display: inline-flex; gap: 2px; margin-top: 3px; }
.en b { width: 11px; height: 11px; border-radius: 50%; border: 1px solid var(--vscode-descriptionForeground); cursor: pointer; display: inline-block; }
.en b.on { background: var(--vscode-charts-orange, #e8a33d); border-color: var(--vscode-charts-orange, #e8a33d); }
body.compact .cd .lo, body.compact .cd img, body.compact .cd textarea { display: none; }
body:not(.thumbs) .cd img { display: none; }
#addCol { flex: 0 0 auto; align-self: flex-start; }
#show { position: fixed; inset: 0; z-index: 20; background: #000; color: #eee; display: flex; flex-direction: column; }
#show[hidden] { display: none; }
#showStage { flex: 1; display: flex; align-items: center; justify-content: center; position: relative; overflow: hidden; }
#showStage img { max-width: 100%; max-height: 100%; object-fit: contain; }
#showStage .ph16 { width: min(90vw, 160vh); aspect-ratio: 16/9; display: flex; flex-direction: column; justify-content: center; align-items: center; text-align: center; padding: 20px; box-sizing: border-box; font-size: 1.6em; }
#showStage .big { font-size: 2.2em; font-weight: 300; letter-spacing: .04em; }
#showSub { position: absolute; bottom: 7%; left: 8%; right: 8%; text-align: center; font-size: 1.25em; text-shadow: 0 0 6px #000, 0 0 2px #000; }
#showInfo { padding: 6px 12px; font-size: .9em; display: flex; gap: 10px; align-items: center; background: #111; }
#showInfo .bar { flex: 1; width: auto; background: #333; }
#showInfo button { background: #333; color: #eee; }
</style>
<div id="top">
  <div class="row"><h1 id="ttl">🃏 Xếp thẻ</h1>
    <select id="plan" title="phương án đang xem"></select>
    <input id="planName" title="tên phương án — sửa trực tiếp">
    <select id="newPlan" title="thêm phương án"><option value="">＋ Phương án…</option><option value="dup">⧉ Nhân bản phương án này</option><option value="trailer">Cấu trúc trailer (cold open · 3 hồi · button)</option><option value="seg">Theo phân đoạn (thứ tự hiện tại)</option></select>
    <button class="sec" id="delPlan" title="xóa phương án đang xem (bấm 2 lần)">🗑</button>
    <button id="play" title="chạy lần lượt các thẻ đã xếp theo giây dựng — như một animatic thô (Space dừng · ←/→ · Esc thoát)">▶ Xem lướt</button>
    <button class="sec" id="undo" title="hoàn tác (Ctrl+Z)">↶</button>
    <button class="sec" id="redo" title="làm lại (Ctrl+Shift+Z)">↷</button>
    <span class="sp" style="flex:1"></span>
    <button class="link" id="openMd" title="bản đọc được — thứ tự dựng mọi phương án">📄 xep-the.md</button>
    <button class="link" id="reload" title="đọc lại thẻ + bảng từ file">↻ Tải lại</button>
  </div>
  <div class="row">
    <select id="kind"></select><input id="ctext" placeholder="chữ của thẻ mới — vd. 1873 · 1882 · 1883 / Ai dám đánh Pháp giữa đồng bằng?" style="width:380px">
    <button class="sec" id="addCard">＋ Thẻ</button>
    <span style="width:12px"></span>
    <input id="find" placeholder="🔍 tìm thẻ (mã, chữ, lời)" style="width:180px">
    <label title="hiện ảnh khung đầu _I0 nếu máy có"><input type="checkbox" id="thumbs"> 🖼 ảnh</label>
    <label title="chỉ mã + tiêu đề + năng lượng"><input type="checkbox" id="compact"> thu gọn</label>
    <span class="muted" id="savedAt"></span>
  </div>
  <div class="row" id="aiRow">
    <textarea id="aiNote" rows="2" placeholder="💡 Ý của bạn cho AI (bỏ trống được) — vd. mở bằng tiếng trống · muốn nhấn tinh thần đoàn kết Kinh – Mường – Thái · trailer 2 phút · giữ cảnh Hoàng Diệu" style="flex:1;min-width:260px;min-height:38px"></textarea>
    <div class="col" style="gap:3px">
      <button id="aiGo" title="AI đọc tài liệu trailer + mọi thẻ + ý của bạn → chấm năng lượng các thẻ + xếp một phương án MỚI (không xóa phương án cũ, Ctrl+Z để bỏ)">✨ AI đề xuất</button>
      <label title="gửi kèm phương án đang xem để AI sửa tiếp thay vì xếp lại từ đầu"><input type="checkbox" id="aiBase"> dựa trên phương án này</label>
    </div>
  </div>
  <div class="row" id="stats"></div>
  <div id="noteRow"><span class="muted" id="planSrc"></span><textarea id="planNote" rows="1" placeholder="ý đồ của phương án (ghi để nhớ / gửi người dựng)" style="min-height:24px;font-size:.92em"></textarea></div>
  <svg id="curve" preserveAspectRatio="none"></svg>
</div>
<div id="board"></div>
<div id="show" hidden><div id="showStage"></div><div id="showInfo"><button id="sPlay">⏸</button><button id="sPrev">⏮</button><button id="sNext">⏭</button>
<select id="sSpeed"><option value="0.5">0,5×</option><option value="1" selected>1×</option><option value="2">2×</option></select>
<span id="sPos"></span><span class="bar"><i id="sBar"></i></span><span id="sTime"></span><button id="sClose">✕ Esc</button></div></div>`;

const SCRIPT = `
let D = null, B = null, plan = null, byId = new Map();
const hist = [], fut = [];
let saveT = 0, delArm = 0;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (s) => String(Math.round(s * 10) / 10).replace('.', ',');
const fmt = (s) => { s = Math.round(s * 10) / 10; const m = Math.floor(s / 60), r = Math.round((s - m * 60) * 10) / 10; return m ? m + '′' + (r < 10 ? '0' : '') + String(r).replace('.', ',') + '″' : num(r) + ' s'; };
try { const st = vscode.getState() || {}; if (st.thumbs) document.body.classList.add('thumbs'); if (st.compact) document.body.classList.add('compact'); } catch {}

window.addEventListener('message', (e) => {
  const m = e.data;
  if (m.type === 'data') {
    const first = !D;
    D = m; byId = new Map(m.cards.map((c) => [c.id, c]));
    if (m.board) { B = m.board; hist.length = 0; fut.length = 0; }
    if (first) {
      $('kind').innerHTML = Object.entries(m.kinds).map(([k, v]) => '<option value="' + k + '">' + v.icon + ' ' + v.label + '</option>').join('');
      $('thumbs').checked = document.body.classList.contains('thumbs');
      $('compact').checked = document.body.classList.contains('compact');
    }
    $('ttl').textContent = '🃏 Xếp thẻ ' + m.epId;
    render();
  } else if (m.type === 'suggested') {
    aiDone(); applySuggestion(m.result, m.source);
    $('savedAt').textContent = '✨ thêm phương án AI: ' + m.result.name + ' (Ctrl+Z để bỏ)';
  } else if (m.type === 'aiDone') {
    aiDone();
  } else if (m.type === 'saved') {
    $('savedAt').textContent = '✓ đã lưu ' + new Date().toLocaleTimeString('vi-VN') + ' → ' + D.jsonRel;
  }
});
vscode.postMessage({ type: 'ready' });

function cur() { return B.plans.find((p) => p.id === B.active) || B.plans[0]; }
function snapshot() { hist.push(JSON.stringify(B)); if (hist.length > 80) hist.shift(); fut.length = 0; }
function changed() { clearTimeout(saveT); $('savedAt').textContent = '… đang lưu'; saveT = setTimeout(() => vscode.postMessage({ type: 'save', board: B }), 450); render(); }
function mutate(fn) { snapshot(); fn(); changed(); }
function undo() { if (!hist.length) return; fut.push(JSON.stringify(B)); B = JSON.parse(hist.pop()); changed(); }
function redo() { if (!fut.length) return; hist.push(JSON.stringify(B)); B = JSON.parse(fut.pop()); changed(); }

function secOf(id, p) {
  p = p || plan || cur();
  if (p && p.seconds && p.seconds[id] !== undefined) return p.seconds[id];
  if (B.seconds[id] !== undefined) return B.seconds[id];
  const cu = B.custom[id]; if (cu) return cu.seconds ?? (D.kinds[cu.kind] || {}).seconds ?? 0;
  const c = byId.get(id); return c ? (c.editSeconds ?? c.clipSeconds ?? 0) : 0;
}
function unplacedIds(p) {
  const used = new Set([...Object.values(p.cells).flat(), ...p.parked]);
  return [...D.cards.map((c) => c.id), ...Object.keys(B.custom)].filter((id) => !used.has(id));
}
const segCount = () => Math.max(1, ...D.cards.map((c) => c.segIndex + 1));
const segColor = (i, a) => 'hsla(' + Math.round((i * 360) / segCount()) + ',55%,52%,' + (a ?? 1) + ')';

function cardHtml(id) {
  const c = byId.get(id), cu = B.custom[id], e = B.energy[id] || 0, s = secOf(id);
  const dots = '<span class="en" title="năng lượng 1–5 (bấm lại để xóa)">' + [1, 2, 3, 4, 5].map((n) => '<b data-en="' + n + '" class="' + (n <= e ? 'on' : '') + '"></b>').join('') + '</span>';
  const secIn = '<input class="sec" type="number" min="0" step="0.5" value="' + (s || '') + '" title="giây dựng (sửa ở đây chỉ đổi trong bảng xếp thẻ)">';
  if (c) {
    const lo = c.lines.map((l) => (l.speaker ? l.speaker + ': ' : '') + '“' + l.text + '”').join(' / ');
    const img = D.thumbs[id] ? '<img src="' + esc(D.thumbs[id]) + '" loading="lazy">' : '';
    return '<div class="cd" draggable="true" data-id="' + id + '" style="--seg:' + segColor(c.segIndex) + '" title="' + esc(c.seg + ' · ' + c.segName + '\\n\\n' + c.desc + (lo ? '\\n\\nLời: ' + lo : '')) + '">'
      + '<div class="h"><span class="code" data-open="' + esc(c.file) + '" data-line="' + c.line + '" title="mở dòng cảnh trong _canh.md">' + id + '</span>' + secIn + '<span class="st">' + (c.approved ? '' : esc(c.status || '⬜')) + '</span><span class="sp"></span></div>'
      + img + '<div class="ti">' + esc(c.title) + '</div>' + (lo ? '<div class="lo">' + esc(lo.length > 110 ? lo.slice(0, 108) + '…' : lo) + '</div>' : '') + dots + '</div>';
  }
  if (cu) {
    const k = D.kinds[cu.kind] || { icon: '?', label: cu.kind };
    return '<div class="cd cu cu-' + cu.kind + '" draggable="true" data-id="' + id + '" style="--seg:#777">'
      + '<div class="h"><span>' + k.icon + ' ' + esc(k.label) + '</span>' + secIn + '<span class="sp"></span><button class="del" title="xóa thẻ khỏi mọi phương án">✕</button></div>'
      + '<textarea class="ct" placeholder="chữ / lời…">' + esc(cu.text) + '</textarea>' + dots + '</div>';
  }
  return '<div class="cd ghost" draggable="true" data-id="' + id + '"><div class="h"><span class="code">' + esc(id) + '</span><span class="sp"></span><button class="del" title="bỏ thẻ này khỏi phương án">✕</button></div><div class="lo">không còn trong bảng cảnh (cảnh bỏ / đổi mã?)</div></div>';
}

function colHtml(key, title, hint, ids, opts) {
  const sum = ids.reduce((a, id) => a + secOf(id), 0), tot = opts.total || 0;
  const head = opts.fixed ? '<div class="t">' + esc(title) + '</div>' : '<input class="ctitle" value="' + esc(title) + '" title="tên cột — sửa trực tiếp">';
  return '<div class="col ' + (opts.cls || '') + '" data-col="' + key + '"><div class="colHead">' + head
    + (hint ? '<div class="hint">' + esc(hint) + '</div>' : '')
    + '<div class="sum"><span>' + ids.length + ' thẻ · ' + fmt(sum) + (opts.pct && tot ? ' · ' + Math.round((sum / tot) * 100) + ' %' : '') + '</span>'
    + (opts.removable ? '<button class="x" data-rmcol="' + key + '" title="xóa cột (thẻ về Chưa xếp)">✕</button>' : '') + '</div></div>'
    + '<div class="list" data-list="' + key + '">' + ids.map(cardHtml).join('') + '</div></div>';
}

function render() {
  if (!D || !B) return;
  plan = cur();
  const sb = $('board'), sx = sb.scrollLeft, scr = {};
  sb.querySelectorAll('.list').forEach((l) => (scr[l.dataset.list] = l.scrollTop));
  $('plan').innerHTML = B.plans.map((p) => '<option value="' + p.id + '"' + (p.id === plan.id ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('');
  if (document.activeElement !== $('planName')) $('planName').value = plan.name;
  if (document.activeElement !== $('planNote')) $('planNote').value = plan.note || '';
  $('planSrc').textContent = plan.source ? plan.source + ' — ' : '';
  const placed = plan.columns.flatMap((c) => plan.cells[c.id] || []);
  const total = placed.reduce((a, id) => a + secOf(id), 0);
  let h = colHtml('__tray', 'Chưa xếp', 'kéo thẻ từ đây sang các cột', unplacedIds(plan), { fixed: true, cls: 'tray' });
  for (const c of plan.columns) h += colHtml(c.id, c.title, c.hint, plan.cells[c.id] || [], { removable: true, pct: true, total });
  h += colHtml('__park', 'Để dành / bỏ', 'không dùng ở phương án này', plan.parked, { fixed: true, cls: 'park' });
  h += '<button class="sec" id="addCol" title="thêm cột">＋ Cột</button>';
  sb.innerHTML = h;
  sb.scrollLeft = sx; sb.querySelectorAll('.list').forEach((l) => (l.scrollTop = scr[l.dataset.list] || 0));
  const over = total > B.targetSeconds;
  const nE = placed.filter((id) => B.energy[id]).length;
  $('stats').innerHTML = '<b>Tổng dựng ' + fmt(total) + '</b> / mục tiêu <input id="target" type="number" min="10" step="5" value="' + B.targetSeconds + '" style="width:58px" title="giây"> s '
    + '<span class="bar' + (over ? ' over' : '') + '"><i style="width:' + Math.min(100, (total / B.targetSeconds) * 100) + '%"></i></span> '
    + (over ? '<span class="err">dư ' + fmt(total - B.targetSeconds) + '</span>' : '<span class="muted">còn ' + fmt(B.targetSeconds - total) + '</span>')
    + ' · ' + placed.length + ' thẻ đã xếp · ' + plan.parked.length + ' để dành · <span class="muted">năng lượng đã chấm ' + nE + '/' + placed.length + '</span>';
  drawCurve(placed, total);
  applyFind();
}

function drawCurve(placed, total) {
  const svg = $('curve'), W = 1000, H = 54;
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
  if (!placed.length || !total) { svg.innerHTML = '<text x="6" y="30" fill="currentColor" opacity=".5" font-size="12">Đường năng lượng — chấm 1–5 chấm trên thẻ, đọc từ trái sang phải: phải là sóng dâng dần, có chỗ trũng trước đỉnh.</text>'; return; }
  let x = 0, bands = '', pts = [], labels = '';
  plan.columns.forEach((c, i) => {
    const s = (plan.cells[c.id] || []).reduce((a, id) => a + secOf(id), 0);
    if (!s) return;
    const w = (s / total) * W;
    bands += '<rect x="' + x + '" y="0" width="' + w + '" height="' + H + '" fill="currentColor" opacity="' + (i % 2 ? 0.04 : 0.09) + '"/>';
    labels += '<text x="' + (x + 3) + '" y="10" font-size="9" fill="currentColor" opacity=".55">' + esc(c.title.slice(0, 24)) + '</text>';
    x += w;
  });
  x = 0;
  for (const id of placed) { const s = secOf(id), e = B.energy[id]; if (e) pts.push([x + ((s || 0.5) / total) * W / 2, H - 4 - ((e - 1) / 4) * (H - 18)]); x += (s / total) * W; }
  const line = pts.length > 1 ? '<polyline fill="none" stroke="var(--vscode-charts-orange,#e8a33d)" stroke-width="2" vector-effect="non-scaling-stroke" points="' + pts.map((p) => p.join(',')).join(' ') + '"/>' : '';
  const dots = pts.map((p) => '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="2.5" fill="var(--vscode-charts-orange,#e8a33d)"/>').join('');
  svg.innerHTML = bands + labels + line + dots;
}

function applyFind() {
  const q = $('find').value.trim().toLowerCase();
  document.querySelectorAll('.cd').forEach((el) => {
    if (!q) return el.classList.remove('dim', 'hit');
    const id = el.dataset.id, c = byId.get(id), cu = B.custom[id];
    const hay = (id + ' ' + (c ? c.title + ' ' + c.desc + ' ' + c.lines.map((l) => l.text).join(' ') : cu ? cu.text : '')).toLowerCase();
    const ok = hay.includes(q); el.classList.toggle('dim', !ok); el.classList.toggle('hit', ok);
  });
}

// ---------------- vị trí thẻ
function listOf(key) { return key === '__park' ? plan.parked : key === '__tray' ? null : (plan.cells[key] = plan.cells[key] || []); }
function removeEverywhere(p, id) { for (const k of Object.keys(p.cells)) p.cells[k] = p.cells[k].filter((x) => x !== id); p.parked = p.parked.filter((x) => x !== id); }
function moveCard(id, toKey, index) {
  mutate(() => {
    removeEverywhere(plan, id);
    const arr = listOf(toKey);
    if (arr) arr.splice(Math.max(0, Math.min(index, arr.length)), 0, id);
  });
}

// ---------------- kéo thả
let dragId = null, ph = document.createElement('div'); ph.className = 'ph';
document.addEventListener('dragstart', (e) => {
  const cd = e.target.closest && e.target.closest('.cd'); if (!cd) return;
  dragId = cd.dataset.id; cd.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId);
});
document.addEventListener('dragend', () => { dragId = null; ph.remove(); document.querySelectorAll('.dragging,.list.over').forEach((x) => x.classList.remove('dragging', 'over')); });
function dropIndex(list, y) {
  const cards = [...list.querySelectorAll('.cd:not(.dragging)')];
  for (let i = 0; i < cards.length; i++) { const r = cards[i].getBoundingClientRect(); if (y < r.top + r.height / 2) return { i, before: cards[i] }; }
  return { i: cards.length, before: null };
}
document.addEventListener('dragover', (e) => {
  const list = e.target.closest && e.target.closest('.list'); if (!list || !dragId) return;
  e.preventDefault(); e.dataTransfer.dropEffect = 'move';
  document.querySelectorAll('.list.over').forEach((x) => x !== list && x.classList.remove('over')); list.classList.add('over');
  const { before } = dropIndex(list, e.clientY);
  if (before) list.insertBefore(ph, before); else list.appendChild(ph);
});
document.addEventListener('drop', (e) => {
  const list = e.target.closest && e.target.closest('.list'); if (!list || !dragId) return;
  e.preventDefault();
  const key = list.dataset.list;
  // chỉ số tính trên danh sách KHÔNG có thẻ đang kéo
  const { i } = dropIndex(list, e.clientY);
  const id = dragId; dragId = null; ph.remove();
  moveCard(id, key, i);
});

// ---------------- bấm / sửa
document.addEventListener('click', (e) => {
  const t = e.target;
  const dot = t.closest('.en b');
  if (dot) { const id = t.closest('.cd').dataset.id, n = Number(dot.dataset.en); return mutate(() => { if (B.energy[id] === n) delete B.energy[id]; else B.energy[id] = n; }); }
  const del = t.closest('.cd .del');
  if (del) { const id = t.closest('.cd').dataset.id; return mutate(() => { if (B.custom[id]) { delete B.custom[id]; delete B.energy[id]; delete B.seconds[id]; for (const p of B.plans) { removeEverywhere(p, id); if (p.seconds) delete p.seconds[id]; } } else removeEverywhere(plan, id); }); }
  const rm = t.closest('[data-rmcol]');
  if (rm) { const k = rm.dataset.rmcol; return mutate(() => { plan.columns = plan.columns.filter((c) => c.id !== k); delete plan.cells[k]; }); }
  if (t.id === 'addCol') return mutate(() => { const id = 'c' + Date.now().toString(36); plan.columns.push({ id, title: 'Cột mới' }); plan.cells[id] = []; });
});
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.classList.contains('sec') && t.closest('.cd')) { const id = t.closest('.cd').dataset.id, v = t.value === '' ? undefined : Number(t.value); return mutate(() => { plan.seconds = plan.seconds || {}; delete B.seconds[id]; if (v === undefined || isNaN(v)) delete plan.seconds[id]; else plan.seconds[id] = v; }); }
  if (t.classList.contains('ct')) { const id = t.closest('.cd').dataset.id; return mutate(() => { B.custom[id].text = t.value; }); }
  if (t.classList.contains('ctitle')) { const k = t.closest('.col').dataset.col; return mutate(() => { const c = plan.columns.find((x) => x.id === k); if (c) c.title = t.value || 'Cột'; }); }
  if (t.id === 'target') return mutate(() => { B.targetSeconds = Math.max(10, Number(t.value) || 150); });
  if (t.id === 'planName') return mutate(() => { plan.name = t.value || 'Phương án'; });
  if (t.id === 'planNote') return mutate(() => { plan.note = t.value; });
  if (t.id === 'plan') return mutate(() => { B.active = t.value; });
  if (t.id === 'thumbs' || t.id === 'compact') { document.body.classList.toggle(t.id, t.checked); try { vscode.setState({ thumbs: $('thumbs').checked, compact: $('compact').checked }); } catch {} return; }
  if (t.id === 'newPlan') {
    const v = t.value; t.value = ''; if (!v) return;
    return mutate(() => {
      const id = 'p' + (B.nextPlan++);
      let p;
      if (v === 'dup') { p = JSON.parse(JSON.stringify(plan)); p.id = id; p.name = plan.name + ' (bản sao)'; }
      else if (v === 'trailer') { const cols = D.trailerColumns.map((c) => ({ ...c })); p = { id, name: 'Phương án ' + id.slice(1) + ' · cấu trúc trailer', columns: cols, cells: Object.fromEntries(cols.map((c) => [c.id, []])), parked: [] }; }
      else {
        const segs = [...new Map(D.cards.map((c) => [c.seg, c.segName])).entries()];
        const cols = segs.map(([s, n]) => ({ id: 'seg' + s, title: s + ' · ' + n }));
        p = { id, name: 'Theo phân đoạn ' + id.slice(1), columns: cols, cells: Object.fromEntries(segs.map(([s]) => ['seg' + s, D.cards.filter((c) => c.seg === s).map((c) => c.id)])), parked: [] };
      }
      B.plans.push(p); B.active = id;
    });
  }
});
document.addEventListener('input', (e) => { if (e.target.id === 'find') applyFind(); });
$('delPlan').addEventListener('click', () => {
  if (B.plans.length < 2) return void ($('savedAt').textContent = 'phải còn ít nhất một phương án');
  if (Date.now() - delArm > 2500) { delArm = Date.now(); $('delPlan').textContent = '🗑 bấm lần nữa để xóa'; setTimeout(() => ($('delPlan').textContent = '🗑'), 2500); return; }
  delArm = 0; $('delPlan').textContent = '🗑';
  mutate(() => { B.plans = B.plans.filter((p) => p.id !== plan.id); B.active = B.plans[0].id; });
});
$('addCard').addEventListener('click', () => {
  const kind = $('kind').value, text = $('ctext').value.trim();
  mutate(() => { const id = 'X' + (B.nextCustom++); B.custom[id] = { kind, text }; });
  $('ctext').value = '';
});
$('aiGo').addEventListener('click', () => {
  $('aiGo').disabled = true; $('aiGo').textContent = '⏳ AI đang xếp…';
  vscode.postMessage({ type: 'suggest', note: $('aiNote').value, useBase: $('aiBase').checked, board: B });
});
function aiDone() { $('aiGo').disabled = false; $('aiGo').textContent = '✨ AI đề xuất'; }
function applySuggestion(r, source) {
  mutate(() => {
    const map = {};
    for (const n of r.newCards) { const id = 'X' + (B.nextCustom++); B.custom[id] = n.card; map[n.key] = id; }
    const rid = (id) => map[id] || id;
    const pid = 'p' + (B.nextPlan++);
    const p = { id: pid, name: r.name, columns: [], cells: {}, parked: r.parked.map(rid), seconds: {}, note: r.rationale, source };
    r.columns.forEach((c, i) => {
      const cid = 'a' + i;
      p.columns.push({ id: cid, title: c.title, hint: c.hint });
      p.cells[cid] = c.cards.map((x) => { const id = rid(x.id); if (x.seconds !== undefined) p.seconds[id] = x.seconds; return id; });
    });
    for (const [k, v] of Object.entries(r.energy)) B.energy[rid(k)] = v;
    B.plans.push(p); B.active = pid;
  });
}
$('undo').addEventListener('click', undo); $('redo').addEventListener('click', redo);
$('reload').addEventListener('click', () => vscode.postMessage({ type: 'reload' }));
$('openMd').addEventListener('click', () => vscode.postMessage({ type: 'openMd' }));
document.addEventListener('keydown', (e) => {
  if (!$('show').hidden) return showKey(e);
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
});

// ---------------- ▶ Xem lướt
let seq = [], si = 0, sT = 0, sStart = 0, sLeft = 0, playing = false;
$('play').addEventListener('click', () => {
  seq = plan.columns.flatMap((c) => (plan.cells[c.id] || []).map((id) => ({ id, col: c.title }))).filter((x) => !(B.custom[x.id] && B.custom[x.id].kind === 'ghi'));
  if (!seq.length) return void ($('savedAt').textContent = 'chưa có thẻ nào trong các cột');
  $('show').hidden = false; si = 0; playing = true; $('sPlay').textContent = '⏸'; showStep(0);
});
const speed = () => Number($('sSpeed').value) || 1;
const durOf = (x) => Math.max(0.6, secOf(x.id) || 1.5);
const seqTotal = () => seq.reduce((a, x) => a + durOf(x), 0);
function showStep(i) {
  clearTimeout(sT);
  if (i >= seq.length) { playing = false; $('sPlay').textContent = '▶'; si = seq.length - 1; return; }
  si = Math.max(0, i);
  const x = seq[si], c = byId.get(x.id), cu = B.custom[x.id];
  let h = '';
  if (cu && cu.kind === 'den') h = '';
  else if (cu && cu.kind === 'chu') h = '<div class="ph16"><div class="big">' + esc(cu.text) + '</div></div>';
  else if (cu) h = '<div class="ph16" style="opacity:.6">' + esc(cu.text) + '</div><div id="showSub">' + esc(cu.text) + '</div>';
  else if (c) {
    const sub = c.lines.map((l) => (l.speaker ? '<i>' + esc(l.speaker) + ':</i> ' : '') + esc(l.text)).join('<br>');
    h = (D.thumbs[x.id] ? '<img src="' + esc(D.thumbs[x.id]) + '">' : '<div class="ph16" style="background:' + segColor(c.segIndex, 0.18) + '"><div style="opacity:.55;font-size:.6em">' + esc(c.id) + '</div><div>' + esc(c.title) + '</div><div style="font-size:.5em;opacity:.6;max-width:80%;margin-top:10px">' + esc(c.desc.slice(0, 260)) + '</div></div>')
      + (sub ? '<div id="showSub">' + sub + '</div>' : '');
  }
  $('showStage').innerHTML = h;
  const before = seq.slice(0, si).reduce((a, y) => a + durOf(y), 0);
  $('sPos').textContent = (si + 1) + '/' + seq.length + ' · ' + x.id + ' · ' + x.col;
  $('sTime').textContent = fmt(before) + ' / ' + fmt(seqTotal());
  $('sBar').style.width = (before / seqTotal()) * 100 + '%';
  sLeft = durOf(x) * 1000 / speed();
  if (playing) { sStart = Date.now(); sT = setTimeout(() => showStep(si + 1), sLeft); }
}
function togglePlay() {
  if (playing) { playing = false; clearTimeout(sT); sLeft -= Date.now() - sStart; $('sPlay').textContent = '▶'; }
  else { playing = true; $('sPlay').textContent = '⏸'; if (si >= seq.length - 1 && sLeft <= 0) return showStep(0); sStart = Date.now(); sT = setTimeout(() => showStep(si + 1), Math.max(50, sLeft)); }
}
function closeShow() { playing = false; clearTimeout(sT); $('show').hidden = true; }
function showKey(e) {
  if (e.key === 'Escape') closeShow();
  else if (e.key === ' ') { e.preventDefault(); togglePlay(); }
  else if (e.key === 'ArrowRight') showStep(si + 1);
  else if (e.key === 'ArrowLeft') showStep(si - 1);
}
$('sPlay').addEventListener('click', togglePlay); $('sClose').addEventListener('click', closeShow);
$('sNext').addEventListener('click', () => showStep(si + 1)); $('sPrev').addEventListener('click', () => showStep(si - 1));
`;
