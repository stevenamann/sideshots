import './pwa.js';
import { sb, BUCKET } from './supabase.js';
import { T, byId, fmt, fontUrl, BODY_FONTS, isDark } from './themes.js';
import { resizeImage, blobToDataUrl, dataUrlToBlob, newId } from './images.js';

/* ---------- basics ---------- */
const $ = id => document.getElementById(id);
const $$ = sel => [...document.querySelectorAll(sel)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = u => /^https:\/\//i.test(String(u || '')) ? String(u) : '';
const pick = a => a[Math.floor(Math.random() * a.length)];
const isLeg = q => (q.loot || []).some(l => l.legendary);
const imgsOf = q => Array.isArray(q.imgs) ? q.imgs : [];
const TKEY = 'sideshots.theme';

const S = { user: null, profile: null, quests: [], filter: 'all', q: '', draft: null, editId: null, lastDel: null, ro: false, shared: null, share: null };
let TH = T[0], L = TH.L;

function platform(u) {
  const h = (() => { try { return new URL(u).hostname.replace(/^www\.|^m\./, '') } catch { return '' } })();
  if (/tiktok/.test(h)) return 'TikTok'; if (/instagram/.test(h)) return 'Instagram'; if (/youtu/.test(h)) return 'YouTube';
  if (/(^|\.)x\.com$|twitter/.test(h)) return 'X'; if (/reddit/.test(h)) return 'Reddit'; if (/facebook|fb\.watch/.test(h)) return 'Facebook'; return h || '';
}

/* ---------- views ---------- */
function show(view) { $('auth').hidden = view !== 'auth'; $('app').hidden = view !== 'app'; window.scrollTo(0, 0) }

/* ---------- theme ---------- */
function applyTheme(t) {
  TH = t; L = t.L; const r = document.documentElement.style;
  Object.entries(t.c).forEach(([k, v]) => r.setProperty('--' + k, v));
  r.setProperty('--fd', t.fd); r.setProperty('--fb', t.fb); r.setProperty('--ts', t.ts); r.setProperty('--r', t.r + 'px'); r.setProperty('--tt', t.tt || 'none');
  r.colorScheme = t.light ? 'light dark' : (isDark(t.c.bg) ? 'dark' : 'light');
  $('fontLink').href = fontUrl([t.gf, t.gfb || BODY_FONTS]);
  $$('.art').forEach(el => { el.innerHTML = '<svg viewBox="0 0 200 200">' + t.art + '</svg>' });
  $$('.themeName').forEach(el => { el.textContent = t.name });
  $$('[data-l]').forEach(el => { el.textContent = L[el.dataset.l] ?? '' });
  $$('[data-lp]').forEach(el => { el.placeholder = L[el.dataset.lp] ?? '' });
  const meta = document.querySelector('meta[name=theme-color]'); if (meta && /^#/.test(t.c.head)) meta.content = t.c.head;
  document.title = 'SideShots · ' + t.name;
  if (S.ro) setSharedHeader();
  render();
}
async function saveTheme(id) {
  try { localStorage.setItem(TKEY, id) } catch { }
  if (S.user && !S.ro) { const { error } = await sb.from('profiles').update({ theme: id }).eq('id', S.user.id); if (!error && S.profile) S.profile.theme = id }
}

/* ---------- screenshots (private storage, signed links) ---------- */
const urlCache = new Map(); // path -> {url, exp}
function cachedUrl(p) { const c = urlCache.get(p); return c && c.exp > Date.now() ? c.url : '' }
async function signPaths(paths) {
  const need = [...new Set(paths)].filter(p => p && !cachedUrl(p));
  for (let i = 0; i < need.length; i += 100) {
    const chunk = need.slice(i, i + 100);
    const { data } = await sb.storage.from(BUCKET).createSignedUrls(chunk, 3600);
    (data || []).forEach(d => { if (d.signedUrl && d.path) urlCache.set(d.path, { url: d.signedUrl, exp: Date.now() + 3500e3 }) });
  }
}
async function hydrateImages() {
  const imgs = $$('img[data-path]').filter(i => !i.getAttribute('src'));
  if (!imgs.length) return;
  await signPaths(imgs.map(i => i.dataset.path));
  imgs.forEach(i => { const u = cachedUrl(i.dataset.path); if (u) { i.src = u; i.removeAttribute('data-pending') } });
}
async function uploadBlobs(blobs) {
  return Promise.all(blobs.map(async b => {
    const path = S.user.id + '/' + newId() + '.jpg';
    const { error } = await sb.storage.from(BUCKET).upload(path, b, { contentType: 'image/jpeg', upsert: false });
    if (error) return null;
    urlCache.set(path, { url: URL.createObjectURL(b), exp: Date.now() + 3600e3 });
    return path;
  })).then(a => a.filter(Boolean));
}

/* ---------- data ---------- */
const fromRow = r => ({ id: r.id, title: r.title, game: r.game, area: r.area, code: r.code, notes: r.notes, url: r.url, steps: r.steps || [], loot: r.loot || [],
  imgs: r.imgs || [], post: r.post, postTitle: r.post_title || '', done: !!r.done, doneAt: r.done_at ? Date.parse(r.done_at) : null, created: Date.parse(r.created_at) });
const toRow = q => ({ id: q.id, user_id: S.user.id, title: q.title || 'Unnamed spot', game: q.game || '', area: q.area || '', code: q.code || '', notes: q.notes || '', url: q.url || '',
  steps: q.steps || [], loot: q.loot || [], imgs: q.imgs || [], post: q.post || null, post_title: q.postTitle || '', done: !!q.done,
  done_at: q.doneAt ? new Date(q.doneAt).toISOString() : null, created_at: new Date(q.created || Date.now()).toISOString() });

async function loadBoard() {
  const note = $('storeNote'); note.textContent = 'Loading your board…';
  const { data, error } = await sb.from('quests').select('*').order('created_at', { ascending: false }).limit(2000);
  if (error) { note.textContent = 'Couldn\'t load your board. Pull to refresh or check your connection.'; return }
  S.quests = data.map(fromRow);
  note.textContent = 'Saved to your account. Only you can see it unless you share it.';
  render();
}
async function saveQuest(q, quiet) {
  const i = S.quests.findIndex(x => x.id === q.id); if (i >= 0) S.quests[i] = q; else S.quests.unshift(q); if (!quiet) render();
  const { error } = await sb.from('quests').upsert(toRow(q)); if (error) toast('Couldn\'t save that one.');
}
async function saveMany(qs) {
  if (!qs.length) return true;
  qs.forEach(q => { if (!S.quests.some(x => x.id === q.id)) S.quests.unshift(q) });
  const { error } = await sb.from('quests').insert(qs.map(toRow));
  if (error) { toast('Couldn\'t save those.'); return false }
  return true;
}
async function deleteQuest(id) {
  const q = S.quests.find(x => x.id === id); if (!q) return;
  S.quests = S.quests.filter(x => x.id !== id); S.lastDel = q; render();
  const { error } = await sb.from('quests').delete().eq('id', id); if (error) toast('Couldn\'t remove that one.');
  toast(L.burned + ' "' + q.title + '"', () => { const r = S.lastDel; S.lastDel = null; if (r) saveQuest(r) });
}

/* ---------- auth ---------- */
let authMode = 'up';
function setAuthMode(m) {
  authMode = m;
  $('tabUp').setAttribute('aria-selected', m === 'up'); $('tabIn').setAttribute('aria-selected', m === 'in');
  $('nameRow').hidden = m !== 'up'; $('passRow').hidden = m === 'forgot';
  $('aEmail').parentElement.hidden = false; $('aEmail').hidden = m === 'reset'; $('aEmail').previousElementSibling.hidden = m === 'reset';
  $('aPass').autocomplete = m === 'in' ? 'current-password' : 'new-password';
  $('authGo').textContent = { up: 'Create my board', in: 'Sign in', forgot: 'Email me a reset link', reset: 'Save new password' }[m];
  $('forgotBtn').hidden = m !== 'in'; $('forgotBtn').textContent = 'Forgot password?';
  $('aPass').previousElementSibling.textContent = m === 'reset' ? 'New password' : 'Password';
  authMsg('');
}
function authMsg(t, err) { const m = $('authMsg'); m.hidden = !t; m.textContent = t || ''; m.classList.toggle('err', !!err) }
$('tabUp').onclick = () => setAuthMode('up');
$('tabIn').onclick = () => setAuthMode('in');
$('forgotBtn').onclick = () => setAuthMode('forgot');
$('authForm').addEventListener('submit', async e => {
  e.preventDefault();
  const email = $('aEmail').value.trim(), pass = $('aPass').value, name = $('aName').value.trim();
  if (authMode !== 'reset' && !/^\S+@\S+\.\S+$/.test(email)) return authMsg('Enter your email.', true);
  if ((authMode === 'up' || authMode === 'reset') && pass.length < 8) return authMsg('Use at least 8 characters for your password.', true);
  const go = $('authGo'); go.disabled = true;
  try {
    if (authMode === 'up') {
      const { data, error } = await sb.auth.signUp({ email, password: pass, options: { data: { display_name: name }, emailRedirectTo: location.origin } });
      if (error) throw error;
      if (!data.session) authMsg('Almost there. Check your email and tap the link to confirm your account.');
    } else if (authMode === 'in') {
      const { error } = await sb.auth.signInWithPassword({ email, password: pass }); if (error) throw error;
    } else if (authMode === 'forgot') {
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin }); if (error) throw error;
      authMsg('If that email has an account, a reset link is on its way.');
    } else if (authMode === 'reset') {
      const { error } = await sb.auth.updateUser({ password: pass }); if (error) throw error;
      toast('Password saved.'); boot();
    }
  } catch (err) {
    const m = String(err?.message || '');
    authMsg(/invalid login/i.test(m) ? 'That email and password don\'t match.' : /already registered/i.test(m) ? 'That email already has a board. Sign in instead.' : /confirm/i.test(m) ? 'Confirm your email first. Check your inbox for the link.' : m || 'Something went wrong. Try again.', true);
  } finally { go.disabled = false }
});

