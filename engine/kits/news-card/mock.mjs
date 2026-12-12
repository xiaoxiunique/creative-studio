// 媒体窗里的占位内容：没有真截图时，用代码画推文串 / 聊天对话。真做视频时换成 media: [{ img: 截图路径 }]。
//   media: [{ at: 0, draw: tweets([{ name, handle, text, likes }]) }, { at: 2, draw: chat([['user', 'hello'], ['ai', '……']]) }]
const FB = '"PingFang SC", AppleEmoji';

function wrap(c, text, maxW) {
  const out = []; let cur = '';
  for (const ch of text) { if (c.measureText(cur + ch).width > maxW && cur) { out.push(cur); cur = ch; } else cur += ch; }
  return [...out, cur];
}

const HUES = [210, 20, 280, 140, 340];

export function tweets(list) {
  return (c, w, h, lt) => {
    const k = w / 684, pad = 22 * k;
    c.fillStyle = '#000'; c.fillRect(0, 0, w, h);
    let y = pad + 6 * k;
    list.forEach((tw, i) => {
      const a = Math.min(1, Math.max(0, (lt - i * .25) / .3));
      c.save(); c.globalAlpha *= a; c.translate(0, (1 - a) * 12 * k);
      c.fillStyle = `hsl(${HUES[i % HUES.length]},55%,55%)`; c.beginPath(); c.arc(pad + 18 * k, y + 18 * k, 18 * k, 0, 7); c.fill();
      c.textAlign = 'left'; c.textBaseline = 'middle';
      c.font = `600 ${15 * k}px ${FB}`; c.fillStyle = '#fff'; c.fillText(tw.name, pad + 46 * k, y + 10 * k);
      const nw = c.measureText(tw.name).width;
      c.fillStyle = '#1d9bf0'; c.beginPath(); c.arc(pad + 46 * k + nw + 10 * k, y + 10 * k, 6 * k, 0, 7); c.fill();
      c.font = `${13 * k}px ${FB}`; c.fillStyle = '#71767b'; c.fillText(`@${tw.handle} · ${tw.ago ?? '1小时'}`, pad + 46 * k + nw + 22 * k, y + 10 * k);
      c.font = `${15 * k}px ${FB}`; c.fillStyle = '#e7e9ea';
      const lines = wrap(c, tw.text, w - pad * 2 - 46 * k);
      lines.forEach((s, j) => c.fillText(s, pad + 46 * k, y + 34 * k + j * 22 * k));
      const by = y + 34 * k + lines.length * 22 * k + 6 * k;
      c.font = `${12 * k}px ${FB}`; c.fillStyle = '#71767b';
      ['💬 ' + (tw.replies ?? 12), '🔁 ' + (tw.rts ?? 48), '♡ ' + (tw.likes ?? 320), '📊 ' + (tw.views ?? '2.4万')].forEach((s, j) => c.fillText(s, pad + 46 * k + j * 120 * k, by));
      c.restore();
      y = by + 22 * k;
      c.fillStyle = '#2f3336'; c.fillRect(0, y - 8 * k, w, 1 * k);
    });
  };
}

export function chat(turns) {
  return (c, w, h, lt) => {
    const k = w / 684, pad = 26 * k;
    c.fillStyle = '#faf9f5'; c.fillRect(0, 0, w, h);
    let y = pad + 10 * k;
    turns.forEach(([who, text], i) => {
      if (lt < i * .5) return;
      c.font = `${15 * k}px ${FB}`; c.textBaseline = 'middle';
      if (who === 'user') {
        const tw = Math.min(c.measureText(text).width, w * .6), lines = wrap(c, text, w * .6), bh = lines.length * 22 * k + 18 * k;
        c.fillStyle = '#ecebe6'; c.beginPath(); c.roundRect(w - pad - tw - 28 * k, y, tw + 28 * k, bh, 14 * k); c.fill();
        c.fillStyle = '#222'; c.textAlign = 'left'; lines.forEach((s, j) => c.fillText(s, w - pad - tw - 14 * k, y + 20 * k + j * 22 * k));
        y += bh + 26 * k;
      } else {
        const lines = wrap(c, text, w - pad * 2);
        c.fillStyle = '#222'; c.textAlign = 'left'; lines.forEach((s, j) => c.fillText(s, pad, y + 10 * k + j * 24 * k));
        y += lines.length * 24 * k + 30 * k;
      }
    });
  };
}
