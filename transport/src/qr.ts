import encodeQR from 'qr';

export interface QrImage {
  /** Modules per side, including the quiet zone. */
  size: number;
  /** SVG path data drawing every dark module as a 1x1 square. */
  path: string;
}

/**
 * Lays out a QR code for one frame. Returned as path data rather than markup
 * so the app can render it as real SVG elements under a strict CSP.
 *
 * `correction` trades capacity for tolerance of damage: 'low' fits about a
 * third more into the same size of code.
 */
export function qrImage(text: string, correction: 'low' | 'medium' = 'medium'): QrImage {
  const rows = encodeQR(text, 'raw', { ecc: correction, border: 4 });
  let path = '';
  rows.forEach((row, y) => {
    // Merge horizontal runs so the path stays short.
    for (let x = 0; x < row.length; x++) {
      if (!row[x]) continue;
      let end = x;
      while (row[end + 1]) end++;
      path += `M${x} ${y}h${end - x + 1}v1h-${end - x + 1}z`;
      x = end;
    }
  });
  return { size: rows.length, path };
}
