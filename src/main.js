import './pwa.js';
import { sb, BUCKET } from './supabase.js';
import { T, byId, fmt, fontUrl, BODY_FONTS, isDark } from './themes.js';
import { resizeImage, blobToDataUrl, dataUrlToBlob, newId } from './images.js';
import { installState, onInstallChange, promptInstall, placeInstallBar } from './install.js';
import { screen, track, setUserKind } from './analytics.js';
import { local, isLocalPath, putImage, getImage, deleteImages } from './local.js';

/* ---------- basics ---------- */
const $ = id => document.getElementById(id);
const $$ = sel => [...document.querySelectorAll(sel)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = u => /^https:\/\//i.test(String(u || '')) ? String(u) : '';
const pick = a => a[Math.floor(Math.random() * a.length)];
const isLeg = q => (q.loot || []).some(l => l.legendary);
const imgsOf = q => Array.isArray(q.imgs) ? q.imgs : [];
const GKEY = 'sideshots.game';
// Free play without an account: one game and this many spots, saved on the device.
const GUEST_GAMES = 1, GUEST_SPOTS = 25;

const S = { guest: false, user: null, profile: null, games: [], game: null, counts: {}, sharedQuests: [], sharedGames: [], quests: [], filter: 'all', q: '', draft: null, editId: null, lastDel: null, ro: false, shared: null, share: null };
let TH = T[0], L = TH.L;

function platform(u) {
  const h = (() => { try { return new URL(u).hostname.replace(/^www\.|^m\./, '') } catch { return '' } })();
  if (/tiktok/.test(h)) return 'TikTok'; if (/instagram/.test(h)) return 'Instagram'; if (/youtu/.test(h)) return 'YouTube';
  if (/(^|\.)x\.com$|twitter/.test(h)) return 'X'; if (/reddit/.test(h)) return 'Reddit'; if (/facebook|fb\.watch/.test(h)) return 'Facebook'; return h || '';
}

/* ---------- views ---------- */
function show(view) { $('auth').hidden = view !== 'auth'; $('games').hidden = view !== 'games'; $('app').hidden = view !== 'app'; placeInstallBar(); window.scrollTo(0, 0) }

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
  $('gameLabel').textContent = S.game ? S.game.name : '';
  document.title = S.game ? S.game.name + ' · SideShots' : 'SideShots';
  if (S.ro) setSharedHeader();
  render();
}
async function saveTheme(id) {
  if (S.ro || !S.game || !(S.user || S.guest)) return;
  S.game.theme = id;
  if (S.guest) { local.updateGame(S.game.id, { theme: id }); return }
  const { error } = await sb.from('games').update({ theme: id }).eq('id', S.game.id); if (error) toast('Couldn\'t save the theme.');
}

/* ---------- screenshots (private storage, signed links) ---------- */
const urlCache = new Map(); // path -> {url, exp}
function cachedUrl(p) { const c = urlCache.get(p); return c && c.exp > Date.now() ? c.url : '' }
async function signPaths(paths) {
  let need = [...new Set(paths)].filter(p => p && !cachedUrl(p));
  for (const p of need.filter(isLocalPath)) { try { const b = await getImage(p); if (b) urlCache.set(p, { url: URL.createObjectURL(b), exp: Infinity }) } catch { } }
  need = need.filter(p => !isLocalPath(p));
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
    if (S.guest) { const path = 'local/' + newId() + '.jpg'; try { await putImage(path, b) } catch { return null } urlCache.set(path, { url: URL.createObjectURL(b), exp: Infinity }); return path }
    const path = S.user.id + '/' + newId() + '.jpg';
    const { error } = await sb.storage.from(BUCKET).upload(path, b, { contentType: 'image/jpeg', upsert: false });
    if (error) return null;
    urlCache.set(path, { url: URL.createObjectURL(b), exp: Date.now() + 3600e3 });
    return path;
  })).then(a => a.filter(Boolean));
}

/* ---------- data ---------- */
const fromRow = r => ({ id: r.id, gameId: r.game_id, title: r.title, game: r.game, area: r.area, code: r.code, notes: r.notes, url: r.url, steps: r.steps || [], loot: r.loot || [],
  imgs: r.imgs || [], post: r.post, postTitle: r.post_title || '', done: !!r.done, doneAt: r.done_at ? Date.parse(r.done_at) : null, created: Date.parse(r.created_at) });
const toRow = q => ({ id: q.id, user_id: S.user?.id || 'guest', game_id: q.gameId || S.game?.id || null, title: q.title || 'Unnamed spot', game: q.game || '', area: q.area || '', code: q.code || '', notes: q.notes || '', url: q.url || '',
  steps: q.steps || [], loot: q.loot || [], imgs: q.imgs || [], post: q.post || null, post_title: q.postTitle || '', done: !!q.done,
  done_at: q.doneAt ? new Date(q.doneAt).toISOString() : null, created_at: new Date(q.created || Date.now()).toISOString() });

