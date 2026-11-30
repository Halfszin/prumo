// organização automática vigiando duas pastas ao mesmo tempo
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { createWatcher } = require('../background');
const { moveOne } = require('../fsops');
(async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'prumo-w-')), a = path.join(base, 'Downloads'), b = path.join(base, 'Documentos');
  fs.mkdirSync(a); fs.mkdirSync(b);
  fs.writeFileSync(path.join(a, 'nota fiscal 1.pdf'), 'x'); fs.writeFileSync(path.join(b, 'nota fiscal 2.pdf'), 'y'); fs.writeFileSync(path.join(b, 'foto.xyz'), 'z');
  let got = null;
  const w = createWatcher({ getConfig: () => ({ on: true, folders: [a, b], rules: [{ folder: 'Notas fiscais', kw: 'nota fiscal', ext: '', auto: true }], prefs: {} }), moveOne, onMoved: (m, roots) => { got = { m, roots }; }, stableMs: 0 });
  await w.add(a, 'nota fiscal 1.pdf'); await w.add(b, 'nota fiscal 2.pdf'); await w.add(b, 'foto.xyz');
  await w.tick();
  assert.ok(fs.existsSync(path.join(a, 'Notas fiscais', 'nota fiscal 1.pdf')), 'Downloads organizado');
  assert.ok(fs.existsSync(path.join(b, 'Notas fiscais', 'nota fiscal 2.pdf')), 'Documentos organizado dentro dele mesmo');
  assert.ok(fs.existsSync(path.join(b, 'foto.xyz')), 'sem regra: não mexe');
  assert.strictEqual(got.m.length, 2); assert.deepStrictEqual(got.roots.sort(), [a, b].sort());
  fs.rmSync(base, { recursive: true, force: true });
  console.log('watcher ok');
})().catch((e) => { console.error(e); process.exit(1); });
