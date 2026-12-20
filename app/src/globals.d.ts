/** Short commit hash and date of the build, set by Vite. "dev" when running from source. */
declare const __APP_VERSION__: string;

/** Set up by public/boot.js before the app loads. Absent only where that script is (tests). */
interface Window {
  __toolloop?: {
    errors: { at: string; stage: string; message: string; stack: string }[];
    at(stage: string): void;
    ready(): void;
    note(error: unknown): void;
    showReport(): void;
    lastReport(): string | null;
  };
}

interface ImportMetaEnv {
  /** Address of a push relay (see docs/push-relay.md). Leave unset for a purely peer-to-peer build. */
  readonly VITE_PUSH_RELAY_URL?: string;
  /** Set to include the on-device label reader (see DECISIONS.md, 63). Leave unset for a build without it. */
  readonly VITE_LABEL_READER?: string;
}
