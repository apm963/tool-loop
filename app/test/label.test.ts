import { describe, expect, it } from 'vitest';
import { legibility, nearly, suggest, type ReadLine } from '../src/label/parse';
import fixtures from './fixtures/labels.json';

/**
 * Text read by the on-device reader from 24 real photos of tools and their
 * labels, taken around a house and garage in ordinary light. The photos are
 * not in the repository; this is what the reader made of each, misreadings
 * included, except that the digits of serial numbers and other long numbers
 * have been changed. The rules were tuned against these, so they show what the rules
 * do, not how well they will do on photos they have never seen.
 */
const read = (photo: string): ReadLine[] =>
  (fixtures as unknown as Record<string, [string, number, number, number, number, number][]>)[photo]!.map(
    ([text, confidence, x, y, width, height]) => ({ text, confidence, x, y, width, height }),
  );

const line = (text: string, more: Partial<ReadLine> = {}): ReadLine => ({
  text,
  confidence: 95,
  x: 100,
  y: 100,
  width: 400,
  height: 40,
  ...more,
});

describe('real labels', () => {
  // What each label says, as far as the reader could tell. Blank where it found nothing it trusts.
  it.each([
    ['27', 'a drill, from the side', { make: 'DeWalt' }],
    ['28', 'a drill nameplate', { make: 'DeWalt', model: 'DCD780', name: 'Cordless drill driver', category: 'Drills & drivers' }],
    // The plate says "impact driver" in print too small to survive.
    ['29', 'an impact driver nameplate', { make: 'DeWalt', model: 'DCF885' }],
    ['30', 'a pry bar sleeve', { make: 'Pittsburgh', name: '15" flat pry bar', category: 'Hand tools' }],
    ['31', 'a box with only a part number', { model: '54HN89' }],
    ['32', 'the back of a laser level', { make: 'Huepar' }],
    ['33', 'the front of a laser level', { make: 'Huepar', model: 'HP-603CG' }],
    // Nothing on it but a serial number and a standard, neither of which is a model.
    ['34', 'the back of a multimeter', {}],
    ['35', 'a crimping set case', { make: 'Someline', name: 'Crimping Tool Set', category: 'Hand tools' }],
    ['36', 'a shop vacuum plate', { make: 'Ridgid', model: 'HD12000', name: 'Wet/dry vacs', category: 'Cleaning' }],
    ['37', 'a saw label, photographed sideways', { make: 'Dualsaw', model: 'CS450' }],
    ['38', 'a compressor rating plate', { model: '62380' }],
    ['39', 'a blower plate, sideways and worn', { make: 'DeWalt', model: 'DCBL722', name: 'Blower', category: 'Garden' }],
    ['40', 'a circular saw plate, sideways', { make: 'DeWalt', model: 'DCS393', name: 'Cordless circular saw', category: 'Cutting & saws' }],
    ['41', 'a mower label', { make: 'Greenworks', model: 'MO60L516', name: 'Hand pushed cordless lawn mower', category: 'Lawn care' }],
    ['42', 'a router plate', { make: 'DeWalt', model: 'DW621', name: '2HP router', category: 'Woodworking' }],
    ['43', 'a torque wrench case', { make: 'Pittsburgh', name: '1/2" Drive Click-Type Torque Wrench', category: 'Hand tools' }],
    // Large outline lettering on a translucent bottle: the reader sees no text at all.
    ['44', 'a sprayer bottle', {}],
    ['45', 'a ladder, lettering running up it', { make: 'Little Giant' }],
    ['46', 'a pressure washer plate', { make: 'Sun Joe', model: 'SPX3000MAX' }],
    // "Cordless oscillating multi-tool" comes out as one unreadable word.
    ['47', 'a multi-tool plate', { make: 'DeWalt', model: 'DCS356' }],
    // A small, glossy plate. Everything on it is misread, and nothing is offered.
    ['48', 'a worklight plate', {}],
    ['49', 'an expansion tool case', { make: 'Saker', model: 'SD-F1960', name: 'Tube expansion tool kit', category: 'Hand tools' }],
    ['50', 'a block plane card', { make: 'Buck Bros', name: '6-1/2" block plane', category: 'Woodworking' }],
  ])('photo %s, %s', (photo, _what, expected) => {
    const { lines, ...found } = suggest(read(photo));
    expect(found).toEqual(expected);
    expect(lines.length).toBeLessThanOrEqual(6);
  });

  it('offers something for 21 of the 24, and nothing it has to be talked out of', () => {
    const useful = Object.keys(fixtures).filter((photo) => {
      const { make, model, name } = suggest(read(photo));
      return make ?? model ?? name;
    });
    expect(useful).toHaveLength(21);
  });
});

