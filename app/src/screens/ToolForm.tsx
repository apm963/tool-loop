import type { Listing, ToolDetails } from '@toolloop/core';
import { createSignal, For, Show, type JSX } from 'solid-js';
import type { Session } from '../session';
import { Cropper } from '../ui/Cropper';

// Mirrors the limits in core's event schema, so the browser stops over-long input before signing does.
const MAX_NAME = 100;
const MAX_CATEGORY = 40;
const MAX_NOTES = 500;
const MAX_MAKE = 40;
const MAX_MODEL = 60;

export function ToolForm(props: {
  session: Session;
  /** Present when editing. Editing something with a listing also offers that choice. */
  initial?: ToolDetails & { listing?: Listing };
  /** Further fields, which the caller keeps track of itself, shown after the tool's own. */
  children?: JSX.Element;
  submitLabel: string;
  onSubmit(details: ToolDetails & { listing: Listing }): Promise<void>;
  onCancel(): void;
}) {
  const [name, setName] = createSignal(props.initial?.name ?? '');
  const [category, setCategory] = createSignal(props.initial?.category ?? '');
  const [make, setMake] = createSignal(props.initial?.make ?? '');
  const [model, setModel] = createSignal(props.initial?.model ?? '');
  const [notes, setNotes] = createSignal(props.initial?.notes ?? '');
  const [listing, setListing] = createSignal<Listing>(props.initial?.listing ?? 'listed');
  // The photo is either the one already saved, a fresh crop waiting to be saved, or none.
  const [photo, setPhoto] = createSignal<{ saved: string } | { fresh: Uint8Array; url: string | null } | null>(
    props.initial?.photo ? { saved: props.initial.photo } : null,
  );
  const [picked, setPicked] = createSignal<File>();
  const photoUrl = () => {
    const current = photo();
    if (!current) return null;
    return 'saved' in current ? props.session.photoUrl(current.saved) : current.url;
  };
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!name().trim()) return setError('Give the tool a name.');
    setBusy(true);
    setError('');
    try {
      const current = photo();
      // A fresh crop is saved only now, so abandoning the form leaves nothing behind.
      const photoId = !current ? undefined : 'saved' in current ? current.saved : await props.session.storePhoto(current.fresh);
      await props.onSubmit({
        name: name(),
        category: category(),
        make: make(),
        model: model(),
        notes: notes(),
        listing: listing(),
        ...(photoId ? { photo: photoId } : {}),
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <Show
      when={!picked()}
      fallback={
        <Cropper
          file={picked()!}
          onCancel={() => setPicked(undefined)}
          onDone={(bytes) => {
            setPhoto({ fresh: bytes, url: props.session.previewUrl(bytes) });
            setPicked(undefined);
          }}
        />
      }
    >
    <form onSubmit={submit}>
      <div class="photo-field">
        <Show when={photoUrl()} fallback={<span class="photo placeholder large" aria-hidden="true" />}>
          {(url) => <img class="photo large" src={url()} alt="Photo of this tool" />}
        </Show>
        <div class="stack">
          <label class="file-button">
            {photo() ? 'Change photo' : 'Add a photo'}
            <input
              type="file"
              name="photo"
              accept="image/*"
              onChange={(e) => {
                setPicked(e.currentTarget.files?.[0]);
                e.currentTarget.value = '';
              }}
            />
          </label>
          <Show when={photo()}>
            <button type="button" onClick={() => setPhoto(null)}>
              Remove photo
            </button>
          </Show>
        </div>
      </div>
      <label>
        Name
        <input name="name" value={name()} onInput={(e) => setName(e.currentTarget.value)} maxLength={MAX_NAME} required />
      </label>
      <label>
        Category <span class="optional">optional</span>
        <input
          name="category"
          value={category()}
          onInput={(e) => setCategory(e.currentTarget.value)}
          maxLength={MAX_CATEGORY}
          list="category-suggestions"
          autocomplete="off"
        />
        <datalist id="category-suggestions">
          <For each={props.session.categories()}>{(c) => <option value={c.label} />}</For>
        </datalist>
      </label>
      <div class="pair">
        <label>
          Make <span class="optional">optional</span>
          <input name="make" value={make()} onInput={(e) => setMake(e.currentTarget.value)} maxLength={MAX_MAKE} />
        </label>
        <label>
          Model <span class="optional">optional</span>
          <input name="model" value={model()} onInput={(e) => setModel(e.currentTarget.value)} maxLength={MAX_MODEL} />
        </label>
      </div>
      <label>
        Notes <span class="optional">optional</span>
        <textarea
          name="notes"
          value={notes()}
          onInput={(e) => setNotes(e.currentTarget.value)}
          maxLength={MAX_NOTES}
          rows={3}
        />
      </label>
      {props.children}
      <Show when={props.initial?.listing}>
        <label>
          Lending
          <select name="listing" onChange={(e) => setListing(e.currentTarget.value as Listing)}>
            <option value="listed" selected={listing() === 'listed'}>
              Available to borrow
            </option>
            <option value="paused" selected={listing() === 'paused'}>
              Not lending right now
            </option>
            <option value="retired" selected={listing() === 'retired'}>
              Retired (I no longer have it)
            </option>
          </select>
        </label>
      </Show>

      <Show when={error()}>
        <p class="error" role="alert">
          {error()}
        </p>
      </Show>
      <div class="actions">
        <button type="button" onClick={() => props.onCancel()} disabled={busy()}>
          Cancel
        </button>
        <button type="submit" class="primary" disabled={busy()}>
          {props.submitLabel}
        </button>
      </div>
    </form>
    </Show>
  );
}
