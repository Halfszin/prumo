const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Menu, Tray, Notification, nativeImage } = require('electron');
const { moveOne } = require('./fsops');
const { readNfe, hashFile } = require('./extras');
const { Worker } = require('worker_threads');
const crypto = require('crypto');
const { createWatcher } = require('./background');
const path = require('path');
const fs = require('fs/promises');
const fsSync = require('fs');

// guarda cada função registrada para o acesso pelo celular reaproveitar as mesmas (ver remote.js)
const handlers = new Map();
{ const h = ipcMain.handle.bind(ipcMain); ipcMain.handle = (ch, fn) => { handlers.set(ch, fn); return h(ch, fn); }; }

if (!app.requestSingleInstanceLock()) app.quit();
if (process.env.PRUMO_TEST) global.prumoRequire = require; // só para testes automáticos
app.setAppUserModelId('org.prumo.app');

// ---- configuração salva em %APPDATA%\Prumo\prumo.json ----
const storeFile = () => path.join(app.getPath('userData'), 'prumo.json');
let state = {};
const oldStore = () => path.join(app.getPath('appData'), 'Arrumei', 'arrumei.json'); // versões antigas
const loadState = () => {
  for (const f of [storeFile(), oldStore()]) { try { state = JSON.parse(fsSync.readFileSync(f, 'utf8')); return; } catch {} }
  state = {};
};
// entradas do histórico de versões antigas não têm id
const fixIds = () => (state.history || []).forEach((e) => { if (!e.id) e.id = crypto.randomUUID(); });
const persist = () => { try { fsSync.mkdirSync(path.dirname(storeFile()), { recursive: true }); fsSync.writeFileSync(storeFile(), JSON.stringify(state, null, 1)); } catch {} };

// ---- nomes seguros para o Windows ----
function friendly(err) {
  if (['EBUSY', 'EPERM', 'EACCES'].includes(err.code)) return 'arquivo em uso ou sem permissão';
  if (err.code === 'ENOENT') return 'arquivo não encontrado';
  if (err.code === 'ENOSPC') return 'disco cheio';
  return err.message;
}

// ---- leitura recursiva (até 4 níveis, 5000 arquivos) ----
async function walk(dir, root, out, depth) {
  if (out.length >= 5000 || depth > 4) return;
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name.startsWith('$') || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walk(p, root, out, depth + 1);
    else if (e.isFile()) {
      try {
        const st = await fs.stat(p);
        out.push({ name: e.name, path: p, size: st.size, mtime: st.mtimeMs, atime: st.atimeMs, rel: path.relative(root, dir).split(path.sep).join('/') });
      } catch {}
    }
  }
}
async function scan(root) { const files = []; await walk(root, root, files, 0); return { root, files }; }

// ---- mover sem nunca sobrescrever ----
// quem gravou por último cada parte (computador ou celular) e quando o computador leu cada parte
const { merge } = require('./merge');
const deskRead = {}, deskWrite = {}, celWrite = {};
ipcMain.handle('titlebar', (e, color, symbol) => { try { BrowserWindow.fromWebContents(e.sender).setTitleBarOverlay({ color: String(color), symbolColor: String(symbol) }); } catch {} });
ipcMain.handle('state:get', () => { const t = Date.now(); for (const k of ['board', 'events', 'recur', 'notes', 'meta', 'tagdefs']) deskRead[k] = t; return state; });
const SYNCED = new Set(['board', 'events', 'recur', 'notes', 'meta', 'tagdefs']); // o que o celular também mostra
ipcMain.handle('state:set', (_e, k, v) => { if (['rules', 'board', 'prefs', 'bg', 'update', 'events', 'colors', 'meta', 'tagdefs', 'notes', 'recur'].includes(k)) {
  // o celular mudou isto depois que o computador leu: junta em vez de apagar o que veio do celular
  let merged = false;
  if (SYNCED.has(k) && (celWrite[k] || 0) > (deskRead[k] || 0)) { v = merge(k, state[k], v, deskRead[k] || 0); merged = true; }
  const changed = JSON.stringify(state[k]) !== JSON.stringify(v); state[k] = v; persist();
  if (SYNCED.has(k)) { if (changed) deskWrite[k] = Date.now(); if (merged) send('remote-set', k); else deskRead[k] = Date.now(); }
  if (remote && changed && SYNCED.has(k)) remote.bump(); if (k === 'bg') applyBg(); if (k === 'update') setupUpdater(); } });
