import type { PlatformId } from "@shared/types";

// 与 iOS 资源目录共用一套 SVG。Vite 会把这些相对 URL 改写为包内地址。
export function platformLogo(platform: PlatformId): string {
  return new URL(`../../../../shared/PlatformLogos.xcassets/platform-${platform}.imageset/${platform}.svg`, import.meta.url).href;
}
