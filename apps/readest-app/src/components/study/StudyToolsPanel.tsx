'use client';

import React, { useMemo, useState } from 'react';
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
  type StudySection,
  type StudyVocabEntry,
} from '@/services/study/localStudy';
import { useTranslation } from '@/hooks/useTranslation';
import Dialog from '@/components/Dialog';
import { BoxedList } from '@/components/settings/primitives';

export const setStudyToolsDialogVisible = (visible: boolean) => {
  const dialog = document.getElementById('study_tools_window');
  if (dialog) {
    dialog.dispatchEvent(new CustomEvent('setStudyToolsVisibility', { detail: { visible } }));
  }
};

interface StudyToolsPanelProps {
  bookHash: string;
  sections: StudySection[];
  vocabEntries: StudyVocabEntry[];
  currentSectionIndex: number;
  selectedPassage?: string;
  selectedVoiceEngine?: string;
}

export const StudyToolsContent: React.FC<StudyToolsPanelProps> = ({
  bookHash,
  sections,
  vocabEntries,
  currentSectionIndex,
  selectedPassage = '',
  selectedVoiceEngine,
}) => {
  const _ = useTranslation();
  const [maxSectionIndex, setMaxSectionIndex] = useState(currentSectionIndex);
  const [externalConsent, setExternalConsent] = useState(() => getExternalAiStudyConsent());
  const [passageInput, setPassageInput] = useState(
    selectedPassage || sections[currentSectionIndex]?.text || '',
  );
  const [statusMessage, setStatusMessage] = useState('');

  const boundary = useMemo(() => ({ maxSectionIndex }), [maxSectionIndex]);
  const recap = useMemo(() => generateExtractiveRecap(sections, boundary), [boundary, sections]);
  const quiz = useMemo(() => generateCitedQuiz(sections, boundary), [boundary, sections]);
  const conceptMap = useMemo(() => buildConceptMap(sections, boundary), [boundary, sections]);
  const flashcards = useMemo(() => buildVocabFlashcards(vocabEntries), [vocabEntries]);
  const explanation = useMemo(
    () => (passageInput.trim() ? explainPassageLocally(passageInput, vocabEntries) : null),
    [passageInput, vocabEntries],
  );

  const online = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
  const externalAllowed = canSendBookToExternalAi({
    externalAiStudyConsent: externalConsent,
    selectedVoiceEngine,
    online,
  });

  const handleToggleConsent = (checked: boolean) => {
    setExternalAiStudyConsent(checked);
    setExternalConsent(checked);
    setStatusMessage(
      checked
        ? _('External AI study uploads enabled separately.')
        : _('External AI study uploads blocked. Everything stays offline on this device.'),
    );
  };

  const handleClearStudyData = () => {
    clearStudyCache(bookHash);
    setExternalAiStudyConsent(false);
    setExternalConsent(false);
    setStatusMessage(_('Local study data and external AI consent cleared.'));
  };

  return (
    <div className='space-y-4 pb-4 text-sm'>
      <BoxedList title={_('Spoiler & Privacy Controls')} innerClassName='p-3 space-y-3 text-xs'>
        <label className='flex flex-col gap-1'>
          <span>
            {_('Spoiler boundary (include up to section {{num}})', { num: maxSectionIndex + 1 })}
          </span>
          <input
            type='range'
            min={0}
            max={Math.max(0, sections.length - 1)}
            value={maxSectionIndex}
            onChange={(e) => setMaxSectionIndex(Number(e.target.value))}
          />
        </label>

        <label className='flex min-h-11 cursor-pointer items-center justify-between gap-2'>
          <span>
            {_(
              'Separately authorise external AI study uploads (Edge voice narration never authorises this)',
            )}
          </span>
          <input
            type='checkbox'
            className='toggle toggle-sm'
            checked={externalConsent}
            onChange={(e) => handleToggleConsent(e.target.checked)}
          />
        </label>

        <p role='status' className='text-base-content/75'>
          {externalAllowed
            ? _('External AI study mode opted in (online).')
            : _('Local extractive mode active — zero book content leaves this device.')}
        </p>
      </BoxedList>

      <BoxedList title={_('Passage Explanation')} innerClassName='p-3 space-y-2 text-xs'>
        <textarea
          aria-label={_('Passage to explain')}
          className='textarea textarea-bordered w-full text-xs'
          rows={2}
          value={passageInput}
          onChange={(e) => setPassageInput(e.target.value)}
        />
        {explanation && (
          <div className='space-y-1'>
            <p className='font-medium'>{explanation.summary}</p>
            {explanation.matchedTerms.map((t) => (
              <p key={t.term}>
                <strong>{t.term}:</strong> {t.definition}
              </p>
            ))}
          </div>
        )}
      </BoxedList>

      <BoxedList title={_('Cited Chapter Recap')} innerClassName='p-3 space-y-2 text-xs'>
        {recap.length === 0 ? (
          <p>{_('No extractable prose up to the chosen spoiler boundary.')}</p>
        ) : (
          recap.map((point, idx) => (
            <blockquote key={idx} className='border-primary/40 border-s-2 ps-2'>
              <span className='font-semibold'>
                {_('Section')} {point.sectionIndex + 1}:
              </span>{' '}
              “{point.quote}”
            </blockquote>
          ))
        )}
      </BoxedList>

      <BoxedList title={_('Cited Quiz & Concept Map')} innerClassName='p-3 space-y-2 text-xs'>
        {quiz.map((q) => (
          <div key={q.id} className='bg-base-200/60 rounded-lg p-2'>
            <p className='font-medium'>{q.question}</p>
            <p>
              <strong>{_('Answer')}:</strong> {q.answer} ({_('Section')} {q.sectionIndex + 1}: “
              {q.supportingQuote}”)
            </p>
          </div>
        ))}
        {conceptMap.nodes.length > 0 && (
          <p>
            <strong>{_('Key Concepts')}:</strong> {conceptMap.nodes.join(', ')}
          </p>
        )}
      </BoxedList>

      <BoxedList title={_('Vocabulary Flashcards')} innerClassName='p-3 space-y-1 text-xs'>
        {flashcards.length === 0 ? (
          <p>{_('Save words in Vocabulary to study them here.')}</p>
        ) : (
          flashcards.map((c) => (
            <p key={c.id}>
              <strong>{c.front}</strong> — {c.back}
            </p>
          ))
        )}
      </BoxedList>

      <div className='flex items-center justify-between gap-2'>
        <button
          type='button'
          className='btn btn-ghost btn-sm text-error min-h-11'
          onClick={handleClearStudyData}
        >
          {_('Delete study cache & revoke consent')}
        </button>
      </div>

      {statusMessage && (
        <p role='status' className='text-base-content/75 text-xs'>
          {statusMessage}
        </p>
      )}
    </div>
  );
};

export const StudyToolsDialog: React.FC<StudyToolsPanelProps> = (props) => {
  const _ = useTranslation();
  const [isOpen, setIsOpen] = useState(false);

  React.useEffect(() => {
    const el = document.getElementById('study_tools_window');
    const handler = (event: CustomEvent) => setIsOpen(Boolean(event.detail?.visible));
    el?.addEventListener('setStudyToolsVisibility', handler as EventListener);
    return () => el?.removeEventListener('setStudyToolsVisibility', handler as EventListener);
  }, []);

  return (
    <Dialog
      id='study_tools_window'
      isOpen={isOpen}
      title={_('Local Study Tools')}
      onClose={() => setIsOpen(false)}
      boxClassName='sm:w-[640px]! sm:max-w-[92vw]!'
      contentClassName='px-4! sm:px-6!'
    >
      {isOpen && <StudyToolsContent {...props} />}
    </Dialog>
  );
};

export default StudyToolsDialog;
