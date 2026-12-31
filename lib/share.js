/**
 * Renders a run to a 1200x630 PNG so it can be posted — typed scores are the
 * most shareable thing a typing test produces.
 */

import { readThemeColors } from './chart.js';

const W = 1200;
const H = 630;

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function renderShareCard(result) {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const c = readThemeColors();

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#0b0a1f');
  bg.addColorStop(0.55, '#150f33');
  bg.addColorStop(1, '#05040f');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Accent glow, tinted by the current theme.
  const glow = ctx.createRadialGradient(W * 0.78, H * 0.2, 20, W * 0.78, H * 0.2, 460);
  glow.addColorStop(0, c.main);
  glow.addColorStop(1, 'transparent');
  ctx.globalAlpha = 0.16;
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  ctx.globalAlpha = 1;

  // Subtle grid.
  ctx.strokeStyle = 'rgba(255,255,255,0.045)';
  ctx.lineWidth = 1;
  for (let x = 0; x < W; x += 48) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }
  for (let y = 0; y < H; y += 48) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }

  // Wordmark.
  ctx.fillStyle = c.main;
  ctx.font = '700 26px "DejaVu Sans Mono", monospace';
  ctx.textBaseline = 'top';
  ctx.fillText('ARPITTYPES', 72, 64);
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.font = '500 20px "DejaVu Sans Mono", monospace';
  ctx.fillText('// typing test', 268, 70);

  // The score.
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 200px "DejaVu Sans Mono", monospace';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(String(result.wpm), 64, 330);

  const wpmWidth = ctx.measureText(String(result.wpm)).width;
  ctx.fillStyle = c.main;
  ctx.font = '700 44px "DejaVu Sans Mono", monospace';
  ctx.fillText('wpm', 64 + wpmWidth + 20, 330);

  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.font = '500 24px "DejaVu Sans Mono", monospace';
  ctx.fillText(`${result.modeLabel}  ·  ${result.rank}`, 68, 380);

  // Stat strip.
  const stats = [
    ['accuracy', `${result.acc}%`],
    ['consistency', `${result.cons}%`],
    ['raw', String(result.raw)],
    ['errors', String(result.err)],
  ];
  const boxW = 200;
  const boxH = 108;
  const gap = 22;
  let x = 68;
  const y = H - 68 - boxH;
  for (const [label, value] of stats) {
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    roundRect(ctx, x, y, boxW, boxH, 16);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.stroke();

    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.font = '500 15px "DejaVu Sans Mono", monospace';
    ctx.fillText(label.toUpperCase(), x + 20, y + 34);

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 40px "DejaVu Sans Mono", monospace';
    ctx.fillText(value, x + 20, y + 82);

    x += boxW + gap;
  }

  ctx.fillStyle = 'rgba(255,255,255,0.3)';
  ctx.font = '500 16px "DejaVu Sans Mono", monospace';
  ctx.textAlign = 'right';
  ctx.fillText('arpittypes.vercel.app', W - 72, H - 40);
  ctx.textAlign = 'left';

  return canvas;
}

export function toBlob(canvas) {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

export async function shareResult(result) {
  const canvas = renderShareCard(result);
  const blob = await toBlob(canvas);
  if (!blob) return 'none';

  const file = new File([blob], 'arpittypes.png', { type: 'image/png' });
  const canShareFiles =
    navigator.canShare && navigator.canShare({ files: [file] });

  if (canShareFiles) {
    try {
      await navigator.share({
        files: [file],
        title: `${result.wpm} wpm on ArpitTypes`,
        text: `${result.wpm} wpm · ${result.acc}% accuracy · ${result.modeLabel}`,
      });
      return 'shared';
    } catch (err) {
      if (err.name === 'AbortError') return 'cancelled';
      // fall through to download
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `arpittypes-${result.wpm}wpm.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return 'downloaded';
}
