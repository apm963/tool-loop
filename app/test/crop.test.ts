import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { clampCrop, coverCrop, MAX_ZOOM, panCrop, zoomCrop, zoomCropAt, zoomOf } from '../src/ui/crop';

describe('crop', () => {
  it('starts as the largest centred square', () => {
    expect(coverCrop(4000, 3000)).toEqual({ x: 500, y: 0, size: 3000 });
    expect(coverCrop(3000, 4000)).toEqual({ x: 0, y: 500, size: 3000 });
    expect(coverCrop(800, 800)).toEqual({ x: 0, y: 0, size: 800 });
  });

  it('zooms about its own centre', () => {
    const zoomed = zoomCrop(coverCrop(4000, 3000), 2, 4000, 3000);
    expect(zoomed).toEqual({ x: 1250, y: 750, size: 1500 });
    expect(zoomCrop(zoomed, 1, 4000, 3000)).toEqual(coverCrop(4000, 3000));
    // Zoom below 1 would show nothing beyond the image, so it is treated as 1.
    expect(zoomCrop(zoomed, 0.2, 4000, 3000).size).toBe(3000);
  });

  it('reports its zoom, and will not go past the maximum', () => {
    expect(zoomOf(coverCrop(4000, 3000), 4000, 3000)).toBe(1);
    expect(zoomOf(zoomCrop(coverCrop(4000, 3000), 2.5, 4000, 3000), 4000, 3000)).toBeCloseTo(2.5);
    expect(zoomOf(zoomCrop(coverCrop(4000, 3000), 1000, 4000, 3000), 4000, 3000)).toBe(MAX_ZOOM);
  });

  it('keeps the point under the fingers still while zooming', () => {
    // Start zoomed in a little, so there is room for the crop to move in any direction.
    const start = zoomCrop(coverCrop(4000, 3000), 2, 4000, 3000);
    for (const [fx, fy] of [[0.5, 0.5], [0.2, 0.7], [0.9, 0.1]] as const) {
      const pointBefore = { x: start.x + fx * start.size, y: start.y + fy * start.size };
      const zoomed = zoomCropAt(start, 3, fx, fy, 4000, 3000);
      expect(zoomed.x + fx * zoomed.size).toBeCloseTo(pointBefore.x);
      expect(zoomed.y + fy * zoomed.size).toBeCloseTo(pointBefore.y);
      expect(zoomed.size).toBeCloseTo(1000);
    }
    // Zooming in on a corner pulls the crop towards that corner.
    const corner = zoomCropAt(start, 4, 0, 0, 4000, 3000);
    expect(corner).toMatchObject({ x: start.x, y: start.y, size: 750 });
  });

  it('zooms back out without leaving the image, even from a corner', () => {
    const corner = panCrop(zoomCrop(coverCrop(4000, 3000), 4, 4000, 3000), -99999, -99999, 4000, 3000);
    const out = zoomCropAt(corner, 1, 1, 1, 4000, 3000);
    expect(out).toEqual({ x: 0, y: 0, size: 3000 });
  });

  it('pans, stopping at the edges', () => {
    const start = zoomCrop(coverCrop(4000, 3000), 2, 4000, 3000);
    expect(panCrop(start, 100, -50, 4000, 3000)).toEqual({ x: 1350, y: 700, size: 1500 });
    expect(panCrop(start, 99999, 99999, 4000, 3000)).toEqual({ x: 2500, y: 1500, size: 1500 });
    expect(panCrop(start, -99999, -99999, 4000, 3000)).toEqual({ x: 0, y: 0, size: 1500 });
  });

  it('never zooms in past a sensible minimum', () => {
    expect(zoomCrop(coverCrop(200, 150), 1000, 200, 150).size).toBe(32);
    // An image smaller than the minimum is simply used whole.
    expect(clampCrop({ x: 5, y: 5, size: 1 }, 20, 10)).toEqual({ x: 5, y: 0, size: 10 });
  });

  it('always stays a square inside the image, whatever is done to it', () => {
    const op = fc.oneof(
      fc.record({ kind: fc.constant('pan' as const), dx: fc.integer({ min: -5000, max: 5000 }), dy: fc.integer({ min: -5000, max: 5000 }) }),
      fc.record({ kind: fc.constant('zoom' as const), zoom: fc.double({ min: 0.1, max: 50, noNaN: true }) }),
      fc.record({
        kind: fc.constant('pinch' as const),
        zoom: fc.double({ min: 0.1, max: 50, noNaN: true }),
        fx: fc.double({ min: 0, max: 1, noNaN: true }),
        fy: fc.double({ min: 0, max: 1, noNaN: true }),
      }),
    );
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 6000 }), fc.integer({ min: 1, max: 6000 }), fc.array(op, { maxLength: 20 }), (w, h, ops) => {
        let crop = coverCrop(w, h);
        for (const o of ops) {
          if (o.kind === 'pan') crop = panCrop(crop, o.dx, o.dy, w, h);
          else if (o.kind === 'zoom') crop = zoomCrop(crop, o.zoom, w, h);
          else crop = zoomCropAt(crop, o.zoom, o.fx, o.fy, w, h);
        }
        expect(crop.size).toBeGreaterThan(0);
        expect(crop.x).toBeGreaterThanOrEqual(0);
        expect(crop.y).toBeGreaterThanOrEqual(0);
        expect(crop.x + crop.size).toBeLessThanOrEqual(w + 1e-6);
        expect(crop.y + crop.size).toBeLessThanOrEqual(h + 1e-6);
      }),
    );
  });
});
