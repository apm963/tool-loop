import { describe, expect, it } from 'vitest';
import { checkPersistence, requestPersistence } from '../src/persistence';

const manager = (persisted: boolean, grant: boolean) => {
  let state = persisted;
  return {
    persisted: async () => state,
    persist: async () => (state = state || grant),
  };
};

describe('persistence', () => {
  it('reports unsupported when the browser has no storage manager', async () => {
    expect(await checkPersistence(undefined)).toBe('unsupported');
    expect(await requestPersistence(undefined)).toBe('unsupported');
    expect(await requestPersistence({} as StorageManager)).toBe('unsupported');
  });

  it('reports the current state without asking', async () => {
    expect(await checkPersistence(manager(true, false))).toBe('persistent');
    expect(await checkPersistence(manager(false, true))).toBe('best-effort');
  });

  it('asks for persistent storage and reports the answer', async () => {
    expect(await requestPersistence(manager(false, true))).toBe('persistent');
    expect(await requestPersistence(manager(false, false))).toBe('best-effort');
    expect(await requestPersistence(manager(true, false))).toBe('persistent');
  });

  it('treats a throwing storage manager as best-effort', async () => {
    const broken = { persisted: async () => false, persist: async () => { throw new Error('denied'); } };
    expect(await requestPersistence(broken)).toBe('best-effort');
  });
});