async function loadBoard() {
  const note = $('storeNote');
  if (S.guest) { S.quests = local.quests(S.game.id).map(fromRow).sort(byNew); guestNote(); render(); return }
  note.textContent = 'Loading your board…';
  const { data, error } = await sb.from('quests').select('*').eq('game_id', S.game.id).order('created_at', { ascending: false }).limit(2000);
  if (error) { note.textContent = 'Couldn\'t load your board. Pull to refresh or check your connection.'; return }
  S.quests = data.map(fromRow);
  note.textContent = 'Saved to your account. Only you can see it unless you share it.';
  render();
}
async function saveQuest(q, quiet) {
  if (S.guest && !S.quests.some(x => x.id === q.id) && guestRoom() < 1) { upsell('spots'); return false }
  const i = S.quests.findIndex(x => x.id === q.id); if (i >= 0) S.quests[i] = q; else S.quests.unshift(q); if (!quiet) render();
  if (S.guest) { if (!local.upsert([toRow(q)])) toast('Your device is out of space for SideShots.'); guestNote(); return true }
  const { error } = await sb.from('quests').upsert(toRow(q)); if (error) toast('Couldn\'t save that one.');
  return !error;
}
async function saveMany(qs) {
  if (!qs.length) return true;
  if (S.guest) {
    qs.forEach(q => { if (!S.quests.some(x => x.id === q.id)) S.quests.unshift(q) });
    if (!local.upsert(qs.map(toRow))) { toast('Your device is out of space for SideShots.'); return false }
    guestNote(); return true;
  }
  qs.forEach(q => { if (!S.quests.some(x => x.id === q.id)) S.quests.unshift(q) });
  const { error } = await sb.from('quests').insert(qs.map(toRow));
  if (error) { toast('Couldn\'t save those.'); return false }
  return true;
}
async function deleteQuest(id) {
  const q = S.quests.find(x => x.id === id); if (!q) return;
  S.quests = S.quests.filter(x => x.id !== id); S.lastDel = q; render();
  if (S.guest) { local.remove(id); guestNote() }
  else { const { error } = await sb.from('quests').delete().eq('id', id); if (error) toast('Couldn\'t remove that one.') }
  toast(L.burned + ' "' + q.title + '"', () => { const r = S.lastDel; S.lastDel = null; if (r) saveQuest(r) });
}

