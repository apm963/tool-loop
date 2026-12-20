import type { Listing, ToolDetails } from '@toolloop/core';
import { createSignal, For, Show, type JSX } from 'solid-js';
import type { LabelSuggestion } from '../label/parse';
import type { Session } from '../session';
import { Cropper } from '../ui/Cropper';
import { More } from '../ui/More';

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

  // Reading the label: what was found, and which fields it filled, so that a
  // later, better reading can replace its own earlier guess but never the user's typing.
  const [reading, setReading] = createSignal<'idle' | 'reading' | 'done' | 'nothing' | 'failed'>('idle');
  const [found, setFound] = createSignal<LabelSuggestion>({ lines: [] });
  const fields = { name: [name, setName], category: [category, setCategory], make: [make, setMake], model: [model, setModel] } as const;
  const filled = new Map<keyof typeof fields, string>();
  const [filledNames, setFilledNames] = createSignal<string[]>([]);
  const apply = (suggestion: LabelSuggestion) => {
    for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
      const [get, set] = fields[key];
      const value = suggestion[key];
      if (!value || (get().trim() !== '' && get() !== filled.get(key))) continue;
      set(value);
      filled.set(key, value);
    }
    // Only what is still as the reader left it: a box the user has since retyped is theirs.
    setFilledNames((Object.keys(fields) as (keyof typeof fields)[]).filter((key) => filled.has(key) && fields[key][0]() === filled.get(key)));
    setFound(suggestion);
  };
  let latest = 0;
  const readFrom = (file: Blob | undefined) => {
    const read = props.session.readLabel;
    if (!file || !read) return;
    const mine = ++latest;
    setReading('reading');
    read(file, (early) => mine === latest && apply(early)).then(
      (suggestion) => {
        if (mine !== latest) return;
        apply(suggestion);
        setReading(filled.size > 0 || suggestion.lines.length > 0 ? 'done' : 'nothing');
      },
      () => mine === latest && setReading('failed'),
    );
  };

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
                // The same photo often shows the maker's name or a nameplate.
                readFrom(e.currentTarget.files?.[0]);
                e.currentTarget.value = '';
              }}
            />
          </label>
          <Show when={props.session.readLabel}>
            <label class="file-button">
              Read a label
              <input
                type="file"
                name="label"
                accept="image/*"
                onChange={(e) => {
                  readFrom(e.currentTarget.files?.[0]);
                  e.currentTarget.value = '';
                }}
              />
            </label>
          </Show>
          <Show when={photo()}>
            <button type="button" onClick={() => setPhoto(null)}>
              Remove photo
            </button>
          </Show>
        </div>
      </div>
      <Show when={props.session.readLabel}>
        <div class="reader">
          <p role="status" class="muted">
            {reading() === 'idle'
              ? 'A photo of the tool or its label can fill in the details below.'
              : reading() === 'reading'
                ? 'Reading the photo…'
                : reading() === 'failed'
                  ? 'The photo could not be read on this device. Fill in the details by hand.'
                  : reading() === 'nothing' || filledNames().length === 0
                    ? found().lines.length > 0
                      ? 'Nothing certain in the photo. A close, straight-on photo of the label works best.'
                      : 'No text found in the photo. A close, straight-on photo of the label works best.'
                    : `Filled in from the photo: ${filledNames().join(', ')}. Check them.`}
          </p>
          <Show when={found().lines.length > 0 && reading() !== 'reading' && !filledNames().includes('name')}>
            <p class="muted">Text on it. Tap one to use it as the name:</p>
            <div class="chips">
              <For each={found().lines}>
                {(line) => (
                  <button type="button" class="chip" onClick={() => setName(line.slice(0, MAX_NAME))}>
                    {line}
                  </button>
                )}
              </For>
            </div>
          </Show>
          <More>
            <p>
              The photo is read on this device and goes nowhere. The first time, the app downloads the reader, about 10
              MB, from the same place the app itself came from.
            </p>
            <p>
              It looks for a maker's name, a model number and what the tool is called, and gets some of them wrong.
              Small, worn or shiny print is often missed: take the label close up and straight on. It only fills in
              boxes you have left empty.
            </p>
          </More>
        </div>
      </Show>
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
