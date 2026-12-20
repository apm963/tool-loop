import { BRANDS, CATEGORY_OF, HEAD_WORDS, TOOL_WORDS } from './words';

const BRAND_WORDS: ReadonlySet<string> = new Set(BRANDS.flat().flatMap((name) => name.toLowerCase().split(/[^a-z]+/)));

/** One piece of text found in a photo. */
export interface ReadLine {
  text: string;
  /** 0 to 100: how sure the reader is of the text. */
  confidence: number;
  /** Where it is, in pixels of the full photo turned the way the text reads. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What a label seems to say about a tool. Every part is a guess for the user to check. */
export interface LabelSuggestion {
  make?: string;
  model?: string;
  name?: string;
  category?: string;
  /** Other legible lines, most prominent first, for the user to pick from. */
  lines: string[];
}

const MIN_CONFIDENCE = 55;

const alnum = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
const words = (text: string) => text.split(/[^A-Za-z0-9'"/.-]+/).filter(Boolean);

/** How much a line stands out: big, confident text is what a label is about. */
const weight = (line: ReadLine) => line.height * (line.confidence / 100);

/** True if two strings differ by at most one inserted, dropped or changed character. */
export function nearly(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  const rest = short.length === long.length ? i + 1 : i;
  return short.slice(rest) === long.slice(i + 1);
}

/** Warnings and small print: sentences, not names. */
const PROSE =
  /\b(warning|caution|danger|risk|injury|read|manual|must|use|only|always|wear|never|do not|inc|llc|co|ltd|remove|prevent|avoid|keep|ensure|conforms|certified|made in|service|call|warranty|search|thank|contact|instruction|advertencia|avertissement|lesiones|riesgo)\b/i;

const SPEC = /^[\d./x-]+("|'|v|vac|vdc|a|ah|mah|hz|w|kw|mm|cm|m|in|ft|psi|rpm|ipm|opm|hp|php|awg|kg|lb|lbs|oz|gpm|scfm|cfm|mph|max|x|pc|pcs)*$/i;
/** A figure with its unit: never the digits of a model number. */
const MEASURE = /^[\d./x-]+(v|vac|vdc|a|ah|mah|hz|w|kw|mm|cm|m|in|ft|psi|rpm|ipm|opm|hp|awg|kg|lb|lbs|oz|gpm|scfm|cfm|mph)+$/i;
const NOT_A_PREFIX = /^(type|mod|model|modelo|ser|serial|sn|no|max|min|rpm|ipm|psi|std|csa|ul|en|iec|ansi|iso|item|awg|hz|vac|amp|upc|us|usa|and|the|for|with|din)$/i;
const SERIAL_BEFORE = /^(s\/?n|ser|serial|b\/?n|lot|date|upc|no|n°|std|en|iec|ul|csa|ansi|iso|listed|type)[.:]*$/i;
const MODEL_BEFORE = /^(mod|model|modelo|mod[eè]le|item|sku|cat|ref)[.:#/]*$/i;

interface Candidate {
  value: string;
  score: number;
}

function brandIn(lines: ReadLine[]): string | undefined {
  let best: Candidate | undefined;
  const offer = (value: string, score: number) => {
    if (!best || score > best.score) best = { value, score };
  };
  for (const line of lines) {
    const joined = alnum(line.text);
    const tokens = words(line.text).map(alnum).filter(Boolean);
    // Adjacent words too, for names in two words.
    const pairs = tokens.slice(1).map((token, i) => tokens[i]! + token);
    for (const [name, ...aliases] of BRANDS) {
      for (const needle of [name!, ...aliases].map(alnum)) {
        if (needle.length >= 5 ? joined.includes(needle) : tokens.includes(needle) && line.confidence >= 70) {
          offer(name!, weight(line) * 2);
        } else if (needle.length >= 6 && [...tokens, ...pairs].some((token) => token.length >= 5 && nearly(token, needle))) {
          offer(name!, weight(line));
        }
      }
    }
  }
  if (best) return best.value;
  // A name not on the list may still give itself away in a web or email address.
  for (const line of [...lines].sort((a, b) => weight(b) - weight(a))) {
    const site = /(?:www\.|@)([a-z0-9-]{4,})\.(?:com|net|org|co|de|ca)\b/i.exec(line.text.replace(/\s+/g, ''));
    const found = site?.[1]?.replace(/tools?$/i, '');
    if (found && !/^(amazon|google|gmail|facebook|youtube|support|info)$/i.test(found)) {
      return found[0]!.toUpperCase() + found.slice(1).toLowerCase();
    }
  }
  // Failing that: a word in capitals, standing alone and printed clearly, that the
  // label repeats elsewhere. Makers put their name on things more than once.
  for (const line of [...lines].sort((a, b) => weight(b) - weight(a))) {
    const word = /^[A-Z]{4,12}$/.exec(line.text.replace(/[^A-Za-z]+$/, ''))?.[0];
    if (!word || line.confidence < 90 || TOOL_WORDS.has(word.toLowerCase()) || PROSE.test(word) || COMMON.test(word)) continue;
    // A warning triangle reads as a letter stuck to the front of the word.
    if (/warning|caution|danger/i.test(word)) continue;
    const elsewhere = lines.some((other) => !overlaps(other, line) && alnum(other.text).includes(word.toLowerCase()));
    // Or prints once, large and unmistakable.
    const prominent = line.confidence >= 97 && weight(line) >= 0.4 * Math.max(...lines.map(weight));
    if (elsewhere || prominent) return word[0] + word.slice(1).toLowerCase();
  }
  return undefined;
}

/** Words in capitals that labels are full of and that are nobody's name. */
const COMMON = /^(type|model|listed|household|professional|heavy|duty|made|china|mexico|usa|volts?|input|output|serial|patent|pending|lifetime|multi|max|item|class|laser|caution)$/i;

/** True if two boxes are largely the same patch of the photo: one piece of text, read twice. */
function overlaps(a: ReadLine, b: ReadLine): boolean {
  const across = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const down = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return across > 0 && down > 0 && across * down > 0.3 * Math.min(a.width * a.height, b.width * b.height);
}

function modelIn(lines: ReadLine[]): string | undefined {
  let best: Candidate | undefined;
  lines.forEach((line, index) => {
    // Single capitals the reader spaced out ("D W 621") belong together.
    const tokens = line.text
      .replace(/\b([A-Z]) (?=[A-Z]\b)/g, '$1')
      .split(/[\s:;,()]+/)
      .filter(Boolean);
    // A line that is only the word "Model" labels whatever is printed next.
    const labelled = index > 0 && /^(mod|model)[a-zèé/]*[.:]?$/i.test(lines[index - 1]!.text.trim().split(/\s/)[0] ?? '');
    for (let i = 0; i < tokens.length; i++) {
      let token = tokens[i]!.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
      const before = tokens[i - 1] ?? '';
      // "DCD 780": letters, a gap the reader invented, then digits.
      const next = tokens[i + 1]?.replace(/[^A-Za-z0-9-]+$/g, '') ?? '';
      let joinedNext = false;
      // Two letters and five digits is the end of an American address, not a model.
      const postcode = /^[A-Za-z]{2}$/.test(token) && /^\d{5}$/.test(next);
      if (/^[A-Za-z]{1,4}$/.test(token) && !NOT_A_PREFIX.test(token) && /^\d[A-Za-z0-9-]{2,9}$/.test(next) && !MEASURE.test(next) && !/^\d+-\d+$/.test(next) && !postcode) {
        token += next;
        joinedNext = true;
      }
      // "ITEM62380": the word that announces the number, run into it.
      const announced = /^(item|model|mod)[.:#]?(?=\d)/i.exec(token);
      if (announced) token = token.slice(announced[0].length);
      const asked = announced !== null || MODEL_BEFORE.test(before) || (labelled && i === 0);
      const shaped =
        /^[A-Za-z0-9-]{4,14}$/.test(token) &&
        /[A-Za-z]/.test(token) &&
        (token.match(/\d/g)?.length ?? 0) >= 2 &&
        // Ending in lowercase letters, it is a measurement ("165mm"), not a model.
        !/[a-z]{2}$/.test(token);
      const numbered = asked && /^\d{4,8}$/.test(token);
      if (!(shaped || numbered) || (!asked && SPEC.test(token)) || SERIAL_BEFORE.test(before)) continue;
      // "MA 01527", read without its space.
      if (!asked && /^[A-Za-z]{2}[Oo0]\d{4}$/.test(token)) continue;
      // Model numbers sit in short lines. In a sentence, it is a postcode or a part of an address.
      if (!asked && tokens.length > 6) continue;
      // Short and with few digits, it is as likely a misreading as a model.
      if (!asked && (token.length < 5 || (token.match(/\d/g)?.length ?? 0) < 3)) continue;
      // Standards, approval files and long serial numbers look like models but are not.
      if (/^(en|iec|ul|csa|iso|ansi|din|c22|e\d{5}|awg|rpm|psi|max|min|type|ser|std|batt)/i.test(token) && !asked) continue;
      if ((token.match(/\d/g)?.length ?? 0) >= 8) continue;
      // A number with a letter or two after it is a measurement; one letter and a long number, a code.
      if (!asked && (/^\d+[A-Za-z]{1,2}$/.test(token) || /^[A-Za-z]\d{5,}$/.test(token))) continue;
      const first = i === 0 ? 1.5 : 1;
      const score = (asked ? 1000 : 0) + weight(line) * first * (line.confidence >= 80 ? 1 : 0.7);
      if (!best || score > best.score) best = { value: token.toUpperCase(), score };
      if (joinedNext) i++;
    }
  });
  return best?.value;
}

/** Splits words the reader ran together ("DRILLDRIVER"), when both halves are words tools are called. */
function unglue(word: string): string {
  const lower = word.toLowerCase();
  if (TOOL_WORDS.has(lower) || !/^[a-z]{6,}$/i.test(word)) return word;
  for (let i = 3; i <= lower.length - 3; i++) {
    if (TOOL_WORDS.has(lower.slice(0, i)) && TOOL_WORDS.has(lower.slice(i))) return `${word.slice(0, i)} ${word.slice(i)}`;
  }
  return word;
}

const headOf = (text: string): string | undefined =>
  text
    .toLowerCase()
    .split(/[^a-z]+/)
    .reverse()
    .find((word) => HEAD_WORDS.has(word) || HEAD_WORDS.has(word.replace(/s$/, '')));

function nameIn(lines: ReadLine[], make: string | undefined, model: string | undefined): { name: string; head: string } | undefined {
  const tidy = (text: string) => text.split(/\s+/).map(unglue).join(' ');
  // A name is made of words tools are called by. Small print that happens to
  // contain "tool" or "saw" is mostly other words, or not words at all.
  const plain = (text: string) => {
    const all = tidy(text).toLowerCase().split(/[^a-z]+/).filter((word) => word.length >= 3);
    const known = all.filter((word) => TOOL_WORDS.has(word) || TOOL_WORDS.has(word.replace(/s$/, '')) || BRAND_WORDS.has(word));
    const figures = text.replace(/[^0-9]/g, '').length / Math.max(1, alnum(text).length);
    // Mostly figures, it is a rating ("120 VAC/60 Hz"), whatever words it contains.
    return all.length > 0 && known.length * 2 >= all.length && figures <= 0.3;
  };
  const usable = (line: ReadLine) =>
    line.confidence >= MIN_CONFIDENCE && !PROSE.test(line.text) && words(line.text).length <= 7 && plain(line.text);
  let best: { index: number; text: string; head: string; score: number } | undefined;
  lines.forEach((line, index) => {
    if (!usable(line)) return;
    const text = tidy(line.text);
    const head = headOf(text);
    if (!head) return;
    const score = weight(line);
    if (!best || score > best.score) best = { index, text, head, score };
  });
  if (!best) return undefined;

  // A name often runs over two or three lines ("Crimping" / "Tool Set"). Take in
  // the lines stacked directly above it, if they are set in much the same size.
  let text = best.text;
  let top = lines[best.index]!;
  for (let taken = 0; taken < 2; taken++) {
    const above = lines
      .filter((line) => {
        const gap = top.y - (line.y + line.height);
        const overlap = Math.min(line.x + line.width, top.x + top.width) - Math.max(line.x, top.x);
        const alike = line.height / top.height > 0.55 && line.height / top.height < 1.8;
        return line !== top && usable(line) && alike && gap > -top.height * 0.3 && gap < top.height * 1.2 && overlap > 0;
      })
      .sort((a, b) => b.y - a.y)[0];
    if (!above || !/[A-Za-z]{3}/.test(above.text) || words(text).length + words(above.text).length > 8) break;
    text = `${tidy(above.text)} ${text}`;
    top = above;
  }

  const drop = new Set(make ? [alnum(make), ...words(make).map(alnum)] : []);
  let parts = text
    .replace(/[=~_|•·*®™©]+/g, ' ')
    .replace(/(["'])(?=[A-Za-z])/g, '$1 ')
    .split(/\s+/)
    .filter((word) => alnum(word));
  // The model number, however the reader spaced it ("D W 621"), is not part of the name.
  if (model) {
    const target = alnum(model);
    for (let from = 0; from < parts.length; from++) {
      let run = '';
      for (let to = from; to < parts.length && target.startsWith(run + alnum(parts[to]!)); to++) {
        run += alnum(parts[to]!);
        if (run === target) parts = [...parts.slice(0, from), ...parts.slice(to + 1)];
      }
    }
  }
  // Voltages and the like lead many nameplate lines; sizes ("15"", "1/2"") are part of the name.
  const kept = parts.filter((word) => !drop.has(alnum(word)) && !/^\d+(\.\d+)?(v|vac|vdc|hz|a|ah|w)(max)?$/i.test(word));
  if (kept.length === 0) return undefined;
  const name = kept
    .join(' ')
    .replace(/\s+"/g, '"')
    .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9"')]+$/g, '');
  // Labels shout. Keep short all-capital words that are probably abbreviations (HP, PEX).
  const capitals = name.replace(/[^A-Z]/g, '').length;
  const cased = capitals < name.replace(/[^A-Za-z]/g, '').length * 0.7
    ? name
    : name.toUpperCase().replace(/[A-Z][A-Z'-]+/g, (word, at: number) =>
        word.length <= 3 && !TOOL_WORDS.has(word.toLowerCase()) ? word : at === 0 ? word[0] + word.slice(1).toLowerCase() : word.toLowerCase(),
      );
  return { name: cased[0]!.toUpperCase() + cased.slice(1), head: best.head };
}

/** Works out what a tool's label says about it from the text read off a photo. Pure, and never certain. */
export function suggest(read: ReadLine[]): LabelSuggestion {
  const lines = read
    // Accents the reader imagines on capital letters ("DRÍLL") are dropped along with real ones.
    .map((line) => ({ ...line, text: line.text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim() }))
    .filter((line) => line.confidence >= MIN_CONFIDENCE && /[A-Za-z0-9]{2}/.test(line.text))
    .sort((a, b) => a.y - b.y || a.x - b.x);

  let make = brandIn(lines);
  const model = modelIn(lines);
  // DeWalt nameplates rarely print the name large, but their model numbers are unmistakable.
  if (!make && model && /^D(W|C[A-Z]{1,2})\d{3}/.test(model)) make = 'DeWalt';
  const named = nameIn(lines, make, model);
  const category = named && CATEGORY_OF[named.head.replace(/s$/, '')];

  // The same patch of the label is often read more than once, a little differently
  // each time. Keep the surest reading of each, then the most prominent few.
  const seen = new Set<string>();
  const kept: ReadLine[] = [];
  for (const line of [...lines].sort((a, b) => b.confidence - a.confidence)) {
    const key = alnum(line.text);
    const dull = key.length < 4 || line.text.length > 60 || PROSE.test(line.text) || /warning|caution|danger/i.test(line.text);
    if (dull || seen.has(key) || kept.some((other) => overlaps(other, line))) continue;
    seen.add(key);
    kept.push(line);
  }
  const others = kept
    .sort((a, b) => weight(b) - weight(a))
    .map((line) => line.text)
    .slice(0, 6);

  return {
    ...(make ? { make } : {}),
    ...(model ? { model } : {}),
    ...(named ? { name: named.name } : {}),
    ...(category ? { category } : {}),
    lines: others,
  };
}

/** How much legible text a set of lines holds: used to tell which way up a photo is. */
export function legibility(lines: ReadLine[]): number {
  return lines.reduce((sum, line) => sum + (line.confidence >= 70 ? alnum(line.text).length * (line.confidence / 100) : 0), 0);
}