/* ---------- auth ---------- */
let authMode = 'up';
function setAuthMode(m) {
  authMode = m; if (!$('auth').hidden) screen('auth_' + m, { up: 'Sign up', in: 'Sign in', forgot: 'Forgot password', reset: 'New password' }[m]);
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
      track('sign_up', { method: 'email', had_guest_data: local.hasData() });
      if (!data.session) authMsg('Almost there. Check your email and tap the link to confirm your account.');
    } else if (authMode === 'in') {
      const { error } = await sb.auth.signInWithPassword({ email, password: pass }); if (error) throw error;
      track('login', { method: 'email' });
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
  track('shot_drop', { game: S.game?.name, shots: files.length, guest: S.guest });
  if (S.guest && guestRoom() < 1) return upsell('spots');
  casing(true, files[0]);
  let resized;
  try { resized = await Promise.all(files.map(f => resizeImage(f))) } catch { casing(false); toast('Couldn\'t open that image.'); return }
  const [imgs, ai] = await Promise.all([
    uploadBlobs(resized.map(r => r.blob)),
    sb.functions.invoke('read-shot', { body: { game: S.game?.name || TH.game || '', images: resized.map(r => ({ media_type: 'image/jpeg', data: r.b64 })) } }),
  ]);
  casing(false);
  if (ai.error) {
    const code = await aiError(ai.error);
    track('shot_read', { game: S.game?.name, result: code || 'error', found: 0, added: 0 });
    openEditor({ game: S.game?.name, imgs });
    aiNote({ guest_limit: 'You\'ve used today\'s free reads. Add this one yourself, or make a free account to get more.', daily_limit: 'You\'ve used today\'s free shots. Add this one yourself, or drop it again tomorrow.', rate_limited: 'The AI is busy. Add this one yourself or drop the shot again in a minute.',
      ai_not_configured: 'The AI isn\'t switched on yet, so add this one yourself.' }[code] || 'Couldn\'t read that shot. Add it yourself.');
    return;
  }
  const d = ai.data && typeof ai.data === 'object' ? ai.data : {};
  const raw = (Array.isArray(d.quests) ? d.quests : []).filter(r => r && typeof r === 'object' && (r.title || r.area || r.code)).slice(0, 30);
  if (!raw.length) { track('shot_read', { game: S.game?.name, result: 'nothing_found', found: 0, added: 0 }); openEditor({ game: S.game?.name, imgs }); aiNote('Couldn\'t find a spot in that shot. Add it yourself, or try a shot that shows the caption.'); return }
  const post = newId(), postTitle = String(d.postTitle || '').slice(0, 60), url = safeUrl(d.link), now = Date.now();
  let skipped = 0; const fresh = [];
  raw.forEach((r, i) => {
    const q = { id: newId(), title: String(r.title || r.area || 'Unnamed spot').slice(0, 80), game: S.game.name, area: String(r.area || '').slice(0, 80),
      code: String(r.code || '').replace(/\s/g, '').slice(0, 20), steps: (Array.isArray(r.steps) ? r.steps : []).map(String).filter(Boolean),
      loot: (Array.isArray(r.loot) ? r.loot : []).filter(l => l && l.name).map(l => ({ name: String(l.name).slice(0, 60), legendary: !!l.legendary })),
      notes: String(r.summary || ''), url, imgs, post, postTitle, done: false, created: now - i };
    if (dupeOf(q) || fresh.some(f => f.title.toLowerCase() === q.title.toLowerCase())) { skipped++; return }
    fresh.push(q);
  });
  S.filter = 'all'; S.q = ''; $('search').value = '';
  let capped = 0;
  if (S.guest) { const room = Math.max(guestRoom(), 0); capped = Math.max(fresh.length - room, 0); fresh.splice(room) }
  await saveMany(fresh); render();
  track('shot_read', { game: S.game?.name, result: 'ok', found: raw.length, added: fresh.length, skipped, capped });
  if (capped) { upsell('spots', capped); if (fresh.length) flashPost(post); return }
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
  $('fTitle').value = d.title || ''; $('fGame').value = d.game || S.game?.name || ''; $('fArea').value = d.area || ''; $('fCode').value = d.code || '';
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
$('btnSave').onclick = () => { const q = collect(), isNew = !S.editId; if (S.guest && isNew && guestRoom() < 1) return upsell('spots'); saveQuest(q); closeEditor(); track(isNew ? 'quest_add' : 'quest_edit', { game: S.game?.name, from_shot: !!(q.imgs || []).length }); toast(isNew ? L.savedNew : L.savedEdit); if (isNew) requestAnimationFrame(() => { const el = document.getElementById('q-' + q.id); el && el.scrollIntoView({ behavior: 'smooth', block: 'center' }) }) };
$('btnManual').onclick = () => openEditor({ game: S.game?.name });

/* ---------- theme tiles (settings + new game) ---------- */
let fontsAll = false;
function loadAllFonts() { if (!fontsAll) { fontsAll = true; const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = fontUrl(T.map(t => t.gf)); document.head.appendChild(l) } }
function renderThemes(el, current) {
  loadAllFonts();
  el.innerHTML = T.map(t => {
    const bg = t.light ? '#17191c' : t.c.head, ink = t.c.headInk;
    return '<button type="button" class="th" data-th="' + t.id + '" aria-pressed="' + (t.id === current) + '"><span class="sw" style="background:' + bg + ';color:' + ink + '"><b style="font-family:' + esc(t.fd) + ';text-transform:' + (t.tt || 'none') + ';font-size:' + Math.round(24 * t.ts) + 'px">' + esc(t.name) + '</b><i style="background:' + t.c.acc + '"></i></span><span class="nm">' + esc(t.for) + ' · ' + esc(t.L.many) + '</span></button>';
  }).join('');
}
$('themeList').addEventListener('click', e => { const b = e.target.closest('[data-th]'); if (b && S.game) { const t = byId(b.dataset.th); applyTheme(t); saveTheme(t.id); track('theme_change', { game: S.game.name, theme: t.id }); renderThemes($('themeList'), t.id) } });

/* ---------- games ---------- */
const CATALOG = T.filter(t => t.id !== 'classic').map(t => ({ name: t.game, theme: t.id }));
function themeFor(name) {
  const n = String(name || '').toLowerCase();
  const rules = [[/gta|grand theft/, 'vice'], [/red dead/, 'frontier'], [/skyrim|elder scrolls|oblivion/, 'scrolls'], [/cyberpunk/, 'cyber'], [/zelda|hyrule/, 'hyrule'], [/fortnite/, 'royale'], [/minecraft/, 'blocky'], [/spider/, 'web'], [/pok[eé]mon|pokemon/, 'trainer']];
  return (rules.find(([re]) => re.test(n)) || [0, 'classic'])[1];
}
const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
async function loadGames() {
  if (S.guest) {
    S.games = local.games();
    S.counts = {}; local.quests().forEach(q => { const c = S.counts[q.game_id] ||= { open: 0, done: 0 }; q.done ? c.done++ : c.open++ });
    return;
  }
  const [{ data: games }, { data: qs }] = await Promise.all([
    sb.from('games').select('*').order('opened_at', { ascending: false }),
    sb.from('quests').select('game_id,done'),
  ]);
  S.games = games || [];
  S.counts = {}; (qs || []).forEach(q => { const c = S.counts[q.game_id] ||= { open: 0, done: 0 }; q.done ? c.done++ : c.open++ });
}
async function createGame(name, theme) {
  if (S.guest) {
    if (S.games.length >= GUEST_GAMES) { upsell('games'); return null }
    const g = { id: newId(), name: name.slice(0, 40), theme, opened_at: new Date().toISOString() };
    if (!local.addGame(g)) { toast('Your device is out of space for SideShots.'); return null }
    S.games.unshift(g); track('game_add', { game: g.name, theme, guest: true }); return g;
  }
  const { data, error } = await sb.from('games').insert({ user_id: S.user.id, name: name.slice(0, 40), theme }).select('*').single();
  if (error) { toast('Couldn\'t add that game.'); return null }
  S.games.unshift(data); track('game_add', { game: data.name, theme, guest: false }); return data;
}
async function findOrCreateGame(name) {
  return S.games.find(g => sameName(g.name, name)) || await createGame(name, themeFor(name));
}
const TRASH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>';
function gameTile(g, attrs, sub) {
  const t = byId(g.theme), bg = t.light ? '#17191c' : t.c.head;
  return '<button type="button" class="gt" ' + attrs + ' style="background:' + bg + ';color:' + t.c.headInk + '"><svg viewBox="0 0 200 200" aria-hidden="true">' + t.art + '</svg>' +
    '<b style="font-family:' + esc(t.fd) + ';text-transform:' + (t.tt || 'none') + ';font-size:' + Math.round(24 * t.ts) + 'px">' + esc(g.name) + '</b><span>' + esc(sub) + '</span></button>';
}
let hubMode = 'list'; // list | pick | shared
function renderHub(mode) {
  hubMode = mode; loadAllFonts();
  screen(mode === 'shared' ? 'shared_games' : mode === 'pick' ? (S.games.length ? 'add_game' : 'landing') : 'my_games', mode === 'shared' ? 'Friend\'s games' : mode === 'pick' ? (S.games.length ? 'Add a game' : 'Landing') : 'My games');
  if (!S.ro) applyHubTheme();
  $('hubBanner').hidden = mode !== 'shared';
  $('intro').hidden = !(mode === 'pick' && !S.games.length);
  $('hubBack').hidden = !(mode === 'pick' && S.games.length);
  $('hubAcctBtn').hidden = S.ro;
  if (mode === 'shared') {
    const n = S.shared?.name || 'A friend';
    $('hubTag').textContent = n + ' shared their side quest boards with you.';
    $('hubTitle').textContent = n + '\'s games';
    $('hubBannerTitle').textContent = n + '\'s boards'; $('hubBannerSub').textContent = 'Pick a game to see the spots.';
    $('hubBannerCta').textContent = S.user ? 'Go to my games' : 'Start my own board';
    $('gameTiles').innerHTML = S.sharedGames.map(g => { const c = S.sharedQuests.filter(q => q.gameId === g.id); return gameTile(g, 'data-sg="' + esc(g.id) + '"', c.length + ' spot' + (c.length === 1 ? '' : 's')) }).join('') || '<div class="empty"><b>Nothing shared yet</b>These boards are empty for now.</div>';
    return;
  }
  if (mode === 'pick') {
    $('hubTag').textContent = S.games.length ? 'Add another game. Each one gets its own board and look.' : 'Screenshots in. Side quests out.';
    $('hubTitle').textContent = S.games.length ? 'What are you playing?' : 'Pick your game';
    const have = new Set(S.games.map(g => g.name.toLowerCase()));
    $('gameTiles').innerHTML = CATALOG.filter(c => !have.has(c.name.toLowerCase())).map(c => gameTile(c, 'data-new="' + esc(c.name) + '" data-theme="' + c.theme + '"', byId(c.theme).L.many + ' · ' + byId(c.theme).name + ' look')).join('') +
      '<button type="button" class="gt add" id="otherGame"><i>+</i><b>Another game</b><span>Name it and pick a look</span></button>';
    return;
  }
  $('hubTag').textContent = S.guest ? 'Pick a game to open its board. Make a free account to add more games.' : 'Pick a game to open its board.';
  $('hubTitle').textContent = 'My games';
  $('gameTiles').innerHTML = S.games.map(g => { const c = S.counts[g.id] || { open: 0, done: 0 }, t = byId(g.theme); return '<div class="gtWrap">' + gameTile(g, 'data-g="' + esc(g.id) + '"', c.open + ' ' + t.L.open + (c.done ? ' · ' + c.done + ' ' + t.L.done : '')) +
    '<button type="button" class="gtDel" data-del="' + esc(g.id) + '" aria-label="Delete ' + esc(g.name) + '" title="Delete ' + esc(g.name) + '">' + TRASH + '</button></div>' }).join('') +
    '<button type="button" class="gt add" id="addGame"><i>+</i><b>Add a game</b><span>Each game gets its own board</span></button>';
}
function applyHubTheme() { const g = S.game; S.game = null; applyTheme(byId('vice')); S.game = g; $('gameLabel').textContent = '' }
async function showHub(mode) {
  if (S.ro) { show('games'); renderHub('shared'); return }
  show('games'); renderHub(mode || 'list');
  if (mode !== 'pick') { await loadGames(); if (!$('games').hidden && hubMode === 'list') renderHub('list') }
}
async function openGame(g) {
  S.game = g; S.filter = 'all'; S.q = ''; $('search').value = '';
  try { localStorage.setItem(GKEY, g.id) } catch { }
  show('app'); applyTheme(byId(g.theme));
  screen((S.ro ? 'shared_board/' : 'board/') + g.name.toLowerCase().replace(/[^a-z0-9é]+/g, '-').replace(/^-|-$/g, ''), (S.ro ? 'Shared board: ' : 'Board: ') + g.name);
  track('game_open', { game: g.name, theme: g.theme, shared: S.ro });
  if (S.ro) { S.quests = S.sharedQuests.filter(q => q.gameId === g.id); render(); return }
  S.quests = []; render();
  if (S.guest) local.updateGame(g.id, { opened_at: new Date().toISOString() });
  else sb.from('games').update({ opened_at: new Date().toISOString() }).eq('id', g.id).then(() => { });
  await loadBoard();
}
$('gameTiles').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.del) { const g = S.games.find(x => x.id === b.dataset.del); if (g) askDeleteGame(g) }
  else if (b.dataset.g) { const g = S.games.find(x => x.id === b.dataset.g); if (g) openGame(g) }
  else if (b.dataset.sg) { const g = S.sharedGames.find(x => x.id === b.dataset.sg); if (g) openGame(g) }
  else if (b.id === 'addGame') { if (S.guest && S.games.length >= GUEST_GAMES) upsell('games'); else renderHub('pick') }
  else if (b.id === 'otherGame') { $('ngName').value = ''; renderThemes($('ngThemes'), 'classic'); openSheet('newGame'); setTimeout(() => $('ngName').focus(), 50) }
  else if (b.dataset.new) { b.setAttribute('aria-busy', 'true'); const g = await createGame(b.dataset.new, b.dataset.theme); if (g) openGame(g); else b.removeAttribute('aria-busy') }
});
$('hubBack').onclick = () => renderHub('list');
$('introCta').onclick = () => $('hubTitle').scrollIntoView({ behavior: 'smooth', block: 'start' });
$('gamesBtn').onclick = () => showHub('list');
$('ngThemes').addEventListener('click', e => { const b = e.target.closest('[data-th]'); if (b) $$('#ngThemes .th').forEach(x => x.setAttribute('aria-pressed', x === b)) });
$('ngGo').onclick = async () => {
  const name = $('ngName').value.trim(); if (!name) { $('ngName').focus(); return toast('Give the game a name.') }
  if (S.games.some(g => sameName(g.name, name))) return toast('You already have a board for that game.');
  const th = document.querySelector('#ngThemes [aria-pressed=true]')?.dataset.th || themeFor(name);
  const g = await createGame(name, th); if (g) { closeSheet('newGame'); openGame(g) }
};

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
  if (q) { saveQuest({ ...q, done: c.checked, doneAt: c.checked ? Date.now() : null }); track(c.checked ? 'quest_done' : 'quest_undone', { game: S.game?.name, legendary: isLeg(q) }); toast(c.checked ? pick(L.doneLines) : L.undone) }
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
  S.share = res.data; renderShare(); track('share_link_create', { fresh: !!fresh });
}
async function sendShare() {
  const url = shareLink(S.share.token), name = S.profile?.display_name || 'My';
  const data = { title: 'SideShots', text: name + (name === 'My' ? '' : '\'s') + ' ' + L.many + ' on SideShots', url };
  if (navigator.share) { try { await navigator.share(data); track('share', { method: 'share_sheet', content_type: 'board' }); return } catch (e) { if (e?.name === 'AbortError') return } }
  copyShare();
}
async function copyShare() { try { await navigator.clipboard.writeText($('shareUrl').value); toast('Link copied.'); track('share', { method: 'copy_link', content_type: 'board' }) } catch { $('shareUrl').select(); toast('Select the link and copy it.') } }
$('shareBtn').onclick = () => { if (S.guest) return upsell('share'); openSheet('shareSheet'); loadShare() };
$('shareStart').onclick = async () => { await makeShare(false); if (S.share) sendShare() };
$('shareSend').onclick = sendShare;
$('shareCopy').onclick = copyShare;
$('shareNew').onclick = async () => { await makeShare(true); toast('New link made. The old one no longer works.') };
$('shareStop').onclick = async () => { const { error } = await sb.from('shares').update({ active: false }).eq('owner', S.user.id); if (!error) { S.share = null; renderShare(); toast('Sharing is off.') } };