// Após diálogos nativos o Windows pode deixar os campos de texto sem foco; devolve o foco à janela
const refocus = () => { if (mainWin && !mainWin.isDestroyed()) { mainWin.focus(); mainWin.webContents.focus(); } };
ipcMain.handle('pick-folder', async () => {
  const r = await dialog.showOpenDialog({ properties: ['openDirectory'] });
  refocus();
  if (r.canceled) return null;
  state.root = r.filePaths[0]; persist();
  return scan(state.root);
});
ipcMain.handle('scan', (_e, root) => scan(root));
// pastas de consulta: o Prumo só lê (busca, favoritos, abrir); nunca organiza, move ou apaga nada nelas
const xFolders = () => (Array.isArray(state.extra) ? state.extra : []).filter((p) => typeof p === 'string');
const inside = (base, p) => { const r = path.relative(path.resolve(base), path.resolve(String(p))); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
const readable = (p) => insideRoot(p) || xFolders().some((b) => inside(b, p)) || (state.favFiles || []).includes(String(p));
ipcMain.handle('extra:list', () => xFolders());
ipcMain.handle('extra:add', async () => {
  const r = await dialog.showOpenDialog({ properties: ['openDirectory'] }); refocus();
  if (r.canceled) return null;
  const p = r.filePaths[0];
  if (state.root && (path.resolve(p) === path.resolve(state.root) || inside(state.root, p))) return { error: 'Essa pasta já faz parte da pasta que você está organizando.' };
  if (!xFolders().includes(p)) state.extra = [...xFolders(), p].slice(-10);
  persist(); return xFolders();
});
ipcMain.handle('extra:del', (_e, p) => { state.extra = xFolders().filter((x) => x !== p); persist(); return xFolders(); });
ipcMain.handle('fav:pick', async () => {
  const r = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'] }); refocus();
  if (r.canceled) return [];
  state.favFiles = [...new Set([...(state.favFiles || []), ...r.filePaths])].slice(-500); persist();
  return r.filePaths;
});
ipcMain.handle('extra:scan', async () => {
  const out = [], seen = new Set(), meta = state.meta || {};
  for (const b of xFolders()) {
    const files = []; await walk(b, b, files, 0);
    const nm = path.basename(b) || b;
    for (const f of files) if (!insideRoot(f.path) && !seen.has(f.path)) { seen.add(f.path); out.push({ ...f, rel: nm + (f.rel ? '/' + f.rel : '') }); }
  }
  for (const p of state.favFiles || []) { // favoritos avulsos, de qualquer pasta
    if (seen.has(p) || insideRoot(p) || !(meta[p] && meta[p].fav)) continue;
    try { const st = await fs.stat(p); seen.add(p); out.push({ name: path.basename(p), path: p, size: st.size, mtime: st.mtimeMs, atime: st.atimeMs, rel: path.basename(path.dirname(p)), loose: true }); } catch {}
  }
  return out;
});
// favoritos e etiquetas ficam por caminho; acompanham o arquivo quando ele muda de lugar
const remapMeta = (from, to) => { const m = state.meta; if (m && m[from]) { m[to] = m[from]; delete m[from]; } };
const HMAX = 200, HDAYS = 90; // retenção do histórico (ver PRIVACIDADE.md)
const pruneHistory = () => { const lim = Date.now() - HDAYS * 864e5; state.history = (state.history || []).filter((e) => e.time >= lim).slice(-HMAX); };
const record = (items, extra) => { state.history = [...(state.history || []), { id: crypto.randomUUID(), time: Date.now(), items, ...extra }]; pruneHistory(); };
ipcMain.handle('apply', async (_e, { root, dest, ops, kind }) => {
  const res = [], done = [];
  for (const o of ops) {
    try {
      const to = await moveOne(dest || root || path.dirname(o.from), o);
      res.push({ from: o.from, to });
      if (to !== o.from) { done.push({ from: o.from, to }); remapMeta(o.from, to); }
    } catch (err) { res.push({ from: o.from, error: friendly(err) }); }
  }
  if (done.length) record(done, { kind: kind || 'org' });
  persist();
  return { res, undo: (state.history || []).length };
});
// desfaz itens de uma entrada do histórico (todos, ou só os índices pedidos)
async function undoEntry(id, idx) {
  const h = state.history || [], e = id == null ? h[h.length - 1] : h.find((x) => x.id === id);
  if (!e) return { ok: 0, fail: 0 };
  const pick = new Set(idx && idx.length ? idx : e.items.map((_, i) => i));
  let ok = 0, fail = 0; const keep = [];
  for (let i = e.items.length - 1; i >= 0; i--) {
    const { from, to } = e.items[i];
    if (!pick.has(i)) { keep.unshift(e.items[i]); continue; }
    try {
      if (await fs.access(from).then(() => true, () => false)) throw new Error('ocupado');
      await fs.mkdir(path.dirname(from), { recursive: true });
      await fs.rename(to, from); ok++; remapMeta(to, from);
      await fs.rmdir(path.dirname(to)).catch(() => {}); // remove pasta vazia criada pela organização
    } catch { fail++; keep.unshift(e.items[i]); }
  }
  e.items = keep;
  state.history = h.filter((x) => x.items.length); persist();
  return { ok, fail };
}
ipcMain.handle('undo', async () => ({ ...(await undoEntry(null)), undo: (state.history || []).length }));
ipcMain.handle('undo-items', async (_e, id, idx) => ({ ...(await undoEntry(id, idx)), undo: (state.history || []).length }));
ipcMain.handle('history', () => [...(state.history || [])].reverse().map((e) => ({ id: e.id, time: e.time, kind: e.kind || (e.auto ? 'auto' : 'org'), items: e.items.map((x) => ({ name: path.basename(x.to), from: x.from, to: x.to })) })));
ipcMain.handle('undo-info', () => {
  const h = state.history || [], l = h[h.length - 1];
  if (!l) return null;
  return { time: l.time, count: l.items.length, items: l.items.slice(0, 8).map((x) => ({ name: path.basename(x.to), back: path.dirname(x.from) })) };
});
ipcMain.handle('paths', () => ({ documents: app.getPath('documents'), downloads: app.getPath('downloads'), version: app.getVersion(), userData: app.getPath('userData') }));
ipcMain.handle('undo-count', () => (state.history || []).length);
ipcMain.handle('pick-dir', async () => {
  const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
  refocus();
  return r.canceled ? null : r.filePaths[0];
});
// pré-visualização de texto, Word (texto) e Excel (primeira planilha)
const TEXT = new Set(['txt', 'md', 'csv', 'json', 'xml', 'log', 'html', 'css', 'js', 'ini', 'yml', 'yaml']);
ipcMain.handle('preview', async (_e, p) => {
  try {
    const e = path.extname(p).slice(1).toLowerCase(), st = await fs.stat(p);
    if (TEXT.has(e)) {
      const fh = await fs.open(p, 'r'), buf = Buffer.alloc(Math.min(st.size, 65536));
      await fh.read(buf, 0, buf.length, 0); await fh.close();
      return { kind: 'text', text: buf.toString('utf8') };
    }
    if (st.size > 25e6) return { kind: 'none' };
    if (e === 'docx') {
      const r = await require('mammoth').extractRawText({ path: p });
      return { kind: 'text', text: r.value.slice(0, 8000) || '(documento sem texto)' };
    }
    if (e === 'xlsx') {
      const rows = await require('read-excel-file/node')(p);
      return { kind: 'table', rows: rows.slice(0, 40).map((r) => r.slice(0, 12).map((c) => (c instanceof Date ? c.toLocaleDateString('pt-BR') : c))) };
    }
  } catch { return { kind: 'error' }; }
  return { kind: 'none' };
});
ipcMain.handle('copy', (_e, t) => clipboard.writeText(String(t)));
// copia uma imagem das notas (arquivo salvo pelo Prumo ou imagem embutida)
ipcMain.handle('copy-img', (_e, src) => {
  src = String(src || '');
  let img;
  if (src.startsWith('data:image/')) img = nativeImage.createFromDataURL(src);
  else if (src.startsWith('file:///')) img = nativeImage.createFromPath(decodeURIComponent(src.slice(8)).split('/').join(path.sep));
  if (!img || img.isEmpty()) return false;
  clipboard.writeImage(img); return true;
});
ipcMain.handle('open', (_e, p) => shell.openPath(p));
ipcMain.handle('reveal', (_e, p) => shell.showItemInFolder(p));
// exclui para a Lixeira do Windows (nunca apaga de vez); só arquivos dentro da pasta aberta
ipcMain.handle('trash', async (_e, paths) => {
  const out = { done: [], failed: [] };
  const root = state.root ? path.resolve(state.root) : null;
  for (const p of Array.isArray(paths) ? paths : []) {
    try {
      const abs = path.resolve(String(p));
      const rel = root ? path.relative(root, abs) : '..';
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('fora da pasta');
      if (!(await fs.lstat(abs)).isFile()) throw new Error('não é arquivo');
      await shell.trashItem(abs);
      if (state.meta) delete state.meta[abs];
      out.done.push(p);
    } catch { out.failed.push(p); }
  }
  persist();
  return out;
});
// NF-e, duplicados e busca no conteúdo (extras.js); só arquivos dentro da pasta aberta
const insideRoot = (p) => { if (!state.root) return false; const r = path.relative(path.resolve(state.root), path.resolve(String(p))); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
ipcMain.handle('nfe', async (_e, paths) => {
  const out = [];
  for (const p of (paths || []).filter(insideRoot)) { try { const n = await readNfe(p); if (n) out.push({ path: p, ...n }); } catch {} }
  return out;
});
ipcMain.handle('hash', async (_e, paths) => {
  const out = {};
  for (const p of (paths || []).filter(insideRoot)) { try { out[p] = await hashFile(p); } catch {} }
  return out;
});
// busca no conteúdo num worker: ler PDF/Word/Excel no processo principal travava a janela
const indexFile = () => path.join(app.getPath('userData'), 'indice-busca.json');
let sWorker = null, sId = 0;
const sWait = new Map();
function searchWorker() {
  if (sWorker) return sWorker;
  sWorker = new Worker(path.join(__dirname, 'search-worker.js'), { workerData: { indexFile: indexFile() } });
  sWorker.on('message', ({ id, r, bad, prog, hit, iprog }) => {
    if (iprog) { send('index-progress', { done: iprog[0], total: iprog[1] }); return; }
    if (prog) { if (id === sId) send('search-progress', { done: prog[0], total: prog[1], hit }); return; }
    const f = sWait.get(id); if (f) { sWait.delete(id); f({ r, bad: bad || [] }); }
  });
  const reset = (err) => { for (const f of sWait.values()) f({ r: [], bad: err && err.message ? [{ path: '', why: 'a busca parou: ' + err.message }] : [] }); sWait.clear(); sWorker = null; };
  sWorker.on('error', reset); sWorker.on('exit', reset);
  return sWorker;
}
ipcMain.handle('search', (_e, q, paths) => new Promise((res) => {
  for (const [k, f] of sWait) { f(null); sWait.delete(k); } // a busca anterior perde a vez
  const id = ++sId; sWait.set(id, res);
  searchWorker().postMessage({ id, q, paths: (paths || []).filter(readable) });
}));
// prepara o índice da busca em segundo plano (só arquivos das pastas que o Prumo pode ler)
ipcMain.handle('search:index', (_e, paths) => { searchWorker().postMessage({ type: 'index', paths: (paths || []).filter(readable).slice(0, 20000) }); });
// regras em arquivo, para levar a outro computador
const cleanRules = (r) => (Array.isArray(r) ? r : []).filter((x) => x && typeof x.folder === 'string' && x.folder.trim()).slice(0, 200)
  .map((x) => ({ folder: x.folder.trim().slice(0, 200), kw: String(x.kw || '').slice(0, 500), ext: String(x.ext || '').slice(0, 500), auto: !!x.auto }));
ipcMain.handle('rules-export', async (_e, rules) => {
  const r = await dialog.showSaveDialog({ defaultPath: path.join(app.getPath('documents'), 'prumo-regras.json'), filters: [{ name: 'Regras do Prumo', extensions: ['json'] }] });
  refocus();
  if (r.canceled || !r.filePath) return false;
  await fs.writeFile(r.filePath, JSON.stringify({ app: 'Prumo', version: app.getVersion(), rules: cleanRules(rules) }, null, 2));
  return r.filePath;
});
ipcMain.handle('rules-import', async () => {
  const r = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Regras do Prumo', extensions: ['json'] }] });
  refocus();
  if (r.canceled) return null;
  try { const j = JSON.parse(await fs.readFile(r.filePaths[0], 'utf8')); const rules = cleanRules(Array.isArray(j) ? j : j.rules); return rules.length ? rules : { error: 'O arquivo não tem regras.' }; }
  catch { return { error: 'Arquivo inválido.' }; }
});
// imagens das notas ficam em %APPDATA%\Prumo\notas
// shortcut: imagens apagadas da nota continuam no disco; limpar órfãs quando a pasta crescer
ipcMain.handle('note-img', async (_e, dataUrl) => {
  const m = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
  if (!m) return null;
  const dir = path.join(app.getPath('userData'), 'notas');
  await fs.mkdir(dir, { recursive: true });
  const f = path.join(dir, crypto.randomUUID() + '.' + (m[1] === 'jpeg' ? 'jpg' : m[1]));
  await fs.writeFile(f, Buffer.from(m[2], 'base64'));
  return 'file:///' + f.split(path.sep).join('/');
});

// ---- avisos do Windows na hora dos lembretes ----
const pad2 = (n) => String(n).padStart(2, '0');
const dkey = (d) => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
// mesma regra de repetição do renderer (recurs)
function recurs(r, d) {
  if (r.start && dkey(d) < r.start) return false;
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  if (r.kind === 'daily') return true;
  if (r.kind === 'weekly') return d.getDay() === r.wd;
  if (r.kind === 'monthly') return d.getDate() === Math.min(r.day, last);
  if (r.kind === 'yearly') return d.getMonth() === r.m && d.getDate() === Math.min(r.day, last);
  return false;
}
function checkReminders() {
  const now = new Date(), k = dkey(now), hm = pad2(now.getHours()) + ':' + pad2(now.getMinutes());
  const due = [
    ...((state.events || {})[k] || []).filter((e) => e.time && !e.done),
    ...(state.recur || []).filter((r) => r.time && recurs(r, now) && !(r.done || []).includes(k))
  ].filter((e) => e.time <= hm);
  const sent = state.notified || {};
  let ch = false;
  for (const e of due) {
    const key = k + '|' + e.id;
    if (sent[key]) continue;
    sent[key] = 1; ch = true;
    const n = new Notification({ title: 'Lembrete do Prumo', body: `${e.time} · ${e.t}` });
    n.on('click', () => { showWindow(); send('open-cal', k); });
    n.show();
  }
  // cartões do Quadro com data e hora (os já concluídos não avisam)
  const board = Array.isArray(state.board) ? state.board : [];
  const doneCol = board.find((c) => /conclu|feito|pronto|finaliz|done/i.test(c.t || '')) || board[board.length - 1];
  for (const col of board) {
    if (col === doneCol) continue;
    for (const c of col.c || []) {
      if (c.d !== k || !c.tm || c.tm > hm) continue;
      const key = k + '|card:' + c.id + ':' + c.tm; // mudar a hora avisa de novo
      if (sent[key]) continue;
      sent[key] = 1; ch = true;
      const n = new Notification({ title: 'Tarefa do Quadro', body: `${c.tm} · ${c.t}` });
      n.on('click', () => { showWindow(); send('open-card', c.id); });
      n.show();
    }
  }
  if (ch) { const old = dkey(new Date(Date.now() - 3 * 864e5)); for (const x of Object.keys(sent)) if (x.slice(0, 10) < old) delete sent[x]; state.notified = sent; persist(); }
}

// ---- segundo plano: bandeja + organização automática ----
let mainWin = null, tray = null, readyUpdate = null, updaterOn = false;
const bgc = () => state.bg || {};
// pastas vigiadas; versões antigas guardavam uma só em bg.folder
const bgFolders = () => { const b = bgc(), l = Array.isArray(b.folders) ? b.folders.filter((x) => typeof x === 'string' && x) : []; return l.length ? l : [b.folder || app.getPath('downloads')]; };
const send = (ch, p) => { if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send(ch, p); };
const watcher = createWatcher({
  getConfig: () => ({ on: !!bgc().on, folders: bgFolders(), rules: state.rules || [], prefs: state.prefs || {} }),
  moveOne,
  onMoved: (moved, roots) => {
    moved.forEach((x) => remapMeta(x.from, x.to)); record(moved.map(({ from, to }) => ({ from, to })), { auto: true, kind: 'auto' }); persist();
    const onde = roots.map((r) => path.basename(r) || r).join(' e ');
    new Notification({ title: 'Prumo', body: `${moved.length} ${moved.length === 1 ? 'arquivo organizado' : 'arquivos organizados'} em ${onde}. Abra o Prumo para desfazer.` }).show();
    send('files-changed');
  }
});
function showWindow() { if (!mainWin || mainWin.isDestroyed()) createWindow(); else { if (mainWin.isMinimized()) mainWin.restore(); mainWin.show(); mainWin.focus(); } }
function makeTray() {
  const img = nativeImage.createFromPath(path.join(__dirname, 'build', 'tray.png')); // tray@2x.png entra sozinho em telas de alta resolução
  tray = new Tray(img.isEmpty() ? nativeImage.createEmpty() : img);
  tray.setToolTip('Prumo');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Abrir o Prumo', click: showWindow },
    { label: 'Organização automática', type: 'checkbox', checked: true, click: () => { state.bg = { ...bgc(), on: false }; persist(); applyBg(); send('bg-changed'); } },
    { type: 'separator' }, { label: 'Sair', click: () => app.quit() }
  ]));
  tray.on('click', showWindow);
}
function applyBg() {
  const b = bgc();
  try { app.setLoginItemSettings({ openAtLogin: !!b.startup, args: ['--hidden'] }); } catch {}
  if (b.on) { if (!tray) makeTray(); watcher.start(); } else { watcher.stop(); if (tray) { tray.destroy(); tray = null; } }
}
// ---- atualização automática (endereço definido nas configurações) ----
// sem endereço nas configurações, usa as versões publicadas no GitHub
const UPDATE_URL = 'https://github.com/Halfszin/prumo/releases/latest/download';
// estado do download mostrado na tela (progresso, pronto, erro); registro em %APPDATA%\Prumo\update.log
let updInfo = { phase: 'idle' }, lastProg = 0;
const updSend = (p) => { updInfo = p; send('update-status', p); };
const updLog = (lvl) => (m) => {
  try {
    const f = path.join(app.getPath('userData'), 'update.log');
    if (fsSync.existsSync(f) && fsSync.statSync(f).size > 256 * 1024) fsSync.renameSync(f, f.replace(/\.log$/, '.old.log')); // retenção: no máximo ~512 KB
    fsSync.appendFileSync(f, `${new Date().toISOString()} ${lvl} ${m}\n`);
  } catch {}
};
function updater() {
  const u = { ...state.update, url: (state.update || {}).url || UPDATE_URL };
  const { autoUpdater } = require('electron-updater');
  // instala em silêncio ao fechar, a menos que o usuário desligue
  autoUpdater.autoDownload = true; autoUpdater.autoInstallOnAppQuit = false; // ver installUpdate e window-all-closed
  // o GitHub responde 501 ao download por partes; baixa o arquivo inteiro direto
  autoUpdater.disableDifferentialDownload = true; autoUpdater.disableWebInstaller = true;
  autoUpdater.setFeedURL({ provider: 'generic', url: u.url });
  if (!updaterOn) {
    updaterOn = true;
    autoUpdater.logger = { info: updLog('INFO'), warn: updLog('WARN'), error: updLog('ERRO'), debug: () => {} };
    autoUpdater.on('checking-for-update', () => updSend({ phase: 'checking' }));
    autoUpdater.on('update-not-available', () => updSend({ phase: 'latest' }));
    autoUpdater.on('update-available', (i) => updSend({ phase: 'downloading', version: i.version, percent: 0 }));
    autoUpdater.on('download-progress', (p) => {
      if (Date.now() - lastProg < 400) return; lastProg = Date.now();
      updSend({ phase: 'downloading', version: updInfo.version, percent: Math.floor(p.percent), done: p.transferred, total: p.total });
    });
    autoUpdater.on('update-downloaded', (i) => { readyUpdate = { version: i.version, file: i.downloadedFile }; updLog('INFO')('instalador baixado em ' + i.downloadedFile); updSend({ phase: 'ready', version: i.version }); send('update', readyUpdate); });
    autoUpdater.on('error', (e) => updSend({ phase: 'error', message: String((e && e.message) || e).split('\n')[0].slice(0, 200) }));
    setInterval(() => { if ((state.update || {}).check !== false) autoUpdater.checkForUpdates().catch(() => {}); }, 4 * 3600e3);
  }
  return autoUpdater;
}
function setupUpdater() {
  if (!app.isPackaged || process.windowsStore || (state.update || {}).check === false) return; // pela Loja, quem atualiza é a própria Microsoft Store
  try { updater().checkForUpdates().catch(() => {}); } catch {}
}
ipcMain.handle('update:state', () => readyUpdate);
ipcMain.handle('update:status', () => (updFailed ? { ...updInfo, failed: updFailed.version } : updInfo));
// silencioso (sem as telas do instalador) e abre o Prumo de novo ao terminar
// O instalador silencioso desiste sem avisar se o Prumo não fecha a tempo; por isso encerra tudo antes,
// avisa que vai reabrir e anota a tentativa para perceber, na próxima abertura, se não deu certo.
let updFailed = null;
// silent: sem as telas do instalador; run: abrir o Prumo depois; hidden: reabrir só na bandeja (atualização feita ao fechar)
let installing = false;
const autoOn = () => (state.update || {}).auto !== false;
function installUpdate({ silent = true, run = true, hidden = false } = {}) {
  if (installing || !readyUpdate) return false;
  installing = true;
  try {
    state.updPending = { version: readyUpdate.version, from: app.getVersion(), time: Date.now(), silent, hidden }; persist();
    updLog('INFO')(`instalar ${readyUpdate.version} (silencioso: ${silent}, reabrir: ${run}, bandeja: ${hidden})`);
    if (silent && run && !hidden) new Notification({ title: 'Atualizando o Prumo', body: 'Leva alguns segundos. O Prumo abre sozinho quando terminar; não precisa abrir de novo.' }).show();
    watcher.stop();
    if (tray) { tray.destroy(); tray = null; }
    if (sWorker) sWorker.terminate();
    const f = readyUpdate.file || require('electron-updater').autoUpdater.installerPath; let size = -1; try { size = fsSync.statSync(f).size; } catch {}
    updLog('INFO')(`arquivo do instalador: ${f} (${size} bytes)`);
    if (!f || size <= 0) { installing = false; updLog('ERRO')('instalador baixado não encontrado'); return false; }
    // clique duplo no Explorer: mostra as telas do instalador e o aviso do Windows, se houver
    const openByShell = (why) => {
      if (why) updLog('ERRO')(why);
      shell.openPath(f).then((err) => { if (err) updLog('ERRO')('não abriu o instalador: ' + err); });
      setTimeout(() => app.exit(0), 1500);
    };
    if (!silent) openByShell();
    else setTimeout(() => {
      // O Windows às vezes recusa abrir o instalador sem assinatura ("spawn UNKNOWN", depois de 10 a 18 s);
      // o atualizador então tentava com elevate.exe e a pergunta sumia. Aqui, se recusar, cai no clique duplo.
      const args = ['--updated', '/S']; if (run) args.push('--force-run');
      let p;
      try { p = require('child_process').spawn(f, args, { detached: true, stdio: 'ignore' }); }
      catch (e) { openByShell(`o Windows não deixou abrir o instalador (${e.code || e.message}); abrindo com as telas normais`); return; }
      p.once('spawn', () => { updLog('INFO')('instalador aberto: ' + args.join(' ')); p.unref(); setTimeout(() => app.exit(0), 300); });
      p.once('error', (e) => openByShell(`o Windows não deixou abrir o instalador (${e.code || e.message}); abrindo com as telas normais`));
    }, 400);
    return true;
  } catch (e) { installing = false; updLog('ERRO')('instalar: ' + e.message); return false; }
}
ipcMain.handle('update:install', (_e, silent = true) => installUpdate({ silent: !!silent, run: true }));
ipcMain.handle('update:reveal', () => { if (readyUpdate && readyUpdate.file) shell.showItemInFolder(readyUpdate.file); return !!(readyUpdate && readyUpdate.file); });
ipcMain.handle('update:log', () => shell.openPath(path.join(app.getPath('userData'), 'update.log')));
let reopenHidden = false;
function checkPendingUpdate() {
  const p = state.updPending;
  if (!p) return;
  reopenHidden = !!p.hidden;
  delete state.updPending; persist();
  if (p.version && p.version !== app.getVersion() && Date.now() - p.time < 3600e3) { updFailed = p; updLog('ERRO')(`a atualização para ${p.version} não terminou; continua na ${app.getVersion()}`); }
  else updLog('INFO')(`atualizado de ${p.from} para ${app.getVersion()}`);
}
ipcMain.handle('update:check', async () => {
  if (!app.isPackaged) return 'A verificação funciona no programa instalado.';
  if (process.windowsStore) return 'Esta é a versão da Microsoft Store: as atualizações chegam pela própria Loja.';
  if (updInfo.phase === 'downloading') return `Baixando a versão ${updInfo.version}… ${updInfo.percent || 0}%`;
  if (readyUpdate) return `A versão ${readyUpdate.version} está pronta. Clique em Reiniciar e atualizar.`;
  try {
    const r = await updater().checkForUpdates();
    const v = r && r.updateInfo && r.updateInfo.version;
    return v && v !== app.getVersion() ? `Versão ${v} encontrada. Baixando…` : 'Você está na versão mais recente';
  } catch (e) { return 'Não foi possível verificar: ' + e.message; }
});

