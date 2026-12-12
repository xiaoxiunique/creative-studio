import type { FilmOptions } from '../../../server/filmFormat';
import type { Original } from '../../../server/types';

export type VideoSettings = Pick<FilmOptions, 'voice' | 'direction'> & {
  images: string[];
  originals: Original[];
};

export type CreationControls = {
  value: VideoSettings & FilmOptions;
  change(patch: Partial<VideoSettings>): void;
  submit(): void;
};

export function videoInput({ originals, ...settings }: VideoSettings, script: string) {
  return { ...settings, script, opening: originals.filter(c => c.sentence == null), inserts: originals.filter(c => c.sentence != null) };
}