function setSharedHeader() {
  const n = S.shared?.name || 'A friend';
  $('sharedTitle').textContent = n + '\'s ' + (S.game?.name || '') + ' board';
  $('sharedSub').textContent = 'Shared with you on SideShots. ' + (S.user ? 'Copy any spot to your own board.' : 'Start your own board. No sign up needed.');
  $('sharedCta').textContent = S.user ? 'Go to my games' : 'Start my own board';
  $('boardTitle').textContent = n + '\'s ' + L.many;
}
async function openShared(token) {
  S.ro = true;
  $('dock').hidden = true; $('shareBtn').hidden = true; $('acctBtn').hidden = true; $('sharedBanner').hidden = false; document.body.style.paddingBottom = '24px';
  $('gamesBtn').querySelector('span').textContent = 'Their games';
  const { data, error } = await sb.rpc('get_shared_games', { p_token: token });
  if (error || !data) {
    show('games'); renderHub('shared'); applyTheme(byId('vice'));
    $('hubBannerTitle').textContent = 'Link not found'; $('hubBannerSub').textContent = 'This share link was turned off or never existed. Ask your friend for a new one.';
    $('gameTiles').innerHTML = ''; $('hubTitle').textContent = ''; return;
  }
  track('shared_open', { games: (data.games || []).length });
  S.shared = data; S.sharedGames = data.games || []; S.sharedQuests = (data.quests || []).map(fromRow);
  if (S.sharedGames.length === 1) return openGame(S.sharedGames[0]);
  show('games'); applyTheme(byId('vice')); renderHub('shared');
}
function leaveShared() {
  history.replaceState(null, '', '/'); S.ro = false; S.shared = null; S.game = null;
  $('sharedBanner').hidden = true; $('dock').hidden = false; $('shareBtn').hidden = false; $('acctBtn').hidden = false; document.body.style.paddingBottom = '';
  $('gamesBtn').querySelector('span').textContent = 'Games';
  if (!S.user) S.guest = true;
  boot();
}
$('sharedCta').onclick = leaveShared;
$('hubBannerCta').onclick = leaveShared;
async function copyGroup(key, btn) {
  const g = groups().find(x => x.k === key); if (!g || !S.user) return;
  btn.disabled = true; btn.textContent = 'Copying…';
  if (!S.games.length) await loadGames();
  const target = S.games.find(x => sameName(x.name, S.game.name)) || await createGame(S.game.name, S.game.theme);
  if (!target) { btn.disabled = false; btn.textContent = 'Couldn\'t copy. Try again'; return }
  const map = new Map();
  for (const p of new Set(g.qs.flatMap(imgsOf))) {
    const dst = S.user.id + '/' + newId() + '.jpg';
    const { error } = await sb.storage.from(BUCKET).copy(p, dst);
    if (!error) map.set(p, dst);
  }
  const { data: mine } = await sb.from('quests').select('title,code').eq('game_id', target.id);
  const have = mine || [];
  const post = newId(), now = Date.now();
  const rows = g.qs.filter(q => !have.some(h => (q.code && h.code === q.code) || h.title.toLowerCase() === q.title.toLowerCase()))
    .map((q, i) => toRow({ ...q, id: newId(), gameId: target.id, game: target.name, imgs: imgsOf(q).map(p => map.get(p)).filter(Boolean), post, done: false, doneAt: null, created: now - i }));
  const skipped = g.qs.length - rows.length;
  const { error } = rows.length ? await sb.from('quests').insert(rows) : { error: null };
  btn.textContent = error ? 'Couldn\'t copy. Try again' : rows.length ? 'Copied to your ' + target.name + ' board' : 'Already on your board';
  btn.disabled = !error;
  if (!error) track('copy_to_board', { game: target.name, added: rows.length });
  if (!error) toast(rows.length ? fmt(rows.length === 1 ? L.added1 : L.addedN, { n: rows.length }) + (skipped ? ' ' + fmt(L.skipped, { n: skipped }) : '') : fmt(L.allDupe, { n: skipped }));
}

