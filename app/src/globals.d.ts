/** Short commit hash and date of the build, set by Vite. "dev" when running from source. */
declare const __APP_VERSION__: string;

interface ImportMetaEnv {
  /** Address of a push relay (see docs/push-relay.md). Leave unset for a purely peer-to-peer build. */
  readonly VITE_PUSH_RELAY_URL?: string;
  /** Set to include the on-device label reader (see DECISIONS.md, 63). Leave unset for a build without it. */
  readonly VITE_LABEL_READER?: string;
}
