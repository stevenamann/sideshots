// Image helpers: shrink screenshots before they're stored or read by the AI.
export const newId = () => (crypto.randomUUID ? crypto.randomUUID() : 'id' + Date.now().toString(36) + Math.random().toString(36).slice(2));

const MAX = 1600, QUALITY = 0.85;

async function decode(file) {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }) } catch { }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode(); return img;
  } finally { setTimeout(() => URL.revokeObjectURL(url), 1000) }
}

/** Returns { blob, b64 } as JPEG, longest side at most 1600px. */
export async function resizeImage(file) {
  const src = await decode(file);
  const w0 = src.width, h0 = src.height, k = Math.min(1, MAX / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * k)), h = Math.max(1, Math.round(h0 * k));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d'); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h); ctx.drawImage(src, 0, 0, w, h);
  if (src.close) src.close();
  const blob = await new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('encode')), 'image/jpeg', QUALITY));
  const b64 = (await blobToDataUrl(blob)).split(',')[1];
  return { blob, b64 };
}

export function blobToDataUrl(blob) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob) });
}
export async function dataUrlToBlob(u) {
  if (!/^data:image\/(jpeg|png|webp|gif);base64,/.test(u)) throw new Error('not an image');
  return (await fetch(u)).blob();
}
