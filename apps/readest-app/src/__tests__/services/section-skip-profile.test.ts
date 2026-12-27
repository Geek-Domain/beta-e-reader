import { describe, expect, it } from 'vitest';
import {
  findNextNonSkippedSection,
  matchSkippedSection,
  resolveAutoSkipRules,
} from '@/services/tts/sectionSkipProfile';

describe('sectionSkipProfile', () => {
  it('resolves Novel vs Academic vs Off presets accurately', () => {
    const novel = resolveAutoSkipRules('novel', 'academic');
    expect(novel.copyright).toBe(true);
    expect(novel.dedication).toBe(false);
    expect(novel.references).toBe(false);
    expect(novel.appendices).toBe(false);

    const academic = resolveAutoSkipRules('academic', 'novel');
    expect(academic.dedication).toBe(true);
    expect(academic.references).toBe(true);
    expect(academic.appendices).toBe(true);

    const autoAcademic = resolveAutoSkipRules('auto', 'academic');
    expect(autoAcademic.references).toBe(true);

    const off = resolveAutoSkipRules('off', 'academic');
    expect(Object.values(off).every((v) => v === false)).toBe(true);
  });

  it('matches front/back matter while protecting primary chapters', () => {
    const rules = resolveAutoSkipRules('academic', 'academic');
    expect(matchSkippedSection('Copyright', 'copyright.xhtml', rules)).toBe('copyright');
    expect(matchSkippedSection('Acknowledgements', 'ack.xhtml', rules)).toBe('acknowledgements');
    expect(matchSkippedSection('References', 'refs.xhtml', rules)).toBe('references');
    expect(matchSkippedSection('Appendix A', 'app-a.xhtml', rules)).toBe('appendices');
    expect(matchSkippedSection('Table of Contents', 'toc.xhtml', rules)).toBe('toc');
    expect(matchSkippedSection('Index', 'idx.xhtml', rules)).toBe('index');

    // Primary story/body chapters must never be falsely skipped.
    expect(matchSkippedSection('Chapter 1: References', 'ch1.xhtml', rules)).toBeNull();
    expect(matchSkippedSection('Prologue', 'prologue.xhtml', rules)).toBeNull();
    expect(matchSkippedSection('Introduction', 'intro.xhtml', rules)).toBeNull();
    expect(matchSkippedSection('Epilogue', 'epilogue.xhtml', rules)).toBeNull();
  });

  it('skips consecutive matched sections and guards against all-skipped loops', () => {
    const labels = [
      { title: 'Copyright' },
      { title: 'Table of Contents' },
      { title: 'Chapter 1' },
      { title: 'References' },
    ];
    const rules = resolveAutoSkipRules('academic', 'academic');
    expect(findNextNonSkippedSection(labels.length, (i) => labels[i]!, 0, 1, rules)).toBe(2);

    const allSkipped = [{ title: 'Copyright' }, { title: 'Index' }];
    expect(findNextNonSkippedSection(allSkipped.length, (i) => allSkipped[i]!, 0, 1, rules)).toBe(
      0,
    );
  });
});