/* ---------- settings: this board, account, install, import, export ---------- */
function openSettings(fromHub) {
  const board = !fromHub && S.game && !S.ro;
  $('boardSect').hidden = !board; $('acctTop').classList.toggle('sect', !!board);
  if (board) { $('gmName').value = S.game.name; renderThemes($('themeList'), S.game.theme); }
  $('guestSect').hidden = !S.guest; $('acctTop').hidden = S.guest; $('importSect').hidden = S.guest; $('signOutSect').hidden = S.guest;
  if (S.guest) { const n = local.quests().length; $('guestHow').textContent = 'Your boards are saved on this device only. Free play covers ' + GUEST_GAMES + ' game and ' + GUEST_SPOTS + ' spots (' + n + ' used). Make a free account to add more games, get unlimited spots, share with friends and use it on any device.' }
  $('acEmail').textContent = 'Signed in as ' + (S.user?.email || '');
  $('acName').value = S.profile?.display_name || '';
  renderInstall(); openSheet('acctSheet');
}
$('acctBtn').onclick = () => openSettings(false);
$('hubAcctBtn').onclick = () => openSettings(true);
$('gmNameSave').onclick = async () => {
  const v = $('gmName').value.trim().slice(0, 40); if (!v || !S.game) return;
  if (S.games.some(g => g.id !== S.game.id && sameName(g.name, v))) return toast('You already have a board with that name.');
  const { error } = S.guest ? { error: !local.updateGame(S.game.id, { name: v }) } : await sb.from('games').update({ name: v }).eq('id', S.game.id);
  if (error) return toast('Couldn\'t rename it.');
  S.game.name = v; applyTheme(TH); toast('Renamed.');
};
$('gmDelete').onclick = () => { if (S.game) askDeleteGame(S.game) };

