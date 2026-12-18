import decodeQR from 'qr/decode.js';

export interface Scanner {
  stop(): void;
}

/** Longest side, in pixels, of the image handed to the decoder. Larger is slower, not better, at this distance. */
const MAX_SIDE = 720;

/**
 * Shows the rear camera in `video` and calls `onText` with the contents of
 * each QR code seen. The same code is reported repeatedly while it stays in
 * view; callers that collect frames must tolerate repeats.
 *
 * Rejects if the camera is unavailable or permission is refused.
 */
export async function startScanner(video: HTMLVideoElement, onText: (text: string) => void): Promise<Scanner> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
  });
  video.srcObject = stream;
  video.setAttribute('playsinline', '');
  await video.play();

  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  let stopped = false;
  let timer = 0;

  const tick = () => {
    if (stopped) return;
    if (video.videoWidth > 0) {
      const scale = Math.min(1, MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      try {
        onText(decodeQR(context.getImageData(0, 0, canvas.width, canvas.height)));
      } catch {
        // No code in this frame: the decoder throws. Try the next one.
      }
    }
    timer = window.setTimeout(tick, 80);
  };
  tick();

  return {
    stop() {
      stopped = true;
      window.clearTimeout(timer);
      for (const track of stream.getTracks()) track.stop();
      video.srcObject = null;
    },
  };
}
