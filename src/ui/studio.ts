// Trạng thái chung của extension: gốc dự án, cấu hình, mô hình đã quét, ghi chú, lỗi soát. Quét lại khi file đổi.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { StudioConfig, hasStudio, loadStudioConfig } from '../core/config';
import { ledgerPath, loadLedger, saveLedger, syncLedger } from '../core/codes';
import { Issue, lintProject } from '../core/lint';
import { Note, scanNotes } from '../core/notes';
import { SceneSource, StaleScene, acceptSource, checkSources, collectSources, ledgerFile, loadSourceLedger, saveSourceLedger, snapshotDir, snapshotText, writeSnapshots } from '../core/promptSource';
import { ProjectModel, scanProject } from '../core/scanner';

export class Studio implements vscode.Disposable {
  root?: string;
  config?: StudioConfig;
  model?: ProjectModel;
  notes: Note[] = [];
  issues: Issue[] = [];
  /** ⚠ prompt cũ — khóa EP00_A03 (core/promptSource.ts; chỉ khi project.yaml có promptSource) */
  stale = new Map<string, StaleScene>();
  private sources = new Map<string, SceneSource>();
  error?: string;
  readonly output = vscode.window.createOutputChannel('AI Film Studio');

  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private watcher?: vscode.FileSystemWatcher;
  private timer?: NodeJS.Timeout;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(readonly context: vscode.ExtensionContext) {
    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('aiFilmStudio.projectRoot') || e.affectsConfiguration('aiFilmStudio.mediaRoot')) this.load();
      }),
    );
  }

  get settings() {
    return vscode.workspace.getConfiguration('aiFilmStudio');
  }

  /** Gốc dự án: setting → thư mục workspace có .studio/project.yaml → thư mục workspace đầu tiên */
  findRoot(): string | undefined {
    const configured = this.settings.get<string>('projectRoot');
    if (configured) return configured;
    const folders = vscode.workspace.workspaceFolders ?? [];
    return folders.find((f) => hasStudio(f.uri.fsPath))?.uri.fsPath ?? folders[0]?.uri.fsPath;
  }

  load(): void {
    this.root = this.findRoot();
    this.watcher?.dispose();
    this.watcher = undefined;
    this.config = undefined;
    this.model = undefined;
    vscode.commands.executeCommand('setContext', 'aiFilmStudio.ready', false);
    if (!this.root || !hasStudio(this.root)) {
      this.error = this.root ? `Thư mục ${this.root} chưa có .studio/project.yaml` : 'Chưa mở thư mục nào';
      this.changed.fire();
      return;
    }
    this.watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(this.root, '**/*.{md,yaml,json}'));
    const kick = (u: vscode.Uri) => {
      if (!u.fsPath.includes(`${path.sep}.studio${path.sep}runs${path.sep}`)) this.scheduleRefresh();
    };
    this.watcher.onDidChange(kick);
    this.watcher.onDidCreate(kick);
    this.watcher.onDidDelete(kick);
    this.refresh();
  }

  scheduleRefresh(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh(), 600);
  }

  refresh(): void {
    if (!this.root) return this.load();
    try {
      this.config = loadStudioConfig(this.root);
      this.model = scanProject(this.config, this.settings.get<string>('mediaRoot') || undefined);
      this.notes = scanNotes(this.root, this.config.project);
      this.issues = lintProject(this.model);
      // Sổ mã: ghi thêm mọi mã đang thấy → mã bỏ sau này vẫn không bị cấp lại
      const lp = ledgerPath(this.model);
      const ledger = loadLedger(lp);
      if (syncLedger(this.model, ledger)) saveLedger(lp, ledger);
      this.checkPromptSources();
      this.error = undefined;
      vscode.commands.executeCommand('setContext', 'aiFilmStudio.ready', true);
    } catch (e: any) {
      this.error = `Lỗi đọc cấu hình .studio/: ${e.message}`;
      this.output.appendLine(this.error);
    }
    this.changed.fire();
  }

  /** ⚠ prompt cũ: so nguồn từng cảnh với sổ .studio/prompt-nguon.json, ghi sổ khi có mốc mới, thêm cảnh báo vào tab Problems */
  private checkPromptSources(): void {
    this.stale.clear();
    this.sources.clear();
    const cfg = this.model?.config.project.promptSource;
    if (!this.model || !this.root || !cfg) return;
    const list = collectSources(this.model);
    list.forEach((s) => this.sources.set(s.key, s));
    const file = ledgerFile(this.root, cfg);
    const ledger = loadSourceLedger(file);
    const r = checkSources(list, ledger);
    if (r.changed) saveSourceLedger(file, ledger);
    writeSnapshots(this.root, r.restamp);
    for (const x of r.stale) {
      this.stale.set(x.key, x);
      this.issues.push({ file: x.promptFile, line: x.promptLine, severity: 'warning',
        message: `${x.scene}: ${x.changed.join(' + ')} đã đổi sau lần cuối sửa prompt — soát lại prompt ⑨ / ⑩ (hoặc "✔ Prompt vẫn đúng" ở tab cảnh)` });
    }
  }

  /** "✔ Prompt vẫn đúng" — nhận nguồn hiện tại của cảnh làm mốc */
  acceptPrompt(key: string): void {
    const s = this.sources.get(key);
    const cfg = this.model?.config.project.promptSource;
    if (!s || !this.root || !cfg) return;
    const file = ledgerFile(this.root, cfg);
    const ledger = loadSourceLedger(file);
    acceptSource(s, ledger);
    saveSourceLedger(file, ledger);
    writeSnapshots(this.root, [s]);
    this.refresh();
  }

  /** Diff nguồn lúc ghi mốc ↔ nguồn bây giờ (bản chụp chỉ có ở máy đã ghi mốc) */
  async promptSourceDiff(key: string): Promise<void> {
    const s = this.sources.get(key);
    if (!s || !this.root) return;
    const d = snapshotDir(this.root);
    const before = path.join(d, `${key}.md`);
    if (!fs.existsSync(before)) {
      vscode.window.showInformationMessage(`Máy này chưa có bản chụp nguồn của ${key} (mốc ghi ở máy khác) — xem bảng cảnh / lời bằng git diff.`);
      return;
    }
    const now = path.join(d, `${key}.hien-tai.md`);
    fs.writeFileSync(now, snapshotText(s), 'utf8');
    await vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(before), vscode.Uri.file(now), `${key}: nguồn lúc viết prompt ↔ bây giờ`);
  }

  rel(abs: string): string {
    return this.root ? path.relative(this.root, abs).split(path.sep).join('/') : abs;
  }

  /** đường dẫn tuyệt đối — tương đối tính từ gốc repo, `~/…` là thư mục nhà của máy này */
  abs(rel: string): string {
    if (rel === '~' || rel.startsWith('~/')) return path.join(os.homedir(), rel.slice(1));
    return path.isAbsolute(rel) ? rel : path.join(this.root ?? '', rel);
  }

  inRepo(abs: string): boolean {
    const r = path.relative(this.root ?? '', abs);
    return !!this.root && !r.startsWith('..') && !path.isAbsolute(r);
  }

  exists(rel: string): boolean {
    return fs.existsSync(this.abs(rel));
  }

  dispose(): void {
    this.watcher?.dispose();
    this.changed.dispose();
    this.output.dispose();
    this.disposables.forEach((d) => d.dispose());
  }
}

export async function openFileAt(abs: string, line = 0, beside = true): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(abs);
  const pos = new vscode.Position(Math.min(line, doc.lineCount - 1), 0);
  await vscode.window.showTextDocument(doc, {
    viewColumn: beside ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active,
    selection: new vscode.Range(pos, pos),
    preview: false,
  });
}

export async function openPreview(abs: string): Promise<void> {
  await vscode.commands.executeCommand('markdown.showPreviewToSide', vscode.Uri.file(abs));
}
