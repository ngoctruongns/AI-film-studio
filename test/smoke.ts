// Chạy thử phần lõi (không cần VS Code) trên một dự án thật:
//   npm test -- <đường dẫn dự án>     (mặc định ../../.. = repo phim chứa thư mục tool)
import * as path from 'path';
import { loadStudioConfig } from '../src/core/config';
import { scanProject } from '../src/core/scanner';
import { lintProject } from '../src/core/lint';
import { scanNotes } from '../src/core/notes';
import { loadLedger, nextSceneCode, nextSegmentCode, syncLedger } from '../src/core/codes';
import { buildPrompt, resolveStep } from '../src/core/context';
import { applyManagedBlock } from '../src/core/gitignore';
import { formatDuration } from '../src/core/markdown';
import { nextEpisodeCode, numberReleases, slugify } from '../src/core/episodeList';
import { episodeDuration, parseDuration, parseSuggestions, readIdea, suggestPrompt, writeIdea } from '../src/core/idea';
import { isResource, listResources } from '../src/core/resources';
import { parseKhung, parseRegistry, protectRefBlocks, refPromptCode } from '../src/core/references';
import { sharedPromptIndex } from '../src/core/scenePrompts';
import { downloadFile, downloadUrl, parseCsv, parseWebPart, readLinkRegistry } from '../src/core/webAssets';
import { appendRegistry, mediaKind, saveName } from '../src/core/mediaLibrary';
import { projectRefUsage } from '../src/core/references';
import { lockedRows, protectSections, protectTable } from '../src/core/protect';
import { buildReviewPrompt, parseReview, replaceSubsection, PROPOSAL_OPEN, PROPOSAL_CLOSE } from '../src/core/clipReview';
import { PromptSourceLedger, SceneSource, acceptSource, checkSources, sceneLinesText, sceneRowText } from '../src/core/promptSource';
import { buildBreakdownPrompt, buildShots, parseBlacks, parseCuts, parseDuration as ffDuration, pickFrames } from '../src/core/videoBreakdown';

const root = path.resolve(process.argv[2] ?? path.join(__dirname, '../../../../..'));
const cfg = loadStudioConfig(root);
const t0 = Date.now();
const model = scanProject(cfg);
console.log(`Dự án: ${cfg.project.name} · quét ${Date.now() - t0} ms · ${model.episodes.length} tập · media: ${model.mediaFound ? model.mediaRoot : 'không thấy'}`);

for (const ep of model.episodes) {
  const segs = ep.segments.filter((s) => !s.dropped);
  const scenes = segs.flatMap((s) => s.scenes);
  console.log(
    `${ep.id} ${ep.legacy ? '(cấu trúc cũ)' : ''} phân đoạn ${segs.length} · cảnh ${scenes.length} · giây cảnh ${formatDuration(ep.sceneSeconds)} · dự kiến ${formatDuration(ep.plannedSeconds)} · phát hành ${ep.releaseDate?.toISOString().slice(0, 10) ?? '—'}`,
  );
  if (ep.id === 'EP01') {
    for (const s of ep.segments) {
      console.log(`   ${s.code}${s.dropped ? ' ❌' : ''} ${s.name.slice(0, 40)} · ${s.scenes.length} cảnh · files: ${Object.keys(s.files).join(',')} · lời ${s.lineCodes.length} · ${s.status ?? '?'}`);
    }
    const k = ep.segments.find((s) => s.code === 'K');
    console.log('   K02 =', JSON.stringify(k?.scenes.find((c) => c.code === 'K02'), null, 0).slice(0, 300));
  }
}

const issues = lintProject(model);
console.log(`\nLint: ${issues.length} vấn đề`);
for (const i of issues.slice(0, 8)) console.log(`  [${i.severity}] ${path.relative(root, i.file)}:${i.line + 1} ${i.message}`);

const notes = scanNotes(root, cfg.project);
console.log(`\nGhi chú: @C ${notes.filter((n) => n.kind === 'todo').length} · @T ${notes.filter((n) => n.kind === 'question').length}`);

const ledger = loadLedger(path.join(root, '.studio/ma-da-cap.json'));
syncLedger(model, ledger);
console.log(`\nMã kế tiếp EP01: phân đoạn ${nextSegmentCode(ledger, 'EP01')} · cảnh F ${nextSceneCode(ledger, 'EP01', 'F')} · cảnh K ${nextSceneCode(ledger, 'EP01', 'K')}`);

