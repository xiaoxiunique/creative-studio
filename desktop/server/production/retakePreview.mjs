// Copied into the shot workspace as preview.mjs. Only the candidate layers change between runs.
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const film = join(import.meta.dir, '.preview/projects/demo/film');
const [{ id }] = JSON.parse(readFileSync(join(film, 'storyboard.json'), 'utf8'));
const { lockCaptions } = JSON.parse(readFileSync('shot.json', 'utf8'));
copyFileSync(existsSync('scene.mjs') ? 'scene.mjs' : 'previous.mjs', join(film, 'layers/.scene.mjs'));
if (existsSync('previous-captions.mjs')) {
  const source = !lockCaptions && existsSync('captions.mjs') ? 'captions.mjs' : 'previous-captions.mjs';
  copyFileSync(source, join(film, 'layers/.captions.mjs'));
}
const result = spawnSync('bun', ['../../../tools/film.mjs', 'preview', id], { cwd: film, stdio: 'inherit' });
if (result.status !== 0) process.exit(result.status ?? 1);
console.log('接触表：' + join(film, 'prev', id + '_sheet.png'));
