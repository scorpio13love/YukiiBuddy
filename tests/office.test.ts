import { importManifest, loadRegistry } from '../packages/capabilities/src/loader.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { officeTools } from '../packages/host/src/office.ts';
import { modeAllows } from '../packages/harness/src/modes.ts';
const noop = () => {};
test('Office tools require active format skills and Plan cannot save', () => {
  assert.deepEqual(officeTools('.', [], noop, noop), []);
  assert.equal(modeAllows('plan', 'office_read'), true);
  assert.equal(modeAllows('plan', 'office_save_version'), false);
  assert.equal(modeAllows('ask', 'office_read'), false);
});
test(
  'Office selections, checkpoint restore, exclusive copies, permissions and stale reads',
  { skip: process.env.YUKII_TEST_OFFICE !== '1' },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'office-'));
    t.after(() => rmSync(root, { force: true, recursive: true }));
    execFileSync('python3', ['-I', 'scripts/document-fixtures.py', root]);
    let changes = 0;
    const signal = new AbortController().signal;
    for (const [path, key, expected] of [
      ['notes.docx', 'p1', 'Word sample'],
      ['summary.xlsx', 's2:B4', 'XLS-369'],
      ['slides.pptx', 'slide1:p1', 'PPT-457'],
    ]) {
      const format = path.split('.')[1];
      const active = ['office-' + format + '@1.0.0'];
      const seen = new Map<string, string>();
      const [reader] = officeTools(root, active, noop, noop, seen);
      const read = async (p: string) => (await reader.execute({ path: p }, signal)) as any;
      const original = readFileSync(join(root, path));
      const preview = await read(path);
      assert.equal(preview.rows.find((r) => r.key === key).text, expected);
      const [_, writer] = officeTools(root, active, () => changes++, noop, new Map(seen));
      const edit = { path, key, text: '新版测试', revision: preview.revision };
      const save = async (args = edit) => (await writer.execute(args, signal)) as any;
      if (format === 'xlsx') {
        await assert.rejects(save({ ...edit, key: 's2:C4' }), /OFFICE_READ_ONLY/);
        await assert.rejects(read('notes.docx'), /INVALID_OFFICE_PATH/);
      }
      await assert.rejects(read('../' + path), /INVALID_OFFICE_PATH/);
      symlinkSync(path, join(root, 'alias-' + path));
      await assert.rejects(read('alias-' + path), /OFFICE_UNAVAILABLE/);
      const result = await save();
      assert.equal(result.path, path.replace('.', '-v2.'));
      assert.equal((await read(result.path)).rows.find((r) => r.key === key).text, edit.text);
      assert.equal((await save()).path, path.replace('.', '-v3.'));
      assert.deepEqual(readFileSync(join(root, path)), original);
      await assert.rejects(writer.execute(edit, AbortSignal.abort()), /abort/i);
      writeFileSync(join(root, path), 'changed');
      await assert.rejects(save(), /FILE_VERSION_CHANGED/);
    }
    assert.equal(changes, 6);
  },
);

