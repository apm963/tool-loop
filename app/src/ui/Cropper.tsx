import { createEffect, createSignal, onCleanup, onMount, Show } from 'solid-js';
import { coverCrop, panCrop, zoomCrop, type Crop } from './crop';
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
  const [zoom, setZoom] = createSignal(1);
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

  // Dragging moves the picture under the frame, so the crop moves the opposite way.
  let last: { x: number; y: number } | null = null;
  const drag = (event: PointerEvent) => {
    const source = image();
    if (!last || !source) return;
    const perPixel = crop().size / canvas.getBoundingClientRect().width;
    setCrop((c) => panCrop(c, (last!.x - event.clientX) * perPixel, (last!.y - event.clientY) * perPixel, source.width, source.height));
    last = { x: event.clientX, y: event.clientY };
  };

  const changeZoom = (value: number) => {
    const source = image();
    if (!source) return;
    setZoom(value);
    setCrop((c) => zoomCrop(c, value, source.width, source.height));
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
      <p class="muted">Drag and zoom until the tool fills the square. Only what is inside the square is kept.</p>
      <Show when={!image() && !error()}>
        <p role="status">Opening the photo…</p>
      </Show>
      <canvas
        ref={canvas}
        width={PREVIEW_SIZE}
        height={PREVIEW_SIZE}
        onPointerDown={(e) => {
          last = { x: e.clientX, y: e.clientY };
          canvas.setPointerCapture(e.pointerId);
        }}
        onPointerMove={drag}
        onPointerUp={() => (last = null)}
        onPointerCancel={() => (last = null)}
      />
      <label>
        Zoom
        <input
          type="range"
          name="zoom"
          min="1"
          max="6"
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