/* ---------- reading shots ---------- */
let casingTimer = null;
function casing(on, file) {
  const c = $('casing'), d = $('dropBtn'); clearInterval(casingTimer);
  if (!on) { c.hidden = true; d.classList.remove('busy'); $('dropText').textContent = L.drop; return }
  if (file) { $('casingImg').src = URL.createObjectURL(file); $('casingImg').hidden = false } else $('casingImg').hidden = true;
  c.hidden = false; d.classList.add('busy'); $('dropText').textContent = L.busy;
  let i = 0; const step = () => { const [t, s] = L.casing[i % L.casing.length]; $('casingTitle').textContent = t + '…'; $('casingSub').textContent = s; i++ }; step();
  casingTimer = setInterval(step, 2200); c.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function dupeOf(q) { const t = (q.title || '').toLowerCase(); return S.quests.find(x => (q.code && x.code && x.code === q.code) || (t && (x.title || '').toLowerCase() === t)) }
async function aiError(error) {
  try { const j = await error.context.json(); return j.error || '' } catch { return '' }
}
async function readShots(files) {
  casing(true, files[0]);
  let resized;
  try { resized = await Promise.all(files.map(f => resizeImage(f))) } catch { casing(false); toast('Couldn\'t open that image.'); return }
  const [imgs, ai] = await Promise.all([
    uploadBlobs(resized.map(r => r.blob)),
    sb.functions.invoke('read-shot', { body: { game: TH.game || '', images: resized.map(r => ({ media_type: 'image/jpeg', data: r.b64 })) } }),
  ]);
  casing(false);
  if (ai.error) {
    const code = await aiError(ai.error);
    openEditor({ game: TH.game, imgs });
    aiNote({ daily_limit: 'You\'ve used today\'s free shots. Add this one yourself, or drop it again tomorrow.', rate_limited: 'The AI is busy. Add this one yourself or drop the shot again in a minute.',
      ai_not_configured: 'The AI isn\'t switched on yet, so add this one yourself.' }[code] || 'Couldn\'t read that shot. Add it yourself.');
    return;
  }
  const d = ai.data && typeof ai.data === 'object' ? ai.data : {};
  const raw = (Array.isArray(d.quests) ? d.quests : []).filter(r => r && typeof r === 'object' && (r.title || r.area || r.code)).slice(0, 30);
  if (!raw.length) { openEditor({ game: TH.game, imgs }); aiNote('Couldn\'t find a spot in that shot. Add it yourself, or try a shot that shows the caption.'); return }
  const post = newId(), postTitle = String(d.postTitle || '').slice(0, 60), url = safeUrl(d.link), now = Date.now();
  let skipped = 0; const fresh = [];
  raw.forEach((r, i) => {
    const q = { id: newId(), title: String(r.title || r.area || 'Unnamed spot').slice(0, 80), game: String(r.game || TH.game || '').slice(0, 40), area: String(r.area || '').slice(0, 80),
      code: String(r.code || '').replace(/\s/g, '').slice(0, 20), steps: (Array.isArray(r.steps) ? r.steps : []).map(String).filter(Boolean),
      loot: (Array.isArray(r.loot) ? r.loot : []).filter(l => l && l.name).map(l => ({ name: String(l.name).slice(0, 60), legendary: !!l.legendary })),
      notes: String(r.summary || ''), url, imgs, post, postTitle, done: false, created: now - i };
    if (dupeOf(q) || fresh.some(f => f.title.toLowerCase() === q.title.toLowerCase())) { skipped++; return }
    fresh.push(q);
  });
  S.filter = 'all'; S.q = ''; $('search').value = '';
  await saveMany(fresh); render();
  if (fresh.length) { toast((fresh.length === 1 ? L.added1 : fmt(L.addedN, { n: fresh.length })) + (skipped ? ' ' + fmt(L.skipped, { n: skipped }) : '')); flashPost(post) }
  else toast(fmt(L.allDupe, { n: skipped }));
}
function flashPost(post) { requestAnimationFrame(() => { const el = document.querySelector('[data-post="' + CSS.escape(post) + '"]'); if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 2200) } }) }
$('inShots').addEventListener('change', e => { const files = [...(e.target.files || [])].filter(f => /^image\//.test(f.type)).slice(0, 6); e.target.value = ''; if (files.length) readShots(files) });

/* ---------- sheets ---------- */
function openSheet(id) { $(id).hidden = false; document.body.style.overflow = 'hidden' }
function closeSheet(id) { $(id).hidden = true; if ($$('.sheet').every(s => s.hidden)) document.body.style.overflow = '' }
$$('.sheet').forEach(s => s.addEventListener('click', e => { if (e.target === s) s.id === 'editor' ? closeEditor() : closeSheet(s.id) }));
$$('[data-close]').forEach(b => b.onclick = () => closeSheet(b.dataset.close));

/* ---------- editor ---------- */
function aiNote(h) { const a = $('edAi'); if (!h) { a.hidden = true; return } a.textContent = h; a.hidden = false }
function openEditor(d, editId) {
  S.editId = editId || null; S.draft = { imgs: imgsOf(d), post: d.post || null, postTitle: d.postTitle || '', url: d.url || '' };
  $('edTitle').textContent = editId ? L.editT : L.newT;
  $('fTitle').value = d.title || ''; $('fGame').value = d.game ?? TH.game; $('fArea').value = d.area || ''; $('fCode').value = d.code || '';
  $('fSteps').value = (d.steps || []).join('\n'); $('fNotes').value = d.notes || '';
  $('lootRows').innerHTML = ''; (d.loot && d.loot.length ? d.loot : [{ name: '', legendary: false }]).forEach(addLoot);
  aiNote(''); dupeCheck(); openSheet('editor'); setTimeout(() => $('fTitle').focus(), 50);
}
function addLoot(l) {
  const r = document.createElement('div'); r.className = 'lootRow';
  r.innerHTML = '<input aria-label="Loot item" maxlength="60" placeholder="Item"><label class="legT"><input type="checkbox">Legendary</label><button type="button" aria-label="Remove item">×</button>';
  r.querySelector('input').value = (l && l.name) || ''; r.querySelector('[type=checkbox]').checked = !!(l && l.legendary);
  r.querySelector('button').onclick = () => r.remove(); $('lootRows').appendChild(r);
}
function dupeCheck() {
  const code = $('fCode').value.trim(), title = $('fTitle').value.trim().toLowerCase();
  const hit = S.quests.find(q => q.id !== S.editId && ((code && q.code && q.code === code) || (title && (q.title || '').toLowerCase() === title)));
  const w = $('edDupe'); if (hit) { w.textContent = 'Heads up: "' + hit.title + '" looks like it\'s already on your board' + (hit.done ? ' (done).' : '.'); w.hidden = false } else w.hidden = true;
}
function closeEditor() { closeSheet('editor'); S.draft = null; S.editId = null }
function collect() {
  const loot = [...$('lootRows').children].map(r => ({ name: r.querySelector('input').value.trim(), legendary: r.querySelector('[type=checkbox]').checked })).filter(l => l.name);
  const old = S.editId ? S.quests.find(q => q.id === S.editId) : null, d = S.draft || {};
  return { ...(old || {}), id: S.editId || newId(), title: $('fTitle').value.trim() || 'Unnamed spot', game: $('fGame').value.trim(), area: $('fArea').value.trim(), code: $('fCode').value.trim(),
    steps: $('fSteps').value.split('\n').map(s => s.trim()).filter(Boolean), notes: $('fNotes').value.trim(), loot,
    imgs: d.imgs || [], post: d.post || (old && old.post) || null, postTitle: d.postTitle || (old && old.postTitle) || '', url: d.url || (old && old.url) || '',
    done: old ? !!old.done : false, doneAt: old ? old.doneAt : null, created: old ? old.created : Date.now() };
}
$('btnAddLoot').onclick = () => addLoot();
$('btnCancel').onclick = closeEditor;
['fCode', 'fTitle'].forEach(i => $(i).addEventListener('input', dupeCheck));
$('btnSave').onclick = () => { const q = collect(), isNew = !S.editId; saveQuest(q); closeEditor(); toast(isNew ? L.savedNew : L.savedEdit); if (isNew) requestAnimationFrame(() => { const el = document.getElementById('q-' + q.id); el && el.scrollIntoView({ behavior: 'smooth', block: 'center' }) }) };
$('btnManual').onclick = () => openEditor({ game: TH.game });

/* ---------- theme sheet ---------- */
let fontsAll = false;
function renderThemes() {
  if (!fontsAll) { fontsAll = true; const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = fontUrl(T.map(t => t.gf)); document.head.appendChild(l) }
  $('themeList').innerHTML = T.map(t => {
    const bg = t.light ? '#17191c' : t.c.head, ink = t.c.headInk;
    return '<button type="button" class="th" data-th="' + t.id + '" aria-pressed="' + (t.id === TH.id) + '"><span class="sw" style="background:' + bg + ';color:' + ink + '"><b style="font-family:' + esc(t.fd) + ';text-transform:' + (t.tt || 'none') + ';font-size:' + Math.round(24 * t.ts) + 'px">' + esc(t.name) + '</b><i style="background:' + t.c.acc + '"></i></span><span class="nm">' + esc(t.for) + ' · ' + esc(t.L.many) + '</span></button>';
  }).join('');
}
$$('.themeBtn').forEach(b => b.onclick = () => { renderThemes(); openSheet('themeSheet') });
$('themeList').addEventListener('click', e => { const b = e.target.closest('[data-th]'); if (b) { const t = byId(b.dataset.th); applyTheme(t); saveTheme(t.id); renderThemes() } });

/* ---------- board ---------- */
const FILTERS = () => [['all', 'All'], ['todo', L.fOpen], ['done', L.fDone], ['leg', 'Legendary']];
function matches(q) {
  const f = S.filter; if (f === 'todo' && q.done) return false; if (f === 'done' && !q.done) return false; if (f === 'leg' && !isLeg(q)) return false;
  if (!S.q) return true;
  const hay = [q.title, q.area, q.game, q.code, q.notes, q.postTitle, ...(q.steps || []), ...(q.loot || []).map(l => l.name)].join(' ').toLowerCase();
  return S.q.toLowerCase().split(/\s+/).every(w => hay.includes(w));
}
const byNew = (a, b) => (b.created || 0) - (a.created || 0);
function groups() {
  const m = new Map();
  S.quests.forEach(q => { const k = q.post || (imgsOf(q)[0] ? 'i:' + imgsOf(q)[0] : 'q:' + q.id); if (!m.has(k)) m.set(k, []); m.get(k).push(q) });
  return [...m.entries()].map(([k, qs]) => {
    qs.sort((a, b) => (!!a.done - !!b.done) || byNew(a, b));
    return { k, qs, hasOpen: qs.some(q => !q.done), newest: Math.max(...qs.map(q => q.created || 0)) };
  }).sort((a, b) => (b.hasOpen - a.hasOpen) || (b.newest - a.newest));
}
function qRow(q) {
  const steps = q.steps || [];
  return '<li class="q' + (q.done ? ' done' : '') + '" id="q-' + esc(q.id) + '"><label class="chk"><input type="checkbox" data-done="' + esc(q.id) + '"' + (q.done ? ' checked' : '') + (S.ro ? ' disabled' : '') + ' aria-label="' + esc(L.fDone) + ': ' + esc(q.title) + '"></label><div>' +
    '<span class="qt">' + esc(q.title) + '</span>' + (q.area ? '<div class="meta"><span>' + esc(q.area) + '</span></div>' : '') +
    (q.code ? '<div class="code"><span>' + esc(L.codeTag) + '</span><b>' + esc(q.code) + '</b></div>' : '') +
    ((q.loot || []).length ? '<ul class="loot">' + [...q.loot].sort((a, b) => b.legendary - a.legendary).map(l => '<li class="' + (l.legendary ? 'leg' : '') + '">' + esc(l.name) + (l.legendary ? ' · Legendary' : '') + '</li>').join('') + '</ul>' : '') +
    (steps.length || q.notes ? '<details><summary>' + esc(steps.length ? L.plan : 'Notes') + '</summary>' + (steps.length ? '<ol>' + steps.map(s => '<li>' + esc(s) + '</li>').join('') + '</ol>' : '') + (q.notes ? '<p class="muted">' + esc(q.notes) + '</p>' : '') + '</details>' : '') +
    (S.ro ? '' : '<div class="qa"><button type="button" data-edit="' + esc(q.id) + '">Edit</button><button type="button" data-del="' + esc(q.id) + '">' + esc(L.burn) + '</button></div>') + '</div></li>';
}
function postCard(g) {
  const all = g.qs, vis = all.filter(matches); if (!vis.length) return '';
  const first = all.find(q => imgsOf(q).length) || all[0], imgs = imgsOf(first), u = safeUrl(first.url), done = all.filter(q => q.done).length, multi = all.length > 1;
  const title = multi ? (first.postTitle || fmt(L.postN, { n: all.length })) : first.title;
  const shots = imgs.length ? '<div class="shots">' + imgs.map((p, i) => { const c = cachedUrl(p); return '<button type="button" data-lb="' + esc(p) + '" aria-label="Open shot ' + (i + 1) + '"><img loading="lazy" alt="Shot ' + (i + 1) + '" data-path="' + esc(p) + '"' + (c ? ' src="' + esc(c) + '"' : ' data-pending') + '></button>' }).join('') + '</div>' : '<div class="noShot">No shot</div>';
  const status = S.ro ? (multi ? fmt(L.postN, { n: all.length }) : (first.game || '')) : done === all.length ? L.allDone : multi ? fmt(L.ofDone, { d: done, n: all.length }) : (first.game || '');
  return '<article class="post' + (g.hasOpen || S.ro ? '' : ' allDone') + '" data-post="' + esc(g.k) + '">' + shots + '<div class="hd"><h3>' + esc(title) + '</h3><div class="meta"><span>' + esc(status) + '</span>' + (imgs.length > 1 ? '<span>' + imgs.length + ' shots, swipe</span>' : '') + (u ? '<a href="' + esc(u) + '" target="_blank" rel="noopener">Open on ' + esc(platform(u) || 'source') + '</a>' : '') + '</div></div>' +
    (multi && !S.ro ? '<div class="prog"><i style="width:' + Math.round(done / all.length * 100) + '%"></i></div>' : '') +
    '<ul class="qs">' + vis.map(qRow).join('') + '</ul>' +
    (S.ro && S.user && S.user.id !== S.shared?.owner ? '<button type="button" class="copyBtn" data-copy="' + esc(g.k) + '">Copy ' + (multi ? 'these ' + all.length : 'this one') + ' to my board</button>' : '') + '</article>';
}
function render() {
  if ($('app').hidden) return;
  const todo = S.quests.filter(q => !q.done).length;
  $('stTodo').textContent = todo; $('stDone').textContent = S.quests.length - todo; $('stLeg').textContent = S.quests.filter(isLeg).length;
  $('chips').innerHTML = FILTERS().map(([k, l]) => '<button type="button" data-f="' + k + '" aria-pressed="' + (S.filter === k) + '">' + esc(l) + '</button>').join('');
  const html = groups().map(postCard).join('');
  $('gallery').innerHTML = html || (S.quests.length ? '<div class="empty"><b>Nothing here</b>Nothing matches that filter.</div>' : S.ro ? '<div class="empty"><b>Nothing shared yet</b>This board is empty for now.</div>' : '<div class="empty"><b>' + esc(L.emptyT) + '</b>' + esc(L.emptyX) + '</div>');
  hydrateImages();
}

/* ---------- toast + lightbox ---------- */
let tt; function toast(msg, undo) { clearTimeout(tt); $('toastText').textContent = msg; const b = $('toastBtn'); b.hidden = !undo; b.onclick = () => { $('toast').hidden = true; undo && undo() }; $('toast').hidden = false; tt = setTimeout(() => $('toast').hidden = true, undo ? 6000 : 2800) }
function closeLb() { $('lb').hidden = true; $('lbImg').removeAttribute('src') }
$('lbClose').onclick = closeLb; $('lb').addEventListener('click', e => { if (e.target.id === 'lb') closeLb() });
document.addEventListener('keydown', e => { if (e.key !== 'Escape') return; if (!$('lb').hidden) closeLb(); else if (!$('editor').hidden) closeEditor(); else $$('.sheet').filter(s => !s.hidden).forEach(s => closeSheet(s.id)) });

/* ---------- board events ---------- */
$('chips').addEventListener('click', e => { const b = e.target.closest('[data-f]'); if (b) { S.filter = b.dataset.f; render() } });
$('search').addEventListener('input', e => { S.q = e.target.value.trim(); render() });
$('gallery').addEventListener('change', e => {
  const c = e.target.closest('[data-done]'); if (!c || S.ro) return; const q = S.quests.find(x => x.id === c.dataset.done);
  if (q) { saveQuest({ ...q, done: c.checked, doneAt: c.checked ? Date.now() : null }); toast(c.checked ? pick(L.doneLines) : L.undone) }
});
$('gallery').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.lb) { await signPaths([b.dataset.lb]); $('lbImg').src = cachedUrl(b.dataset.lb); $('lb').hidden = false; $('lbClose').focus() }
  else if (b.dataset.edit) { const q = S.quests.find(x => x.id === b.dataset.edit); if (q) openEditor(q, q.id) }
  else if (b.dataset.del) { if (b.dataset.armed) { deleteQuest(b.dataset.del) } else { b.dataset.armed = '1'; b.textContent = L.burnSure; setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = L.burn } }, 3000) } }
  else if (b.dataset.copy) copyGroup(b.dataset.copy, b);
});

