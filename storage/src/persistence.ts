/**
 * - `persistent`: the browser has agreed not to evict this origin's data on its own.
 * - `best-effort`: the browser may clear it under storage pressure or after long disuse.
 * - `unsupported`: the browser gives no way to ask.
 *
 * None of these protect against the user clearing site data or losing the device.
 */
export type Persistence = 'persistent' | 'best-effort' | 'unsupported';

type Manager = Pick<StorageManager, 'persist' | 'persisted'>;

const browserManager = (): Manager | undefined => globalThis.navigator?.storage;

export async function checkPersistence(manager: Manager | undefined = browserManager()): Promise<Persistence> {
  if (!manager?.persisted) return 'unsupported';
  return (await manager.persisted()) ? 'persistent' : 'best-effort';
}

/** Asks the browser for persistent storage. Some browsers only grant this from a user gesture. */
export async function requestPersistence(manager: Manager | undefined = browserManager()): Promise<Persistence> {
  if (!manager?.persist || !manager.persisted) return 'unsupported';
  try {
    if (await manager.persisted()) return 'persistent';
    return (await manager.persist()) ? 'persistent' : 'best-effort';
  } catch {
    return 'best-effort';
  }
}
