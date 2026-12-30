import { useEffect, useRef } from 'react';
import { Play, Volume2, VolumeX } from 'lucide-react';
import {
  SOUND_PRESETS,
  playPresetPreview,
  type SoundPrefs,
  type SoundPreset,
} from '../lib/sound';
import type { UiLang } from '../lib/i18n';

interface SoundSettingsPopoverProps {
  prefs: SoundPrefs;
  uiLang: UiLang;
  onChange: (next: SoundPrefs) => void;
  onClose: () => void;
}

const LABELS = {
  pt: {
    title: 'Áudio e notificações',
    masterOn: 'Som ativado',
    masterOff: 'Som silenciado',
    volume: 'Volume',
    style: 'Estilo do som',
    test: 'Testar',
    events: 'Quando tocar',
    onComplete: 'Quando a tradução ou correção terminar',
    onError: 'Quando der erro ou pausar por limite',
    onExport: 'Ao exportar ou importar arquivos',
    onApply: 'Ao adaptar frase ou replicar repetidas',
  },
  en: {
    title: 'Audio & alerts',
    masterOn: 'Sound enabled',
    masterOff: 'Sound muted',
    volume: 'Volume',
    style: 'Sound style',
    test: 'Test',
    events: 'When to play',
    onComplete: 'When translation or limit fix finishes',
    onError: 'On error or rate-limit pause',
    onExport: 'When exporting or importing files',
    onApply: 'When adapting phrase or filling duplicates',
  },
  es: {
    title: 'Audio y avisos',
    masterOn: 'Sonido activado',
    masterOff: 'Sonido silenciado',
    volume: 'Volumen',
    style: 'Estilo del sonido',
    test: 'Probar',
    events: 'Cuándo sonar',
    onComplete: 'Al terminar la traducción o corrección',
    onError: 'Al ocurrir error o pausa por límite',
    onExport: 'Al exportar o importar archivos',
    onApply: 'Al adaptar frase o replicar repetidas',
  },
} as const;

export function SoundSettingsPopover({
  prefs,
  uiLang,
  onChange,
  onClose,
}: SoundSettingsPopoverProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const copy = LABELS[uiLang];

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onPointerDown = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        const target = e.target as HTMLElement | null;
        if (target?.closest('[data-sound-toggle="true"]')) return;
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [onClose]);

  const update = (patch: Partial<SoundPrefs>) => {
    onChange({ ...prefs, ...patch });
  };

  const handleSelectPreset = (preset: SoundPreset) => {
    update({ preset, enabled: true });
    playPresetPreview(preset, Math.max(0.2, prefs.volume));
  };

  const volPercent = Math.round(prefs.volume * 100);

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={copy.title}
      className="fixed sm:absolute right-3 sm:right-0 top-14 sm:top-full sm:mt-2 z-50 w-[calc(100vw-24px)] sm:w-80 rounded-lg bg-[#151820] border border-[#2A303D] shadow-2xl p-4 space-y-4 text-xs"
    >
      <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#242934]">
        <div className="flex items-center gap-2 text-[#F1F5F9] font-semibold">
          {prefs.enabled ? (
            <Volume2 className="w-4 h-4 text-[#60A5FA]" />
          ) : (
            <VolumeX className="w-4 h-4 text-[#6B768A]" />
          )}
          <span>{copy.title}</span>
        </div>
        <button
          type="button"
          onClick={() => {
            const nextEnabled = !prefs.enabled;
            update({ enabled: nextEnabled });
            if (nextEnabled) {
              playPresetPreview(prefs.preset, Math.max(0.2, prefs.volume));
            }
          }}
          className={`px-2.5 py-1 rounded-md text-[11px] font-medium border transition-colors cursor-pointer ${
            prefs.enabled
              ? 'bg-[#2563EB]/15 border-[#3B82F6]/40 text-[#93C5FD]'
              : 'bg-[#0F1115] border-[#2A303D] text-[#94A0B2]'
          }`}
        >
          {prefs.enabled ? copy.masterOn : copy.masterOff}
        </button>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[#CBD5E1]">
          <label htmlFor="sound-volume-range">{copy.volume}</label>
          <span className="font-mono tabular-nums text-[#94A0B2]">{volPercent}%</span>
        </div>
        <input
          id="sound-volume-range"
          type="range"
          min={0}
          max={100}
          step={5}
          value={volPercent}
          onChange={(e) => update({ volume: Number(e.target.value) / 100 })}
          onMouseUp={() => {
            if (prefs.enabled && prefs.volume > 0) {
              playPresetPreview(prefs.preset, prefs.volume);
            }
          }}
          onTouchEnd={() => {
            if (prefs.enabled && prefs.volume > 0) {
              playPresetPreview(prefs.preset, prefs.volume);
            }
          }}
          className="w-full accent-[#2563EB] cursor-pointer"
        />
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-[#94A0B2] font-medium">{copy.style}</p>
          <button
            type="button"
            onClick={() => playPresetPreview(prefs.preset, Math.max(0.2, prefs.volume))}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#1E232E] hover:bg-[#272D3B] border border-[#2A303D] text-[#E2E8F0] cursor-pointer"
          >
            <Play className="w-3 h-3 text-[#60A5FA]" />
            {copy.test}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-1.5">
          {SOUND_PRESETS.map((p) => {
            const label = uiLang === 'en' ? p.labelEn : uiLang === 'es' ? p.labelEs : p.labelPt;
            const active = prefs.preset === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => handleSelectPreset(p.id)}
                className={`flex items-center justify-between px-2.5 py-1.5 rounded-md border text-left transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#2563EB]/15 border-[#3B82F6]/60 text-[#F1F5F9]'
                    : 'bg-[#0F1115] border-[#242934] text-[#CBD5E1] hover:border-[#3A4252]'
                }`}
              >
                <span>{label}</span>
                <Play
                  className={`w-3 h-3 ${active ? 'text-[#60A5FA]' : 'text-[#6B768A]'}`}
                />
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-2 pt-2 border-t border-[#242934]">
        <p className="text-[#94A0B2] font-medium">{copy.events}</p>
        <label className="flex items-center gap-2 text-[#CBD5E1] cursor-pointer">
          <input
            type="checkbox"
            checked={prefs.onComplete}
            onChange={(e) => update({ onComplete: e.target.checked })}
            className="accent-[#2563EB] cursor-pointer"
          />
          <span>{copy.onComplete}</span>
        </label>
        <label className="flex items-center gap-2 text-[#CBD5E1] cursor-pointer">
          <input
            type="checkbox"
            checked={prefs.onError}
            onChange={(e) => update({ onError: e.target.checked })}
            className="accent-[#2563EB] cursor-pointer"
          />
          <span>{copy.onError}</span>
        </label>
        <label className="flex items-center gap-2 text-[#CBD5E1] cursor-pointer">
          <input
            type="checkbox"
            checked={prefs.onExport}
            onChange={(e) => update({ onExport: e.target.checked })}
            className="accent-[#2563EB] cursor-pointer"
          />
          <span>{copy.onExport}</span>
        </label>
        <label className="flex items-center gap-2 text-[#CBD5E1] cursor-pointer">
          <input
            type="checkbox"
            checked={prefs.onApply}
            onChange={(e) => update({ onApply: e.target.checked })}
            className="accent-[#2563EB] cursor-pointer"
          />
          <span>{copy.onApply}</span>
        </label>
      </div>
    </div>
  );
}
