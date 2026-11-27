// 📦 Tài nguyên tải từ mạng (1.9.3) — bảng trong tab 📦 Tài nguyên tập / 📦 Tài nguyên dự án: ảnh · video · âm thanh · tài liệu.
// Xem đã tải chưa · ⬇ tải (một / tất cả còn thiếu) · 👁 mở · 🗑 xóa · ✎ sửa dòng sổ / tiểu mục · ＋ thêm link · 🔄 đồng bộ link prompt → sổ CSV.
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { KIND_LABEL, LibRow, appendRegistry, libraryRows, saveName, syncRows, validFileName } from '../core/mediaLibrary';
import { WEB_DEFAULTS, downloadFile, downloadUrl } from '../core/webAssets';
import { Studio } from './studio';

export class LibraryController {
  /** trạng thái tải gần nhất theo mã — "⏳ đang tải…" · "✓ 812 KB" · "✗ HTTP 404 …" */
  private busy = new Map<string, string>();
  private running = false;

  constructor(private studio: Studio, private webview: vscode.Webview, private post: () => void) {}

  cfg() {
    return { ...WEB_DEFAULTS, ...(this.studio.config?.project.webAssets ?? {}) };
  }

  /** dòng của cấp này: tập → mã EPnn_… + ảnh mạng các cảnh của tập · dự án → dòng không thuộc tập nào */
  rows(ep?: string): LibRow[] {
    const model = this.studio.model;
    if (!model) return [];
    const c = this.cfg();
    const eps = ep ? model.episodes.filter((e) => e.id === ep) : model.episodes;
    const all = libraryRows({ root: model.config.root, registry: c.registry, dir: c.dir, episodes: eps });
    return ep ? all.filter((r) => r.ep === ep) : all;
  }

  vm(ep?: string) {
    const model = this.studio.model;
    if (!model) return undefined;
    const c = this.cfg();
    const all = this.rows(ep);
    const mine = ep ? all : all.filter((r) => !r.ep);
    const uri = (abs: string) => this.webview.asWebviewUri(vscode.Uri.file(abs)).toString();
    const rows = mine.map((r) => ({
      name: r.name, file: r.file, kind: r.kind, kindLabel: KIND_LABEL[r.kind], url: r.url, page: r.page, license: r.license,
      usedFor: r.usedFor, note: r.note, desc: r.desc, scene: r.scene, prompt: r.prompt, status: r.status,
      csvLine: r.csvLine, inCsv: r.csvLine !== undefined, local: r.local, src: r.local ? uri(r.local) : undefined,
      size: r.size, busy: this.busy.get(r.name),
    }));
    // cấp dự án: tổng theo tập
    const perEp = ep ? [] : model.episodes.filter((e) => !e.dropped).map((e) => {
      const rs = all.filter((r) => r.ep === e.id);
      return { ep: e.id, label: e.release ?? e.id, total: rs.length, have: rs.filter((r) => r.local).length,
        canDl: rs.filter((r) => !r.local && r.url).length, manual: rs.filter((r) => !r.local && !r.url).length, notInCsv: rs.filter((r) => !r.csvLine && r.prompt && (r.url || r.page)).length };
    }).filter((x) => x.total);
    return {
      scope: ep ? 'ep' : 'project', ep, registry: c.registry, dir: c.dir, regExists: this.studio.exists(c.registry),
      dirAbs: this.studio.abs(c.dir), running: this.running,
      rows, perEp, toSync: syncRows(ep ? all : all).length,
    };
  }

