import type { DocumentProfileType } from './documentProfile';

export type AutoSkipProfileMode = 'auto' | 'novel' | 'academic' | 'custom' | 'off';

export type AutoSkipRuleKey =
  | 'copyright'
  | 'dedication'
  | 'acknowledgements'
  | 'toc'
  | 'references'
  | 'index'
  | 'appendices'
  | 'urlFootnotes'
  | 'runningHeaders';

export type AutoSkipRules = Record<AutoSkipRuleKey, boolean>;

export const AUTO_SKIP_RULE_LABELS: Record<AutoSkipRuleKey, string> = {
  copyright: 'Copyright / imprint / colophon',
  dedication: 'Dedication',
  acknowledgements: 'Acknowledgements',
  toc: 'Table of contents',
  references: 'References / bibliography / endnotes',
  index: 'Index',
  appendices: 'Appendices',
  urlFootnotes: 'URL & bare marker footnotes',
  runningHeaders: 'Running headers & footers',
};

export const NOVEL_AUTO_SKIP_RULES: AutoSkipRules = {
  copyright: true,
  dedication: false,
  acknowledgements: true,
  toc: true,
  references: false,
  index: true,
  appendices: false,
  urlFootnotes: true,
  runningHeaders: true,
};

export const ACADEMIC_AUTO_SKIP_RULES: AutoSkipRules = {
  copyright: true,
  dedication: true,
  acknowledgements: true,
  toc: true,
  references: true,
  index: true,
  appendices: true,
  urlFootnotes: true,
  runningHeaders: true,
};

export const OFF_AUTO_SKIP_RULES: AutoSkipRules = {
  copyright: false,
  dedication: false,
  acknowledgements: false,
  toc: false,
  references: false,
  index: false,
  appendices: false,
  urlFootnotes: false,
  runningHeaders: false,
};

export function resolveAutoSkipRules(
  mode: AutoSkipProfileMode | undefined,
  detectedProfileType: DocumentProfileType,
  customRules?: Partial<Record<string, boolean>>,
): AutoSkipRules {
  const effectiveMode = mode ?? 'auto';
  if (effectiveMode === 'off') return { ...OFF_AUTO_SKIP_RULES };
  if (effectiveMode === 'novel') return { ...NOVEL_AUTO_SKIP_RULES };
  if (effectiveMode === 'academic') return { ...ACADEMIC_AUTO_SKIP_RULES };
  if (effectiveMode === 'custom') {
    const base =
      detectedProfileType === 'academic' ? ACADEMIC_AUTO_SKIP_RULES : NOVEL_AUTO_SKIP_RULES;
    return {
      copyright: Boolean(customRules?.['copyright'] ?? base.copyright),
      dedication: Boolean(customRules?.['dedication'] ?? base.dedication),
      acknowledgements: Boolean(customRules?.['acknowledgements'] ?? base.acknowledgements),
      toc: Boolean(customRules?.['toc'] ?? base.toc),
      references: Boolean(customRules?.['references'] ?? base.references),
      index: Boolean(customRules?.['index'] ?? base.index),
      appendices: Boolean(customRules?.['appendices'] ?? base.appendices),
      urlFootnotes: Boolean(customRules?.['urlFootnotes'] ?? base.urlFootnotes),
      runningHeaders: Boolean(customRules?.['runningHeaders'] ?? base.runningHeaders),
    };
  }
  return detectedProfileType === 'academic'
    ? { ...ACADEMIC_AUTO_SKIP_RULES }
    : { ...NOVEL_AUTO_SKIP_RULES };
}

// Guard primary story/body chapters so titles like "Chapter 1: References" or
// "Prologue" are never falsely auto-skipped.
const PROTECTED_CHAPTER_RE =
  /^\s*(?:chapter|part|book|act|scene|prologue|epilogue|introduction|preface|foreword|chapter\s+\d+)\b/i;

const SECTION_PATTERNS: Array<{ key: AutoSkipRuleKey; titleRe: RegExp; hrefRe: RegExp }> = [
  {
    key: 'copyright',
    titleRe: /^\s*(?:copyright|imprint|colophon|publication\s+details|legal\s+notice)\b/i,
    hrefRe: /(?:^|[/_-])(?:copyright|imprint|colophon)(?:\b|\.)/i,
  },
  {
    key: 'dedication',
    titleRe: /^\s*(?:dedication)\s*$/i,
    hrefRe: /(?:^|[/_-])dedication(?:\b|\.)/i,
  },
  {
    key: 'acknowledgements',
    titleRe: /^\s*(?:acknowledge?ments)\s*$/i,
    hrefRe: /(?:^|[/_-])acknowledge?ments(?:\b|\.)/i,
  },
  {
    key: 'toc',
    titleRe: /^\s*(?:table\s+of\s+contents|contents|brief\s+contents|list\s+of\s+contents)\s*$/i,
    hrefRe: /(?:^|[/_-])(?:toc|contents|nav)(?:\b|\.)/i,
  },
  {
    key: 'references',
    titleRe:
      /^\s*(?:references|bibliography|works\s+cited|further\s+reading|endnotes|notes\s+and\s+references)\s*$/i,
    hrefRe: /(?:^|[/_-])(?:references|bibliography|works[-_]cited|endnotes)(?:\b|\.)/i,
  },
  {
    key: 'index',
    titleRe: /^\s*(?:index|subject\s+index|name\s+index|author\s+index)\s*$/i,
    hrefRe: /(?:^|[/_-])index(?:\b|\.)/i,
  },
  {
    key: 'appendices',
    titleRe: /^\s*(?:appendix(?:\s+[a-z0-9]+)?|appendices)\b/i,
    hrefRe: /(?:^|[/_-])(?:appendix|appendices)(?:\b|[0-9_.])/i,
  },
];

export function matchSkippedSection(
  title: string | undefined,
  href: string | undefined,
  rules: AutoSkipRules | undefined,
): AutoSkipRuleKey | null {
  if (!rules) return null;
  const cleanTitle = (title ?? '').trim();
  const cleanHref = (href ?? '').trim();
  if (!cleanTitle && !cleanHref) return null;
  if (cleanTitle && PROTECTED_CHAPTER_RE.test(cleanTitle)) return null;

  for (const entry of SECTION_PATTERNS) {
    if (!rules[entry.key]) continue;
    if (cleanTitle && entry.titleRe.test(cleanTitle)) return entry.key;
    if (!cleanTitle && cleanHref && entry.hrefRe.test(cleanHref)) return entry.key;
  }
  return null;
}

export function findNextNonSkippedSection(
  sectionCount: number,
  getSectionLabel: (index: number) => { title?: string; href?: string },
  startIndex: number,
  direction: 1 | -1,
  rules: AutoSkipRules | undefined,
): number | null {
  if (sectionCount <= 0 || startIndex < 0 || startIndex >= sectionCount) return null;
  if (!rules) return startIndex;

  let index = startIndex;
  for (let steps = 0; steps < sectionCount; steps += 1) {
    const { title, href } = getSectionLabel(index);
    if (!matchSkippedSection(title, href, rules)) {
      return index;
    }
    const next = index + direction;
    if (next < 0 || next >= sectionCount) break;
    index = next;
  }
  // If every reachable section matches skip rules, fall back to startIndex to
  // avoid infinite loops or silently stranding playback.
  return startIndex;
}
