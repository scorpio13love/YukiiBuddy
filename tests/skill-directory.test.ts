import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { importSkill } from '../packages/capabilities/src/skill-import.ts';
import { loadRegistry } from '../packages/capabilities/src/loader.ts';
import { skillFilesTools, validateSkillPath } from '../packages/capabilities/src/skill-files.ts';
import { prepareSkills } from '../packages/context/src/skills.ts';
import { modeTools } from '../packages/harness/src/modes.ts';
import { Jobs } from '../packages/builtin-tools/src/jobs.ts';
import { officeRoot } from '../packages/builtin-tools/src/office-python.ts';

test('selected skill preserves nested scripts, reference pages and binary templates', async () => {
  const base = mkdtempSync(join(tmpdir(), 'skill-package-'));
  const destination = join(base, 'installed');
  const root = join(base, 'workspace');
  const signal = new AbortController().signal;
  const instructions = 'a'.repeat(7999) + '📘最后的指引';
  try {
    for (const path of ['scripts', 'references', 'assets/images', 'workspace'])
      mkdirSync(join(base, path), { recursive: true });
    writeFileSync(
      join(base, 'SKILL.md'),
      '---\nname: my-sheet\ndescription: |\n  测试表格\nmetadata:\n  version: 2.1.0\n---\n' + instructions,
    );
    writeFileSync(join(base, 'assets/images/example.bin'), Buffer.from([0, 255]));
    writeFileSync(join(base, 'references/title.txt'), '技能样例');
    writeFileSync(
      join(base, 'scripts/render.py'),
      `from pathlib import Path
from docx import Document
root = Path(__file__).parent.parent
assert (root/'assets/images/example.bin').read_bytes() == bytes([0,255])
doc = Document()
doc.add_paragraph((root/'references/title.txt').read_text())
doc.save('sample.docx')
`,
    );
    importSkill(base, destination);
    writeFileSync(join(base, 'references/title.txt'), 'changed');
    const { manifests } = loadRegistry([], destination);
    const skill = manifests.find((m) => m.id === 'my-sheet')!;
    assert.equal(skill.version, '2.1.0');
    const [read] = prepareSkills([
      {
        id: skill.id,
        title: skill.title!,
        version: skill.version,
        instructions: skill.instructions!,
        explicit: true,
      },
    ]).tools;
    const first: any = await read.execute({ id: skill.id }, signal);
    const rest: any = await read.execute({ id: skill.id, offset: first.nextOffset }, signal);
    assert.equal(first.instructions + rest.instructions, instructions);
    const key = 'my-sheet@2.1.0';
    assert.equal(skillFilesTools(root, manifests, [], () => {}).length, 0);
    const tools = skillFilesTools(root, manifests, [key], () => {});
    assert.equal(modeTools('plan', tools).length, 0);
    assert.equal(modeTools('ask', tools).length, 0);
    const [unpack] = tools;
    assert.equal(unpack.validate({ skill: 'other' }), false);
    const { directory }: any = await unpack.execute({ skill: key }, signal);
    assert.equal(readFileSync(join(root, directory, 'references/title.txt'), 'utf8'), '技能样例');
    if (officeRoot) {
      const jobs = new Jobs();
      try {
        const job = jobs.start('test', root, 'python3 ' + directory + '/scripts/render.py', signal, () => {});
        await job.done;
        assert.equal(job.exitCode, 0, job.output);
        assert.deepEqual(jobs.view(job).artifacts, ['sample.docx']);
      } finally {
        jobs.close();
      }
    }
    for (const path of ['scripts/../a', 'assets/.env', 'assets/x.key', 'references/a\\b', '/tmp/a'])
      assert.throws(() => validateSkillPath(path));
    symlinkSync(join(base, 'SKILL.md'), join(base, 'scripts/link'));
    assert.throws(() => importSkill(base, destination, '3.0.0'), /INVALID_SKILL_FILE/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
