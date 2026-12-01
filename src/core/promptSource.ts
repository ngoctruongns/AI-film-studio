// ⚠ Prompt cũ (1.10 — học từ ComfyReel "Changed", 30/11/2026): cảnh bị sửa (dòng bảng cảnh, câu lời) SAU lần cuối prompt của cảnh được viết
// → báo "prompt cần soát lại". Không cần ai bấm Nhận: mỗi lần quét, tool băm 3 nguồn của cảnh — dòng cảnh (bỏ cột Trạng thái),
// các câu lời <cảnh>_L…, mục "## <cảnh>" trong <X>_prompt.md — rồi so với sổ .studio/prompt-nguon.json:
//   nguồn không đổi                    → ghi lại băm prompt (prompt sửa tự do)
//   nguồn đổi + prompt cũng đã đổi    → coi như prompt đã soạn lại theo cảnh mới → ghi mốc mới
//   nguồn đổi + prompt chưa đổi       → ⚠ prompt cũ (tới khi prompt được sửa, hoặc người bấm "✔ Prompt vẫn đúng")
// Bản chụp nguồn lúc ghi mốc để ở .studio/runs/prompt-nguon/ (ngoài git) — để "Xem thay đổi" bằng diff của VS Code.
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { STUDIO_DIR, ProjectConfig } from './config';
import { columnIndex, parseTables, stripMd } from './markdown';
import { ProjectModel, Segment } from './scanner';
import { sceneSection } from './scenePrompts';

export interface PromptSourceConfig {
  /** sổ băm (vào git) — mặc định .studio/prompt-nguon.json */
  ledger?: string;
}

export interface SourceHashes {
  canh: string;
  loi: string;
  prompt: string;
}

export interface PromptSourceLedger {
  version: 1;
  scenes: Record<string, SourceHashes>;
}

export interface SceneSource {
  /** EP00_A03 */
  key: string;
  ep: string;
  scene: string;
  /** nguồn dạng chữ (để chụp + so) */
  text: { canh: string; loi: string };
  hashes: SourceHashes;
  /** file prompt (tuyệt đối) + dòng tiêu đề mục cảnh (0-based) */
  promptFile: string;
  promptLine: number;
}

export interface StaleScene {
  key: string;
  ep: string;
  scene: string;
  /** nguồn nào đổi: 'bảng cảnh' · 'lời' */
  changed: string[];
  promptFile: string;
  promptLine: number;
}

const hash = (s: string) => createHash('sha1').update(s, 'utf8').digest('hex').slice(0, 12);
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const read = (f?: string) => (f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');

export function ledgerFile(root: string, cfg: PromptSourceConfig | undefined): string {
  return path.join(root, cfg?.ledger ?? `${STUDIO_DIR}/prompt-nguon.json`);
}

export function snapshotDir(root: string): string {
  return path.join(root, STUDIO_DIR, 'runs', 'prompt-nguon');
}

export function loadSourceLedger(file: string): PromptSourceLedger {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { version: 1, scenes: j.scenes ?? {} };
  } catch {
    return { version: 1, scenes: {} };
  }
}

export function saveSourceLedger(file: string, l: PromptSourceLedger): void {
  const scenes = Object.fromEntries(Object.keys(l.scenes).sort().map((k) => [k, l.scenes[k]]));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 1, scenes }, null, 1) + '\n', 'utf8');
}

/** Dòng cảnh `code` trong bảng cảnh → "- Cột: giá trị" mỗi dòng, bỏ cột Trạng thái */
export function sceneRowText(text: string, code: string, p: Pick<ProjectConfig, 'sceneTable'>): string {
  const st = p.sceneTable;
  for (const t of parseTables(text)) {
    const ci = columnIndex(t, st.codeColumn);
    if (ci < 0) continue;
    const si = columnIndex(t, st.statusColumn);
    const r = t.rows.find((x) => stripMd(x.cells[ci] ?? '').replace(/~/g, '').trim() === code);
    if (!r) continue;
    return t.headers.map((h, i) => (i === ci || i === si ? '' : `- ${stripMd(h)}: ${norm(r.cells[i] ?? '')}`)).filter(Boolean).join('\n');
  }
  return '';
}

