import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildConceptMap,
  buildVocabFlashcards,
  canSendBookToExternalAi,
  clearStudyCache,
  explainPassageLocally,
  generateCitedQuiz,
  generateExtractiveRecap,
  getExternalAiStudyConsent,
  setExternalAiStudyConsent,
  sliceSectionsToBoundary,
} from '@/services/study/localStudy';

const SECTIONS = [
  {
    sectionIndex: 0,
    text: 'Nigeria achieved fiscal consolidation through transparent Treasury Single Account reforms.',
  },
  {
    sectionIndex: 1,
    text: 'Subsidy removals redirected billions toward infrastructure and social protection programs.',
  },
  {
    sectionIndex: 2,
    text: 'SPOILER FINAL REVEAL: The hidden audit recovered every misallocated fund completely.',
  },
];

describe('localStudy service', () => {
  afterEach(() => {
    clearStudyCache('study-book-1');
    setExternalAiStudyConsent(false);
    vi.restoreAllMocks();
  });

  it('enforces spoiler boundaries across recap, quiz, and concept maps with cited quotes', () => {
    const boundary = { maxSectionIndex: 1 };
    const bounded = sliceSectionsToBoundary(SECTIONS, boundary);
    expect(bounded).toHaveLength(2);
    expect(bounded.map((s) => s.text).join(' ')).not.toContain('SPOILER FINAL REVEAL');

    const recap = generateExtractiveRecap(SECTIONS, boundary);
    expect(recap.length).toBeGreaterThan(0);
    for (const point of recap) {
      expect(point.sectionIndex).toBeLessThanOrEqual(1);
      expect(point.quote).not.toContain('SPOILER FINAL REVEAL');
    }

    const quiz = generateCitedQuiz(SECTIONS, boundary);
    expect(quiz.length).toBeGreaterThan(0);
    for (const item of quiz) {
      expect(item.supportingQuote.length).toBeGreaterThan(10);
      expect(item.supportingQuote).not.toContain('SPOILER FINAL REVEAL');
    }

    const concepts = buildConceptMap(SECTIONS, boundary);
    expect(concepts.nodes.length).toBeGreaterThan(0);
    expect(concepts.edges.every((e) => e.sectionIndex <= 1)).toBe(true);
  });

  it('links passage explanations to local vocab and enforces strict separate AI consent', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const explain = explainPassageLocally(SECTIONS[0]!.text, [
      { term: 'Treasury Single Account', definition: 'Unified government revenue account.' },
    ]);
    expect(explain.matchedTerms).toHaveLength(1);
    expect(explain.matchedTerms[0]!.term).toBe('Treasury Single Account');

    const cards = buildVocabFlashcards([
      { term: 'Consolidation', definition: 'Combining fiscal accounts' },
    ]);
    expect(cards).toHaveLength(1);

    // Selecting Edge TTS never authorizes external AI study uploads
    expect(
      canSendBookToExternalAi({
        externalAiStudyConsent: getExternalAiStudyConsent(),
        selectedVoiceEngine: 'edge-tts',
        online: true,
      }),
    ).toBe(false);

    setExternalAiStudyConsent(true);
    expect(
      canSendBookToExternalAi({
        externalAiStudyConsent: getExternalAiStudyConsent(),
        selectedVoiceEngine: 'kokoro',
        online: false,
      }),
    ).toBe(false);
    expect(
      canSendBookToExternalAi({
        externalAiStudyConsent: getExternalAiStudyConsent(),
        selectedVoiceEngine: 'kokoro',
        online: true,
      }),
    ).toBe(true);

    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
