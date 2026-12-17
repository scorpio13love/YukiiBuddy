import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Jobs } from '../packages/builtin-tools/src/jobs.ts';
import { officeRoot } from '../packages/builtin-tools/src/office-python.ts';
import { inspectOffice } from '../packages/host/src/office.ts';

test(
  'isolated Python creates three readable deliveries without network or runtime writes',
  {
    skip: !officeRoot && !process.env.YUKII_TEST_PYTHON,
  },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'yukii-python-'));
    const jobs = new Jobs();
    try {
      const job = jobs.start(
        'office',
        root,
        `python3 - <<'PY'
import docx, pptx, openpyxl, socket, sys
from pathlib import Path
for action in [lambda: socket.create_connection(('127.0.0.1', 80)), lambda: (Path(sys.prefix)/'probe').touch()]:
    try:
        action()
        raise AssertionError('sandbox escape')
    except PermissionError:
        pass
d = docx.Document()
d.add_paragraph('样例')
d.save('report.docx')
p = pptx.Presentation()
p.slides.add_slide(p.slide_layouts[0]).shapes.title.text = '样例'
p.save('report.pptx')
w = openpyxl.Workbook()
w.active['A1'] = '样例'
w.save('report.xlsx')
PY`,
        new AbortController().signal,
        () => {},
      );
      await job.done;
      const result = jobs.view(job);
      assert.equal(result.exitCode, 0, result.output);
      assert.deepEqual(result.artifacts?.sort(), ['report.docx', 'report.pptx', 'report.xlsx']);
      for (const path of result.artifacts!) {
        const preview = await inspectOffice(path, readFileSync(join(root, path)));
        assert.ok(preview.rows.some((row) => row.text === '样例'));
      }
    } finally {
      jobs.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
