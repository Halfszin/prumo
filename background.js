// Vigia uma ou mais pastas e organiza os arquivos novos de cada uma dentro dela mesma, sem nunca mexer em arquivos temporários ou em andamento.
const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');

const TEMP = /\.(crdownload|part|partial|tmp|temp|download|opdownload|aria2|!ut|bc!|filepart)$/i;
const skip = (n) => TEMP.test(n) || /^(~\$|\.)/.test(n) || /^(desktop\.ini|thumbs\.db)$/i.test(n);
const norm = (t) => ' ' + t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[-_.]+/g, ' ').trim() + ' ';
const list = (t) => String(t || '').split(',').map((x) => x.trim()).filter(Boolean);

function matchRule(rules, name) {
  const e = path.extname(name).slice(1).toLowerCase(), b = norm(name.replace(/\.[^.]*$/, ''));
  return rules.find((r) => list(r.kw).some((k) => { const q = norm(k); return k.length > 3 ? b.includes(q.trim()) : b.includes(q); }))
    || rules.find((r) => list(r.ext).some((x) => x.toLowerCase().replace('.', '') === e));
}
function subOf(prefs, ms) {
  if (!prefs.subOn) return '';
  const d = new Date(ms), y = String(d.getFullYear());
  return prefs.subFmt === 'y' ? y : y + '/' + String(d.getMonth() + 1).padStart(2, '0');
}

function createWatcher({ getConfig, moveOne, onMoved, stableMs = 5000, every = 3000 }) {
  const pending = new Map();
  let watchers = [], timer = null;

  async function add(root, name) {
    const p = name && path.join(root, name);
    if (!name || skip(name) || pending.has(p)) return;
    try {
      const st = await fs.stat(p);
      if (st.isFile()) pending.set(p, { root, name, size: st.size, mtime: st.mtimeMs, since: Date.now(), first: Date.now() });
    } catch {}
  }

  async function tick() {
    const c = getConfig(), moved = [];
    for (const [p, info] of [...pending]) {
      const { root, name } = info;
      try {
        const st = await fs.stat(p);
        if (!st.isFile() || skip(name)) { pending.delete(p); continue; }
        if (st.size !== info.size || st.mtimeMs !== info.mtime) { Object.assign(info, { size: st.size, mtime: st.mtimeMs, since: Date.now() }); continue; } // ainda crescendo
        if (Date.now() - info.since < stableMs) continue;                                                    // pode estar chegando
        try { (await fs.open(p, 'r+')).close(); } catch { if (Date.now() - info.first > 600000) pending.delete(p); continue; } // em uso
        pending.delete(p);
        const r = matchRule(c.rules, name);
        if (!r || !r.auto) continue;                                                                          // sem regra automática: não mexe
        const sub = subOf(c.prefs, st.mtimeMs);
        const to = await moveOne(root, { from: p, name, folder: sub ? r.folder + '/' + sub : r.folder });
        if (to !== p) moved.push({ from: p, to, root });
      } catch { pending.delete(p); }
    }
    if (moved.length) onMoved(moved, [...new Set(moved.map((m) => m.root))]);
  }

  function stop() { watchers.forEach((w) => w.close()); watchers = []; clearInterval(timer); timer = null; pending.clear(); }
  function start() {
    stop();
    const c = getConfig();
    if (!c.on) return false;
    for (const root of c.folders || []) { try { watchers.push(fsSync.watch(root, (_e, n) => n && add(root, String(n)))); } catch {} } // pasta que sumiu é ignorada
    if (!watchers.length) return false;
    timer = setInterval(tick, every);
    return true;
  }
  return { start, stop, tick, add, pending };
}
module.exports = { createWatcher, matchRule, subOf, skip };
