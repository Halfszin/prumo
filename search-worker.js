// Lê PDF, Word, Excel e textos fora do processo principal, para a janela não travar.
// Também prepara o índice da busca em segundo plano, sempre dando a vez para uma busca de verdade.
const { parentPort, workerData } = require('worker_threads');
const { searchContent, issuesFor, indexPaths, useIndex } = require('./extras');
if (workerData && workerData.indexFile) useIndex(workerData.indexFile);
let current = 0, searching = 0, idxToken = 0;
parentPort.on('message', async (m) => {
  if (m.type === 'index') {
    const my = ++idxToken;
    await indexPaths(m.paths || [], () => searching > 0, () => my !== idxToken, (done, total) => parentPort.postMessage({ iprog: [done, total] }));
    return;
  }
  const { id, q, paths } = m;
  current = id; searching++;
  let r = null, last = 0;
  const prog = (done, total, hit) => { const now = Date.now(); if (hit || now - last > 300 || done === total) { last = now; parentPort.postMessage({ id, prog: [done, total], hit }); } };
  try { r = await searchContent(q, paths, () => current !== id, prog); } catch (e) { r = []; } finally { searching--; }
  if (r && current === id) parentPort.postMessage({ id, r, bad: issuesFor(paths) });
});
