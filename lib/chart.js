/**
 * Canvas charts. Colours always come from the active theme's CSS variables,
 * so switching theme re-paints everything consistently.
 */

export function readThemeColors(el = document.body) {
  const s = getComputedStyle(el);
  const get = (name, fallback) => s.getPropertyValue(name).trim() || fallback;
  return {
    main: get('--main', '#00f0ff'),
    dim: get('--text-untyped', '#5a668a'),
    text: get('--text-correct', '#ffffff'),
    bad: get('--text-incorrect', '#ff0055'),
    font: get('--font', 'monospace'),
  };
}

/** Size a canvas for the device pixel ratio and return a ready 2D context. */
function prepare(canvas, cssHeight) {
  const dpr = window.devicePixelRatio || 1;
  const cssWidth = canvas.parentElement.getBoundingClientRect().width || 600;
  canvas.width = Math.round(cssWidth * dpr);
  canvas.height = Math.round(cssHeight * dpr);
  canvas.style.width = '100%';
  canvas.style.height = `${cssHeight}px`;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssWidth, cssHeight);
  return { ctx, w: cssWidth, h: cssHeight };
}

/**
 * WPM over time: solid line is your run (instantaneous), dashed is the ghost
 * of your personal best on the same settings.
 */
export function drawWpmChart(canvas, { you = [], ghost = [], colors }) {
  const { ctx, w, h } = prepare(canvas, 200);
  const c = colors ?? readThemeColors();
  const pad = { top: 16, right: 16, bottom: 26, left: 42 };
  const gw = w - pad.left - pad.right;
  const gh = h - pad.top - pad.bottom;

  const peak = Math.max(10, ...you, ...ghost) * 1.15;
  const count = Math.max(you.length, ghost.length, 2);
  const x = (i) => pad.left + (i / (count - 1)) * gw;
  const y = (v) => pad.top + gh - (v / peak) * gh;

  ctx.font = `500 10px ${c.font}`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= 4; i++) {
    const val = Math.round((peak * i) / 4);
    const yy = y(val);
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.beginPath();
    ctx.moveTo(pad.left, yy);
    ctx.lineTo(w - pad.right, yy);
    ctx.stroke();
    ctx.fillStyle = c.dim;
    ctx.fillText(String(val), pad.left - 8, yy);
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const steps = Math.min(count - 1, 5);
  for (let i = 0; i <= steps; i++) {
    const idx = Math.round((i * (count - 1)) / Math.max(1, steps));
    ctx.fillStyle = c.dim;
    ctx.fillText(`${idx}s`, x(idx), h - pad.bottom + 8);
  }

  const line = (series, { color, dashed = false, fill = false }) => {
    if (series.length < 2) return;
    ctx.save();
    ctx.beginPath();
    ctx.setLineDash(dashed ? [4, 4] : []);
    ctx.lineWidth = dashed ? 1.5 : 2.5;
    ctx.strokeStyle = color;
    ctx.globalAlpha = dashed ? 0.65 : 1;
    series.forEach((v, i) => (i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v))));
    ctx.stroke();

    if (fill) {
      ctx.lineTo(x(series.length - 1), y(0));
      ctx.lineTo(x(0), y(0));
      ctx.closePath();
      const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + gh);
      grad.addColorStop(0, color);
      grad.addColorStop(1, 'transparent');
      ctx.globalAlpha = 0.18;
      ctx.fillStyle = grad;
      ctx.fill();
    }
    ctx.restore();
  };

  line(ghost, { color: c.dim, dashed: true });
  line(you, { color: c.main, fill: true });

  if (!you.length) {
    ctx.fillStyle = c.dim;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('not enough data yet', w / 2, h / 2);
  }
}

/** WPM trend across recent attempts. */
export function drawTrendChart(canvas, { attempts = [], colors }) {
  const { ctx, w, h } = prepare(canvas, 160);
  const c = colors ?? readThemeColors();

  if (attempts.length < 2) {
    ctx.fillStyle = c.dim;
    ctx.font = `500 11px ${c.font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('finish two tests to see a trend', w / 2, h / 2);
    return;
  }

  const pad = { top: 14, right: 14, bottom: 18, left: 36 };
  const gw = w - pad.left - pad.right;
  const gh = h - pad.top - pad.bottom;
  const series = attempts.map((a) => a.wpm).reverse(); // oldest -> newest
  const peak = Math.max(10, ...series) * 1.2;
  const x = (i) => pad.left + (i / (series.length - 1)) * gw;
  const y = (v) => pad.top + gh - (v / peak) * gh;

  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.font = `500 10px ${c.font}`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= 2; i++) {
    const val = Math.round((peak * i) / 2);
    const yy = y(val);
    ctx.beginPath();
    ctx.moveTo(pad.left, yy);
    ctx.lineTo(w - pad.right, yy);
    ctx.stroke();
    ctx.fillStyle = c.dim;
    ctx.fillText(String(val), pad.left - 6, yy);
  }

  const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + gh);
  grad.addColorStop(0, c.main);
  grad.addColorStop(1, 'transparent');

  ctx.beginPath();
  series.forEach((v, i) => (i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v))));
  ctx.strokeStyle = c.main;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.lineTo(x(series.length - 1), y(0));
  ctx.lineTo(x(0), y(0));
  ctx.closePath();
  ctx.globalAlpha = 0.16;
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.globalAlpha = 1;

  series.forEach((v, i) => {
    ctx.beginPath();
    ctx.arc(x(i), y(v), 2.5, 0, Math.PI * 2);
    ctx.fillStyle = c.main;
    ctx.fill();
  });
}
