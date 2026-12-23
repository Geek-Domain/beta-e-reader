export interface StudySection {
  sectionIndex: number;
  title?: string;
  text: string;
}

export interface StudyVocabEntry {
  term: string;
  definition: string;
  note?: string;
}

export interface SpoilerBoundary {
  maxSectionIndex: number;
  maxCharOffset?: number;
}

export interface CitedRecapPoint {
  sectionIndex: number;
  quote: string;
}

export interface CitedQuizItem {
  id: string;
  question: string;
  answer: string;
  sectionIndex: number;
  supportingQuote: string;
}

export interface ConceptEdge {
  from: string;
  to: string;
  sectionIndex: number;
  supportingQuote: string;
}

export interface LocalExplanation {
  passageQuote: string;
  matchedTerms: Array<{ term: string; definition: string }>;
  summary: string;
}

const CONSENT_STORAGE_KEY = 'beta-e-reader:external-ai-study-consent:v1';
const STUDY_CACHE_PREFIX = 'beta-e-reader:local-study:v1:';

const STOP_WORDS = new Set([
  'about',
  'after',
  'again',
  'against',
  'almost',
  'already',
  'always',
  'among',
  'another',
  'because',
  'before',
  'being',
  'between',
  'could',
  'during',
  'every',
  'first',
  'found',
  'great',
  'however',
  'into',
  'large',
  'never',
  'other',
  'shall',
  'should',
  'since',
  'small',
  'still',
  'their',
  'there',
  'these',
  'thing',
  'those',
  'three',
  'through',
  'under',
  'until',
  'where',
  'which',
  'while',
  'within',
  'without',
  'would',
]);

export function getExternalAiStudyConsent(): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    return localStorage.getItem(CONSENT_STORAGE_KEY) === 'granted';
  } catch {
    return false;
  }
}

export function setExternalAiStudyConsent(granted: boolean): boolean {
  if (typeof localStorage !== 'undefined') {
    try {
      if (granted) localStorage.setItem(CONSENT_STORAGE_KEY, 'granted');
      else localStorage.removeItem(CONSENT_STORAGE_KEY);
    } catch {}
  }
  return granted;
}

/**
 * External study uploads require an explicit, separate study-consent flag.
 * Selecting online TTS (such as Edge voices) never grants external AI study access.
 */
export function canSendBookToExternalAi(opts?: {
  externalAiStudyConsent?: boolean;
  selectedVoiceEngine?: string;
  online?: boolean;
}): boolean {
  if (!opts?.externalAiStudyConsent) return false;
  if (opts.online === false) return false;
  return true;
}

export function sliceSectionsToBoundary(
  sections: StudySection[],
  boundary: SpoilerBoundary,
): StudySection[] {
  const maxSection = Math.max(0, Math.floor(boundary.maxSectionIndex));
  const bounded: StudySection[] = [];
  for (const sec of sections) {
    if (sec.sectionIndex > maxSection) continue;
    let text = sec.text;
    if (
      sec.sectionIndex === maxSection &&
      typeof boundary.maxCharOffset === 'number' &&
      boundary.maxCharOffset >= 0 &&
      boundary.maxCharOffset < text.length
    ) {
      text = text.slice(0, boundary.maxCharOffset).trimEnd();
    }
    if (text.trim()) {
      bounded.push({ ...sec, text });
    }
  }
  return bounded;
}

function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 20);
}

function extractKeywords(sentence: string): string[] {
  const words = sentence.match(/[A-Za-z][A-Za-z'-]{4,}/g) ?? [];
  const seen = new Set<string>();
  const keywords: string[] = [];
  for (const raw of words) {
    const low = raw.toLowerCase();
    if (STOP_WORDS.has(low) || seen.has(low)) continue;
    seen.add(low);
    keywords.push(raw);
  }
  return keywords;
}

export function generateExtractiveRecap(
  sections: StudySection[],
  boundary: SpoilerBoundary,
  maxPoints = 4,
): CitedRecapPoint[] {
  const allowed = sliceSectionsToBoundary(sections, boundary);
  const candidates: Array<{ score: number; sectionIndex: number; quote: string }> = [];
  for (const sec of allowed) {
    for (const sentence of splitSentences(sec.text)) {
      const keywords = extractKeywords(sentence);
      candidates.push({
        score: keywords.length,
        sectionIndex: sec.sectionIndex,
        quote: sentence,
      });
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.sectionIndex - b.sectionIndex);
  return candidates.slice(0, maxPoints).map(({ sectionIndex, quote }) => ({
    sectionIndex,
    quote,
  }));
}

export function explainPassageLocally(
  passage: string,
  vocabEntries: StudyVocabEntry[],
): LocalExplanation {
  const cleanPassage = passage.replace(/\s+/g, ' ').trim();
  const lowPassage = cleanPassage.toLowerCase();
  const matchedTerms = vocabEntries
    .filter((entry) => entry.term.trim() && lowPassage.includes(entry.term.trim().toLowerCase()))
    .map((entry) => ({ term: entry.term, definition: entry.definition }));

  const firstSentence = splitSentences(cleanPassage)[0] ?? cleanPassage;
  const summary =
    matchedTerms.length > 0
      ? `Linked ${matchedTerms.length} saved vocabulary term(s) directly within the selected passage.`
      : `Local extractive focus: "${firstSentence}"`;

  return {
    passageQuote: cleanPassage,
    matchedTerms,
    summary,
  };
}

export function generateCitedQuiz(
  sections: StudySection[],
  boundary: SpoilerBoundary,
  maxQuestions = 3,
): CitedQuizItem[] {
  const allowed = sliceSectionsToBoundary(sections, boundary);
  const items: CitedQuizItem[] = [];
  for (const sec of allowed) {
    for (const sentence of splitSentences(sec.text)) {
      if (items.length >= maxQuestions) return items;
      const keywords = extractKeywords(sentence);
      const target = keywords[0];
      if (!target) continue;
      const blanked = sentence.replace(new RegExp(`\\b${target}\\b`), '_____');
      items.push({
        id: `quiz-${sec.sectionIndex}-${items.length + 1}`,
        question: `Complete from Section ${sec.sectionIndex + 1}: "${blanked}"`,
        answer: target,
        sectionIndex: sec.sectionIndex,
        supportingQuote: sentence,
      });
    }
  }
  return items;
}

export function buildConceptMap(
  sections: StudySection[],
  boundary: SpoilerBoundary,
  maxEdges = 6,
): { nodes: string[]; edges: ConceptEdge[] } {
  const allowed = sliceSectionsToBoundary(sections, boundary);
  const counts = new Map<string, number>();
  const edges: ConceptEdge[] = [];

  for (const sec of allowed) {
    for (const sentence of splitSentences(sec.text)) {
      const kws = extractKeywords(sentence);
      for (const kw of kws) counts.set(kw, (counts.get(kw) ?? 0) + 1);
      if (kws.length >= 2 && edges.length < maxEdges) {
        edges.push({
          from: kws[0]!,
          to: kws[1]!,
          sectionIndex: sec.sectionIndex,
          supportingQuote: sentence,
        });
      }
    }
  }
  const nodes = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([word]) => word);

  return { nodes, edges };
}

export function buildVocabFlashcards(vocabEntries: StudyVocabEntry[]) {
  return vocabEntries.map((v, i) => ({
    id: `card-${i}-${v.term}`,
    front: v.term,
    back: v.definition,
    note: v.note ?? '',
  }));
}

export function clearStudyCache(bookHash: string): void {
  if (!bookHash || typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(`${STUDY_CACHE_PREFIX}${bookHash}`);
  } catch {}
}