// links das notas abrem no navegador padrão; só http, https e e-mail
const webUrl = (u) => { try { const x = new URL(String(u)); return ['http:', 'https:', 'mailto:'].includes(x.protocol) ? x.href : null; } catch { return null; } };
ipcMain.handle('open-url', (_e, u) => { const x = webUrl(u); if (x) shell.openExternal(x); return !!x; });

// seus dados: exportar, abrir a pasta e apagar tudo (os arquivos organizados não são tocados)
const notesDir = () => path.join(app.getPath('userData'), 'notas');
ipcMain.handle('data:export', async () => {
  const r = await dialog.showOpenDialog({ title: 'Onde salvar seus dados', properties: ['openDirectory', 'createDirectory'] });
  refocus();
  if (r.canceled) return null;
  const out = path.join(r.filePaths[0], 'Prumo - meus dados ' + new Date().toISOString().slice(0, 10));
  await fs.mkdir(path.join(out, 'notas'), { recursive: true });
  const { notified, ...data } = state;
  await fs.writeFile(path.join(out, 'prumo-dados.json'), JSON.stringify({ app: 'Prumo', versao: app.getVersion(), exportado: new Date().toISOString(), dados: data }, null, 2));
  for (const f of await fs.readdir(notesDir()).catch(() => [])) await fs.copyFile(path.join(notesDir(), f), path.join(out, 'notas', f)).catch(() => {});
  return out;
});
ipcMain.handle('data:open', () => shell.openPath(app.getPath('userData')));
ipcMain.handle('licenses', () => shell.openPath(app.isPackaged ? path.join(process.resourcesPath, 'THIRD_PARTY_LICENSES.txt') : path.join(__dirname, 'THIRD_PARTY_LICENSES.txt')));
ipcMain.handle('data:wipe', async () => {
  watcher.stop();
  if (sWorker) { await sWorker.terminate().catch(() => {}); sWorker = null; }
  await fs.rm(indexFile(), { force: true }).catch(() => {});
  try { app.setLoginItemSettings({ openAtLogin: false }); } catch {}
  state = {};
  for (const f of [storeFile(), oldStore(), path.join(app.getPath('userData'), 'update.log'), path.join(app.getPath('userData'), 'update.old.log')]) await fs.rm(f, { force: true }).catch(() => {});
  await fs.rm(notesDir(), { recursive: true, force: true }).catch(() => {});
  app.relaunch(); app.exit(0);
});
// retenção: imagens que nenhuma nota usa mais são apagadas (as de menos de 1 dia ficam, podem estar sendo salvas)
async function cleanNoteImages() {
  const used = JSON.stringify(state.notes || []);
  for (const f of await fs.readdir(notesDir()).catch(() => [])) {
    const p = path.join(notesDir(), f);
    try { if (!used.includes(f) && Date.now() - (await fs.stat(p)).mtimeMs > 864e5) await fs.rm(p); } catch {}
  }
}
// corretor ortográfico: usa o corretor do próprio Windows, que funciona sem internet
ipcMain.handle('spell', (_e, on) => { if (mainWin) mainWin.webContents.session.setSpellCheckerEnabled(!!on); });
function contextMenu(w, p) {
  const items = [];
  if (p.misspelledWord) {
    for (const s of p.dictionarySuggestions.slice(0, 6)) items.push({ label: s, click: () => w.webContents.replaceMisspelling(s) });
    if (!p.dictionarySuggestions.length) items.push({ label: 'Sem sugestões', enabled: false });
    items.push({ label: 'Adicionar ao dicionário', click: () => w.webContents.session.addWordToSpellCheckerDictionary(p.misspelledWord) }, { type: 'separator' });
  }
  const link = webUrl(p.linkURL);
  if (link) items.push({ label: 'Abrir link no navegador', click: () => shell.openExternal(link) }, { label: 'Copiar link', click: () => clipboard.writeText(link) }, { type: 'separator' });
  if (p.mediaType === 'image') items.push({ label: 'Copiar imagem', click: () => w.webContents.copyImageAt(p.x, p.y) }, { type: 'separator' });
  if (p.isEditable) items.push({ label: 'Recortar', role: 'cut', enabled: p.editFlags.canCut }, { label: 'Copiar', role: 'copy', enabled: p.editFlags.canCopy }, { label: 'Colar', role: 'paste', enabled: p.editFlags.canPaste }, { label: 'Selecionar tudo', role: 'selectAll' });
  else if (p.selectionText.trim()) items.push({ label: 'Copiar', role: 'copy' });
  while (items.length && items[items.length - 1].type === 'separator') items.pop();
  if (items.length) Menu.buildFromTemplate(items).popup({ window: w });
}