/* delete a game: confirm, then remove its quests (cascade) and screenshots */
let delTarget = null;
async function askDeleteGame(g) {
  delTarget = g;
  const t = byId(g.theme);
  $('dgTitle').textContent = 'Delete ' + g.name + '?';
  $('dgText').textContent = 'Counting what\'s on this board…';
  $('dgGo').disabled = true; $('dgGo').textContent = 'Delete forever';
  openSheet('delGame'); $('dgCancel').focus();
  const { data, error } = S.guest ? { data: local.quests(g.id), error: null } : await sb.from('quests').select('id,imgs').eq('game_id', g.id);
  if (delTarget !== g) return;
  if (error) { $('dgText').textContent = 'Couldn\'t check this board. Try again in a moment.'; return }
  g._delRows = data || [];
  const n = g._delRows.length, shots = new Set(g._delRows.flatMap(imgsOf)).size;
  $('dgText').textContent = n
    ? 'This deletes the ' + g.name + ' board and all ' + n + ' ' + (n === 1 ? t.L.one : t.L.many) + ' on it' + (shots ? ', plus ' + shots + ' screenshot' + (shots === 1 ? '' : 's') : '') + '.'
    : 'This deletes the ' + g.name + ' board. It has nothing on it yet.';
  $('dgGo').disabled = false;
}
$('dgGo').onclick = async () => {
  const g = delTarget; if (!g) return;
  const b = $('dgGo'); b.disabled = true; b.textContent = 'Deleting…';
  const paths = [...new Set((g._delRows || []).flatMap(imgsOf))];
  const { error } = S.guest ? { error: !local.deleteGame(g.id) } : await sb.from('games').delete().eq('id', g.id);
  if (error) { b.disabled = false; b.textContent = 'Delete forever'; return toast('Couldn\'t delete it. Try again.') }
  if (S.guest) { try { await deleteImages(paths) } catch { } }
  else for (let i = 0; i < paths.length; i += 100) { try { await sb.storage.from(BUCKET).remove(paths.slice(i, i + 100)) } catch { } }
  delTarget = null;
  S.games = S.games.filter(x => x.id !== g.id); delete S.counts[g.id];
  const wasOpen = S.game?.id === g.id;
  if (wasOpen) { S.game = null; S.quests = []; try { localStorage.removeItem(GKEY) } catch { } }
  closeSheet('delGame'); closeSheet('acctSheet'); toast('Deleted ' + g.name + '.');
  track('game_delete', { game: g.name, quests: (g._delRows || []).length });
  if (wasOpen || !$('games').hidden) showHub(S.games.length ? 'list' : 'pick');
};
$('acNameSave').onclick = async () => {
  const v = $('acName').value.trim().slice(0, 40);
  const { error } = await sb.from('profiles').update({ display_name: v || null }).eq('id', S.user.id);
  if (!error) { S.profile = { ...S.profile, display_name: v }; toast('Name saved.') } else toast('Couldn\'t save your name.');
};
$('signOutBtn').onclick = async () => { await sb.auth.signOut(); closeSheet('acctSheet'); S.quests = []; S.games = []; S.game = null; urlCache.clear(); try { localStorage.removeItem(GKEY) } catch { } applyTheme(byId('vice')); toast('Signed out.') };