for (const [stepId, target] of [
  ['chia-canh', { ep: 'EP01', seg: 'K' }],
  ['anh', { ep: 'EP01', seg: 'K', scene: 'K02' }],
  ['kich-ban', { ep: 'EP01', seg: 'A' }],
] as const) {
  const step = cfg.pipeline.steps.find((s) => s.id === stepId)!;
  const rs = resolveStep(model, step, target);
  const bp = buildPrompt(model, rs, '', false);
  const bpc = buildPrompt(model, rs, '', true);
  console.log(`\n${rs.title} · cổng ${rs.gate.ok ? 'mở' : 'ĐÓNG: ' + rs.gate.reasons.join('; ')}`);
  for (const f of [...rs.inputs, ...(rs.output ? [rs.output] : [])]) {
    console.log(`   ${f.role === 'output' ? '→' : '·'} ${f.label} ${f.exists ? (f.found ? `✓ ${f.text?.length ?? 0} ký tự @dòng ${f.line + 1}` : '✗ không thấy mục') : '✗ chưa có file'}`);
  }
  console.log(`   token ≈ ${bp.estInputTokens} (model khác) · ≈ ${bpc.estInputTokens} (Claude Code tự đọc CLAUDE.md)`);
}

const gi = applyManagedBlock('a\nb\n', ['x/']);
console.log('\n.gitignore khối:\n' + gi + '---\nchạy lại không đổi: ' + (applyManagedBlock(gi, ['x/']) === gi));

