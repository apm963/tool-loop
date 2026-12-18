import { FILE_EXTENSION, FrameAssembler, fromLink, startScanner, type Scanner } from '@toolloop/transport';
import { createSignal, onCleanup, onMount, Show } from 'solid-js';

/** Takes a message in by camera, pasted link or file, and hands the bytes to `onMessage`. */
export function Receive(props: { onMessage(message: Uint8Array): void }) {
  let video!: HTMLVideoElement;
  let scanner: Scanner | undefined;
  let finished = false;
  const [camera, setCamera] = createSignal<'starting' | 'on' | 'off'>('starting');
  const [progress, setProgress] = createSignal('');
  const [pasted, setPasted] = createSignal('');
  const [error, setError] = createSignal('');

  const finish = (message: Uint8Array) => {
    if (finished) return;
    finished = true;
    scanner?.stop();
    props.onMessage(message);
  };

  onMount(async () => {
    const assembler = new FrameAssembler();
    try {
      const started = await startScanner(video, (text) => {
        const result = assembler.add(text);
        if (result.status === 'complete') finish(result.message);
        else if (result.status === 'collecting') setProgress(`Read ${result.have} of ${result.total} codes`);
      });
      // The screen may have been left while the camera prompt was open.
      if (finished) started.stop();
      else {
        scanner = started;
        setCamera('on');
      }
    } catch {
      setCamera('off');
    }
  });
  onCleanup(() => {
    finished = true;
    scanner?.stop();
  });

  const openPasted = (event: SubmitEvent) => {
    event.preventDefault();
    const message = fromLink(pasted());
    if (message) finish(message);
    else setError('That does not contain a ToolLoop link.');
  };

  const openFile = async (file: File | undefined) => {
    if (file) finish(new Uint8Array(await file.arrayBuffer()));
  };

  return (
    <div class="receive">
      <div class="viewfinder" data-camera={camera()}>
        <video ref={video} muted playsinline />
        <Show when={camera() === 'off'}>
          <p>The camera is not available. Use a link or file below.</p>
        </Show>
      </div>
      <Show when={progress()}>
        <p role="status">{progress()}</p>
      </Show>

      <form onSubmit={openPasted}>
        <label>
          Or paste a link you were sent
          <textarea name="link" rows={2} value={pasted()} onInput={(e) => setPasted(e.currentTarget.value)} />
        </label>
        <Show when={error()}>
          <p class="error" role="alert">
            {error()}
          </p>
        </Show>
        <div class="actions">
          <label class="file-button">
            Open a file
            <input type="file" name="file" accept={FILE_EXTENSION} onChange={(e) => openFile(e.currentTarget.files?.[0])} />
          </label>
          <button type="submit">Open link</button>
        </div>
      </form>
    </div>
  );
}
