// Shrinking pictures in the browser before they're uploaded, so phones send small files.
//   shrink(file, { max: 1600, square: false }) → { mime, data (base64), width, height }
// square: crop the middle to a square (product photos). Otherwise the shape is kept (the banner logo).
// keepAlpha: try WebP, then PNG (logos with see-through backgrounds); otherwise JPEG.
export async function shrink(file, { max = 1600, square = false, keepAlpha = false, quality = 0.86 } = {}) {
  if (!/^image\//.test(file.type)) throw new Error('Choose a picture (JPG, PNG or WebP).');
  const img = await load(file);
  let sx = 0, sy = 0, sw = img.naturalWidth, sh = img.naturalHeight;
  if (!sw || !sh) throw new Error('That picture couldn\'t be read. Try another one.');
  if (square) { const s = Math.min(sw, sh); sx = (sw - s) / 2; sy = (sh - s) / 2; sw = sh = s; }
  const k = Math.min(1, max / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  if (!keepAlpha) { g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); }
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
  let blob = null;
  if (keepAlpha) {
    blob = await toBlob(c, 'image/webp', 0.92);
    if (!blob || blob.type !== 'image/webp') blob = await toBlob(c, 'image/png');
  } else blob = await toBlob(c, 'image/jpeg', quality);
  if (!blob) throw new Error('That picture couldn\'t be prepared. Try another one.');
  return { mime: blob.type, data: await base64(blob), width: w, height: h, bytes: blob.size };
}
function load(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('That picture couldn\'t be opened. Try a JPG or PNG.')); };
    img.src = url;
  });
}
const toBlob = (c, type, q) => new Promise(res => c.toBlob(res, type, q));
function base64(blob) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
}
