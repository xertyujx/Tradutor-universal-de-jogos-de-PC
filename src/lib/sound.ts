export type SoundPreset = 'chime' | 'retro' | 'pop' | 'bell' | 'fanfare';
export type SoundEvent = 'complete' | 'error' | 'export' | 'apply';

export interface SoundPrefs {
  enabled: boolean;
  volume: number; // 0 to 1
  preset: SoundPreset;
  onComplete: boolean;
  onError: boolean;
  onExport: boolean;
  onApply: boolean;
}

export const SOUND_PREFS_STORAGE_KEY = 'bintext:sound-prefs';

export const DEFAULT_SOUND_PREFS: SoundPrefs = {
  enabled: true,
  volume: 0.7,
  preset: 'chime',
  onComplete: true,
  onError: true,
  onExport: true,
  onApply: false,
};

export interface SoundPresetMeta {
  id: SoundPreset;
  labelPt: string;
  labelEn: string;
  labelEs: string;
}

export const SOUND_PRESETS: SoundPresetMeta[] = [
  { id: 'chime', labelPt: 'Sino suave', labelEn: 'Soft chime', labelEs: 'Campana suave' },
  { id: 'retro', labelPt: 'Retro 8-bit', labelEn: 'Retro 8-bit', labelEs: 'Retro 8-bit' },
  { id: 'pop', labelPt: 'Pop discreto', labelEn: 'Subtle pop', labelEs: 'Pop discreto' },
  { id: 'bell', labelPt: 'Campainha', labelEn: 'Clear bell', labelEs: 'Timbre claro' },
  { id: 'fanfare', labelPt: 'Fanfarra', labelEn: 'Short fanfare', labelEs: 'Fanfarria' },
];

export function loadSoundPrefs(): SoundPrefs {
  try {
    const raw = localStorage.getItem(SOUND_PREFS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SoundPrefs>;
      const validPreset = SOUND_PRESETS.some((p) => p.id === parsed.preset)
        ? (parsed.preset as SoundPreset)
        : DEFAULT_SOUND_PREFS.preset;
      const vol =
        typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
          ? Math.max(0, Math.min(1, parsed.volume))
          : DEFAULT_SOUND_PREFS.volume;
      return {
        enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_SOUND_PREFS.enabled,
        volume: vol,
        preset: validPreset,
        onComplete:
          typeof parsed.onComplete === 'boolean' ? parsed.onComplete : DEFAULT_SOUND_PREFS.onComplete,
        onError: typeof parsed.onError === 'boolean' ? parsed.onError : DEFAULT_SOUND_PREFS.onError,
        onExport:
          typeof parsed.onExport === 'boolean' ? parsed.onExport : DEFAULT_SOUND_PREFS.onExport,
        onApply: typeof parsed.onApply === 'boolean' ? parsed.onApply : DEFAULT_SOUND_PREFS.onApply,
      };
    }

    // Backwards-compatible migration from legacy boolean key
    const legacy = localStorage.getItem('bintext:sound-enabled');
    if (legacy === '0') {
      return { ...DEFAULT_SOUND_PREFS, enabled: false };
    }
  } catch {
    // ignore storage errors
  }
  return { ...DEFAULT_SOUND_PREFS };
}

export function saveSoundPrefs(prefs: SoundPrefs): void {
  try {
    localStorage.setItem(SOUND_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctor();
  }
  return sharedAudioCtx;
}

function scheduleNote(
  ctx: AudioContext,
  freq: number,
  startOffset: number,
  duration: number,
  peakGain: number,
  type: OscillatorType = 'sine',
  endFreq?: number
): void {
  const start = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);
  if (endFreq !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), start + duration);
  }

  const safePeak = Math.max(0.0005, peakGain);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(safePeak, start + Math.min(0.02, duration * 0.25));
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(start);
  osc.stop(start + duration + 0.03);
}

/**
 * Plays a preview of any completion sound style at the requested volume (0–1).
 */
