import {
  COMFORTABLE_FRAMES,
  FILE_EXTENSION,
  FILE_TYPE,
  fitsInLink,
  HANDOVER_FRAME_BYTES,
  toFrames,
  toLink,
} from '@toolloop/transport';
import { createMemo, createSignal, Show } from 'solid-js';
import { saveFile } from './files';
import { Qr } from './Qr';

const appUrl = () => location.origin + location.pathname;

/**
 * Offers one message every way it can travel: as QR code(s) for someone in
 * the room, or as a link or file for someone who is not.
 */
export function Share(props: {
  message: Uint8Array;
  hint: string;
  fileName: string;
  /** Handover messages are built to fit one denser code; everything else may cycle through several. */
  handover?: boolean;
}) {
  const [note, setNote] = createSignal('');

  const frames = createMemo(() => {
    try {
      return props.handover ? toFrames(props.message, HANDOVER_FRAME_BYTES) : toFrames(props.message);
    } catch {
      return [];
    }
  });
  const linkable = () => fitsInLink(appUrl(), props.message);

  const shareLink = async () => {
    const url = toLink(appUrl(), props.message);
    try {
      if (navigator.share) await navigator.share({ title: 'ToolLoop', url });
      else {
        await navigator.clipboard.writeText(url);
        setNote('Link copied. Paste it into a message.');
      }
    } catch (error) {
      // The user closing the share sheet is not an error.
      if (!(error instanceof DOMException && error.name === 'AbortError')) setNote('Could not share the link.');
    }
  };

  const shareFile = async () => {
    const outcome = await saveFile(props.message, props.fileName + FILE_EXTENSION, FILE_TYPE);
    if (outcome === 'saved') setNote('File saved. Send it to them; they open it from the Scan screen.');
  };

  return (
    <div class="share">
      <p>{props.hint}</p>
      <Show when={frames().length > 0} fallback={<p class="muted">This is too much data for QR codes. Send it as a file.</p>}>
        <Qr frames={frames()} correction={props.handover ? 'low' : 'medium'} />
        <Show when={frames().length > COMFORTABLE_FRAMES}>
          <p class="muted">That is a lot of codes to scan. A {linkable() ? 'link' : 'file'} will be quicker.</p>
        </Show>
      </Show>
      <div class="actions">
        <Show when={linkable()}>
          <button type="button" onClick={shareLink}>
            Send as link
          </button>
        </Show>
        <button type="button" onClick={shareFile}>
          Send as file
        </button>
      </div>
      <Show when={note()}>
        <p class="muted" role="status">
          {note()}
        </p>
      </Show>
    </div>
  );
}
