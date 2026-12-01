// índice da busca: texto salvo no computador, relido só quando o arquivo muda
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prumo-i-')), f = path.join(dir, 'a.txt'), idx = path.join(dir, 'indice.json');
  fs.writeFileSync(f, 'contrato de aluguel'); fs.utimesSync(f, 1700000000, 1700000000);
  let x = require('../extras'); x.useIndex(idx);
  assert.strictEqual(await x.textOf(f), 'contrato de aluguel');
  x.saveIndex(); assert.ok(fs.existsSync(idx), 'índice salvo');
  // outro "processo": lê do índice sem abrir o arquivo (o conteúdo em disco mudou, mas data e tamanho não)
  fs.writeFileSync(f, 'XXXXXXXX de XXXXXXX'); fs.utimesSync(f, 1700000000, 1700000000);
  delete require.cache[require.resolve('../extras')]; x = require('../extras'); x.useIndex(idx);
  assert.strictEqual(await x.textOf(f), 'contrato de aluguel', 'veio do índice');
  // arquivo alterado: lê de novo
  fs.writeFileSync(f, 'nota fiscal nova'); assert.strictEqual(await x.textOf(f), 'nota fiscal nova');
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('index ok');
})().catch((e) => { console.error(e); process.exit(1); });
