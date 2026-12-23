'use client';

import React, { useMemo, useState } from 'react';
import { MdArrowBack, MdDeleteOutline, MdRestartAlt, MdWarningAmber } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import {
  applyTTSPronunciationRules,
  detectPronunciationConflicts,
  normalizeForSpeech,
  type TTSPronunciationRule,
} from '@/services/tts/speechNormalizer';
import { useProofreadStore, validateReplacementRulePattern } from '@/store/proofreadStore';
import { ProofreadScope } from '@/types/book';
import { BoxedList, SettingsRow } from '../settings/primitives';

interface PronunciationRulesPanelProps {
  bookKey: string;
  defaultLang?: string;
  onBack: () => void;
}

const DEFAULT_SAMPLE = 'USAID met in St. Petersburg from 2000-2007 near 123 Main St.';

const PronunciationRulesPanel: React.FC<PronunciationRulesPanelProps> = ({
  bookKey,
  defaultLang = 'en',
  onBack,
}) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const { getGlobalRules, getBookRules, addRule, toggleRule, removeRule } = useProofreadStore();

  const [revision, bumpRevision] = useState(0);
  const [pattern, setPattern] = useState('');
  const [replacement, setReplacement] = useState('');
  const [scope, setScope] = useState<Exclude<ProofreadScope, 'selection'>>(
    bookKey ? 'book' : 'library',
  );
  const [ruleLang, setRuleLang] = useState('');
  const [wholeWord, setWholeWord] = useState(true);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [sampleText, setSampleText] = useState(DEFAULT_SAMPLE);
  const [previewLang, setPreviewLang] = useState(defaultLang || 'en');

  const rules = useMemo(() => {
    void revision;
    const globalOnly = getGlobalRules().filter((r) => r.onlyForTTS);
    const bookOnly = bookKey ? getBookRules(bookKey).filter((r) => r.onlyForTTS) : [];
    const merged = new Map<string, TTSPronunciationRule>();
    for (const r of [...globalOnly, ...bookOnly]) {
      merged.set(r.id, r);
    }
    return [...merged.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }, [bookKey, getBookRules, getGlobalRules, revision]);

  const conflicts = useMemo(() => detectPronunciationConflicts(rules), [rules]);

  const previewOutput = useMemo(() => {
    const normalized = normalizeForSpeech(sampleText, previewLang);
    return applyTTSPronunciationRules(normalized, rules, previewLang);
  }, [previewLang, rules, sampleText]);

  const handleAddRule = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = pattern.trim();
    const validation = validateReplacementRulePattern(trimmed, false);
    if (!validation.valid) {
      setFormError(validation.error ?? _('Enter a valid pattern.'));
      return;
    }
    setFormError(null);
    await addRule(envConfig, bookKey, {
      scope: bookKey ? scope : 'library',
      pattern: trimmed,
      replacement,
      wholeWord,
      caseSensitive,
      isRegex: false,
      onlyForTTS: true,
      enabled: true,
      lang: ruleLang.trim() || undefined,
    });
    setPattern('');
    setReplacement('');
    setRuleLang('');
    setStatusMessage(_('Pronunciation rule added.'));
    bumpRevision((v) => v + 1);
  };

  const handleToggle = async (ruleId: string) => {
    await toggleRule(envConfig, bookKey, ruleId);
    bumpRevision((v) => v + 1);
  };

  const handleDelete = async (rule: TTSPronunciationRule) => {
    await removeRule(envConfig, bookKey, rule.id, rule.scope);
    setStatusMessage(_('Pronunciation rule removed.'));
    bumpRevision((v) => v + 1);
  };

  const handleResetAll = async () => {
    if (rules.length === 0) return;
    for (const rule of rules) {
      await removeRule(envConfig, bookKey, rule.id, rule.scope);
    }
    setStatusMessage(_('All TTS pronunciation rules reset.'));
    bumpRevision((v) => v + 1);
  };

  return (
    <div className='my-4 w-full space-y-5' data-testid='pronunciation-rules-panel'>
      <div className='flex items-center justify-between gap-2'>
        <button type='button' className='btn btn-ghost btn-sm gap-1' onClick={onBack}>
          <MdArrowBack className='h-4 w-4' aria-hidden='true' />
          {_('Back to TTS')}
        </button>
        {rules.length > 0 && (
          <button type='button' className='btn btn-ghost btn-sm gap-1' onClick={handleResetAll}>
            <MdRestartAlt className='h-4 w-4' aria-hidden='true' />
            {_('Reset TTS rules')}
          </button>
        )}
      </div>

      <BoxedList title={_('Add Pronunciation Override')}>
        <form onSubmit={handleAddRule} className='space-y-3 p-4'>
          <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
            <label className='flex flex-col gap-1 text-xs'>
              <span>{_('Written word or phrase')}</span>
              <input
                type='text'
                className='input input-bordered input-sm w-full'
                placeholder={_('e.g. USAID or Dr.')}
                value={pattern}
                onChange={(e) => setPattern(e.target.value)}
              />
            </label>
            <label className='flex flex-col gap-1 text-xs'>
              <span>{_('Spoken pronunciation')}</span>
              <input
                type='text'
                className='input input-bordered input-sm w-full'
                placeholder={_('e.g. U S Aid or Doctor')}
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
              />
            </label>
          </div>

          <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
            <label className='flex flex-col gap-1 text-xs'>
              <span>{_('Scope')}</span>
              <select
                className='select select-bordered select-sm w-full'
                aria-label={_('Scope')}
                value={bookKey ? scope : 'library'}
                onChange={(e) => setScope(e.target.value as 'book' | 'library')}
                disabled={!bookKey}
              >
                {bookKey && <option value='book'>{_('This book only')}</option>}
                <option value='library'>{_('All books (Global)')}</option>
              </select>
            </label>
            <label className='flex flex-col gap-1 text-xs'>
              <span>{_('Language filter (optional)')}</span>
              <input
                type='text'
                className='input input-bordered input-sm w-full'
                placeholder={_('All languages, or en / fr / de')}
                value={ruleLang}
                onChange={(e) => setRuleLang(e.target.value)}
              />
            </label>
          </div>

          <div className='flex flex-wrap items-center gap-4 text-xs'>
            <label className='flex cursor-pointer items-center gap-2'>
              <input
                type='checkbox'
                className='checkbox checkbox-xs'
                checked={wholeWord}
                onChange={(e) => setWholeWord(e.target.checked)}
              />
              <span>{_('Whole word boundary')}</span>
            </label>
            <label className='flex cursor-pointer items-center gap-2'>
              <input
                type='checkbox'
                className='checkbox checkbox-xs'
                checked={caseSensitive}
                onChange={(e) => setCaseSensitive(e.target.checked)}
              />
              <span>{_('Case sensitive')}</span>
            </label>
          </div>

          {formError && (
            <p role='alert' className='text-error text-xs'>
              {formError}
            </p>
          )}
          <button type='submit' className='btn btn-primary btn-sm'>
            {_('Add pronunciation rule')}
          </button>
        </form>
      </BoxedList>

      {conflicts.length > 0 && (
        <div
          role='status'
          className='alert alert-warning flex items-start gap-2 rounded-2xl p-3 text-xs'
        >
          <MdWarningAmber className='mt-0.5 h-4 w-4 shrink-0' aria-hidden='true' />
          <span>
            {_('Conflicting pronunciation rules detected for')}:{' '}
            {conflicts.map((c) => `"${c.rules[0]?.pattern}"`).join(', ')}.{' '}
            {_('Book overrides apply before global rules.')}
          </span>
        </div>
      )}

      <BoxedList title={_('Active Spoken Preview')}>
        <div className='space-y-3 p-4 text-xs'>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <span>{_('Test how the narrator reads your text and rules')}</span>
            <select
              aria-label={_('Preview language')}
              className='select select-bordered select-xs'
              value={previewLang}
              onChange={(e) => setPreviewLang(e.target.value)}
            >
              <option value='en'>English (en)</option>
              <option value='fr'>Français (fr)</option>
              <option value='de'>Deutsch (de)</option>
              <option value='es'>Español (es)</option>
            </select>
          </div>
          <textarea
            aria-label={_('Preview sample sentence')}
            className='textarea textarea-bordered w-full text-xs'
            rows={2}
            value={sampleText}
            onChange={(e) => setSampleText(e.target.value)}
          />
          <div className='bg-base-200/70 rounded-xl p-3'>
            <div className='text-base-content/60 mb-1 text-[11px] font-medium'>
              {_('Spoken output')}
            </div>
            <p data-testid='pronunciation-preview-output' className='font-medium'>
              {previewOutput}
            </p>
          </div>
        </div>
      </BoxedList>

      <BoxedList title={_('Saved Pronunciation Rules')}>
        {rules.length === 0 ? (
          <p className='text-base-content/65 p-4 text-xs'>
            {_('No custom TTS pronunciation rules saved yet.')}
          </p>
        ) : (
          rules.map((rule) => (
            <SettingsRow
              asLabel={false}
              key={rule.id}
              label={`${rule.pattern} -> ${rule.replacement || _('(silence)')}`}
              description={`${rule.scope === 'book' ? _('This book') : _('Global')}${
                rule.lang ? ` · ${rule.lang}` : ''
              }${rule.wholeWord ? ` · ${_('Whole word')}` : ''}`}
            >
              <div className='flex items-center gap-2'>
                <input
                  type='checkbox'
                  className='toggle toggle-sm'
                  aria-label={`${_('Enable')} ${rule.pattern}`}
                  checked={rule.enabled !== false}
                  onChange={() => handleToggle(rule.id)}
                />
                <button
                  type='button'
                  className='btn btn-ghost btn-xs text-error'
                  aria-label={`${_('Delete')} ${rule.pattern}`}
                  onClick={() => handleDelete(rule)}
                >
                  <MdDeleteOutline className='h-4 w-4' aria-hidden='true' />
                </button>
              </div>
            </SettingsRow>
          ))
        )}
      </BoxedList>

      {statusMessage && (
        <p role='status' className='text-base-content/70 text-xs'>
          {statusMessage}
        </p>
      )}
    </div>
  );
};

export default PronunciationRulesPanel;