/** Các câu lời của cảnh (mã `<cảnh>_L…`) → một dòng mỗi câu, bỏ cột Trạng thái + Mã cũ. Câu ⛔ / ❌ bỏ qua. */
export function sceneLinesText(text: string, code: string, p: Pick<ProjectConfig, 'linesTable' | 'status'>): string {
  const L = p.linesTable ?? { codeColumn: 'Mã', statusColumn: 'Trạng thái' };
  const dropped = p.status.dropped ?? ['❌', '⛔'];
  const out: string[] = [];
  for (const t of parseTables(text)) {
    const ci = columnIndex(t, L.codeColumn);
    if (ci < 0) continue;
    const si = columnIndex(t, L.statusColumn ?? 'Trạng thái');
    const oi = columnIndex(t, 'Mã cũ');
    for (const r of t.rows) {
      const c = stripMd(r.cells[ci] ?? '').trim();
      if (!new RegExp(`^${code}_L\\d+$`).test(c)) continue;
      if (si >= 0 && dropped.some((d) => (r.cells[si] ?? '').includes(d))) continue;
      out.push(`- ${c} · ` + t.headers.map((h, i) => (i === ci || i === si || i === oi ? '' : `${stripMd(h)}: ${norm(r.cells[i] ?? '')}`)).filter(Boolean).join(' · '));
    }
  }
  return out.join('\n');
}

/** Nguồn + băm của mọi cảnh còn sống có mục prompt */
export function collectSources(model: ProjectModel): SceneSource[] {
  const p = model.config.project;
  const out: SceneSource[] = [];
  for (const ep of model.episodes) {
    if (ep.legacy || ep.dropped) continue;
    for (const seg of ep.segments) {
      if (seg.dropped) continue;
      out.push(...segmentSources(ep.id, seg, p));
    }
  }
  return out;
}

function segmentSources(epId: string, seg: Segment, p: ProjectConfig): SceneSource[] {
  const pf = seg.files['prompt'];
  const ptext = read(pf);
  if (!pf || !ptext) return [];
  const canh = read(seg.files[p.sceneTable.file]);
  const loi = read(seg.files['loi']);
  const out: SceneSource[] = [];
  for (const sc of seg.scenes) {
    if (sc.status === 'dropped') continue;
    const sec = sceneSection(ptext, sc.code);
    if (!sec) continue;
    const text = { canh: sceneRowText(canh, sc.code, p), loi: sceneLinesText(loi, sc.code, p) };
    out.push({
      key: `${epId}_${sc.code}`, ep: epId, scene: sc.code, text,
      hashes: { canh: hash(text.canh), loi: hash(text.loi), prompt: hash(norm(sec.text)) },
      promptFile: pf, promptLine: sec.line,
    });
  }
  return out;
}

export function snapshotText(s: Pick<SceneSource, 'key' | 'text'>): string {
  return `# ${s.key} — nguồn của prompt\n\n## Bảng cảnh\n${s.text.canh || '(không có dòng)'}\n\n## Lời\n${s.text.loi || '(không có câu)'}\n`;
}

/** So nguồn với sổ — cập nhật sổ tại chỗ theo 3 luật ở đầu file. `restamp` = nguồn cần chụp lại (ghi mốc mới). */
export function checkSources(sources: SceneSource[], ledger: PromptSourceLedger): { stale: StaleScene[]; changed: boolean; restamp: SceneSource[] } {
  const stale: StaleScene[] = [];
  const restamp: SceneSource[] = [];
  let changed = false;
  for (const s of sources) {
    const old = ledger.scenes[s.key];
    const cur = s.hashes;
    if (!old) {
      ledger.scenes[s.key] = { ...cur };
      restamp.push(s);
      changed = true;
      continue;
    }
    const what = [old.canh !== cur.canh ? 'bảng cảnh' : '', old.loi !== cur.loi ? 'lời' : ''].filter(Boolean);
    if (!what.length) {
      if (old.prompt !== cur.prompt) {
        old.prompt = cur.prompt;
        changed = true;
      }
    } else if (old.prompt !== cur.prompt) {
      ledger.scenes[s.key] = { ...cur };
      restamp.push(s);
      changed = true;
    } else stale.push({ key: s.key, ep: s.ep, scene: s.scene, changed: what, promptFile: s.promptFile, promptLine: s.promptLine });
  }
  return { stale, changed, restamp };
}

/** "✔ Prompt vẫn đúng": nhận nguồn hiện tại làm mốc, giữ băm prompt */
export function acceptSource(s: SceneSource, ledger: PromptSourceLedger): void {
  ledger.scenes[s.key] = { ...s.hashes };
}

export function writeSnapshots(root: string, list: SceneSource[]): void {
  if (!list.length) return;
  const d = snapshotDir(root);
  fs.mkdirSync(d, { recursive: true });
  for (const s of list) fs.writeFileSync(path.join(d, `${s.key}.md`), snapshotText(s), 'utf8');
}
