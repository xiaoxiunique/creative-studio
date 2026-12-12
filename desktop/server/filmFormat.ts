export const formats = {
  '9:16': { width: 1080, height: 1920, inset: 1440, captions: '1480–1780' },
  '16:9': { width: 1920, height: 1080, inset: 810, captions: '840–1000' },
  '1:1': { width: 1080, height: 1080, inset: 810, captions: '840–1000' },
};
export type Ratio = keyof typeof formats;
export type FilmOptions = { ratio: Ratio; music: boolean; voice: string; direction: string };

export function isRatio(value: unknown): value is Ratio {
  return typeof value === 'string' && Object.hasOwn(formats, value);
}

export function filmOptions(input: Partial<FilmOptions>, base?: FilmOptions): FilmOptions {
  return {
    ratio: isRatio(input.ratio) ? input.ratio : base?.ratio ?? '9:16',
    music: typeof input.music === 'boolean' ? input.music : base?.music ?? true,
    voice: input.voice === 'none' || input.voice === 'mac' ? input.voice : base?.voice ?? 'mac',
    direction: typeof input.direction === 'string' && input.direction.length <= 800 ? input.direction : base?.direction ?? '',
  };
}
