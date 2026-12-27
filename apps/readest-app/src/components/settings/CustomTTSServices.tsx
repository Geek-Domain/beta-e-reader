import React, { useEffect, useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useKeyDownActions } from '@/hooks/useKeyDownActions';
import { ensureCustomTTSServicesLoaded, useCustomTTSStore } from '@/store/customTTSStore';
import {
  GEMINI_TTS_BASE_URL,
  GEMINI_TTS_MODELS,
  OMNIROUTE_TTS_BASE_URL,
} from '@/services/tts/providers/openaiCompatible';
import type { CustomTTSService } from '@/types/customTTS';
import { BoxedList, NavigationRow } from './primitives';
import { AddButton } from './CustomTranslators';
import SubPageHeader from './SubPageHeader';
import CustomTTSServiceEditor from './CustomTTSServiceEditor';

type Draft = Omit<CustomTTSService, 'id' | 'addedAt' | 'updatedAt'>;
// undefined: the list; null: a new service; a string: that service.
type Editing = string | null | undefined;

const CustomTTSServices: React.FC<{ onBack: () => void }> = ({ onBack }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const [editing, setEditing] = useState<Editing>(undefined);
  const [initialDraft, setInitialDraft] = useState<Partial<Draft> | undefined>(undefined);
  const services = useCustomTTSStore((s) => s.services).filter((s) => !s.deletedAt);
  const backToList = () => {
    setEditing(undefined);
    setInitialDraft(undefined);
  };

  const openPreset = (draft: Partial<Draft>) => {
    setInitialDraft(draft);
    setEditing(null);
  };

  useEffect(() => {
    ensureCustomTTSServicesLoaded(envConfig);
  }, [envConfig]);

  // Esc / Android Back steps out of the editor before leaving this sub-page.
  useKeyDownActions({ enabled: editing !== undefined, onCancel: backToList });

  if (editing !== undefined) {
    return (
      <CustomTTSServiceEditor
        key={editing ?? `new:${initialDraft?.name ?? 'blank'}`}
        service={services.find((s) => s.id === editing)}
        initialDraft={initialDraft}
        onBack={backToList}
      />
    );
  }

  return (
    <div className='my-4 w-full space-y-6'>
      <SubPageHeader
        parentLabel={_('TTS')}
        currentLabel={_('Custom TTS Services')}
        description={_(
          'Read aloud with free Gemini TTS BYOK, local OmniRoute, or any OpenAI-compatible speech service. Its voices appear in the voice list for every book.',
        )}
        onBack={onBack}
      />
      <div className='space-y-3'>
        <div className='grid grid-cols-1 gap-2 sm:grid-cols-2'>
          <button
            type='button'
            className='btn btn-sm btn-outline eink-bordered justify-start'
            onClick={() =>
              openPreset({
                name: 'Gemini TTS',
                baseUrl: GEMINI_TTS_BASE_URL,
                model: GEMINI_TTS_MODELS[0],
                voices: '',
                responseFormat: 'wav',
              })
            }
          >
            {_('Quick Add: Gemini TTS (Free BYOK)')}
          </button>
          <button
            type='button'
            className='btn btn-sm btn-outline eink-bordered justify-start'
            onClick={() =>
              openPreset({
                name: 'OmniRoute',
                baseUrl: OMNIROUTE_TTS_BASE_URL,
                model: 'kokoro',
                voices: '',
                responseFormat: 'mp3',
              })
            }
          >
            {_('Quick Add: OmniRoute (Local)')}
          </button>
        </div>
        {services.length > 0 && (
          <BoxedList cardClassName='overflow-hidden'>
            {services.map((s) => (
              <NavigationRow
                key={s.id}
                title={s.name}
                status={[s.model, s.disabled ? _('Disabled') : ''].filter(Boolean).join(' · ')}
                onClick={() => {
                  setInitialDraft(undefined);
                  setEditing(s.id);
                }}
              />
            ))}
          </BoxedList>
        )}
        <div className='grid grid-cols-1'>
          <AddButton
            label={_('Add TTS Service')}
            onClick={() => {
              setInitialDraft(undefined);
              setEditing(null);
            }}
          />
        </div>
      </div>
    </div>
  );
};

export default CustomTTSServices;
