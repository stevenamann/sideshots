import { track } from './analytics.js';
// Install prompt: native prompt on Chrome/Edge/Android, a how-to hint on iOS.
const DKEY = 'sideshots.installDismissed', SNOOZE = 14 * 864e5;
const $ = id => document.getElementById(id);
const SHARE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M7 8l5-5 5 5"/><path d="M5 12v8h14v-8"/></svg>';

let evt = null;
const listeners = new Set();
export const installState = () => ({ evt, standalone: isStandalone(), ios: isIOS() });
export const onInstallChange = fn => listeners.add(fn);
const notify = () => listeners.forEach(fn => fn());

export function isStandalone() { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true }
export function isIOS() { return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) }
function dismissed() { try { return Date.now() - Number(localStorage.getItem(DKEY) || 0) < SNOOZE } catch { return false } }

export async function promptInstall() {
  if (!evt) return false;
  const e = evt; evt = null; hide();
  e.prompt(); const { outcome } = await e.userChoice; notify();
  if (outcome !== 'accepted') snooze();
  return outcome === 'accepted';
}
function snooze() { try { localStorage.setItem(DKEY, String(Date.now())) } catch { } }
function hide() { $('installBar').hidden = true }
export function placeInstallBar() { $('installBar').classList.toggle('overDock', !$('app').hidden && !$('dock').hidden) }

function show(kind) {
  if (isStandalone() || dismissed()) return;
  const bar = $('installBar');
  if (kind === 'ios') {
    $('ibSub').innerHTML = 'Tap ' + SHARE_ICON + ' Share, then <b>Add to Home Screen</b>. It opens full screen like a regular app.';
    $('ibInstall').hidden = true; $('ibLater').textContent = 'Got it';
  } else {
    $('ibSub').textContent = 'Open it from your home screen, full screen like a regular app.';
    $('ibInstall').hidden = false; $('ibLater').textContent = 'Not now';
  }
  placeInstallBar(); bar.hidden = false;
}

window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); evt = e; notify(); setTimeout(() => show('native'), 1500) });
window.addEventListener('appinstalled', () => { track('app_installed'); evt = null; hide(); notify() });
$('ibInstall').onclick = async () => { const ok = await promptInstall(); track('install_prompt', { where: 'bar', accepted: !!ok }) };
$('ibLater').onclick = () => { track('install_dismiss', { ios: isIOS() }); snooze(); hide() };
// iOS never fires beforeinstallprompt, so show the how-to after a short look around.
if (isIOS() && !isStandalone()) setTimeout(() => show('ios'), 4000);
