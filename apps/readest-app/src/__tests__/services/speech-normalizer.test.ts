// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  applyTTSPronunciationRules,
  detectPronunciationConflicts,
  normalizeForSpeech,
  normalizeSSMLForSpeech,
  preparePreviewText,
} from '@/services/tts/speechNormalizer';

describe('speechNormalizer', () => {
  it('converts year, decade, time, and calendar ranges cleanly', () => {
    expect(normalizeForSpeech('Between 2000-2007 growth accelerated.')).toBe(
      'Between 2000 to 2007 growth accelerated.',
    );
    expect(normalizeForSpeech('The 2000–2007 era transformed policy.')).toBe(
      'The 2000 to 2007 era transformed policy.',
    );
    expect(normalizeForSpeech('From 1999-04 and 1980s-1990s.')).toBe(
      'From 1999 to 2004 and 1980s to 1990s.',
    );
    expect(normalizeForSpeech('Meetings run Jan-Mar and Mon-Fri.')).toBe(
      'Meetings run January to March and Monday to Friday.',
    );
    expect(normalizeForSpeech('Office hours 9:00-17:00 or 8am-5pm.')).toBe(
      'Office hours 9:00 to 17:00 or 8am to 5pm.',
    );
  });

  it('converts page, percentage, and currency ranges while preserving negative numbers', () => {
    expect(normalizeForSpeech('See pp. 12-45 and p. 4-9.')).toBe(
      'See pages 12 to 45 and page 4 to 9.',
    );
    expect(normalizeForSpeech('Chapters 1-3 grew 10-15% annually.')).toBe(
      'Chapters 1 to 3 grew 10 to 15 percent annually.',
    );
    expect(normalizeForSpeech('Costs ranged $50-$100 and ₦5,000-₦10,000.')).toBe(
      'Costs ranged 50 to 100 dollars and 5,000 to 10,000 naira.',
    );
    expect(normalizeForSpeech('Debt dropped by $1.5B or $200M.')).toBe(
      'Debt dropped by 1.5 billion dollars or 200 million dollars.',
    );
    expect(normalizeForSpeech('Temperatures hit -5°C and x = -4.5.')).toBe(
      'Temperatures hit -5°C and x = -4.5.',
    );
  });

  it('expands abbreviations, scoped Roman numerals, and strips bare URLs', () => {
    expect(
      normalizeForSpeech('Reforms, e.g. debt relief, i.e. Paris Club, see Fig. 2, Vol. 3, et al.'),
    ).toBe(
      'Reforms, for example, debt relief, that is, Paris Club, see Figure 2, Volume 3, and others',
    );
    expect(normalizeForSpeech('I read Chapter IV about World War II — a turning point.')).toBe(
      'I read Chapter 4 about World War 2, a turning point.',
    );
    expect(normalizeForSpeech('Visit https://example.com/notes or www.example.org today.')).toBe(
      'Visit or today.',
    );
  });

  it('normalizes SSML text nodes while preserving XML tags and boundary spaces', () => {
    const ssml =
      '<speak xml:lang="en-US"><mark name="0"/>During 2000-2007 <mark name="1"/>see pp. 12-18.</speak>';
    expect(normalizeSSMLForSpeech(ssml)).toBe(
      '<speak xml:lang="en-US"><mark name="0"/>During 2000 to 2007 <mark name="1"/>see pages 12 to 18.</speak>',
    );
  });
});

describe('English pronunciation hints', () => {
  it('expands saint names, including OCR spacing and agency possessives', () => {
    expect(normalizeForSpeech("USAID's team flew to ST. Petersburg.", 'en-US')).toBe(
      "U S Aid's team flew to Saint Petersburg.",
    );
    expect(normalizeForSpeech('USAid visited St . Louis and St.Petersburg.')).toBe(
      'U S Aid visited Saint Louis and Saint Petersburg.',
    );
  });

  it('leaves street addresses, ordinals, unknown words and other languages alone', () => {
    const line = '1st St. Main St. The ST code and USAID2.';
    expect(normalizeForSpeech(line)).toBe(line);
    expect(normalizeForSpeech('St. Petersburg USAID', 'de-DE')).toBe('St. Petersburg USAID');
  });

  it('keeps SSML marks, language changes and structural boundaries intact', () => {
    const input =
      '<speak xml:lang="en"><mark name="USAID"/>St. <mark name="2"/>Petersburg and <lang xml:lang="fr">St. Louis USAID</lang> via USAID.</speak>';
    expect(normalizeSSMLForSpeech(input, 'fr')).toBe(
      input.replace('St.', 'Saint').replace('via USAID.', 'via U S Aid.'),
    );
    expect(normalizeSSMLForSpeech('<p>Main St.</p><p>Louis left.</p>')).toBe(
      '<p>Main St.</p><p>Louis left.</p>',
    );
  });
});

it('drops Unicode note markers while preserving simple powers and units', () => {
  expect(normalizeForSpeech('Builders¹ paid.² Keep x² and cm³.')).toBe(
    'Builders paid. Keep x² and cm³.',
  );
});

describe('ISO dates, non-English fidelity, and TTS pronunciation rules', () => {
  it('preserves ISO-8601 dates, negative temperatures, units, and French prose without English rewrites', () => {
    expect(
      normalizeForSpeech('Report dated 2024-03-15 recorded 5-10 kg at -5°C and 10^2 m².'),
    ).toBe('Report dated 2024-03-15 recorded 5 to 10 kg at -5°C and 10^2 m².');
    expect(normalizeForSpeech('Entre 2000-2007 à St. Petersburg et pp. 12-18.', 'fr-FR')).toBe(
      'Entre 2000-2007 à St. Petersburg et pp. 12-18.',
    );
  });

  it('applies onlyForTTS pronunciation rules with scope, language, whole-word, and preview parity', () => {
    const rules = [
      {
        id: 'lib-1',
        scope: 'library' as const,
        pattern: 'live',
        replacement: 'lyve',
        enabled: true,
        wholeWord: true,
        caseSensitive: false,
        onlyForTTS: true,
        order: 2,
      },
      {
        id: 'book-1',
        scope: 'book' as const,
        pattern: 'SQL',
        replacement: 'sequel',
        enabled: true,
        wholeWord: true,
        caseSensitive: true,
        onlyForTTS: true,
        lang: 'en',
        order: 1,
      },
      {
        id: 'disabled-1',
        scope: 'library' as const,
        pattern: 'olive',
        replacement: 'bad',
        enabled: false,
        onlyForTTS: true,
      },
    ];
    expect(preparePreviewText('Live SQL olive oil in 2000-2007.', 'en-US', rules)).toBe(
      'lyve sequel olive oil in 2000 to 2007.',
    );
    expect(applyTTSPronunciationRules('SQL in French', rules, 'fr-FR')).toBe('SQL in French');
    const conflicts = detectPronunciationConflicts([
      ...rules,
      {
        id: 'dup-1',
        scope: 'library',
        pattern: 'SQL',
        replacement: 'S Q L',
        enabled: true,
        onlyForTTS: true,
        lang: 'en',
      },
    ]);
    expect(conflicts).toHaveLength(1);
  });
});
