import { qrImage } from '@toolloop/transport';
import { createMemo, createSignal, onCleanup, Show } from 'solid-js';

const FRAME_MS = 450;

/** Shows one QR code, or cycles through several when a message needs more than one. */
export function Qr(props: { frames: string[]; correction?: 'low' | 'medium' }) {
  const [index, setIndex] = createSignal(0);
  const timer = setInterval(() => setIndex((i) => (i + 1) % props.frames.length), FRAME_MS);
  onCleanup(() => clearInterval(timer));

  const image = createMemo(() => qrImage(props.frames[index() % props.frames.length]!, props.correction));

  return (
    <figure class="qr">
      <svg viewBox={`0 0 ${image().size} ${image().size}`} role="img" aria-label="QR code" shape-rendering="crispEdges">
        <rect width="100%" height="100%" fill="#fff" />
        <path d={image().path} fill="#000" />
      </svg>
      <Show when={props.frames.length > 1}>
        <figcaption>
          Code {(index() % props.frames.length) + 1} of {props.frames.length}. Keep the camera on it until all are read.
        </figcaption>
      </Show>
    </figure>
  );
}
