/**
 * Render a QR code as a standalone SVG string (host side, so the Settings
 * page needs no QR encoder of its own). Encoder: lib/vendor-qrcode.js
 * (qrcode-generator by Kazuhiko Arase, MIT).
 */
import qrcode from './vendor-qrcode.js';

export function qrMatrix(text) {
  const qr = qrcode(0, 'M'); // type 0 = auto-fit
  qr.addData(String(text));
  qr.make();
  const n = qr.getModuleCount();
  const rows = [];
  for (let r = 0; r < n; r++) {
    const row = [];
    for (let c = 0; c < n; c++) row.push(!!qr.isDark(r, c));
    rows.push(row);
  }
  return rows;
}

export function qrSvg(text, { margin = 4 } = {}) {
  const rows = qrMatrix(text);
  const n = rows.length;
  const size = n + margin * 2;
  let path = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (rows[r][c]) path += `M${c + margin} ${r + margin}h1v1h-1z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}
