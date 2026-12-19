/** A square region of an image, in the image's own pixels. */
export interface Crop {
  x: number;
  y: number;
  size: number;
}

/** The smallest crop allowed, so nobody can zoom into a meaningless handful of pixels. */
const MIN_SIZE = 32;

/** The largest square that fits, centred: the starting point before the user adjusts it. */
export function coverCrop(width: number, height: number): Crop {
  const size = Math.min(width, height);
  return { x: (width - size) / 2, y: (height - size) / 2, size };
}

/** Pulls a crop back inside the image and within the allowed sizes. */
export function clampCrop(crop: Crop, width: number, height: number): Crop {
  const largest = Math.min(width, height);
  const size = Math.min(largest, Math.max(Math.min(MIN_SIZE, largest), crop.size));
  return {
    size,
    x: Math.min(width - size, Math.max(0, crop.x)),
    y: Math.min(height - size, Math.max(0, crop.y)),
  };
}

/** Moves a crop by an amount given in image pixels. */
export function panCrop(crop: Crop, dx: number, dy: number, width: number, height: number): Crop {
  return clampCrop({ ...crop, x: crop.x + dx, y: crop.y + dy }, width, height);
}

/** How far in the crop may go: at 8, the square shows an eighth of the image's short side. */
export const MAX_ZOOM = 8;

/** How far a crop is zoomed in: 1 shows the image's whole short side, 2 half of it, and so on. */
export function zoomOf(crop: Crop, width: number, height: number): number {
  return Math.min(width, height) / crop.size;
}

/**
 * Sets the zoom while keeping one point of the picture where it is on screen.
 * `fx` and `fy` say where that point sits within the square, from 0 (left or
 * top edge) to 1 (right or bottom edge): the spot between two fingers, or
 * under the mouse.
 */
export function zoomCropAt(crop: Crop, zoom: number, fx: number, fy: number, width: number, height: number): Crop {
  const size = Math.min(width, height) / Math.min(MAX_ZOOM, Math.max(1, zoom));
  return clampCrop(
    { size, x: crop.x + fx * crop.size - fx * size, y: crop.y + fy * crop.size - fy * size },
    width,
    height,
  );
}

/** Sets the zoom while keeping the crop's centre where it is. */
export function zoomCrop(crop: Crop, zoom: number, width: number, height: number): Crop {
  return zoomCropAt(crop, zoom, 0.5, 0.5, width, height);
}