function createWindow() {
  const w = new BrowserWindow({
    width: 1280, height: 820, minWidth: 640, minHeight: 480, backgroundColor: '#0c0c10', title: 'Prumo',
    // a barra de título some e o conteúdo vai até o topo; os botões de fechar/minimizar/maximizar continuam os do sistema, na cor do tema
    ...(process.platform === 'darwin' ? {} : { titleBarStyle: 'hidden', titleBarOverlay: { color: '#0c0c10', symbolColor: '#ececf1', height: 56 } }),
    icon: fsSync.existsSync(path.join(__dirname, 'build', 'icon.png')) ? path.join(__dirname, 'build', 'icon.png') : undefined,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, plugins: true, spellcheck: (state.prefs || {}).spell !== false }
  });
  w.setMenuBarVisibility(false);
  w.webContents.setWindowOpenHandler(({ url }) => { const x = webUrl(url); if (x) shell.openExternal(x); return { action: 'deny' }; });
  w.webContents.on('will-navigate', (e, url) => { e.preventDefault(); const x = webUrl(url); if (x) shell.openExternal(x); });
  w.webContents.on('context-menu', (_e, p) => contextMenu(w, p));
  // no Windows o corretor usa os idiomas do próprio sistema, sem baixar dicionários
  mainWin = w; w.on('closed', () => { mainWin = null; });
  w.on('focus', () => { if (!w.isDestroyed()) w.webContents.focus(); });
  w.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}
