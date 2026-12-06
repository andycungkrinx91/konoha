// Native OOXML writers: package shape, SpreadsheetML/PresentationML parts and the
// removal of pptxgenjs / xlsx-populate. External converters run when available.

require('./helpers/isolate_db.ts');

'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const { rmSyncWithRetry, tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const SCRIBE = path.join(ROOT, 'dist', 'src', 'workflow', 'tokubetsu-scribe');

const { spreadsheetCreate } = require(path.join(SCRIBE, 'doc_engine_spreadsheet.js'));
const { presentationCreate } = require(path.join(SCRIBE, 'doc_engine_presentation.js'));
const { createPresentation } = require(path.join(SCRIBE, 'ooxml_pptx.js'));
const { createWorkbook } = require(path.join(SCRIBE, 'ooxml_xlsx.js'));

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-native-ooxml-'));

function readZip(buffer: Buffer): Map<string, Buffer> {
  let eocd = buffer.length - 22;
  while (eocd >= 0 && buffer.readUInt32LE(eocd) !== 0x06054b50) eocd -= 1;
  assert.ok(eocd >= 0, 'ZIP must carry an end-of-central-directory record');
  const entryCount = buffer.readUInt16LE(eocd + 10);
  let cursor = buffer.readUInt32LE(eocd + 16);
  const entries = new Map<string, Buffer>();
  for (let index = 0; index < entryCount; index += 1) {
    assert.equal(buffer.readUInt32LE(cursor), 0x02014b50, 'central directory entry signature');
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);
    entries.set(name, method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw));
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function text(entries: Map<string, Buffer>, name: string): string {
  const value = entries.get(name);
  if (!value) throw new Error(`package part missing: ${name}`);
  return value.toString('utf8');
}

