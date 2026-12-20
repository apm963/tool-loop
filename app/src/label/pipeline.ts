import { legibility, suggest, type ReadLine } from './parse';

/** Reads the text in one JPEG. Boxes are in that image's own pixels. */
export type Recognise = (jpeg: ArrayBuffer) => Promise<ReadLine[]>;

/** Longest side of the quick look, which finds large print and which way up the photo is. */
const QUICK_SIDE = 1000;
/** Longest side of the close look, which is cut into tiles so that small print stays legible. */
const DETAIL_SIDE = 4000;
const TILES = 2;
/** How far each tile reaches into its neighbours, so text on a seam is whole in one of them. */
const TILE_OVERLAP = 1.2;
/** Below this much legible text, a quick look says nothing about which way up the photo is. */
const ENOUGH_TO_ORIENT = 10;
const ENOUGH_TO_STOP = 30;
/** Pixels from a tile's edge within which a box is taken to be cut off by it. */
const SEAM = 6;

type Turn = 0 | 90 | 180 | 270;
type Source = ImageBitmap | HTMLCanvasElement;

function canvasOf(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  context.imageSmoothingQuality = 'high';
  return [canvas, context];
}

/**
 * Scales a photo down by halves. Shrinking a 12-megapixel photo in one step
 * skips most of its pixels, which turns small print into noise.
 */
function shrink(source: Source, longest: number): HTMLCanvasElement {
  const scale = Math.min(1, longest / Math.max(source.width, source.height));
  const [width, height] = [Math.round(source.width * scale), Math.round(source.height * scale)];
  let current: Source = source;
  while (current.width / 2 >= width) {
    const [half, context] = canvasOf(Math.round(current.width / 2), Math.round(current.height / 2));
    context.drawImage(current, 0, 0, half.width, half.height);
    current = half;
  }
  const [out, context] = canvasOf(width, height);
  context.drawImage(current, 0, 0, width, height);
  return out;
}

function turned(source: HTMLCanvasElement, turn: Turn): HTMLCanvasElement {
  if (turn === 0) return source;
  const sideways = turn % 180 !== 0;
  const [out, context] = canvasOf(sideways ? source.height : source.width, sideways ? source.width : source.height);
  context.translate(out.width / 2, out.height / 2);
  context.rotate((turn * Math.PI) / 180);
  context.drawImage(source, -source.width / 2, -source.height / 2);
  return out;
}

const jpegOf = (canvas: HTMLCanvasElement): Promise<ArrayBuffer> =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('could not encode image'))), 'image/jpeg', 0.92),
  ).then((blob) => blob.arrayBuffer());

/** Reads a canvas in overlapping tiles, giving boxes in pixels of the original photo (as turned). */
async function read(canvas: HTMLCanvasElement, tiles: number, scale: number, recognise: Recognise): Promise<ReadLine[]> {
  const grow = tiles > 1 ? TILE_OVERLAP : 1;
  const [width, height] = [Math.ceil((canvas.width / tiles) * grow), Math.ceil((canvas.height / tiles) * grow)];
  const lines: ReadLine[] = [];
  for (let row = 0; row < tiles; row++) {
    for (let column = 0; column < tiles; column++) {
      const left = tiles > 1 ? Math.round(((canvas.width - width) * column) / (tiles - 1)) : 0;
      const top = tiles > 1 ? Math.round(((canvas.height - height) * row) / (tiles - 1)) : 0;
      const [tile, context] = canvasOf(width, height);
      context.drawImage(canvas, -left, -top);
      for (const line of await recognise(await jpegOf(tile))) {
        // Text running off an inner edge of a tile is cut short here. The overlap
        // means the neighbouring tile has it whole, unless it is wider than that.
        const cut =
          (left > 0 && line.x <= SEAM) ||
          (top > 0 && line.y <= SEAM) ||
          (left + width < canvas.width && line.x + line.width >= width - SEAM) ||
          (top + height < canvas.height && line.y + line.height >= height - SEAM);
        if (cut) continue;
        lines.push({
          ...line,
          x: (line.x + left) / scale,
          y: (line.y + top) / scale,
          width: line.width / scale,
          height: line.height / scale,
        });
      }
    }
  }
  return lines;
}

/**
 * How much a reading looks like a label rather than noise. Text read upside
 * down comes out as confident nonsense, so the amount of it settles nothing;
 * a maker's name or a word like "blower" does.
 */
function sense(lines: ReadLine[]): number {
  const { make, model, name } = suggest(lines);
  return (make ? 1000 : 0) + (name ? 1000 : 0) + (model ? 300 : 0) + legibility(lines);
}

/**
 * Finds the text in a photo of a tool or its label, whichever way up it was
 * taken. `onProgress` is given what has been found so far, since the close
 * look can take a while on a phone.
 */
export async function readPhoto(
  image: ImageBitmap,
  recognise: Recognise,
  onProgress: (lines: ReadLine[]) => void = () => {},
): Promise<ReadLine[]> {
  const quick = shrink(image, QUICK_SIDE);
  const quickScale = quick.width / image.width;
  let best: { turn: Turn; lines: ReadLine[]; score: number } | undefined;
  for (const turn of [0, 90, 180, 270] as const) {
    const lines = await read(turned(quick, turn), 1, quickScale, recognise);
    const score = legibility(lines);
    if (!best || score > best.score) best = { turn, lines, score };
  }

  const detail = shrink(image, DETAIL_SIDE);
  const detailScale = detail.width / image.width;
  const close = (turn: Turn) => read(turned(detail, turn), TILES, detailScale, recognise);

  if (best && best.score >= ENOUGH_TO_ORIENT) {
    onProgress(best.lines);
    return [...best.lines, ...(await close(best.turn))];
  }
  // Nothing legible at a glance, so the print is small and its direction unknown.
  // Upright is by far the most likely; sideways is tried only if that finds little.
  let found = await close(0);
  if (legibility(found) >= ENOUGH_TO_STOP) return found;
  for (const turn of [90, 270] as const) {
    onProgress(found);
    const lines = await close(turn);
    if (sense(lines) > sense(found)) found = lines;
  }
  return found;
}