test(
  'Office pages fit the harness and keep only read positions editable across pages',
  { skip: process.env.YUKII_TEST_OFFICE !== '1' },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'office-page-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    execFileSync('python3', [
      '-I',
      '-c',
      `from openpyxl import Workbook
import sys
w=Workbook()
for i in range(300): w.active.append(['每周工作摘要'*8])
w.active.append(['🌸'*9000])
w.save(sys.argv[1])`,
      join(root, 'long.xlsx'),
    ]);
    const [read, save] = officeTools(root, ['office-xlsx@1.0.0'], noop, noop);
    const path = 'long.xlsx',
      signal = new AbortController().signal;
    const first: any = await read.execute({ path }, signal);
    assert.ok(first.nextOffset > 0 && first.nextOffset < 300);
    assert.equal(read.validate({ path, offset: first.nextOffset }), false);
    const revision = first.revision;
    await assert.rejects(
      save.execute({ path, revision, key: 's1:A300', text: 'updated' }, signal),
      /OFFICE_READ_ONLY/,
    );
    let page = first;
    const rows = [];
    for (;;) {
      assert.ok(JSON.stringify(page).length < 32768);
      rows.push(...page.rows);
      if (page.nextOffset === null) break;
      assert.equal(page.nextOffset, rows.length);
      const args = {
        path,
        offset: page.nextOffset,
        expectedRevision: revision,
      };
      assert.ok(read.validate(args));
      page = await read.execute(args, signal);
    }
    assert.equal(rows.length, 303);
    assert.deepEqual(
      rows.slice(0, 300).map((r) => r.key),
      Array.from({ length: 300 }, (_, i) => 's1:A' + (i + 1)),
    );
    assert.equal(
      rows
        .slice(300)
        .map((r) => r.text)
        .join(''),
      '🌸'.repeat(9000),
    );
    assert.ok(rows.slice(300).every((r) => !r.editable));
    const edits = [{key:'s1:A1', text:'first'}, {key:'s1:A300', text:'last'}];
    assert.ok(save.validate({path, revision, edits}));
    assert.ok(!save.validate({path, revision, edits, key:'s1:A1', text:'extra'}));
    assert.deepEqual(await save.execute({path, revision, edits}, signal), {path:'long-v2.xlsx', count:2});
    writeFileSync(join(root, path), 'changed');
    await assert.rejects(
      read.execute({ path, offset: first.nextOffset, expectedRevision: revision }, signal),
      /FILE_VERSION_CHANGED/,
    );
  },
);

test('Excel creation is skill scoped and validates rectangular literal data', () => {
  assert.equal(modeAllows('plan', 'office_create_xlsx'), false);
  assert.equal(officeTools('.', ['office-docx@1.0.0'], noop, noop).length, 2);
  const create = officeTools('.', ['office-xlsx@1.0.0'], noop, noop)[2];
  assert.equal(create.name, 'office_create_xlsx');
  for (const path of ['../bad.xlsx', '/bad.xlsx', 'C:\\bad.xlsx', 'bad.csv', '.secret.xlsx'])
    assert.equal(create.validate({ path, rows: [['a'], [1]] }), false);
  assert.equal(create.validate({ path: '表.xlsx', rows: [['a'], [1, 2]] }), false);
});

test(
  'Excel skill creates readable local workbooks without overwriting or evaluating formulas',
  { skip: process.env.YUKII_TEST_OFFICE !== '1' },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'create-sheet-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    let changes = 0;
    const [read, , create] = officeTools(root, ['office-xlsx@1.0.0'], () => changes++, noop);
    const signal = new AbortController().signal;
    const input = {
      path: '工作 表.xlsx',
      rows: [
        ['名称', '数量'],
        ['=1+1', 3],
      ],
    };
    assert.ok(create.validate(input));
    assert.deepEqual(await create.execute(input, signal), {
      path: input.path,
      rows: 1,
      columns: 2,
    });
    const book = (await read.execute({ path: input.path }, signal)) as any;
    assert.deepEqual(
      book.rows.map((c) => c.text),
      ['名称', '数量', '=1+1', '3'],
    );
    assert.ok(book.rows[2].editable);
    assert.equal(((await create.execute(input, signal)) as any).path, '工作 表-v2.xlsx');
    await assert.rejects(create.execute(input, AbortSignal.abort()), /abort/i);
    assert.equal(changes, 2);
  },
);

test('an imported reporting skill can compose Excel without embedding a file writer', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'report-skill-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ref = { id: 'weekly-report', version: '1.0.0' };
  importManifest(
    {
      ...ref,
      kind: 'skill',
      title: '部门周报',
      instructions: '按部门汇总',
      dependencies: [{ id: 'office-xlsx', version: '1.0.0' }],
    },
    dir,
  );
  const { registry } = loadRegistry([], dir);
  const resolved = registry.resolve([ref]);
  assert.match(resolved.instructions, /office_create_xlsx/);
  assert.match(resolved.instructions, /按部门汇总/);
  assert.equal(
    officeTools(dir, resolved.packages, noop, noop).filter((t) => t.name === 'office_create_xlsx').length,
    1,
  );
});