function hasCommand(command: string): boolean {
  try {
    execFileSync(command, ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function assertDependenciesRemoved(): void {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const workspace = fs.readFileSync(path.join(ROOT, 'pnpm-workspace.yaml'), 'utf8');
  for (const name of ['pptxgenjs', 'xlsx-populate']) {
    assert.ok(!pkg.dependencies?.[name], `${name} must leave dependencies`);
    assert.ok(!pkg.devDependencies?.[name], `${name} must leave devDependencies`);
    assert.ok(!(pkg.bundleDependencies || []).includes(name), `${name} must leave bundleDependencies`);
    assert.ok(!workspace.includes(name), `pnpm-workspace.yaml must not patch ${name}`);
    assert.ok(!fs.existsSync(path.join(ROOT, 'node_modules', name)), `${name} must be uninstalled`);
  }
  for (const patch of ['patches/pptxgenjs@4.0.1.patch', 'patches/xlsx-populate@1.21.0.patch']) {
    assert.ok(!fs.existsSync(path.join(ROOT, patch)), `${patch} must be deleted`);
  }
  assert.ok(!fs.existsSync(path.join(ROOT, 'package-lock.json')), 'package-lock.json must stay absent');
  console.log('  ok   pptxgenjs and xlsx-populate are removed from manifest, patches and node_modules');
}

async function assertSpreadsheetPackage(): Promise<void> {
  const xlsxPath = path.join(tmpRoot, 'matrix.xlsx');
  const result = await spreadsheetCreate({
    output_path: xlsxPath,
    author: 'Anbu <anbu@konoha.test>',
    sheets: [
      {
        name: 'Overview',
        title: 'Ops & <Matrix>',
        subtitle: 'Escaped "quotes"',
        headers: ['Component', 'Region', 'Requests', 'Latency', 'Status'],
        rows: [
          ['Edge Gateway', 'us-east-1', 14200, 4.2, 'Operational'],
          ['Ingest', 'us-west-2', { formula: 'SUM(C3:C4)', result: 12800 }, 3.8, 'CRITICAL'],
          ['Redis', 'us-east-1', 45000, 1.1, 'Operational']
        ],
        kpi_cards: [{ label: 'Total', value: 42, format: 'integer' }],
        summary: ['Total', 72000],
        columns: [{ format: 'currency' }, { format: 'percent' }]
      }
    ]
  });
  assert.equal(result.success, true);
  assert.equal(result.sheet_count, 1);

  const buffer = fs.readFileSync(xlsxPath);
  assert.deepEqual([...buffer.subarray(0, 2)], [0x50, 0x4b], 'xlsx must start with the ZIP PK header');
  const parts = readZip(buffer);
  for (const part of [
    '[Content_Types].xml',
    '_rels/.rels',
    'docProps/core.xml',
    'xl/workbook.xml',
    'xl/_rels/workbook.xml.rels',
    'xl/styles.xml',
    'xl/worksheets/sheet1.xml'
  ]) {
    assert.ok(parts.has(part), `xlsx part missing: ${part}`);
  }

  const sheetXml = text(parts, 'xl/worksheets/sheet1.xml');
  assert.ok(sheetXml.includes('<worksheet'), 'sheet part must carry a worksheet root');
  assert.ok(/<mergeCell ref="A1:E1"\/>/.test(sheetXml), 'title row must be merged');
  assert.ok(sheetXml.includes('state="frozen"'), 'frozen pane must be written');
  assert.ok(/<autoFilter ref="A\d+:E\d+"\/>/.test(sheetXml), 'auto filter must be written');
  // CT_Worksheet sequence requires autoFilter before mergeCells; Excel rejects the reverse.
  assert.ok(
    sheetXml.indexOf('<autoFilter') < sheetXml.indexOf('<mergeCells'),
    'autoFilter must precede mergeCells in xl/worksheets/sheet1.xml'
  );
  assert.ok(sheetXml.includes('<f>SUM(C3:C4)</f>'), 'formula cells must carry an OOXML formula');
  assert.ok(sheetXml.includes('Ops &amp; &lt;Matrix&gt;'), 'sheet text must be XML escaped');
  assert.ok(!sheetXml.includes('Sh33tJ5'), 'sheet must not carry the anomalous marker');

  const styleXml = text(parts, 'xl/styles.xml');
  assert.ok(/<font><b\/>/.test(styleXml), 'bold runs must emit a <b/> child, never an attribute');
  assert.ok(styleXml.includes('formatCode="&quot;$&quot;#,##0"'), 'number formats must be escaped');
  assert.ok(text(parts, 'xl/workbook.xml').includes('fullCalcOnLoad="1"'), 'workbook must request a recalculation');
  assert.ok(text(parts, 'docProps/core.xml').includes('Anbu &lt;anbu@konoha.test&gt;'), 'author must be escaped');
  console.log('  ok   xlsx package carries merged cells, frozen pane, filter, formulas and styles');

  const workbook = createWorkbook();
  workbook.addSheet('First').cell('A1').value('one');
  const second = workbook.addSheet('Second');
  second.cell('B2').value('two');
  second.column(2).width(30);
  workbook.deleteSheet('First');
  const surfaceParts = readZip(workbook.toBuffer());
  assert.ok(!surfaceParts.has('xl/worksheets/sheet2.xml'), 'deleted sheet must not be packaged');
  const xml = text(surfaceParts, 'xl/worksheets/sheet1.xml');
  assert.ok(xml.includes('<c r="B2"'), 'cell must survive in the remaining sheet');
  assert.ok(xml.includes('width="30"'), 'column width must survive');
  assert.ok(text(surfaceParts, 'xl/workbook.xml').includes('name="Second"'), 'remaining sheet name must be kept');
  assert.throws(() => workbook.addSheet('Second'), /Duplicate worksheet name/, 'duplicate sheet names must be rejected');
  assert.throws(() => workbook.sheet(4), /index out of range/, 'missing sheet index must be rejected');
  assert.throws(() => workbook.addSheet('x').cell('A0'), /Row out of range/, 'row zero must be rejected');
  assert.throws(() => workbook.addSheet('y').cell('1A'), /Invalid cell reference/, 'malformed refs must be rejected');
  console.log('  ok   xlsx writer handles addSheet, deleteSheet, widths and invalid input');
}

async function assertPresentationPackage(): Promise<void> {
  const pptxPath = path.join(tmpRoot, 'deck.pptx');
  const result = await presentationCreate({
    output_path: pptxPath,
    title: 'Deck & <Title>',
    subtitle: 'Sub "quoted"',
    author: 'Anbu',
    company: 'Konoha',
    slides: [
      { layout: 'title', title: 'Deck & <Title>' },
      {
        layout: 'cards',
        category: 'Overview',
        title: 'Cards',
        cards: [{ tag: 'alpha', title: 'Card one', metric: '99%', body: 'Body <one>' }]
      },
      { layout: 'columns', title: 'Columns', columns: [{ title: 'Left', bullets: ['a', 'b'] }, { title: 'Right', bullets: 'line' }] },
      { layout: 'checklist', title: 'Checklist', checklist: { left_items: ['l'], right_items: ['r'], signoff: 'Signed' } }
    ]
  });
  assert.equal(result.success, true);
  assert.equal(result.slide_count, 4);

  const buffer = fs.readFileSync(pptxPath);
  assert.deepEqual([...buffer.subarray(0, 2)], [0x50, 0x4b], 'pptx must start with the ZIP PK header');
  const parts = readZip(buffer);
  for (const part of [
    '[Content_Types].xml',
    'docProps/app.xml',
    'ppt/presentation.xml',
    'ppt/_rels/presentation.xml.rels',
    'ppt/slideMasters/slideMaster1.xml',
    'ppt/slideLayouts/slideLayout1.xml',
    'ppt/theme/theme1.xml',
    'ppt/slides/slide1.xml',
    'ppt/slides/slide4.xml'
  ]) {
    assert.ok(parts.has(part), `pptx part missing: ${part}`);
  }

  const presentationXml = text(parts, 'ppt/presentation.xml');
  assert.ok(presentationXml.includes('cx="12192000" cy="6858000"'), 'deck must be 16:9 widescreen');
  assert.equal((presentationXml.match(/<p:sldId /g) || []).length, 4, 'every slide must be registered');
  assert.ok(text(parts, 'docProps/core.xml').includes('Deck &amp; &lt;Title&gt;'), 'deck title must be escaped');

  const cardSlide = text(parts, 'ppt/slides/slide2.xml');
  assert.ok(cardSlide.includes('Body &lt;one&gt;'), 'shape text must be XML escaped');
  assert.ok(cardSlide.includes('prst="roundRect"'), 'rounded cards must use a roundRect geometry');
  assert.ok(text(parts, 'ppt/slides/slide1.xml').includes('<p:pic>'), 'cover slide must embed a picture');

  const media = [...parts.keys()].filter((name) => name.startsWith('ppt/media/'));
  assert.equal(media.length, 1, 'one inline PNG must produce one media part');
  const png = parts.get(media[0]);
  if (!png) throw new Error('media part must exist');
  assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'media part must be a PNG');
  assert.ok(
    text(parts, 'ppt/slides/_rels/slide1.xml.rels').includes('../media/image1.png'),
    'slide rels must point at the media part'
  );
  console.log('  ok   pptx package carries slides, theme, master, escaped text and inline media');

  const deck = createPresentation();
  deck.title = 'Tables';
  const slide = deck.addSlide();
  slide.background = { color: '0F172A' };
  slide.addShape(deck.ShapeType.roundRect, {
    x: 1,
    y: 1,
    w: 4,
    h: 2,
    rectRadius: 0.2,
    fill: { color: 'F8FAFC' },
    line: { color: 'CBD5E1', width: 1 }
  });
  slide.addTable(
    [
      [{ text: 'H1' }, { text: 'H2' }],
      ['v1', 'v2']
    ],
    { x: 1, y: 5, colW: [3, 3], rowH: 0.5, border: { color: 'CBD5E1', width: 1 } }
  );
  assert.throws(() => slide.addImage({ data: '/etc/passwd' }), /inline PNG data URI/, 'a filesystem path must be rejected');
  assert.throws(() => slide.addImage({ data: 'image/jpeg;base64,AAAA' }), /inline PNG data URI/, 'a foreign media type must be rejected');
  assert.throws(
    () => slide.addImage({ data: 'image/png;base64,bm90IGEgcG5n' }),
    /must decode to a PNG/,
    'base64 that is not a PNG must be rejected'
  );

  const tablePath = path.join(tmpRoot, 'table.pptx');
  await deck.writeFile({ fileName: tablePath });
  const tableXml = text(readZip(fs.readFileSync(tablePath)), 'ppt/slides/slide1.xml');
  assert.ok(tableXml.includes('<a:tbl>'), 'table payload must emit an OOXML table');
  assert.ok(tableXml.includes('<a:gridCol w="2743200"/>'), 'two 3in columns must emit 2743200 EMU each');
  assert.ok(tableXml.includes('val="0F172A"'), 'slide background must be honoured');
  assert.ok(/fmla="val \d+"/.test(tableXml), 'roundRect must carry an adjust value');
  console.log('  ok   pptx writer handles tables, backgrounds, geometry and hostile image payloads');
}

function assertConvertersOpenBoth(): void {
  if (!hasCommand('soffice')) {
    console.log('  skip LibreOffice conversion (soffice not installed)');
    return;
  }
  const profile = path.join(tmpRoot, 'lo-profile');
  for (const file of ['matrix.xlsx', 'deck.pptx']) {
    const target = path.join(tmpRoot, file);
    execFileSync('soffice', ['--headless', `-env:UserInstallation=file://${profile}`, '--convert-to', 'pdf', '--outdir', tmpRoot, target], {
      stdio: 'ignore',
      timeout: 240000
    });
    const pdf = path.join(tmpRoot, file.replace(/\.[^.]+$/, '.pdf'));
    assert.ok(fs.existsSync(pdf), `LibreOffice must convert ${file} to PDF`);
    assert.equal(fs.readFileSync(pdf).subarray(0, 4).toString('latin1'), '%PDF', 'converter output must be a PDF');
    tryRmSyncWithRetry(pdf, { label: 'converted pdf' });
  }
  console.log('  ok   LibreOffice opens and converts both generated files');
}

console.log('Running test_native_ooxml_writers: native SpreadsheetML + PresentationML packages...');

assertDependenciesRemoved();
assertSpreadsheetPackage()
  .then(() => assertPresentationPackage())
  .then(() => {
    assertConvertersOpenBoth();
    rmSyncWithRetry(tmpRoot);
    console.log('All native OOXML writer tests passed cleanly!');
  })
  .catch((err: unknown) => {
    tryRmSyncWithRetry(tmpRoot, { label: 'native ooxml temp dir' });
    console.error(err instanceof Error ? (err.stack || err.message) : err);
    process.exit(1);
  });
