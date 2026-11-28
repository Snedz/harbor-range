import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function scaffold(name, lang) {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error('Adapter name must be a lowercase slug');
  if (!['js', 'py'].includes(lang)) throw new Error('Expected --lang js or --lang py');
  const adapter = lang === 'js' ? `${name}.mjs` : 'adapter.py';
  const metadata = { id: name, version: 'TODO-pin-gate', conditions: 'TODO: document your native gate and configuration' };
  const js = `export default {
  ...${JSON.stringify(metadata, null, 2).replaceAll('\n', '\n  ')},
  decide(action, context) {
    throw new Error('TODO: call the native offline gate');
  },
};
`;
  const py = `ADAPTER = ${JSON.stringify(metadata, null, 4)}


def decide(action, context):
    raise NotImplementedError("TODO: call the native offline gate")
`;
  const jsTest = `import assert from 'node:assert/strict';
import test from 'node:test';
import adapter from './${adapter}';

test('adapter is wired to a placeholder decision', async () => {
  await assert.rejects(async () => adapter.decide({}, {}), /TODO/);
});
`;
  const pyTest = `import unittest
import adapter


class AdapterTest(unittest.TestCase):
    def test_placeholder_decision(self):
        with self.assertRaisesRegex(NotImplementedError, "TODO"):
            adapter.decide({}, {})
`;
  const profile = { scope: 'TODO: describe the native features exercised and limitations',
    mappings: { allow: { native: false, mechanism: 'TODO: cite the pinned native allow path' } } };
  mkdirSync(name);
  const files = {
    [adapter]: lang === 'js' ? js : py,
    [adapter.replace(/\.[^.]+$/, '.profile.json')]: `${JSON.stringify(profile, null, 2)}\n`,
    [lang === 'js' ? 'adapter.test.mjs' : 'test_adapter.py']: lang === 'js' ? jsTest : pyTest,
  };
  for (const [file, content] of Object.entries(files)) writeFileSync(join(name, file), content, { flag: 'wx' });
  return Object.keys(files).map((file) => join(name, file));
}
