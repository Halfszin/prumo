// Funções sem Electron: NF-e, duplicados, texto de documentos. Testadas em test/extras.test.js.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

// ---- NF-e (XML) ----
const tag = (xml, t) => { const m = xml.match(new RegExp(`<(?:\\w+:)?${t}[^>]*>([^<]*)</(?:\\w+:)?${t}>`)); return m ? m[1].trim() : ''; };
const block = (xml, t) => { const m = xml.match(new RegExp(`<(?:\\w+:)?${t}[\\s>][\\s\\S]*?</(?:\\w+:)?${t}>`)); return m ? m[0] : ''; };
const unent = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'");
function parseNfe(xml) {
  if (!/<(?:\w+:)?infNFe[\s>]/.test(xml)) return null;
  const emit = block(xml, 'emit'), ide = block(xml, 'ide');
  const fornecedor = unent(tag(emit, 'xFant') || tag(emit, 'xNome'));
  const data = (tag(ide, 'dhEmi') || tag(ide, 'dEmi')).slice(0, 10);
  const id = (xml.match(/<(?:\w+:)?infNFe[^>]*\bId="NFe(\d{44})"/) || [])[1] || '';
  if (!fornecedor || !/^\d{4}-\d{2}-\d{2}$/.test(data)) return null;
  return { fornecedor, data, numero: tag(ide, 'nNF'), valor: Number(tag(block(xml, 'ICMSTot'), 'vNF')) || 0, cnpj: tag(emit, 'CNPJ') || tag(emit, 'CPF'), chave: id };
}
async function readNfe(p) {
  const st = await fsp.stat(p);
  if (st.size > 5e6) return null;
  return parseNfe(await fsp.readFile(p, 'utf8'));
}

// ---- duplicados: hash só dos arquivos com tamanho repetido (o renderer já filtra) ----
const hashFile = (p) => new Promise((res, rej) => {
  const h = crypto.createHash('sha1');
  fs.createReadStream(p).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
});

