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

/** Sets the zoom (1 = the whole short side, 2 = half of it, ...) while keeping the crop's centre where it is. */
export function zoomCrop(crop: Crop, zoom: number, width: number, height: number): Crop {
  const size = Math.min(width, height) / Math.max(1, zoom);
  const centre = { x: crop.x + crop.size / 2, y: crop.y + crop.size / 2 };
  return clampCrop({ size, x: centre.x - size / 2, y: centre.y - size / 2 }, width, height);
}