/* ---------- sharing ---------- */
const shareLink = t => location.origin + '/?s=' + encodeURIComponent(t);
async function loadShare() {
  const { data } = await sb.from('shares').select('token,active').maybeSingle();
  S.share = data && data.active ? data : null; renderShare();
}
function renderShare() {
  $('shareOff').hidden = !!S.share; $('shareOn').hidden = !S.share;
  if (S.share) $('shareUrl').value = shareLink(S.share.token);
}
async function makeShare(fresh) {
  if (fresh) await sb.from('shares').delete().eq('owner', S.user.id);
  const { data: ex } = await sb.from('shares').select('token').maybeSingle();
  const res = ex ? await sb.from('shares').update({ active: true }).eq('owner', S.user.id).select('token,active').single()
    : await sb.from('shares').insert({ owner: S.user.id }).select('token,active').single();
  if (res.error) return toast('Couldn\'t make a link. Try again.');
  S.share = res.data; renderShare();
}
async function sendShare() {
  const url = shareLink(S.share.token), name = S.profile?.display_name || 'My';
  const data = { title: 'SideShots', text: name + (name === 'My' ? '' : '\'s') + ' ' + L.many + ' on SideShots', url };
  if (navigator.share) { try { await navigator.share(data); return } catch (e) { if (e?.name === 'AbortError') return } }
  copyShare();
}
async function copyShare() { try { await navigator.clipboard.writeText($('shareUrl').value); toast('Link copied.') } catch { $('shareUrl').select(); toast('Select the link and copy it.') } }
$('shareBtn').onclick = () => { openSheet('shareSheet'); loadShare() };
$('shareStart').onclick = async () => { await makeShare(false); if (S.share) sendShare() };
$('shareSend').onclick = sendShare;
$('shareCopy').onclick = copyShare;
$('shareNew').onclick = async () => { await makeShare(true); toast('New link made. The old one no longer works.') };
$('shareStop').onclick = async () => { const { error } = await sb.from('shares').update({ active: false }).eq('owner', S.user.id); if (!error) { S.share = null; renderShare(); toast('Sharing is off.') } };