export function playPresetPreview(preset: SoundPreset, volume = 0.7): void {
  try {
    const v = Math.max(0, Math.min(1, volume));
    if (v <= 0) return;
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    switch (preset) {
      case 'chime':
        // Soft ascending C5 - E5 - G5
        scheduleNote(ctx, 523.25, 0, 0.42, 0.11 * v, 'sine');
        scheduleNote(ctx, 659.25, 0.11, 0.42, 0.11 * v, 'sine');
        scheduleNote(ctx, 783.99, 0.22, 0.5, 0.12 * v, 'sine');
        break;

      case 'retro':
        // Classic 8-bit game item / stage clear arpeggio
        scheduleNote(ctx, 523.25, 0, 0.09, 0.06 * v, 'square');
        scheduleNote(ctx, 659.25, 0.08, 0.09, 0.06 * v, 'square');
        scheduleNote(ctx, 783.99, 0.16, 0.09, 0.06 * v, 'square');
        scheduleNote(ctx, 1046.5, 0.24, 0.26, 0.07 * v, 'square');
        break;

      case 'pop':
        // Crisp single subtle pop/ping
        scheduleNote(ctx, 680, 0, 0.14, 0.12 * v, 'triangle', 1020);
        break;

      case 'bell':
        // Long clear crystalline bell that stands out across browser tabs
        scheduleNote(ctx, 880, 0, 0.9, 0.12 * v, 'sine');
        scheduleNote(ctx, 1760, 0, 0.45, 0.04 * v, 'sine');
        scheduleNote(ctx, 1318.5, 0.02, 0.65, 0.05 * v, 'triangle');
        break;

      case 'fanfare':
        // Quick uplifting achievement chord
        scheduleNote(ctx, 392.0, 0, 0.13, 0.09 * v, 'triangle'); // G4
        scheduleNote(ctx, 523.25, 0.1, 0.13, 0.09 * v, 'triangle'); // C5
        scheduleNote(ctx, 659.25, 0.2, 0.13, 0.09 * v, 'triangle'); // E5
        scheduleNote(ctx, 783.99, 0.3, 0.55, 0.11 * v, 'triangle'); // G5
        scheduleNote(ctx, 523.25, 0.3, 0.55, 0.06 * v, 'sine'); // C5 harmony
        scheduleNote(ctx, 1046.5, 0.3, 0.55, 0.07 * v, 'sine'); // C6 sparkle
        break;
    }
  } catch {
    // Audio is optional; ignore browser restriction errors
  }
}

function playErrorTone(volume: number): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    void ctx.resume();
  }
  scheduleNote(ctx, 330, 0, 0.16, 0.08 * volume, 'triangle', 260);
  scheduleNote(ctx, 240, 0.16, 0.28, 0.09 * volume, 'triangle', 190);
}

function playConfirmTone(volume: number, soft = false): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    void ctx.resume();
  }
  if (soft) {
    scheduleNote(ctx, 640, 0, 0.09, 0.07 * volume, 'sine', 820);
  } else {
    scheduleNote(ctx, 587.33, 0, 0.12, 0.08 * volume, 'sine');
    scheduleNote(ctx, 880, 0.08, 0.22, 0.09 * volume, 'sine');
  }
}

/**
 * Plays the appropriate sound for an app event if enabled in the user's preferences.
 */
export function playAppSound(event: SoundEvent, prefs?: SoundPrefs): void {
  try {
    const active = prefs ?? loadSoundPrefs();
    if (!active.enabled || active.volume <= 0) return;

    switch (event) {
      case 'complete':
        if (!active.onComplete) return;
        playPresetPreview(active.preset, active.volume);
        break;
      case 'error':
        if (!active.onError) return;
        playErrorTone(active.volume);
        break;
      case 'export':
        if (!active.onExport) return;
        playConfirmTone(active.volume, false);
        break;
      case 'apply':
        if (!active.onApply) return;
        playConfirmTone(active.volume, true);
        break;
    }
  } catch {
    // ignore audio failures
  }
}

export function playCompletionChime(): void {
  playAppSound('complete');
}
