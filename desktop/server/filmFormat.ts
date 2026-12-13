import type { FilmOptions, Ratio } from './types';
import { availableVoices, voiceDefaults } from './production/voices';

export type { FilmOptions, Ratio } from './types';

export const formats = {
  '9:16': { width: 1080, height: 1920, inset: 1440, captions: '1480–1780' },
  '16:9': { width: 1920, height: 1080, inset: 810, captions: '840–1000' },
  '1:1': { width: 1080, height: 1080, inset: 810, captions: '840–1000' },
} satisfies Record<Ratio, object>;

export function isRatio(value: unknown): value is Ratio {
  return typeof value === 'string' && Object.hasOwn(formats, value);
}

export function filmOptions(input: Partial<FilmOptions>, base?: FilmOptions): FilmOptions {
  const voice = availableVoices.find(v => v.id === input.voice)?.id ?? base?.voice ?? voiceDefaults().defaultVoice;
  return {
    ratio: isRatio(input.ratio) ? input.ratio : base?.ratio ?? '9:16',
    music: typeof input.music === 'boolean' ? input.music : base?.music ?? true,
    voice,
    direction: typeof input.direction === 'string' && input.direction.length <= 800 ? input.direction : base?.direction ?? '',
  };
}