// ---------------------------------------------------------------- soát prompt video (P1–P10) — prompt cố tình sai
import { lintPromptText } from '../src/core/promptLint';
import { appendAttempt, attemptStats, parseAttempts } from '../src/core/attempts';
{
  const bad = [
    '## F99 · thử',
    '**Nạp:** Image1 `F99_I0` · Image2 `F99_I1` · Image3 `@[DC_LINH_MINH]` · Image4 `a` · Image5 `b` · Image6 `c`',
    '```',
    'Lính chạy trên bãi.',
    '0–2 giây: như @Image1, Trương Phụ phi ngựa tới.',
    '【Cảnh 1】 như @Image2 · máy lùi rồi nâng lên cao',
    'Bốn quả đạn rơi xuống, Trương Phụ giơ gươm, @Image7 cháy.',
    '```',
    '## F98 · đúng',
    '**Nạp:** Image1 `F98_I0` · Image2 `@[TRUONGPHU_GOC]`',
    '```',
    'Thực hiện video lần lượt theo các cảnh sau. Bố trí: viên tướng Minh giữa khung, người như @Image2, là',
    'Trương Phụ.',
    '【Cảnh 1】 như @Image1 · trung cảnh · đứng yên',
    'Trương Phụ giơ gươm hô: {Hai quả cũng chém! 3 giây!}',
    'Ràng buộc: 1. Không chữ.',
    '```',
    '## F97 · đúng — thẻ @ = tên file đầy đủ (28/10/2026)',
    '**Nạp ảnh:** `EP01_F_B1_clay_2x2` · `EP01_REF_DC_LINH_MINH`',
    '**Nạp:** `EP01_F97_R1_I0` · `EP01_F97_R1_I9` · `EP01_REF_TRUONGPHU_GOC` · *(tùy chọn `EP01_F97_R1.mp4` — xe lăn thật)*',
    '```',
    'Thực hiện video lần lượt theo các cảnh sau. Bố trí: viên tướng Minh giữa khung, người như @EP01_REF_TRUONGPHU_GOC, là Trương Phụ.',
    '【Cảnh 1】 như @EP01_F97_R1_I0 · trung cảnh · đứng yên, lấy nhịp từ @EP01_F97_R1',
    'Trương Phụ giơ gươm.',
    '【Cảnh 2】 như @EP01_F97_R1_I9 · trung cảnh',
    'Ràng buộc: 1. Không chữ.',
    '```',
    '## F96 · đúng — prompt tiếng Anh (D-28)',
    '**Nạp:** `EP01_F96_R1_I0` · `EP01_F96_R1_I9` · `EP01_REF_TRUONGPHU_GOC`',
    '```',
    '@EP01_F96_R1_I0 is the first frame and @EP01_F96_R1_I9 is the final state. Generate the video shot by shot: dawn on a riverbank.',
    'Layout: a Ming general at the center, built like @EP01_REF_TRUONGPHU_GOC, is Trương Phụ (张辅).',
    '[Shot 1] as @EP01_F96_R1_I0 · medium shot · the camera holds still',
    'Trương Phụ raises his sword and shouts: {Ai rút lui — chém!} (speaks Vietnamese)',
    '[Shot 2] as @EP01_F96_R1_I9 · wide shot',
    'Constraints: 1. No subtitles.',
    '```',
    '## F95 · sai — tiếng Anh',
    '**Nạp:** `EP01_F95_R1_I0`',
    '```',
    'Generate the video shot by shot.',
    '[Shot 1] as @EP01_F95_R1_I0 · the camera pans then push in',
    'At 2 s four cannonballs fall, @EP01_F95_R1_I7 burns.',
    '```',
  ].join('\n');
  const cfgL = { maxRefs: 5, multiViewRef: '(@\\[|_REF_)DC_', names: ['Trương Phụ'], cameraMoves: ['lùi', 'nâng', 'pans', 'push in'], countNouns: ['quả', 'cannonballs'] };
  const got = lintPromptText(bad, cfgL);
  const rules = (from: number, to: number) => [...new Set(got.filter((g) => g.line >= from && g.line <= to).map((g) => g.rule))].sort();
  const want = ['P1', 'P10', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P9'];
  const f99 = rules(0, 8);
    console.log(`\nSoát prompt: F99 (sai) → ${f99.join(',')} ${JSON.stringify(f99) === JSON.stringify(want) ? '✓' : '✗ thiếu ' + want.filter((w) => !f99.includes(w))}`);
  const lines = bad.split('\n');
  const at = (h: string) => lines.findIndex((l) => l.startsWith(h));
  const okRange = rules(9, at('## F95') - 1);
  const f95 = rules(at('## F95'), 999);
  console.log(`Soát prompt: F98 / F97 / F96 (đúng — tên khai báo, thẻ tên file, tiếng Anh) → ${okRange.length ? '✗ ' + got.filter((g) => g.line >= 9 && g.line < at('## F95')).map((g) => g.message).join(' | ') : '✓ không báo'}`);
  const want95 = ['P10', 'P2', 'P4', 'P6', 'P9'];
  console.log(`Soát prompt: F95 (sai, tiếng Anh) → ${f95.join(',')} ${JSON.stringify(f95) === JSON.stringify(want95) ? '✓' : '✗ cần ' + want95}`);
  // ⑨/⑩ (17/11/2026): hai dòng "Nạp — chung" + "Nạp — riêng" là MỘT bảng nạp; dòng Nạp của tiểu mục "### Ảnh …" không soát như video
  const split = [
    '## A12 · Chế Bồng Nga · 5 s',
    '### Ảnh 1 · `EP01_A12_I0` — khung đầu',
    '**Nạp — chung:** `EP01_REF_DC_LINH_CHIEM` · `EP01_REF_CHE_BONG_NGA_GOC`',
    '**Nạp — riêng:** `EP01_A09_W2`',
    '### Video · Seedance 2.0 · 5 s',
    '**Nạp — chung (tập / dự án):** `EP01_REF_CHE_BONG_NGA_GOC`',
    '**Nạp — riêng (phân đoạn):** `EP01_A12_I0`',
    '```',
    '@EP01_A12_I0 là khung hình đầu. Người trên lưng voi là vua Chế Bồng Nga, khuôn mặt đúng như @EP01_REF_CHE_BONG_NGA_GOC.',
    'Thực hiện video lần lượt theo các cảnh sau:',
    '【Cảnh 1】 low angle. Con voi đứng yên.',
    'Ràng buộc: không phụ đề.',
    '```',
  ].join('\n');
  const gs = lintPromptText(split, cfgL).filter((g) => ['P1', 'P2', 'P3', 'P5'].includes(g.rule));
  console.log(`Soát prompt: ⑨/⑩ Nạp — chung + riêng → ${gs.length ? '✗ ' + gs.map((g) => g.message).join(' | ') : '✓ không báo P1 / P2 / P3 / P5'}`);
  if (JSON.stringify(f99) !== JSON.stringify(want) || okRange.length || JSON.stringify(f95) !== JSON.stringify(want95)) process.exitCode = 1;

  // sổ thử nghiệm
  const crit = ['dáng', 'đạn', 'thứ tự'];
  let log = appendAttempt(undefined, 'F · thử', { scene: 'F02', variant: 'A', model: '2.0 mini', credit: 40, seconds: 4, marks: ['bad', 'ok', 'warn'], usable: 'bad', note: 'đơ' }, crit, new Date('2026-10-28'));
  log = appendAttempt(log, 'F · thử', { scene: 'F02', variant: 'A', model: '2.0 mini', credit: 40, seconds: 4, marks: ['ok', 'ok', 'ok'], usable: 'ok', note: '' }, crit, new Date('2026-10-28'));
  log = appendAttempt(log, 'F · thử', { scene: 'F06', variant: '5 cảnh', model: '2.0', credit: 90, seconds: 5, marks: ['ok', 'bad', 'bad'], usable: 'bad', note: '' }, crit, new Date('2026-10-28'));
  const rows = parseAttempts(log, 'x.md');
  const st = attemptStats(rows, crit);
  const okLog = rows.length === 3 && rows[1].n === 2 && st.avgToUsable === 2 && st.failing.map((s) => s.scene).join() === 'F06' && st.creditPerUsableSecond === 170 / 4;
  console.log(`Sổ thử nghiệm: ${rows.length} lần · tới bản dùng được ${st.avgToUsable} lần · chưa đạt ${st.failing.map((s) => s.scene)} · ${st.creditPerUsableSecond} credit/giây · hay hỏng: ${st.criteria[0].label} ${okLog ? '✓' : '✗'}`);
  if (!okLog) process.exitCode = 1;

  // danh sách tập: mã EP cố định, số phát hành TAP đánh lại theo thứ tự dòng, bỏ qua ❌ / ⏸
  const L = cfg.project.episodeList ?? { file: '', codeColumn: 'Mã', releaseColumn: 'Phát hành', nameColumn: 'Tên tập', statusColumn: 'Trạng thái', releasePrefix: 'TAP' };
  const hdr = ['Mã', 'Phát hành', 'Tên tập', 'Trạng thái'];
  const er = [['**EP01**', '', 'A', '✅'], ['**EP03**', '', 'B', '❌ bỏ'], ['**EP02**', '', 'C', '⬜'], ['**EP04**', '', 'D', '⏸ chờ'], ['**EP05**', '', 'E', '✅']].map((cells) => ({ cells }));
  numberReleases(hdr, er, L);
  const rel = er.map((r) => r.cells[1]).join(',');
  const okRel = rel === 'TAP01,—,TAP02,—,TAP03' && nextEpisodeCode(['EP01', 'EP07', 'EP03']) === 'EP08' && nextEpisodeCode(['EP99']) === 'EP100' && slugify('Liều mình cứu chúa') === 'Lieu-Minh-Cuu-Chua';
  console.log(`Danh sách tập: ${rel} · kế tiếp EP08 / EP100 · ${slugify('Liều mình cứu chúa')} ${okRel ? '✓' : '✗'}`);
  const listed = model.episodeList.length;
  const ep06 = model.episodes.find((e) => e.id === 'EP06');
  console.log(`  dự án: ${listed} dòng · EP06 → ${ep06?.release} ${ep06?.title} · lịch ${ep06?.releaseDate?.toISOString().slice(0, 10)}`);
  if (!okRel) process.exitCode = 1;

  // form ý tưởng: đọc → ghi giữ mục lạ
  const icfg = { file: '', fields: [{ label: 'Ý tưởng chính' }, { label: 'Thể loại', kind: 'choice' as const }] };
  const itext = writeIdea('# X\n\n## Thể loại\n\nCũ\n\n## Mục riêng\n\ngiữ\n', { 'Ý tưởng chính': 'Mới', 'Thể loại': 'Hoạt hình' }, icfg);
  const iv = readIdea(itext, icfg);
  const okIdea = iv['Ý tưởng chính'] === 'Mới' && iv['Thể loại'] === 'Hoạt hình' && iv['Mục riêng'] === 'giữ' && itext.startsWith('# X');
  console.log(`Form ý tưởng: ${okIdea ? '✓' : '✗ ' + JSON.stringify(iv)}`);
  if (!okIdea) process.exitCode = 1;
  // ① nút ✨ Gợi ý: đọc danh sách AI trả về + ghép prompt từ các ô khác
  const sug = parseSuggestions('Đây là gợi ý:\n1. **BA ĐÌNH** — ngắn, gọi đúng địa danh\n2) Lũy tre giữ làng: hình ảnh chủ đạo\n- "Đất Nga" — gợi quê\nCuối.');
  const okSug = sug.length === 3 && sug[0].value === 'BA ĐÌNH' && sug[0].why === 'ngắn, gọi đúng địa danh' && sug[1].value === 'Lũy tre giữ làng' && sug[2].value === 'Đất Nga';
  const sp = suggestPrompt(undefined, { file: 'x.md', fields: [{ label: 'Tên phim', kind: 'line', suggest: true }, { label: 'Ý tưởng chính' }] }, 0, { 'Tên phim': '', 'Ý tưởng chính': 'Lũy tre' }, '', 'ngắn');
  const okSp = sp.includes('### Ý tưởng chính\nLũy tre') && !sp.includes('### Tên phim') && sp.includes('8 phương án') && sp.includes('ngắn') && !sp.includes('{{');
  console.log(`Gợi ý ô form ①: ${okSug && okSp ? '✓' : '✗ ' + JSON.stringify(sug)}`);
  if (!(okSug && okSp)) process.exitCode = 1;
  // 🖼 ảnh tham chiếu (1.9.0): danh bạ gạch nối ↔ tên chuẩn · cỡ ảnh theo dòng riêng / mặc định khối · khối code đúng ảnh · khối mở bằng tên file
  const refMd = '# P\n\n### `EP00_REF_DCT_GOC` · `EP00_REF_DCT_MAT`\n**@[DCT_GOC]** · **@[DCT_MAT]**\n**Cỡ ảnh:** 16:9 · 4K\n```\nGOC prompt\n```\n'
    + '**`EP00_REF_DCT_MAT`** — ảnh → ảnh · **Cỡ ảnh:** 1:1 · 2K · **Nạp:** `EP00_REF_DCT_GOC`\n```\nMAT prompt @EP00_REF_DCT_GOC\n```\n\n### Khác\n**@[KHO_DO]**\n```\nkho do\n```\n';
  const rix = sharedPromptIndex(refMd);
  const reg = parseRegistry('## 1. Nhân vật\n| `@` | Là ai | Trạng thái |\n|---|---|---|\n| `@[DCT]` | **Đinh Công Tráng** | ✅ |\n| ~~`@[NQ-O-LAI]`~~ | bỏ | ❌ |\n\n## 2. Hai phe\n| `@` | Là gì | Trạng thái |\n|---|---|---|\n| `@[KHO-DO]` | lính khố đỏ | ⬜ |\n');
  const okReg = reg.length === 3 && reg[0].name === 'DCT' && reg[0].group === 'Nhân vật' && reg[1].dropped && reg[2].name === 'KHO_DO' && reg[2].what === 'lính khố đỏ';
  const kG = parseKhung(rix.get('DCT_GOC')!.text, 'DCT_GOC'), kM = parseKhung(rix.get('DCT_MAT')!.text, 'DCT_MAT');
  const okK = kG?.ratio === '16:9' && kG?.res === '4K' && kM?.ratio === '1:1' && kM?.res === '2K' && kM?.text === '1:1 · 2K';
  const okCode = refPromptCode(rix.get('DCT_GOC')!.text, 'DCT_GOC') === 'GOC prompt' && refPromptCode(rix.get('DCT_MAT')!.text, 'DCT_MAT') === 'MAT prompt @EP00_REF_DCT_GOC';
  const prot = protectRefBlocks(refMd, refMd.replace('kho do', 'AI SỬA'), ['KHO_DO']);
  const okProt = prot.text.includes('kho do') && !prot.text.includes('AI SỬA') && prot.restored.join() === 'KHO_DO';
  console.log(`Ảnh tham chiếu (danh bạ · cỡ ảnh · chép · khóa ✅): ${okReg && okK && okCode && okProt ? '✓' : '✗ ' + JSON.stringify({ okReg, okK, okCode, okProt, kG, kM })}`);
  if (!(okReg && okK && okCode && okProt)) process.exitCode = 1;
  // 🌐 ảnh mạng (1.9.2): CSV có ngoặc kép · tiểu mục gom nhóm chỉ lấy file của mình · thiếu link thì lấy từ sổ · Commons giới hạn bề rộng
  const csv = parseCsv('a,b\n"x, y","say ""hi"" ok"\n');
  const reg2 = readLinkRegistry('ten_file,url_tai,trang_nguon,quyen,dung_cho,ghi_chu\nEP00_A01_W4.jpg,https://x/W4.jpg,https://x/p4,"CC BY-SA, ghi tên",cửa,\n');
  const wp = parseWebPart('Ảnh mạng 3 · `EP00_A01_W3` — cửa Bắc 1875', '**Tải:** cả nhóm\n- `EP00_A01_W3.jpg` · https://x/W3.jpg · trang: https://x/p3\n- `EP00_A01_W4.jpg` · https://x/W4.jpg\n**Nguồn:** Commons\n**Dùng cho:** bố cục\n  dòng nối\n', reg2);
  const wp4 = parseWebPart('Ảnh mạng 4 · `EP00_A01_W4` — hôm nay', '**Nguồn:** Commons', reg2);
  const okWeb = csv[1][0] === 'x, y' && csv[1][1] === 'say "hi" ok' && wp.code === 'EP00_A01_W3' && wp.desc === 'cửa Bắc 1875' && wp.files.length === 1 && wp.files[0].page === 'https://x/p3'
    && wp.fields['Dùng cho'] === 'bố cục dòng nối' && wp4.files[0].url === 'https://x/W4.jpg' && wp4.files[0].license === 'CC BY-SA, ghi tên'
    && downloadUrl('https://commons.wikimedia.org/wiki/Special:FilePath/A.jpg', 4000).endsWith('?width=4000') && downloadUrl('https://x/a.jpg', 4000) === 'https://x/a.jpg';
  void (async () => {
    const srv = require('http').createServer((q: any, r: any) => {
      if (q.url === '/go') { r.writeHead(302, { location: '/img' }); return r.end(); }
      if (q.url === '/img' && /AI-Film-Studio/.test(q.headers['user-agent'] ?? '')) { r.writeHead(200); return r.end(Buffer.alloc(2048, 1)); }
      r.writeHead(404); r.end();
    });
    await new Promise<void>((ok) => srv.listen(0, ok));
    const dl = path.join(require('os').tmpdir(), `afs-web-${process.pid}`, 'EP00_A01_W3.jpg');
    const port = srv.address().port;
    const n = await downloadFile(`http://127.0.0.1:${port}/go`, dl);
    let err404 = '';
    await downloadFile(`http://127.0.0.1:${port}/none`, dl + '2.jpg').catch((e) => { err404 = String(e.message); });
    srv.close();
    const okDl = n === 2048 && require('fs').statSync(dl).size === 2048 && err404 === 'HTTP 404' && !require('fs').existsSync(dl + '2.jpg.part');
    console.log(`Ảnh mạng (CSV · tiểu mục · link · tải qua redirect): ${okWeb && okDl ? '✓' : '✗ ' + JSON.stringify({ okWeb, okDl, wp, wp4, n, err404 })}`);
    if (!(okWeb && okDl)) process.exitCode = 1;
  // 📦 tài nguyên (1.9.3): loại theo đuôi · ghi sổ CSV có ngoặc kép · đuôi file lưu · ảnh REF_ cấp dự án quét mọi tập
  const reg3 = appendRegistry('', [{ file: 'EP01_B02_A1.mp3', url: 'https://x/a.mp3', usedFor: 'trống, chiêng', note: 'nói "to"' }]);
  const back = readLinkRegistry(reg3)[0];
  const okLib = mediaKind('a.MP3') === 'am' && mediaKind('b.webm') === 'video' && mediaKind('c.pdf') === 'tai-lieu' && mediaKind('EP00_A01_W1') === 'anh'
    && reg3.startsWith('ten_file,url_tai,') && back.usedFor === 'trống, chiêng' && back.note === 'nói "to"'
    && saveName({ name: 'EP00_A01_W1', file: '', url: 'https://x/p.png' }) === 'EP00_A01_W1.png' && saveName({ name: 'X', file: 'X.mp4' }) === 'X.mp4';
  const fakeEp = (id: string, txt: string) => {
    const f = path.join(require('os').tmpdir(), `afs-ref-${process.pid}-${id}.md`);
    require('fs').writeFileSync(f, `## A01 — cảnh\n${txt}\n`);
    return { id, segments: [{ code: 'A', files: { prompt: f }, scenes: [{ code: 'A01', status: 'todo' }] }] } as any;
  };
  const pu = projectRefUsage([fakeEp('EP01', 'nạp @[REF_TRUONG_PHU] · `EP01_REF_LOI`'), fakeEp('EP02', 'Seedance @REF_TRUONG_PHU')]);
  const okProj = [...(pu.get('REF_TRUONG_PHU') ?? [])].join('|') === 'EP01 A01|EP02 A01' && !pu.has('REF_LOI') && !pu.has('LOI');
  console.log(`Tài nguyên (loại · sổ CSV · đuôi lưu · REF_ dự án): ${okLib && okProj ? '✓' : '✗ ' + JSON.stringify({ okLib, okProj, back, pu: [...pu] })}`);
  if (!(okLib && okProj)) process.exitCode = 1;
  })();

  // thời lượng mỗi tập (ô thoiLuong của form ①)
  const pd = [parseDuration('15–20 phút'), parseDuration('20-15′'), parseDuration('45 phút'), parseDuration('1 giờ'), parseDuration('')];
  const ed = episodeDuration(root, cfg.project.idea, cfg.project.episodeCapSeconds);
  const okDur = pd[0].min === 900 && pd[0].max === 1200 && pd[1].min === 900 && pd[2].max === 2700 && pd[2].min === undefined && pd[3].max === 3600 && pd[4].max === undefined && !!ed.max;
  console.log(`Thời lượng tập: ${okDur ? '✓' : '✗ ' + JSON.stringify(pd)} · dự án "${ed.text}" → ${ed.min ?? '-'}–${ed.max} s`);
  if (!okDur) process.exitCode = 1;

  // tài nguyên dự án
  const res = listResources(root, cfg.project.resources);
  const nRes = res.reduce((a, g) => a + g.entries.reduce((b, e) => b + e.files.length, 0), 0);
  const missing = res.flatMap((g) => g.entries.flatMap((e) => e.files.filter((f) => !f.exists).map((f) => f.rel)));
  const okRes = isResource('01_RESEARCH/65_ngon-ngu-dien-anh/01_ke-bang-hinh-va-loi-dan.md', cfg.project.resources) && !isResource('04_PRODUCTION/EPISODES/EP01/README.md', cfg.project.resources);
  console.log(`Tài nguyên dự án: ${res.length} nhóm · ${nRes} file${missing.length ? ' · thiếu ' + missing.join(', ') : ''} ${okRes ? '✓' : '✗'}`);
  if (!okRes) process.exitCode = 1;

  // chỉ tạo lại cái chưa duyệt — tool khôi phục phần đã duyệt
  const tOrig = ['| Mã | Giây | Hình | Trạng thái |', '|---|---|---|---|', '| **K01** | 5 | gốc 1 | ✅ |', '| **K02** | 6 | gốc 2 | ⬜ |', '| **K03** | 4 | gốc 3 | ✅ |'].join('\n');
  const tProp = ['| Mã | Giây | Hình | Trạng thái |', '|---|---|---|---|', '| **K01** | 9 | AI sửa | ⬜ |', '| **K02** | 7 | AI mới 2 | ⬜ |', '| **K04** | 3 | AI thêm | ⬜ |'].join('\n');
  const tp = { codeColumn: 'Mã', codeRe: /^K\d{2}$/, statusColumn: 'Trạng thái', lockSymbols: ['✅'] };
  const lk = lockedRows(tOrig, tp);
  const pt = protectTable(tOrig, tProp, tp, lk);
  const okT = lk.join() === 'K01,K03' && pt.text.includes('| **K01** | 5 | gốc 1 | ✅ |') && pt.text.includes('| **K03** | 4 | gốc 3 | ✅ |') && pt.text.includes('AI mới 2') && pt.restored.join() === 'K01,K03';
  const sOrig = '# KB\n\n## [A] MỞ\ngốc A\n### Ghi chú [A]\nok\n\n## [B] HAI\ngốc B\n';
  const sProp = '# KB\n\n## [A] MỞ\nAI viết lại A\n\n## [B] HAI\nAI viết lại B\n\n## [C] MỚI\nAI thêm C\n';
  const ps = protectSections(sOrig, sProp, ['A']);
  const okS = ps.text.includes('gốc A\n### Ghi chú [A]\nok') && ps.text.includes('AI viết lại B') && ps.text.includes('AI thêm C') && !ps.text.includes('AI viết lại A');
  console.log(`Giữ phần đã duyệt: bảng ${pt.restored.join(',')} ${okT ? '✓' : '✗ ' + pt.text} · mục ## [A] ${okS ? '✓' : '✗ ' + ps.text}`);
  if (!okT || !okS) process.exitCode = 1;

  // 🔁 vòng sửa clip — tách đề xuất của AI, thay đúng tiểu mục video của đúng cảnh
  const pf = ['# P', '', '## F05 · a · 5 s', '### Video · Seedance 2.0 · 5 s', 'cũ F05', '', '## F06 · b · 5 s', '### Ảnh 1 · `EP01_F06_I0`', 'ảnh', '',
    '### ✅ Video · Seedance 2.0 mini → 2.0 · 5 s', '**Nạp — riêng (phân đoạn):** `EP01_F06_I0`', '```', 'cũ F06', '```', '', '### Video tham chiếu · phương án phụ · 5 s', 'ref F06', ''].join('\n');
  const ans = `## Nhận xét\n- Khung 2: người đơ\n\n## Kết luận: SỬA\n\n${PROPOSAL_OPEN}\n### ✅ Video · Seedance 2.0 mini → 2.0 · 5 s\n**Nạp — riêng (phân đoạn):** \`EP01_F06_I0\`\n\`\`\`\nmới F06\n\`\`\`\n${PROPOSAL_CLOSE}\n`;
  const pr = parseReview(ans);
  const rep = pr.proposal ? replaceSubsection(pf, 'F06', '✅ Video · Seedance 2.0 mini → 2.0 · 5 s', pr.proposal) : undefined;
  const bp = buildReviewPrompt({ scene: 'F06', frameLabels: ['V1 · 0,3 s'], criteria: ['không chữ lạ'], guides: [], history: [], note: 'người đơ' });
  const okRv = pr.verdict === 'SỬA' && !pr.analysis.includes(PROPOSAL_OPEN) && !!rep && rep.includes('### Video · Seedance 2.0 mini → 2.0 · 5 s\n') && rep.includes('mới F06') && !rep.includes('cũ F06')
    && rep.includes('cũ F05') && rep.includes('ref F06') && rep.includes('### Ảnh 1') && bp.includes(PROPOSAL_OPEN) && bp.includes('1. V1 · 0,3 s');
  console.log(`Vòng sửa clip: tách đề xuất + thay tiểu mục ${okRv ? '✓' : '✗ ' + rep}`);
  if (!okRv) process.exitCode = 1;
}

// ⚠ prompt cũ (2.0.0): dòng cảnh bỏ cột Trạng thái · câu lời của cảnh · 3 luật so sổ
{
  const pp: any = { sceneTable: { codeColumn: 'Mã', statusColumn: 'Trạng thái' }, linesTable: { codeColumn: 'Mã', statusColumn: 'Trạng thái' }, status: { dropped: ['❌', '⛔'] } };
  const canh = ['| Mã | Giây | Hình | Trạng thái |', '|---|---|---|---|', '| **A01** | 5 | pháo  bắn | ✅ |', '| **A02** | 4 | tay | ⬜ |'].join('\n');
  const loi = ['| Mã | Mã cũ | Lời | Trạng thái |', '|---|---|---|---|', '| A01_L1 | — | Hà Nội. | ⬜ nháp |', '| A01_L2 | — | bỏ | ⛔ bỏ |', '| A010_L1 | — | khác | ⬜ |'].join('\n');
  const row = sceneRowText(canh, 'A01', pp);
  const rowOk = row === '- Giây: 5\n- Hình: pháo bắn' && sceneRowText(canh.replace('✅', '⬜ chờ'), 'A01', pp) === row;
  const lt = sceneLinesText(loi, 'A01', pp);
  const ltOk = lt === '- A01_L1 · Lời: Hà Nội.';
  const src = (canhH: string, loiH: string, promptH: string): SceneSource => ({ key: 'EP00_A01', ep: 'EP00', scene: 'A01', text: { canh: '', loi: '' }, hashes: { canh: canhH, loi: loiH, prompt: promptH }, promptFile: 'x', promptLine: 3 });
  const L: PromptSourceLedger = { version: 1, scenes: {} };
  const r1 = checkSources([src('c1', 'l1', 'p1')], L);              // mốc đầu
  const r2 = checkSources([src('c1', 'l1', 'p2')], L);              // chỉ sửa prompt → ghi băm prompt, không báo
  const r3 = checkSources([src('c2', 'l1', 'p2')], L);              // cảnh đổi, prompt chưa → ⚠
  const r4 = checkSources([src('c2', 'l2', 'p2')], L);              // lời cũng đổi → ⚠ cả hai
  const r5 = checkSources([src('c2', 'l2', 'p3')], L);              // prompt soạn lại → hết ⚠, mốc mới
  const r6 = checkSources([src('c3', 'l2', 'p3')], L);
  acceptSource(src('c3', 'l2', 'p3'), L);                            // ✔ prompt vẫn đúng
  const r7 = checkSources([src('c3', 'l2', 'p3')], L);
  const ckOk = r1.changed && r1.restamp.length === 1 && !r1.stale.length && r2.changed && !r2.stale.length && L.scenes['EP00_A01'].prompt === 'p3'
    && r3.stale[0]?.changed.join() === 'bảng cảnh' && r4.stale[0]?.changed.join() === 'bảng cảnh,lời' && !r5.stale.length && r5.restamp.length === 1
    && r6.stale.length === 1 && !r7.stale.length && !r7.changed;
  console.log(`Prompt cũ: dòng cảnh ${rowOk ? '✓' : '✗ ' + JSON.stringify(row)} · câu lời ${ltOk ? '✓' : '✗ ' + JSON.stringify(lt)} · luật so sổ ${ckOk ? '✓' : '✗'}`);
  if (!rowOk || !ltOk || !ckOk) process.exitCode = 1;

  // nguồn thật của dự án: mọi cảnh có mục prompt đều tính được băm
  const { collectSources } = require('../src/core/promptSource');
  const srcs = collectSources(model);
  console.log(`Prompt cũ — dự án thật: ${srcs.length} cảnh có mục prompt`);
}

// 🎞 phân tích video mẫu (2.0.0): đọc stderr ffmpeg · chia shot · chọn khung · prompt
{
  const err = [
    '  Duration: 00:00:12.50, start: 0.000000, bitrate: 1 kb/s',
    '[Parsed_showinfo_3 @ 0x1] n:   0 pts:  48000 pts_time:4        duration: 512',
    '[Parsed_showinfo_3 @ 0x1] n:   1 pts:  49000 pts_time:4.1      duration: 512',   // chớp → gộp
    '[blackdetect @ 0x2] black_start:8 black_end:9 black_duration:1',
  ].join('\n');
  const dur = ffDuration(err)!;
  const shots = buildShots(dur, parseCuts(err), parseBlacks(err));
  const shOk = dur === 12.5 && shots.map((s) => `${s.start}-${s.end}${s.black ? 'B' : ''}`).join(' ') === '0-4 4-8 8-9B 9-12.5';
  const f2 = pickFrames(shots, 40), f1 = pickFrames(shots, 4), f0 = pickFrames(shots, 2);
  const frOk = f2.length === 6 && f2.every((f) => f.shot !== 3) && f1.length === 3 && f1.every((f) => f.pos === 'giữa') && f0.length === 2;
  const bp = buildBreakdownPrompt({ video: 'mau.mp4', measured: { duration: dur, shots, blacks: parseBlacks(err) }, frames: f2, vocab: { Cỡ: ['MS (trung)'] }, guides: [], note: '' });
  const bpOk = bp.includes('| 3 | 0:08,0 | 1,00 | ⬛ màn đen |') && bp.includes('1. shot 1 · đầu · 1,00 s') && bp.includes('**Cỡ:** MS (trung)') && bp.includes('## Bảng shot');
  console.log(`Phân tích video mẫu: chia shot ${shOk ? '✓' : '✗ ' + JSON.stringify(shots)} · chọn khung ${frOk ? '✓' : '✗'} · prompt ${bpOk ? '✓' : '✗'}`);
  if (!shOk || !frOk || !bpOk) process.exitCode = 1;
}