function renderInstall() {
  const { evt, standalone, ios } = installState();
  $('installBtn').hidden = !evt || standalone;
  $('installHow').textContent = standalone ? 'You\'re using the installed app. Nice.'
    : evt ? 'Add SideShots to your home screen. It opens full screen like a regular app.'
    : ios ? 'In Safari, tap the Share button, then Add to Home Screen. It opens full screen like a regular app.'
    : 'In your browser menu, choose Install app or Add to Home screen.';
}
onInstallChange(renderInstall);
$('installBtn').onclick = async () => { const ok = await promptInstall(); track('install_prompt', { where: 'settings', accepted: !!ok }); renderInstall() };

function importProgress(done, total, text) { $('importProg').hidden = false; $('importBar').style.width = Math.round(done / Math.max(total, 1) * 100) + '%'; $('importText').textContent = text }
$('inImport').addEventListener('change', async e => {
  const f = e.target.files?.[0]; e.target.value = ''; if (!f) return;
  let d; try { d = JSON.parse(await f.text()) } catch { return toast('That file isn\'t a SideShots board.') }
  if (!d || d.app !== 'sideshots' || !Array.isArray(d.quests)) return toast('That file isn\'t a SideShots board.');
  const ok = await importBoard(d); track('board_import', { quests: d.quests.length, ok });
  await loadGames();
  if (S.game) await loadBoard(); else renderHub('list');
});
// Adds a board file (or a guest's on-device boards) to the signed-in account. Returns true when every spot saved.
async function importBoard(d, prog = importProgress) {
  const qs = d.quests.filter(q => q && typeof q === 'object' && q.title).slice(0, 2000);
  const images = d.images && typeof d.images === 'object' ? d.images : {};
  prog(0, 1, 'Sorting spots into games…');
  // Each spot goes to the board for its game. File games carry their theme; unknown names get a best guess.
  await loadGames();
  const fileGames = Array.isArray(d.games) ? d.games : [];
  const fallback = S.game?.name || fileGames[0]?.name || 'GTA 6';
  const gameFor = new Map();
  for (const name of new Set(qs.map(q => String(q.gameName || q.game || '').trim() || fallback))) {
    let g = S.games.find(x => sameName(x.name, name));
    if (!g) { const fg = fileGames.find(x => sameName(x.name, name)); g = await createGame(name, fg && byId(fg.theme).id === fg.theme ? fg.theme : (themeFor(name) !== 'classic' ? themeFor(name) : (d.theme && byId(d.theme).id === d.theme ? d.theme : 'classic'))) }
    if (g) gameFor.set(name.toLowerCase(), g);
  }
  const { data: existing } = await sb.from('quests').select('game_id,title,code');
  const have = existing || [];
  const gOf = q => gameFor.get((String(q.gameName || q.game || '').trim() || fallback).toLowerCase());
  const isDupe = q => { const g = gOf(q); return have.some(x => x.game_id === g?.id && ((q.code && x.code && x.code === String(q.code)) || (x.title || '').toLowerCase() === String(q.title).toLowerCase())) };
  const keep = qs.filter(q => gOf(q) && !isDupe(q));
  const keys = [...new Set(keep.flatMap(q => Array.isArray(q.imgs) ? q.imgs : (q.img ? [q.img] : [])))].filter(k => typeof images[k] === 'string');
  const total = keys.length + 1; let n = 0;
  prog(0, total, 'Moving ' + keys.length + ' screenshots…');
  const map = new Map();
  for (const k of keys) {
    try { const blob = await dataUrlToBlob(images[k]); const [p] = await uploadBlobs([blob]); if (p) map.set(k, p) } catch { }
    prog(++n, total, 'Moving screenshots… ' + n + ' of ' + keys.length);
  }
  const posts = new Map(), postId = p => { if (!p) return null; if (!posts.has(p)) posts.set(p, newId()); return posts.get(p) };
  const rows = keep.map(q => { const g = gOf(q); return {
    id: newId(), gameId: g.id, title: String(q.title).slice(0, 80), game: g.name, area: String(q.area || ''), code: String(q.code || ''), notes: String(q.notes || ''), url: safeUrl(q.url),
    steps: (Array.isArray(q.steps) ? q.steps : []).map(String), loot: (Array.isArray(q.loot) ? q.loot : []).filter(l => l && l.name).map(l => ({ name: String(l.name), legendary: !!l.legendary })),
    imgs: (Array.isArray(q.imgs) ? q.imgs : (q.img ? [q.img] : [])).map(k => map.get(k)).filter(Boolean),
    post: postId(q.post), postTitle: String(q.postTitle || ''), done: !!q.done, doneAt: q.doneAt || null, created: Number(q.created) || Date.now(),
  } });
  const { error } = rows.length ? await sb.from('quests').insert(rows.map(toRow)) : { error: null };
  const boards = [...new Set(rows.map(r => r.game))];
  prog(total, total, error ? 'Some spots didn\'t save. Try the import again; finished ones are skipped.'
    : 'Done. ' + rows.length + ' added' + (boards.length ? ' to ' + boards.join(', ') : '') + (qs.length - keep.length ? '. ' + (qs.length - keep.length) + ' were already there.' : '.'));
  return !error;
}
$('exportBtn').onclick = async () => {
  const b = $('exportBtn'); b.disabled = true; b.textContent = 'Packing it up…';
  try {
    await loadGames();
    const { data } = S.guest ? { data: local.quests() } : await sb.from('quests').select('*').order('created_at', { ascending: false });
    const names = new Map(S.games.map(g => [g.id, g.name]));
    const quests = (data || []).map(fromRow).map(q => ({ ...q, gameName: names.get(q.gameId) || q.game }));
    const paths = [...new Set(quests.flatMap(imgsOf))]; await signPaths(paths);
    const images = {};
    for (const p of paths) { try { const r = await fetch(cachedUrl(p)); images[p] = await blobToDataUrl(await r.blob()) } catch { } }
    const out = { app: 'sideshots', version: 2, source: 'webapp', exportedAt: new Date().toISOString(), games: S.games.map(g => ({ name: g.name, theme: g.theme })), quests, images };
    track('board_export', { quests: quests.length, guest: S.guest });
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(out)], { type: 'application/json' }));
    a.download = 'sideshots-boards-' + new Date().toISOString().slice(0, 10) + '.json'; document.body.appendChild(a); a.click(); a.remove();
  } finally { b.disabled = false; b.textContent = 'Download my boards' }
};

