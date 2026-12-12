// macOS font files used across projects. useFonts('pingfang', 'emoji') registers them with Skia.
// Families: pingfang "PingFang SC" · xingkai "Xingkai SC" · libian "Libian SC" · songti "Songti SC"
// din "DIN Condensed" · avenirCondensed "Avenir Next Condensed" · emoji 'AppleEmoji' · ysbth 'YSBTH' (优设标题黑, free for commercial use)
// interTight 'Inter Tight' · jetbrainsMono 'JetBrains Mono' · fraunces 'Fraunces' (variable) · poppins 'Poppins' (500/600/700) — OFL, bundled in assets/fonts/
import { GlobalFonts } from '@napi-rs/canvas';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BUNDLED = fileURLToPath(new URL('../assets/fonts/', import.meta.url));
const ASSETS_V2 = '/System/Library/AssetsV2';
const A = `${ASSETS_V2}/com_apple_MobileAsset_Font8/`;

function findMobileAssetFont(preferred, fileName) {
  if (existsSync(preferred)) return preferred;
  if (existsSync(ASSETS_V2)) {
    for (const root of readdirSync(ASSETS_V2)) {
      if (!root.startsWith('com_apple_MobileAsset_Font')) continue;
      const base = join(ASSETS_V2, root);
      try {
        for (const d of readdirSync(base)) {
          const p = join(base, d, 'AssetData', fileName);
          if (existsSync(p)) return p;
        }
      } catch {}
    }
  }
  for (const dir of ['/System/Library/Fonts', '/System/Library/Fonts/Supplemental']) {
    const p = join(dir, fileName);
    if (existsSync(p)) return p;
  }
  return preferred;
}

export const FONT_FILES = {
  pingfang: [findMobileAssetFont(A + '86ba2c91f017a3749571a82f2c6d890ac7ffb2fb.asset/AssetData/PingFang.ttc', 'PingFang.ttc')],
  xingkai: [findMobileAssetFont(A + '13b8ce423f920875b28b551f9406bf1014e0a656.asset/AssetData/Xingkai.ttc', 'Xingkai.ttc')],
  libian: [findMobileAssetFont(A + 'a304e3396d019087ab67af77f5e398977529007d.asset/AssetData/Libian.ttc', 'Libian.ttc')],
  songti: ['/System/Library/Fonts/Supplemental/Songti.ttc'],
  din: ['/System/Library/Fonts/Supplemental/DIN Condensed Bold.ttf'],
  avenirCondensed: ['/System/Library/Fonts/Avenir Next Condensed.ttc'],
  emoji: ['/System/Library/Fonts/Apple Color Emoji.ttc', 'AppleEmoji'],
  interTight: [BUNDLED + 'InterTight.ttf', 'Inter Tight'],
  jetbrainsMono: [BUNDLED + 'JetBrainsMono.ttf', 'JetBrains Mono'],
  fraunces: [BUNDLED + 'Fraunces.ttf', 'Fraunces'],
  poppins: ['Medium', 'SemiBold', 'Bold'].map(w => [BUNDLED + `Poppins-${w}.ttf`, 'Poppins']),
  ysbth: [join(process.env.HOME ?? '', 'Library/Fonts/可免费商用中文字体「优设标题黑」立即下载！.ttf'), 'YSBTH'],
};

const warnedFonts = new Set();
export function useFonts(...keys) {
  for (const k of keys) {
    const spec = FONT_FILES[k];
    if (!spec) throw new Error(`未知字体键：${k}（可选：${Object.keys(FONT_FILES).join(', ')}）`);
    for (const f of Array.isArray(spec[0]) ? spec : [spec]) {
      if (!existsSync(f[0])) {
        if (!warnedFonts.has(f[0])) {
          warnedFonts.add(f[0]);
          console.warn(`[fonts] 未找到字体文件（${k}）：${f[0]}，将回退系统默认字体`);
        }
        continue;
      }
      GlobalFonts.registerFromPath(...f);
    }
  }
}