// ---- texto de PDF, Word, Excel e texto simples, com cache por caminho+data ----
const TEXT = new Set(['txt', 'md', 'csv', 'json', 'xml', 'log', 'html', 'ini', 'yml', 'yaml']);
const SEARCHABLE = new Set([...TEXT, 'pdf', 'docx', 'xlsx']);
// índice da busca: o texto já lido de cada arquivo fica salvo (caminho -> data, tamanho e texto),
// assim só arquivo novo ou alterado precisa ser lido de novo
const store = new Map();
let idxFile = null, saveT = null;
const IDX_DAYS = 30, IDX_MAX = 20000, TXT_MAX = 300000;
function useIndex(file) {
  idxFile = file;
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (j && j.v === 1) for (const [p, e] of Object.entries(j.items || {})) store.set(p, e); } catch {}
}
function saveIndex() {
  if (!idxFile) return;
  const lim = Date.now() - IDX_DAYS * 864e5; // retenção: item sem uso por 30 dias sai (ver PRIVACIDADE.md)
  const keep = [...store].filter(([, e]) => (e.a || 0) >= lim).sort((x, y) => (y[1].a || 0) - (x[1].a || 0)).slice(0, IDX_MAX);
  store.clear(); for (const [p, e] of keep) store.set(p, e);
  try { const tmp = idxFile + '.tmp'; fs.writeFileSync(tmp, JSON.stringify({ v: 1, items: Object.fromEntries(store) })); fs.renameSync(tmp, idxFile); } catch {}
}
const dirty = () => { if (idxFile && !saveT) saveT = setTimeout(() => { saveT = null; saveIndex(); }, 3000); };
const issues = new Map(); // caminho -> motivo ('scan' = PDF só com imagem)
let pdfjs = null;
async function pdfText(p) {
  if (!pdfjs) pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await fsp.readFile(p)), useSystemFonts: true, isEvalSupported: false, verbosity: 0 }).promise;
  let out = '';
  for (let i = 1; i <= Math.min(doc.numPages, 60); i++) {
    const c = await (await doc.getPage(i)).getTextContent();
    out += c.items.map((x) => x.str).join(' ') + '\n';
  }
  await doc.destroy();
  return out;
}
async function textOf(p) {
  const e = path.extname(p).slice(1).toLowerCase();
  if (!SEARCHABLE.has(e)) return '';
  const st = await fsp.stat(p);
  if (st.size > 25e6) return '';
  const hit = store.get(p);
  if (hit && hit.m === st.mtimeMs && hit.s === st.size) { hit.a = Date.now(); if (hit.scan) issues.set(p, 'scan'); else issues.delete(p); return hit.t; }
  let t = '';
  issues.delete(p);
  try {
    if (TEXT.has(e)) t = (await fsp.readFile(p, 'utf8')).slice(0, 2e6);
    else if (e === 'pdf') t = await pdfText(p);
    else if (e === 'docx') t = (await require('mammoth').extractRawText({ path: p })).value;
    else if (e === 'xlsx') t = (await require('read-excel-file/node')(p)).map((r) => r.join(' ')).join('\n');
  } catch (err) { const msg = String((err && err.message) || err); issues.set(p, /password/i.test(msg) ? 'o arquivo tem senha' : /Invalid PDF|XRef|Missing PDF|Corrupt|zip/i.test(msg) ? 'o arquivo parece danificado' : msg.slice(0, 160)); return ''; } // falha não fica no cache: tenta de novo na próxima busca
  const scan = e === 'pdf' && !t.trim();
  if (scan) issues.set(p, 'scan');
  t = t.slice(0, TXT_MAX);
  store.set(p, { m: st.mtimeMs, s: st.size, t, a: Date.now(), scan: scan || undefined }); dirty();
  return t;
}
const fold = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' '); // espaços repetidos do PDF não atrapalham
const TIMEOUT = 20000;
// arquivo que trava a leitura é pulado depois de 20 s, para não parar a busca inteira
const withTimeout = (p, f) => { let t; return Promise.race([p.finally(() => clearTimeout(t)), new Promise((res) => { t = setTimeout(() => { issues.set(f, 'demorou demais para ler'); res(''); }, TIMEOUT); })]); };
// stop(): devolve true quando uma busca mais nova chegou; aí esta para no próximo arquivo
// onProgress(feitos, total, achado): avisa o andamento e cada arquivo encontrado na hora
async function searchContent(q, paths, stop, onProgress) {
  const nq = fold(String(q).trim());
  const out = [];
  if (nq.length < 2) return out;
  for (let n = 0; n < paths.length; n++) {
    const p = paths[n];
    await new Promise((r) => setImmediate(r)); // deixa chegar o pedido de cancelamento
    if (stop && stop()) return null;
    const raw = (await withTimeout(textOf(p).catch(() => ''), p)).replace(/\s+/g, ' ');
    const fr = fold(raw);
    let i = fr.indexOf(nq);
    if (i < 0 && nq.includes(' ')) { // PDF que guarda as letras sem os espaços: compara sem espaço nenhum
      const j = fr.replace(/ /g, '').indexOf(nq.replace(/ /g, ''));
      if (j >= 0) for (let k = 0, c = 0; k < fr.length; k++) { if (fr[k] !== ' ' && c++ === j) { i = k; break; } }
    }
    const hit = i >= 0 ? { path: p, snip: raw.slice(Math.max(0, i - 40), i + nq.length + 60).trim() } : null;
    if (hit) out.push(hit);
    if (onProgress) onProgress(n + 1, paths.length, hit);
  }
  return out;
}

// prepara o índice em segundo plano; pausa enquanto houver uma busca (pause() true) e para se chegar outra lista (stop() true)
async function indexPaths(paths, pause, stop, onProgress) {
  let last = 0;
  for (let n = 0; n < paths.length; n++) {
    await new Promise((r) => setImmediate(r));
    while (pause()) { if (stop()) return; await new Promise((r) => setTimeout(r, 200)); }
    if (stop()) return;
    await withTimeout(textOf(paths[n]).catch(() => ''), paths[n]);
    const now = Date.now(); if (onProgress && (now - last > 400 || n === paths.length - 1)) { last = now; onProgress(n + 1, paths.length); }
  }
}
const issuesFor = (paths) => paths.filter((p) => issues.has(p)).map((p) => ({ path: p, why: issues.get(p) }));
module.exports = { parseNfe, readNfe, hashFile, textOf, searchContent, issuesFor, indexPaths, useIndex, saveIndex, SEARCHABLE };
