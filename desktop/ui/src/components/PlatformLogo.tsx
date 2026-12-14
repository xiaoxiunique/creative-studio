import xiaohongshu from '../assets/platforms/xiaohongshu.svg?url';
import douyin from '../assets/platforms/douyin.svg?url';
import channels from '../assets/platforms/channels.svg?url';
import kuaishou from '../assets/platforms/kuaishou.svg?url';
import weibo from '../assets/platforms/weibo.svg?url';
import bilibili from '../assets/platforms/bilibili.svg?url';
import type { PublishPlatform } from '../../../server/types';

const LOGOS: Record<PublishPlatform, { src: string; color: string; colored?: boolean }> = {
  xiaohongshu: { src: xiaohongshu, color: '#FF2442' },
  douyin: { src: douyin, color: '#000', colored: true },
  channels: { src: channels, color: '#FA9D3B' },
  kuaishou: { src: kuaishou, color: '#FF4906' },
  weibo: { src: weibo, color: '#E6162D' },
  bilibili: { src: bilibili, color: '#00A1D6' },
};

export function PlatformLogo({ platform, size = 34 }: { platform: PublishPlatform; size?: number }) {
  const logo = LOGOS[platform];
  if (!logo) return null;
  const radius = Math.round(size * 0.28);
  return <span className="platform-logo" style={{ width: size, height: size, borderRadius: radius, background: logo.color }} aria-hidden="true">
    {logo.colored
      ? <img src={logo.src} alt="" style={{ width: '68%', height: '68%', objectFit: 'contain' }} />
      : <img className="platform-logo-mark" src={logo.src} alt="" />}
  </span>;
}