describe('make', () => {
  it('finds a known maker however the label spells or spaces it, and through one misread letter', () => {
    expect(suggest([line('DEWALT')]).make).toBe('DeWalt');
    expect(suggest([line('wWw.DEWALT.com')]).make).toBe('DeWalt');
    expect(suggest([line('PITISBURGH')]).make).toBe('Pittsburgh');
    expect(suggest([line('Huepor')]).make).toBe('Huepar');
    expect(suggest([line('BLACK & DECKER (U.S.) INC.')]).make).toBe('Black+Decker');
    expect(suggest([line('Snow Joe, LLC')]).make).toBe('Sun Joe');
  });

  it('needs a short name to stand as a word of its own', () => {
    expect(suggest([line('HDX')]).make).toBe('HDX');
    expect(suggest([line('SHDXQ')]).make).toBeUndefined();
    expect(suggest([line('HDX', { confidence: 60 })]).make).toBeUndefined();
  });

  it('prefers the name printed largest', () => {
    const lines = [line('BLACK & DECKER (U.S.) INC', { height: 12, y: 300 }), line('MAKITA', { height: 80 })];
    expect(suggest(lines).make).toBe('Makita');
  });

  it('takes an unknown maker from a web address, or from a clear word the label repeats', () => {
    expect(suggest([line('www.acmetools.com')]).make).toBe('Acme');
    expect(suggest([line('support@gmail.com')]).make).toBeUndefined();
    const repeated = [line('ZORBLAT'), line('ZORBLAT PEX', { y: 400 })];
    expect(suggest(repeated).make).toBe('Zorblat');
    expect(suggest([line('ZORBLAT', { confidence: 92 })]).make).toBeUndefined();
    // Read twice from the same spot is not a repeat.
    expect(suggest([line('ZORBLAT', { confidence: 92 }), line('ZORBLAT°', { confidence: 92, x: 102 })]).make).toBeUndefined();
  });

  it('is not fooled by warnings and other words labels are full of', () => {
    for (const word of ['AWARNING', 'CAUTION', 'LISTED', 'HOUSEHOLD', 'BLOWER']) {
      expect(suggest([line(word, { confidence: 99 }), line(`${word} again`, { y: 400 })]).make).toBeUndefined();
    }
  });

  it('knows a DeWalt by its model number when the name is nowhere legible', () => {
    expect(suggest([line('DCS356 TYPE 2')])).toMatchObject({ make: 'DeWalt', model: 'DCS356' });
    expect(suggest([line('XCS356 TYPE 2')]).make).toBeUndefined();
  });
});

describe('model', () => {
  it('rejoins a model the reader split, and takes the one announced as such over a more prominent one', () => {
    expect(suggest([line('DCD 780 1/2" (13mm)')]).model).toBe('DCD780');
    expect(suggest([line('DW 621 2HP ROUTER')]).model).toBe('DW621');
    expect(suggest([line('XR2000B', { height: 90 }), line('MOD: CS450', { y: 300 })]).model).toBe('CS450');
    expect(suggest([line('Model/Modelo/Modèle'), line('SPX3000MAX', { y: 150 })]).model).toBe('SPX3000MAX');
    expect(suggest([line('ITEM 62380')]).model).toBe('62380');
    expect(suggest([line('ITEM62380')]).model).toBe('62380');
  });

  it.each([
    ['a voltage', '20V MAX'],
    ['a rating', '120-150PSI'],
    ['a measurement', '165mm blade'],
    ['a serial number', 'S/N 24257R011897'],
    ['a serial number run together', 'B/N:US03537D19'],
    ['a standard', 'EN 61010-2-030'],
    ['an approval file', 'LISTED E43484'],
    ['a wire gauge', 'AWG24-10'],
    ['a range', 'A WG 24-10'],
    ['a postcode', 'TOWSON, MD 21286 U.S.A.'],
    ['a postcode run together', 'Millbury, MAO1527'],
    ['a bare number', '63882'],
    ['a short misreading', 'W7M0'],
    ['a figure with a unit letter', '0472N'],
    ['a barcode fragment', 'L76812'],
    ['a model number lost in a sentence', 'use only with DCB205 batteries and chargers as listed'],
  ])('does not mistake %s for a model', (_what, text) => {
    expect(suggest([line(text)]).model).toBeUndefined();
  });
});

