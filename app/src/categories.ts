/**
 * Categories are free text: people can type anything. These are offered as
 * suggestions so that a group tends to land on the same words.
 */
export const SUGGESTED_CATEGORIES = [
  'Automotive',
  'Bike',
  'Camping & outdoors',
  'Cleaning',
  'Clamps & vices',
  'Concrete & masonry',
  'Cutting & saws',
  'Drills & drivers',
  'Electrical',
  'Fasteners & fixings',
  'Flooring & tiling',
  'Garden',
  'Hand tools',
  'Heating & cooling',
  'Kitchen',
  'Ladders & access',
  'Lawn care',
  'Lifting & moving',
  'Lighting',
  'Measuring & layout',
  'Metalwork & welding',
  'Painting & decorating',
  'Party & events',
  'Plumbing',
  'Power tools',
  'Pressure washing',
  'Safety gear',
  'Sanding & finishing',
  'Sewing & craft',
  'Snow & ice',
  'Sports & games',
  'Storage & transport',
  'Tech & electronics',
  'Trailers & towing',
  'Tree & hedge',
  'Woodworking',
];

/** Trims and collapses runs of spaces, keeping the capitalisation as typed. */
export function tidyCategory(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

/** What two categories are compared by: "power tools", " Power  Tools " and "POWER TOOLS" are one category. */
export function categoryKey(text: string): string {
  return tidyCategory(text).toLocaleLowerCase();
}

/**
 * Chooses one spelling to show for each category. A suggested category keeps
 * its suggested spelling. Otherwise the spelling used on the most tools wins,
 * with ties broken alphabetically so every device picks the same one.
 */
export function categoryLabels(inUse: Iterable<string>): Map<string, string> {
  const counts = new Map<string, Map<string, number>>();
  for (const raw of inUse) {
    const spelling = tidyCategory(raw);
    if (!spelling) continue;
    const spellings = counts.get(categoryKey(spelling)) ?? new Map<string, number>();
    spellings.set(spelling, (spellings.get(spelling) ?? 0) + 1);
    counts.set(categoryKey(spelling), spellings);
  }
  const labels = new Map<string, string>();
  for (const [key, spellings] of counts) {
    const [best] = [...spellings].sort(([a, countA], [b, countB]) => countB - countA || (a < b ? -1 : 1));
    labels.set(key, best![0]);
  }
  for (const suggested of SUGGESTED_CATEGORIES) labels.set(categoryKey(suggested), suggested);
  return labels;
}
