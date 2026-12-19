import type { Listing, ToolDetails, ToolView } from '@toolloop/core';
import { createSignal, For, Show } from 'solid-js';

// Mirrors the limits in core's event schema, so the browser stops over-long input before signing does.
const MAX_NAME = 100;
const MAX_CATEGORY = 40;
const MAX_NOTES = 500;
const MAX_MAKE = 40;
const MAX_MODEL = 60;

export function ToolForm(props: {
  /** Categories to suggest. Anything else may still be typed. */
  categories: string[];
  /** Present when editing. Editing also offers the listing choice. */
  initial?: ToolView;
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
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!name().trim()) return setError('Give the tool a name.');
    setBusy(true);
    setError('');
    try {
      const photo = props.initial?.photo;
      await props.onSubmit({
        name: name(),
        category: category(),
        make: make(),
        model: model(),
        notes: notes(),
        listing: listing(),
        ...(photo ? { photo } : {}),
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit}>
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
          <For each={props.categories}>{(label) => <option value={label} />}</For>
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
      <Show when={props.initial}>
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
  );
}