function setSharedHeader() {
  const n = S.shared?.name || 'A friend';
  $('sharedTitle').textContent = n + '\'s board';
  $('sharedSub').textContent = 'Shared with you on SideShots. ' + (S.user ? 'Copy any spot to your own board.' : 'Make your own board to save these and add your own.');
  $('sharedCta').textContent = S.user ? 'Go to my board' : 'Start my own board';
  $('boardTitle').textContent = n + '\'s ' + L.many;
}
async function openShared(token) {
  S.ro = true; show('app');
  $('dock').hidden = true; $('shareBtn').hidden = true; $('acctBtn').hidden = !S.user; $('sharedBanner').hidden = false; document.body.style.paddingBottom = '24px';
  $('storeNote').textContent = 'Loading…';
  const { data, error } = await sb.rpc('get_shared_board', { p_token: token });
  if (error || !data) { S.quests = []; $('gallery').innerHTML = '<div class="empty"><b>Link not found</b>This share link was turned off or never existed. Ask your friend for a new one.</div>'; $('storeNote').textContent = ''; return }
  S.shared = data;
  S.quests = (data.quests || []).map(fromRow);
  $('storeNote').textContent = '';
  applyTheme(byId(data.theme));
}
$('sharedCta').onclick = () => { history.replaceState(null, '', '/'); S.ro = false; S.shared = null; $('sharedBanner').hidden = true; $('dock').hidden = false; $('shareBtn').hidden = false; document.body.style.paddingBottom = ''; boot() };
async function copyGroup(key, btn) {
  const g = groups().find(x => x.k === key); if (!g || !S.user) return;
  btn.disabled = true; btn.textContent = 'Copying…';
  const map = new Map();
  for (const p of new Set(g.qs.flatMap(imgsOf))) {
    const dst = S.user.id + '/' + newId() + '.jpg';
    const { error } = await sb.storage.from(BUCKET).copy(p, dst);
    if (!error) map.set(p, dst);
  }
  const { data: mine } = await sb.from('quests').select('title,code');
  const have = mine || [];
  const post = newId(), now = Date.now();
  const rows = g.qs.filter(q => !have.some(h => (q.code && h.code === q.code) || h.title.toLowerCase() === q.title.toLowerCase()))
    .map((q, i) => toRow({ ...q, id: newId(), imgs: imgsOf(q).map(p => map.get(p)).filter(Boolean), post, done: false, doneAt: null, created: now - i }));
  const skipped = g.qs.length - rows.length;
  const { error } = rows.length ? await sb.from('quests').insert(rows) : { error: null };
  btn.textContent = error ? 'Couldn\'t copy. Try again' : rows.length ? 'Copied to your board' : 'Already on your board';
  btn.disabled = !error;
  if (!error) toast(rows.length ? fmt(rows.length === 1 ? L.added1 : L.addedN, { n: rows.length }) + (skipped ? ' ' + fmt(L.skipped, { n: skipped }) : '') : fmt(L.allDupe, { n: skipped }));
}