  /** true = đã xử lý tin */
  async handle(m: any, ep?: string): Promise<boolean> {
    switch (m.type) {
      case 'libDownload': await this.download(ep, m.names ?? 'missing'); return true;
      case 'libDelete': await this.remove(ep, String(m.name)); return true;
      case 'libAdd': this.add(m.row); return true;
      case 'libSync': this.sync(ep); return true;
      case 'libOpen': {
        const r = this.rows(ep).find((x) => x.name === m.name);
        if (r?.local) await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(r.local));
        return true;
      }
      case 'libReveal': {
        const r = this.rows(ep).find((x) => x.name === m.name);
        const abs = r?.local ?? this.studio.abs(this.cfg().dir);
        fs.mkdirSync(r?.local ? path.dirname(abs) : abs, { recursive: true });
        await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(abs));
        return true;
      }
      case 'libOpenEp':
        await vscode.commands.executeCommand('aiFilmStudio.openStep', 'tham-chieu', { ep: String(m.ep) });
        return true;
    }
    return false;
  }

  /** ⬇ tải: names = danh sách mã, hoặc 'missing' = mọi dòng còn thiếu có link của cấp này */
  private async download(ep: string | undefined, names: string[] | 'missing'): Promise<void> {
    if (this.running) return void vscode.window.showInformationMessage('Đang tải đợt trước — chờ xong rồi bấm tiếp.');
    const scope = ep ? this.rows(ep) : this.rows().filter((r) => !r.ep);
    const todo = names === 'missing' ? scope.filter((r) => !r.local && r.url) : scope.filter((r) => names.includes(r.name) && r.url);
    if (!todo.length) {
      const one = names !== 'missing' && scope.find((r) => names.includes(r.name));
      return void vscode.window.showWarningMessage(one ? `${one.name}: chưa có link tải trực tiếp — mở trang nguồn tải tay, lưu vào ${this.cfg().dir}/ đúng tên ${saveName(one)}; hoặc ghi url_tai vào sổ ${this.cfg().registry}.` : 'Không còn file nào thiếu có link tải.');
    }
    const c = this.cfg();
    this.running = true;
    todo.forEach((r) => this.busy.set(r.name, '⏳ chờ tải…'));
    this.post();
    let ok = 0, bad = 0;
    for (const r of todo) {
      this.busy.set(r.name, '⏳ đang tải…');
      this.post();
      try {
        const n = await downloadFile(downloadUrl(r.url!, r.kind === 'anh' && !/\.svg$/i.test(r.file) ? c.maxWidth : 0), path.join(this.studio.abs(c.dir), saveName(r)), { timeoutMs: r.kind === 'video' ? 600000 : 120000 });
        this.busy.set(r.name, `✓ ${n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.round(n / 1024) + ' KB'}`);
        ok++;
      } catch (e: any) {
        this.busy.set(r.name, `✗ ${String(e?.message ?? e)} — máy chặn tải thì bấm ở laptop`);
        bad++;
      }
      if (todo.length > 1) await new Promise((res) => setTimeout(res, 500));   // nhẹ tay với máy chủ (Commons)
    }
    this.running = false;
    this.post();
    if (todo.length > 1) vscode.window.showInformationMessage(`Tải xong ${ok}/${todo.length}${bad ? ` · lỗi ${bad} (xem cột Trạng thái)` : ''} → ${c.dir}/`);
  }

  private async remove(ep: string | undefined, name: string): Promise<void> {
    const r = this.rows(ep).find((x) => x.name === name);
    if (!r?.local) return;
    const yes = await vscode.window.showWarningMessage(`Xóa ${path.basename(r.local)} khỏi máy này? (dòng trong sổ link giữ nguyên — tải lại được)`, { modal: true }, 'Xóa');
    if (yes !== 'Xóa') return;
    fs.unlinkSync(r.local);
    this.busy.delete(name);
    this.post();
  }

  private regAbs() {
    return this.studio.abs(this.cfg().registry);
  }

  private writeReg(rows: Parameters<typeof appendRegistry>[1]) {
    const abs = this.regAbs();
    const text = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, appendRegistry(text, rows), 'utf8');
  }

  /** ＋ thêm link vào sổ CSV */
  private add(row: any): void {
    const file = String(row?.file ?? '').trim();
    const url = String(row?.url ?? '').trim(), page = String(row?.page ?? '').trim();
    if (!validFileName(file)) return void vscode.window.showWarningMessage(`Tên file "${file}" chưa hợp lệ — dạng <mã>.<đuôi>, vd. EP01_A03_W1.jpg · EP01_B02_A1.mp3 · REF_W_AO_GIAO_LINH.jpg (không dấu, không cách).`);
    if (!url && !page) return void vscode.window.showWarningMessage('Cần ít nhất link tải (url_tai) hoặc trang nguồn.');
    if (url && !/^https?:\/\//.test(url)) return void vscode.window.showWarningMessage('Link tải phải bắt đầu bằng http(s)://');
    if (this.rows().some((r) => r.csvLine !== undefined && r.file === file)) return void vscode.window.showWarningMessage(`${file} đã có trong sổ — sửa dòng cũ (✎).`);
    this.writeReg([{ file, url: url || undefined, page: page || undefined, license: row.license?.trim(), usedFor: row.usedFor?.trim(), note: row.note?.trim() }]);
    vscode.window.showInformationMessage(`Đã thêm ${file} vào ${this.cfg().registry} — xem bằng git diff.`);
    this.studio.refresh();
    this.post();
  }

  /** 🔄 link ở tiểu mục ảnh mạng của cảnh mà sổ chưa có → thêm vào sổ (một chiều) */
  sync(ep?: string, quiet = false): number {
    const add = syncRows(this.rows(ep));
    if (!add.length) {
      if (!quiet) vscode.window.showInformationMessage('Sổ link đã có mọi link ghi trong prompt cảnh.');
      return 0;
    }
    this.writeReg(add);
    vscode.window.showInformationMessage(`Đã ghi ${add.length} link từ prompt cảnh vào sổ ${this.cfg().registry}: ${add.map((r) => r.file).slice(0, 8).join(', ')}${add.length > 8 ? '…' : ''}`);
    this.studio.refresh();
    this.post();
    return add.length;
  }
}

