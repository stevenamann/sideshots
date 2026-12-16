// Guest storage: everything lives on this device until the player makes an account.
// Games and quests go in localStorage; screenshots go in IndexedDB as blobs under "local/<id>.jpg" paths.
const KEY = 'sideshots.guest.v1';

function read() {
  try { const d = JSON.parse(localStorage.getItem(KEY) || 'null'); if (d && Array.isArray(d.games) && Array.isArray(d.quests)) return d } catch { }
  return { games: [], quests: [] };
}
function write(d) {
  try { localStorage.setItem(KEY, JSON.stringify(d)); return true } catch { return false }
}

export const isLocalPath = p => typeof p === 'string' && p.startsWith('local/');

export const local = {
  hasData() { const d = read(); return d.games.length > 0 || d.quests.length > 0 },
  games() { return read().games.slice().sort((a, b) => (b.opened_at || '').localeCompare(a.opened_at || '')) },
  addGame(g) { const d = read(); d.games.unshift(g); return write(d) },
  updateGame(id, patch) { const d = read(); const g = d.games.find(x => x.id === id); if (g) Object.assign(g, patch); return write(d) },
  deleteGame(id) {
    const d = read(); const gone = d.quests.filter(q => q.game_id === id);
    d.games = d.games.filter(g => g.id !== id); d.quests = d.quests.filter(q => q.game_id !== id);
    return write(d) ? gone : null;
  },
  quests(gameId) { const qs = read().quests; return gameId ? qs.filter(q => q.game_id === gameId) : qs },
  upsert(rows) {
    const d = read();
    for (const r of rows) { const i = d.quests.findIndex(q => q.id === r.id); if (i >= 0) d.quests[i] = r; else d.quests.push(r) }
    return write(d);
  },
  remove(id) { const d = read(); d.quests = d.quests.filter(q => q.id !== id); return write(d) },
  clear() { try { localStorage.removeItem(KEY) } catch { } return clearImages() },
};

/* ---------- screenshots in IndexedDB ---------- */
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open('sideshots', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('shots');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
function tx(mode, fn) {
  return db().then(d => new Promise((res, rej) => {
    const t = d.transaction('shots', mode), s = t.objectStore('shots'), out = fn(s);
    t.oncomplete = () => res(out && 'result' in out ? out.result : undefined); t.onerror = () => rej(t.error);
  }));
}
export const putImage = (path, blob) => tx('readwrite', s => s.put(blob, path));
export const getImage = path => tx('readonly', s => s.get(path));
export const deleteImages = paths => tx('readwrite', s => { paths.forEach(p => s.delete(p)) });
function clearImages() { return tx('readwrite', s => s.clear()).catch(() => { }) }