/* ---------- account: name, install, import, export ---------- */
$('acctBtn').onclick = () => {
  $('acEmail').textContent = 'Signed in as ' + (S.user?.email || '');
  $('acName').value = S.profile?.display_name || '';
  renderInstall(); openSheet('acctSheet');
};
$('acNameSave').onclick = async () => {
  const v = $('acName').value.trim().slice(0, 40);
  const { error } = await sb.from('profiles').update({ display_name: v || null }).eq('id', S.user.id);
  if (!error) { S.profile = { ...S.profile, display_name: v }; toast('Name saved.') } else toast('Couldn\'t save your name.');
};
$('signOutBtn').onclick = async () => { await sb.auth.signOut(); closeSheet('acctSheet'); S.quests = []; urlCache.clear(); show('auth'); setAuthMode('in') };

let installEvt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; renderInstall() });
window.addEventListener('appinstalled', () => { installEvt = null; renderInstall(); toast('SideShots is on your home screen.') });
function renderInstall() {
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  $('installBtn').hidden = !installEvt || standalone;
  $('installHow').textContent = standalone ? 'You\'re using the installed app. Nice.'
    : installEvt ? 'Add SideShots to your home screen. It opens full screen like a regular app.'
    : ios ? 'In Safari, tap the Share button, then Add to Home Screen. It opens full screen like a regular app.'
    : 'In your browser menu, choose Install app or Add to Home screen.';
}
$('installBtn').onclick = async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice; installEvt = null; renderInstall() };

