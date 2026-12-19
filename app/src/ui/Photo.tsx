import { Show } from 'solid-js';
import type { Session } from '../session';

/**
 * A tool's photo, or a plain placeholder when it has none or the photo has not
 * reached this device. Photos travel separately from records, and only over
 * live sync or files, so a placeholder is normal.
 */
export function Photo(props: { session: Session; id: string | undefined; name: string; large?: boolean }) {
  return (
    <Show
      when={props.session.photoUrl(props.id)}
      fallback={
        <span class="photo placeholder" classList={{ large: props.large }} aria-hidden="true">
          {props.name.trim().charAt(0).toUpperCase()}
        </span>
      }
    >
      {(url) => <img class="photo" classList={{ large: props.large }} src={url()} alt={`Photo of ${props.name}`} />}
    </Show>
  );
}
