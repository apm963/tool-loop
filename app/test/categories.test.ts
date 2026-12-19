import { describe, expect, it } from 'vitest';
import { categoryKey, categoryLabels, SUGGESTED_CATEGORIES, tidyCategory } from '../src/categories';

describe('categories', () => {
  it('compares ignoring case and spacing, but keeps what was typed', () => {
    expect(tidyCategory('  Power   Tools ')).toBe('Power Tools');
    expect(categoryKey('  Power   Tools ')).toBe('power tools');
    expect(categoryKey('POWER TOOLS')).toBe(categoryKey('power tools'));
  });

  it('suggests a sizeable list with no duplicates, each short enough for the event format', () => {
    expect(SUGGESTED_CATEGORIES.length).toBeGreaterThanOrEqual(30);
    expect(new Set(SUGGESTED_CATEGORIES.map(categoryKey)).size).toBe(SUGGESTED_CATEGORIES.length);
    for (const c of SUGGESTED_CATEGORIES) expect(c.length).toBeLessThanOrEqual(40);
  });

  it('shows a suggested category in its suggested spelling, however people typed it', () => {
    const labels = categoryLabels(['power tools', 'POWER TOOLS', 'power tools']);
    expect(labels.get('power tools')).toBe('Power tools');
  });

  it('shows other categories in their most used spelling, alphabetical on a tie', () => {
    expect(categoryLabels(['beekeeping', 'Beekeeping', 'Beekeeping']).get('beekeeping')).toBe('Beekeeping');
    expect(categoryLabels(['beekeeping', 'Beekeeping']).get('beekeeping')).toBe('Beekeeping');
    expect(categoryLabels(['Beekeeping', 'beekeeping']).get('beekeeping')).toBe('Beekeeping');
  });

  it('ignores blanks and always includes the suggestions', () => {
    const labels = categoryLabels(['', '   ']);
    expect(labels.size).toBe(SUGGESTED_CATEGORIES.length);
  });
});