/** phần webview: bảng + bộ lọc + form thêm link. Dùng esc / inlineMd của CLIENT_JS. */
export const LIBRARY_JS = `
let libFilter = { kind: '', st: '', q: '' };
function libSize(n) { return n === undefined ? '' : n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
function libPreview(r) {
  if (!r.src) return '<span class="muted">' + (r.url ? 'chưa tải' : r.page ? 'tải tay' : '—') + '</span>';
  if (r.kind === 'anh') return '<img src="' + esc(r.src) + '" class="libOpen" data-name="' + esc(r.name) + '" title="mở ' + esc(r.file) + '" style="max-height:64px;max-width:120px;cursor:pointer">';
  if (r.kind === 'am') return '<audio controls preload="none" src="' + esc(r.src) + '" style="width:180px;height:30px"></audio>';
  if (r.kind === 'video') return '<video controls preload="metadata" src="' + esc(r.src) + '" style="max-width:160px;max-height:90px"></video>';
  return '<button class="link libOpen" data-name="' + esc(r.name) + '">👁 mở</button>';
}
function libHtml(lib) {
  const rows = lib.rows;
  const n = (f) => rows.filter(f).length;
  const kinds = [['', 'tất cả'], ['anh', '🖼 ảnh'], ['video', '🎞 video'], ['am', '🔊 âm thanh'], ['tai-lieu', '📄 tài liệu'], ['khac', '· khác']].filter((k) => !k[0] || n((r) => r.kind === k[0]));
  const sts = [['', 'mọi trạng thái'], ['co', '✓ đã tải'], ['thieu', '⬇ chưa tải, có link'], ['tay', '🔍 chỉ có trang (tải tay)'], ['ngoai', '＋ chưa vào sổ']];
  const missing = n((r) => !r.local && r.url);
  let h = '<div class="row" style="margin:6px 0;flex-wrap:wrap;gap:6px">'
    + '<button id="libAll"' + (missing && !lib.running ? '' : ' disabled') + '>⬇ Tải tất cả còn thiếu (' + missing + ')</button>'
    + '<button class="sec" id="libSync"' + (lib.toSync ? '' : ' disabled') + ' title="link ghi ở tiểu mục ảnh mạng của cảnh mà sổ chưa có → ghi vào sổ CSV">🔄 Đồng bộ link prompt → sổ (' + lib.toSync + ')</button>'
    + '<button class="sec" id="libAddT">＋ Thêm link</button>'
    + '<button class="link" data-open="' + esc(lib.registry) + '">✎ sổ ' + esc(lib.registry) + '</button>'
    + '<button class="link" id="libDir" title="' + esc(lib.dirAbs) + '">📂 ' + esc(lib.dir) + '/</button></div>';
  const pre = lib.scope === 'ep' ? lib.ep + '_' : '';
  h += '<div id="libForm" class="card" hidden><b>＋ Thêm link vào sổ</b> <span class="muted">— tên file = mã: ảnh <code>' + esc(pre) + 'A03_W1.jpg</code> · âm thanh <code>' + esc(pre) + 'B02_A1.mp3</code> · video <code>' + esc(pre) + 'C01_R1.mp4</code> · tư liệu <code>REF_W_…</code></span>'
    + '<table style="width:100%;margin-top:4px">'
    + [['file', 'Tên file *', pre], ['url', 'Link tải (url_tai)', 'https://…'], ['page', 'Trang nguồn', 'https://…'], ['license', 'Quyền', 'PD · CC BY-SA 4.0 · tự thu…'], ['usedFor', 'Dùng cho', 'cảnh / đoạn / nghiên cứu'], ['note', 'Ghi chú', '']]
      .map((f) => '<tr><td style="width:150px">' + f[1] + '</td><td><input class="libF" data-k="' + f[0] + '" style="width:100%"' + (f[0] === 'file' ? ' value="' + esc(f[2]) + '"' : ' placeholder="' + esc(f[2]) + '"') + '></td></tr>').join('')
    + '</table><div class="row" style="margin-top:4px"><button id="libAddOk">Ghi vào sổ</button><button class="sec" id="libAddX">Thôi</button><span class="muted">cần link tải hoặc trang nguồn</span></div></div>';
  h += '<div class="row" style="margin:4px 0;gap:6px;flex-wrap:wrap">'
    + kinds.map((k) => '<button class="' + (libFilter.kind === k[0] ? '' : 'sec ') + 'libK" data-k="' + k[0] + '">' + k[1] + (k[0] ? ' ' + n((r) => r.kind === k[0]) : ' ' + rows.length) + '</button>').join('')
    + '<select id="libSt">' + sts.map((s) => '<option value="' + s[0] + '"' + (libFilter.st === s[0] ? ' selected' : '') + '>' + s[1] + '</option>').join('') + '</select>'
    + '<input id="libQ" placeholder="lọc: mã, cảnh, nội dung…" value="' + esc(libFilter.q) + '" style="flex:1;min-width:160px"></div>';
  if (!rows.length) return h + '<p class="muted">' + (lib.scope === 'ep' ? 'Tập chưa có tài nguyên mạng — ảnh mạng do AI góp ý ở ⑨ của từng cảnh, hoặc ＋ Thêm link.' : 'Sổ chưa có tài nguyên cấp dự án (dòng không mang mã tập) — ＋ Thêm link.') + '</p>';
  h += '<div style="overflow-x:auto"><table id="libTable" style="width:100%"><tr><th style="width:130px">Xem</th><th>Mã · file</th><th>Nội dung</th><th>Nguồn</th><th>Đã tải</th><th style="width:140px"></th></tr>';
  for (const r of rows) {
    const st = r.local ? 'co' : r.url ? 'thieu' : 'tay';
    const off = r.status === 'dropped';
    const what = [r.desc, r.usedFor, r.note].filter(Boolean);
    const src = (r.page ? '<a href="' + esc(r.page) + '" title="' + esc(r.page) + '">trang ↗</a>' : '') + (r.url ? (r.page ? ' · ' : '') + '<a href="' + esc(r.url) + '" title="' + esc(r.url) + '">link ↗</a>' : '')
      + (r.license ? '<div class="muted">' + esc(r.license) + '</div>' : '');
    const where = (r.scene ? '<a data-open="' + esc(r.prompt.file) + '" data-line="' + r.prompt.line + '" title="tiểu mục ảnh mạng ở ⑨">cảnh ' + esc(r.scene) + '</a> ' : '')
      + (r.inCsv ? '<a data-open="' + esc(lib.registry) + '" data-line="' + r.csvLine + '" class="muted" title="dòng trong sổ link">sổ</a>' : '<span class="err" title="link chỉ ở prompt cảnh — 🔄 Đồng bộ để ghi vào sổ">chưa vào sổ</span>');
    const dl = r.local ? '✓ <span class="muted">' + libSize(r.size) + '</span>' : r.url ? '<span class="muted">chưa</span>' : '<span class="muted">🔍 tải tay</span>';
    const acts = (r.url ? '<button class="sec libDl" data-name="' + esc(r.name) + '"' + (lib.running ? ' disabled' : '') + '>⬇ ' + (r.local ? 'lại' : 'tải') + '</button>' : '')
      + (r.local ? ' <button class="link libOpen" data-name="' + esc(r.name) + '" title="mở trong VS Code">👁</button><button class="link libRev" data-name="' + esc(r.name) + '" title="hiện trong thư mục">📂</button><button class="link libRm" data-name="' + esc(r.name) + '" title="xóa file khỏi máy này">🗑</button>' : '')
      + (r.busy ? '<div class="' + (r.busy.startsWith('✗') ? 'err' : 'muted') + '" style="font-size:.85em">' + esc(r.busy) + '</div>' : '');
    const hay = (r.name + ' ' + (r.scene || '') + ' ' + what.join(' ') + ' ' + (r.license || '')).toLowerCase();
    h += '<tr class="libRow" data-kind="' + r.kind + '" data-st="' + st + (r.inCsv ? '' : ' ngoai') + '" data-hay="' + esc(hay) + '"' + (off ? ' style="opacity:.5"' : '') + '><td>' + libPreview(r) + '</td>'
      + '<td><code>' + esc(r.name) + '</code><div class="muted" style="font-size:.85em">' + esc(r.kindLabel) + (r.file && r.file !== r.name ? ' · ' + esc(r.file) : '') + '</div><div style="font-size:.85em">' + where + '</div></td>'
      + '<td>' + (what.length ? esc(what[0]) + (what.length > 1 ? '<div class="muted" style="font-size:.9em">' + esc(what.slice(1).join(' · ').slice(0, 200)) + '</div>' : '') : '<span class="muted">—</span>') + '</td>'
      + '<td>' + (src || '<span class="err">chưa có link</span>') + '</td><td style="white-space:nowrap">' + dl + '</td><td>' + acts + '</td></tr>';
  }
  return h + '</table></div><p class="muted">Sổ CSV là gốc: dòng nào có <b>url_tai</b> thì tool tải được (chung sổ với script <code>tai_tai_nguyen.py</code>); dòng chỉ có trang nguồn thì tải tay, lưu vào <code>' + esc(lib.dir) + '/</code> đúng tên file. Thư mục này không vào git. Máy chặn tải thì bấm ⬇ ở laptop.</p>';
}
function libApplyFilter() {
  document.querySelectorAll('.libRow').forEach((tr) => {
    const okK = !libFilter.kind || tr.dataset.kind === libFilter.kind;
    const okS = !libFilter.st || tr.dataset.st.split(' ').includes(libFilter.st);
    const okQ = !libFilter.q || tr.dataset.hay.includes(libFilter.q.toLowerCase());
    tr.hidden = !(okK && okS && okQ);
  });
}
function libEpsHtml(lib) {
  if (!lib.perEp.length) return '<p class="muted">Chưa tập nào có tài nguyên mạng.</p>';
  return '<table><tr><th>Tập</th><th>Tổng</th><th>Đã tải</th><th>Chưa tải, có link</th><th>Tải tay</th><th>Chưa vào sổ</th><th></th></tr>' + lib.perEp.map((x) =>
    '<tr><td><b>' + esc(x.label) + '</b>' + (x.label !== x.ep ? ' <span class="muted">' + esc(x.ep) + '</span>' : '') + '</td><td>' + x.total + '</td><td>' + x.have + '</td><td>' + (x.canDl ? '<span class="err">' + x.canDl + '</span>' : '0') + '</td><td>' + x.manual + '</td><td>' + x.notInCsv + '</td>'
    + '<td><button class="link libEp" data-ep="' + esc(x.ep) + '">mở 📦 tập</button></td></tr>').join('') + '</table>';
}
document.addEventListener('click', (e) => {
  const t = e.target;
  if (!t || !t.closest) return;
  const nm = (sel) => { const b = t.closest(sel); return b ? b.dataset.name : undefined; };
  if (t.id === 'libAll') { t.disabled = true; vscode.postMessage({ type: 'libDownload', names: 'missing' }); }
  if (t.id === 'libSync') vscode.postMessage({ type: 'libSync' });
  if (t.id === 'libDir') vscode.postMessage({ type: 'libReveal', name: '' });
  if (t.id === 'libAddT' || t.id === 'libAddX') { const f = document.getElementById('libForm'); if (f) f.hidden = t.id === 'libAddX' ? true : !f.hidden; }
  if (t.id === 'libAddOk') {
    const row = {}; document.querySelectorAll('.libF').forEach((x) => { row[x.dataset.k] = x.value; });
    vscode.postMessage({ type: 'libAdd', row: row });
  }
  let v;
  if ((v = nm('.libDl')) !== undefined) { t.closest('.libDl').disabled = true; vscode.postMessage({ type: 'libDownload', names: [v] }); }
  if ((v = nm('.libOpen')) !== undefined) vscode.postMessage({ type: 'libOpen', name: v });
  if ((v = nm('.libRev')) !== undefined) vscode.postMessage({ type: 'libReveal', name: v });
  if ((v = nm('.libRm')) !== undefined) vscode.postMessage({ type: 'libDelete', name: v });
  const k = t.closest('.libK');
  if (k) { libFilter.kind = k.dataset.k; document.querySelectorAll('.libK').forEach((b) => b.classList.toggle('sec', b !== k)); libApplyFilter(); }
  const ep = t.closest('.libEp');
  if (ep) vscode.postMessage({ type: 'libOpenEp', ep: ep.dataset.ep });
});
document.addEventListener('change', (e) => { if (e.target && e.target.id === 'libSt') { libFilter.st = e.target.value; libApplyFilter(); } });
document.addEventListener('input', (e) => { if (e.target && e.target.id === 'libQ') { libFilter.q = e.target.value; libApplyFilter(); } });
`;
