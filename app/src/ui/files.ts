/**
 * Hands a file to the user: through the share sheet where the device supports
 * sharing files, otherwise as a download. Returns how it went, for a status line.
 */
export async function saveFile(bytes: Uint8Array, name: string, type: string): Promise<'shared' | 'saved' | 'cancelled'> {
  const file = new File([bytes as BlobPart], name, { type });
  try {
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ title: 'ToolLoop', files: [file] });
      return 'shared';
    }
  } catch (error) {
    // Closing the share sheet is a choice, not a failure. Anything else falls through to a download.
    if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled';
  }
  const url = URL.createObjectURL(file);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
  return 'saved';
}