describe('name', () => {
  it('takes the line that says what the tool is, without the make, model or voltage', () => {
    expect(suggest([line('RIDGID WET/DRY VACS')]).name).toBe('Wet/dry vacs');
    expect(suggest([line('60V == HAND PUSHED CORDLESS LAWN MOWER')]).name).toBe('Hand pushed cordless lawn mower');
    expect(suggest([line('D W 621 2HP ROUTER')])).toMatchObject({ model: 'DW621', name: '2HP router' });
    expect(suggest([line('Click-Type Torque Wrench')]).name).toBe('Click-Type Torque Wrench');
  });

  it('separates words the reader ran together, and drops accents it imagined', () => {
    expect(suggest([line('cORDLESS DRILLDRIVER')]).name).toBe('Cordless drill driver');
    expect(suggest([line('CORDLESS DRÍLL DRIVER')]).name).toBe('Cordless drill driver');
    expect(suggest([line('6-1/2"BLOCK PLANE')]).name).toBe('6-1/2" block plane');
  });

  it('joins a name set over several lines, but not with a line elsewhere on the label', () => {
    const stacked = [line('Crimping', { y: 100, height: 60 }), line('Tool Set', { y: 170, height: 70 })];
    expect(suggest(stacked).name).toBe('Crimping Tool Set');
    const apart = [line('Crimping', { y: 100, height: 60, x: 900, width: 200 }), line('Tool Set', { y: 600, height: 70 })];
    expect(suggest(apart).name).toBe('Tool Set');
  });

  it('suggests a category from what the tool is', () => {
    expect(suggest([line('CORDLESS CIRCULAR SAW')]).category).toBe('Cutting & saws');
    expect(suggest([line('OSCILLATING MULTI-TOOL')]).category).toBe('Power tools');
    expect(suggest([line('WORKLIGHT')])).toMatchObject({ name: 'Worklight', category: 'Lighting' });
  });

  it.each([
    ['a warning', 'ALWAYS USE PROPER EYE PROTECTION WITH THIS TOOL'],
    ['a company name', 'DEWALT INDUSTRIAL TOOL CO'],
    ['a rating', '120 VAC/60 Hz/11.5A'],
    ['small print that mentions a tool', 'Bateries.aiways dewper eneatrae tool CON towsonmpz'],
    ['a doubtful reading', 'CORDLESS DRILL'],
  ])('does not take %s for the name', (what, text) => {
    expect(suggest([line(text, what === 'a doubtful reading' ? { confidence: 40 } : {})]).name).toBeUndefined();
  });
});

describe('the rest', () => {
  it('lists other legible lines, most prominent first, without repeats, rereadings, warnings or long sentences', () => {
    const { lines } = suggest([
      line('small', { height: 10, y: 500 }),
      line('BIG TEXI', { height: 88, confidence: 70 }),
      line('AWARNING', { height: 95, y: 1000 }),
      line('BIG TEXT', { height: 90 }),
      line('Big  text!', { height: 80, y: 300 }),
      line('WARNING: read the manual', { height: 99, y: 700 }),
      line('x'.repeat(61), { y: 800 }),
      line('??', { y: 900 }),
    ]);
    expect(lines).toEqual(['BIG TEXT', 'small']);
  });

  it('makes nothing of nothing', () => {
    expect(suggest([])).toEqual({ lines: [] });
  });

  it('counts only text it is fairly sure of as legible', () => {
    expect(legibility([line('DEWALT'), line('garbage', { confidence: 60 })])).toBeCloseTo(5.7);
  });

  it('compares words allowing one slip', () => {
    expect(nearly('dewat', 'dewalt')).toBe(true);
    expect(nearly('huepor', 'huepar')).toBe(true);
    expect(nearly('dewalt', 'dewalt')).toBe(true);
    expect(nearly('dwat', 'dewalt')).toBe(false);
    expect(nearly('makita', 'metabo')).toBe(false);
  });
});
