// Google Analytics 4. Loads only when VITE_GA_MEASUREMENT_ID is set at build time (for example G-ABC123XYZ).
// The app has one URL, so each screen is sent as a virtual page view. Share tokens and personal details are never sent.
const ID = (import.meta.env.VITE_GA_MEASUREMENT_ID || '').trim();
const on = /^G-[A-Z0-9]+$/i.test(ID) && typeof window !== 'undefined';

if (on) {
  window.dataLayer = window.dataLayer || [];
  window.gtag = function () { window.dataLayer.push(arguments) };
  window.gtag('js', new Date());
  window.gtag('config', ID, {
    send_page_view: false,
    page_location: cleanUrl(),
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  });
  const s = document.createElement('script');
  s.async = true; s.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(ID);
  document.head.appendChild(s);
}

// Origin + path only: drops ?s=<share token> and the sign-in codes Supabase puts in the URL.
function cleanUrl() { return location.origin + location.pathname }

let lastScreen = '';
export function screen(name, title) {
  if (!on || !name || name === lastScreen) return;
  lastScreen = name;
  window.gtag('event', 'page_view', { page_title: title || name, page_location: cleanUrl() + '#' + name, screen_name: name });
}

export function track(event, params) {
  if (!on) return;
  window.gtag('event', event, params || {});
}

export function setUserKind(kind) {
  if (on) window.gtag('set', 'user_properties', { account: kind });
}
