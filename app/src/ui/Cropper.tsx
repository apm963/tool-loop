import { createEffect, createSignal, onCleanup, onMount, Show } from 'solid-js';
import { coverCrop, MAX_ZOOM, panCrop, zoomCrop, zoomCropAt, zoomOf, type Crop } from './crop';
import { loadImage, renderThumbnail } from './thumbnail';

const PREVIEW_SIZE = 640; // canvas pixels; CSS scales it to fit

/**
 * The step every photo goes through: frame the tool in a square. There is no
 * way to skip it, because an uncropped phone photo makes a poor thumbnail and
 * tends to include more of someone's home than they meant to share.
 */
export function Cropper(props: { file: Blob; onDone(bytes: Uint8Array): void; onCancel(): void }) {
  let canvas!: HTMLCanvasElement;
  const [image, setImage] = createSignal<ImageBitmap>();
  const [crop, setCrop] = createSignal<Crop>({ x: 0, y: 0, size: 1 });
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);

  onMount(async () => {
    try {
      const loaded = await loadImage(props.file);
      setCrop(coverCrop(loaded.width, loaded.height));
      setImage(loaded);
    } catch {
      setError('That file could not be opened as a photo. JPEG, PNG, WebP and HEIC photos are supported.');
    }
  });
  onCleanup(() => image()?.close());

  createEffect(() => {
    const source = image();
    const { x, y, size } = crop();
    if (!source) return;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
    context.drawImage(source, x, y, size, size, 0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
  });

  const zoom = () => {
    const source = image();
    return source ? zoomOf(crop(), source.width, source.height) : 1;
  };

  // Fingers (or the mouse button) currently down on the picture, by pointer id.
  const pointers = new Map<number, { x: number; y: number }>();
  const centreAndSpread = () => {
    const [a, b] = [...pointers.values()];
    if (!a) return null;
    if (!b) return { x: a.x, y: a.y, spread: 0 };
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, spread: Math.hypot(a.x - b.x, a.y - b.y) };
  };

  /**
   * One finger drags the picture. Two fingers drag it by their midpoint and
   * zoom it by how far apart they move, keeping the spot between them still.
   */
  const move = (event: PointerEvent) => {
    const source = image();
    if (!source || !pointers.has(event.pointerId)) return;
    const before = centreAndSpread()!;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const after = centreAndSpread()!;
    const box = canvas.getBoundingClientRect();
    if (box.width === 0) return;

    setCrop((current) => {
      let next = current;
      if (before.spread > 0 && after.spread > 0) {
        const fx = (before.x - box.left) / box.width;
        const fy = (before.y - box.top) / box.height;
        const wanted = zoomOf(current, source.width, source.height) * (after.spread / before.spread);
        next = zoomCropAt(current, wanted, fx, fy, source.width, source.height);
      }
      // Dragging moves the picture under the frame, so the crop moves the opposite way.
      const perPixel = next.size / box.width;
      return panCrop(next, (before.x - after.x) * perPixel, (before.y - after.y) * perPixel, source.width, source.height);
    });
  };

  /** Mouse wheel, or a pinch on a trackpad (which browsers report as a wheel with Ctrl held). */
  const wheel = (event: WheelEvent) => {
    const source = image();
    if (!source) return;
    event.preventDefault();
    const box = canvas.getBoundingClientRect();
    if (box.width === 0) return;
    const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0015));
    setCrop((current) =>
      zoomCropAt(
        current,
        zoomOf(current, source.width, source.height) * factor,
        (event.clientX - box.left) / box.width,
        (event.clientY - box.top) / box.height,
        source.width,
        source.height,
      ),
    );
  };

  const changeZoom = (value: number) => {
    const source = image();
    if (source) setCrop((c) => zoomCrop(c, value, source.width, source.height));
  };

  const finish = async () => {
    const source = image();
    if (!source) return;
    setBusy(true);
    try {
      props.onDone(await renderThumbnail(source, crop()));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <div class="cropper">
      <h2>Frame the tool</h2>
      <p class="muted">Drag and pinch until the tool fills the square. Only what is inside the square is kept.</p>
      <Show when={!image() && !error()}>
        <p role="status">Opening the photo…</p>
      </Show>
      <canvas
        ref={canvas}
        width={PREVIEW_SIZE}
        height={PREVIEW_SIZE}
        onPointerDown={(e) => {
          pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
          // Keep receiving this finger's moves even if it slides off the picture.
          canvas.setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={move}
        onPointerUp={(e) => pointers.delete(e.pointerId)}
        onPointerCancel={(e) => pointers.delete(e.pointerId)}
        onWheel={wheel}
      />
      <label>
        Zoom
        <input
          type="range"
          name="zoom"
          min="1"
          max={MAX_ZOOM}
          step="0.01"
          value={zoom()}
          onInput={(e) => changeZoom(e.currentTarget.valueAsNumber)}
          disabled={!image()}
        />
      </label>
      <Show when={error()}>
        <p class="error" role="alert">
          {error()}
        </p>
      </Show>
      <div class="actions">
        <button type="button" onClick={() => props.onCancel()} disabled={busy()}>
          Cancel
        </button>
        <button type="button" class="primary" onClick={finish} disabled={busy() || !image()}>
          Use this photo
        </button>
      </div>
    </div>
  );
}