// ---- acesso pelo celular (Wi-Fi de casa), desligado por padrão ----
const { createRemote } = require('./remote');
let remote = null;
const mobileState = () => { if (!state.mobile || !state.mobile.token) state.mobile = { ...(state.mobile || {}), token: crypto.randomBytes(18).toString('base64url') }; return state.mobile; };
function getRemote() {
  if (!remote) remote = createRemote({
    handlers, getState: () => state, readable, version: app.getVersion(),
    notesDir: () => path.join(app.getPath('userData'), 'notas'), rendererDir: path.join(__dirname, 'renderer'),
    // o computador mudou isto depois que o celular leu: junta em vez de apagar
    setKey: (k, v, since) => {
      let merged = false;
      if ((deskWrite[k] || 0) > (since || 0)) { v = merge(k, state[k], v, since || 0); merged = true; }
      if (JSON.stringify(state[k]) === JSON.stringify(v)) return { changed: false, merged };
      state[k] = v; persist(); celWrite[k] = Date.now(); send('remote-set', k); return { changed: true, merged };
    },
  });
  return remote;
}
async function mobileOn(on) {
  const m = mobileState(); m.on = !!on; persist();
  try { if (on) await getRemote().start(); else if (remote) remote.stop(); } catch (e) { m.on = false; persist(); return { ...getRemote().info(), error: 'Não foi possível ligar: ' + ((e && e.message) || e) }; }
  return getRemote().info();
}
ipcMain.handle('mobile:info', () => ({ ...getRemote().info(), want: !!(state.mobile || {}).on }));
ipcMain.handle('mobile:set', (_e, on) => mobileOn(on));
ipcMain.handle('mobile:newcode', async () => { const m = mobileState(); m.token = crypto.randomBytes(18).toString('base64url'); persist(); return getRemote().info(); });

app.whenReady().then(() => {
  loadState(); fixIds(); pruneHistory(); checkPendingUpdate(); persist();
  if ((state.mobile || {}).on) mobileOn(true);
  setTimeout(cleanNoteImages, 15000);
  Menu.setApplicationMenu(null);
  applyBg(); setupUpdater();
  setInterval(checkReminders, 20e3); setTimeout(checkReminders, 3000);
  if (!((process.argv.includes('--hidden') || reopenHidden) && bgc().on)) createWindow();
  app.on('activate', () => BrowserWindow.getAllWindows().length || createWindow());
});
app.on('second-instance', showWindow);
app.on('window-all-closed', () => {
  if (readyUpdate && autoOn() && installUpdate({ silent: true, run: bgc().on, hidden: true })) return;
  if (process.platform !== 'darwin' && !bgc().on) app.quit();
});
app.on('before-quit', (e) => { if (!installing && readyUpdate && autoOn()) { e.preventDefault(); installUpdate({ silent: true, run: false }); } });