function importProgress(done, total, text) { $('importProg').hidden = false; $('importBar').style.width = Math.round(done / Math.max(total, 1) * 100) + '%'; $('importText').textContent = text }
$('inImport').addEventListener('change', async e => {
  const f = e.target.files?.[0]; e.target.value = ''; if (!f) return;
  let d; try { d = JSON.parse(await f.text()) } catch { return toast('That file isn\'t a SideShots board.') }
  if (!d || d.app !== 'sideshots' || !Array.isArray(d.quests)) return toast('That file isn\'t a SideShots board.');
  const qs = d.quests.filter(q => q && typeof q === 'object' && q.title).slice(0, 2000);
  const images = d.images && typeof d.images === 'object' ? d.images : {};
  const isDupe = q => S.quests.some(x => (q.code && x.code && x.code === String(q.code)) || (x.title || '').toLowerCase() === String(q.title).toLowerCase());
  const keep = qs.filter(q => !isDupe(q));
  const keys = [...new Set(keep.flatMap(q => Array.isArray(q.imgs) ? q.imgs : (q.img ? [q.img] : [])))].filter(k => typeof images[k] === 'string');
  const total = keys.length + 1; let n = 0;
  importProgress(0, total, 'Moving ' + keys.length + ' screenshots…');
  const map = new Map();
  for (const k of keys) {
    try { const blob = await dataUrlToBlob(images[k]); const [p] = await uploadBlobs([blob]); if (p) map.set(k, p) } catch { }
    importProgress(++n, total, 'Moving screenshots… ' + n + ' of ' + keys.length);
  }
  const posts = new Map(), postId = p => { if (!p) return null; if (!posts.has(p)) posts.set(p, newId()); return posts.get(p) };
  const rows = keep.map(q => ({
    id: newId(), title: String(q.title).slice(0, 80), game: String(q.game || ''), area: String(q.area || ''), code: String(q.code || ''), notes: String(q.notes || ''), url: safeUrl(q.url),
    steps: (Array.isArray(q.steps) ? q.steps : []).map(String), loot: (Array.isArray(q.loot) ? q.loot : []).filter(l => l && l.name).map(l => ({ name: String(l.name), legendary: !!l.legendary })),
    imgs: (Array.isArray(q.imgs) ? q.imgs : (q.img ? [q.img] : [])).map(k => map.get(k)).filter(Boolean),
    post: postId(q.post), postTitle: String(q.postTitle || ''), done: !!q.done, doneAt: q.doneAt || null, created: Number(q.created) || Date.now(),
  }));
  const ok = await saveMany(rows);
  importProgress(total, total, ok ? 'Done. ' + rows.length + ' added' + (qs.length - keep.length ? ', ' + (qs.length - keep.length) + ' already on your board.' : '.') : 'Some spots didn\'t save. Try the import again; finished ones are skipped.');
  if (ok && d.theme && byId(d.theme).id === d.theme && TH.id === 'vice' && d.theme !== 'vice') { applyTheme(byId(d.theme)); saveTheme(d.theme) }
  await loadBoard();
});
$('exportBtn').onclick = async () => {
  const b = $('exportBtn'); b.disabled = true; b.textContent = 'Packing it up…';
  try {
    const paths = [...new Set(S.quests.flatMap(imgsOf))]; await signPaths(paths);
    const images = {};
    for (const p of paths) { try { const r = await fetch(cachedUrl(p)); images[p] = await blobToDataUrl(await r.blob()) } catch { } }
    const out = { app: 'sideshots', version: 1, source: 'webapp', exportedAt: new Date().toISOString(), theme: TH.id, quests: S.quests, images };
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(out)], { type: 'application/json' }));
    a.download = 'sideshots-board-' + new Date().toISOString().slice(0, 10) + '.json'; document.body.appendChild(a); a.click(); a.remove();
  } finally { b.disabled = false; b.textContent = 'Download my board' }
};