/* ---------- guest play + nudges to make an account ---------- */
function guestRoom() { return GUEST_SPOTS - local.quests().length }
function guestNote() {
  if (!S.guest) return;
  const used = local.quests().length, note = $('storeNote');
  note.innerHTML = 'Saved on this device. ' + used + ' of ' + GUEST_SPOTS + ' free spots used. <button type="button" class="linkBtn" id="noteUp">Make a free account</button> to keep it safe.';
  $('noteUp').onclick = () => openAuth('up');
}
const UPSELL = {
  games: 'Free play covers one game. Make a free account to add every game you play. What you\'ve added so far comes with you.',
  spots: 'Your free board holds ' + GUEST_SPOTS + ' spots and it\'s full. Make a free account for unlimited spots. Everything you\'ve added comes with you.',
  share: 'Sharing your board needs a free account, so your friends get a link that keeps working. Everything you\'ve added comes with you.',
};
function upsell(why, extra) {
  $('upText').textContent = (why === 'spots' && extra ? extra + ' more didn\'t fit. ' : '') + (UPSELL[why] || UPSELL.spots);
  openSheet('upsell'); track('upsell_show', { reason: why });
}
function openAuth(mode) { $$('.sheet').filter(x => !x.hidden).forEach(x => closeSheet(x.id)); applyTheme(byId('vice')); show('auth'); setAuthMode(mode); track('auth_open', { mode }) }
$('upGo').onclick = () => openAuth('up');
$('upIn').onclick = () => openAuth('in');
$('guestUp').onclick = () => openAuth('up');
$('guestIn').onclick = () => openAuth('in');
$('authBack').onclick = () => { S.game = null; boot() };
// After sign up or sign in on this device, move the guest boards into the account, then clear the device copy.
async function moveGuestBoards() {
  const games = local.games(), rows = local.quests();
  const names = new Map(games.map(g => [g.id, g.name]));
  const images = {};
  for (const p of new Set(rows.flatMap(imgsOf))) { try { const b = await getImage(p); if (b) images[p] = await blobToDataUrl(b) } catch { } }
  const d = { app: 'sideshots', games: games.map(g => ({ name: g.name, theme: g.theme })), quests: rows.map(fromRow).map(q => ({ ...q, gameName: names.get(q.gameId) || q.game })), images };
  S.guest = false;
  await loadGames();
  const ok = await importBoard(d, (n, t, text) => { if (text) $('storeNote').textContent = text });
  track('guest_boards_moved', { games: games.length, quests: rows.length, ok });
  if (ok) { await local.clear(); toast('Your boards are saved to your account now.') }
  else toast('Some spots didn\'t move yet. We\'ll try again next time.');
}

/* ---------- boot ---------- */
async function loadProfile() {
  if (S.guest) { S.profile = { display_name: '' }; return }
  const { data } = await sb.from('profiles').select('*').eq('id', S.user.id).maybeSingle();
  S.profile = data || { id: S.user.id, display_name: '' };
}
let booted = null;
async function boot() {
  if (S.ro) return;
  S.guest = !S.user; setUserKind(S.user ? 'member' : 'guest');
  if (S.user && local.hasData()) await moveGuestBoards();
  await Promise.all([loadProfile(), loadGames()]);
  if (!S.games.length) return showHub('pick');
  let last = null; try { last = localStorage.getItem(GKEY) } catch { }
  const g = S.games.find(x => x.id === last) || (S.games.length === 1 ? S.games[0] : null);
  if (g) openGame(g); else showHub('list');
}
const shareToken = new URLSearchParams(location.search).get('s');
applyTheme(byId('vice')); setAuthMode('up');

sb.auth.onAuthStateChange((event, session) => {
  const u = session?.user || null;
  const changed = (u?.id || null) !== (S.user?.id || null);
  S.user = u;
  if (event === 'PASSWORD_RECOVERY') { show('auth'); setAuthMode('reset'); return }
  if (!changed && event !== 'INITIAL_SESSION') return;
  setTimeout(() => { // leave the auth callback before calling Supabase again
    if (shareToken && !booted) { booted = openShared(shareToken); return }
    if (S.ro) { if (!$('app').hidden) { setSharedHeader(); render() } else renderHub('shared'); return }
    if (u && !$('auth').hidden) toast(authMode === 'up' ? 'Account made. You\'re all set.' : 'Signed in.');
    boot();
  }, 0);
});
window.addEventListener('focus', () => { if (S.user && !S.guest && !S.ro && S.game && !$('app').hidden && document.visibilityState === 'visible') loadBoard() });