/* ---------- boot ---------- */
async function loadProfile() {
  const { data } = await sb.from('profiles').select('*').eq('id', S.user.id).maybeSingle();
  S.profile = data || { id: S.user.id, theme: 'vice', display_name: '' };
}
let booted = null;
async function boot() {
  if (S.ro) return;
  show('app'); $('acctBtn').hidden = false;
  await loadProfile();
  applyTheme(byId(S.profile.theme || localStorage.getItem(TKEY) || 'vice'));
  await loadBoard();
}
const shareToken = new URLSearchParams(location.search).get('s');
let start = 'vice'; try { start = localStorage.getItem(TKEY) || 'vice' } catch { }
applyTheme(byId(start)); setAuthMode('up');

sb.auth.onAuthStateChange((event, session) => {
  const u = session?.user || null;
  const changed = (u?.id || null) !== (S.user?.id || null);
  S.user = u;
  if (event === 'PASSWORD_RECOVERY') { show('auth'); setAuthMode('reset'); return }
  if (!changed && event !== 'INITIAL_SESSION') return;
  setTimeout(() => { // leave the auth callback before calling Supabase again
    if (shareToken && !booted) { booted = openShared(shareToken); return }
    if (S.ro) { setSharedHeader(); $('acctBtn').hidden = !u; render(); return }
    if (u) boot(); else show('auth');
  }, 0);
});
window.addEventListener('focus', () => { if (S.user && !S.ro && document.visibilityState === 'visible') loadBoard() });
