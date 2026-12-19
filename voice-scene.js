// All geometry uses CSS pixels. Physical backing pixels are bounded so a
// high-DPI screen or a 4K monitor doesn't need an oversized canvas.
export function canvasScale(width, height, deviceScale = 1) {
  const area = Math.max(1, width * height);
  return Math.min(deviceScale || 1, 2.5, 8192 / Math.max(1, width, height), Math.sqrt(6_000_000 / area));
}

const TAU = 2 * Math.PI;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
export const approach = (from, to, rate, seconds) => from + (to - from) * (1 - Math.exp(-rate * seconds));

export function baseRadius(width, height) {
  return clamp(Math.min(width * 0.074, height * 0.052), 12, 46);
}

export function groundHeight(x, height) {
  return height * 0.73 + Math.min(28, height * 0.045) * (
    0.62 * Math.sin(x * 0.007) + 0.28 * Math.sin(x * 0.013 + 2) + 0.1 * Math.cos(x * 0.021)
  );
}

// Follow in screen space. A pre-zoom clamp fails at the top of a bounce
// because the pivot sits at the ground, far below the ball. Keep the ring,
// pointer and the largest squash inside the field after scaling.
export function frameBall({ width, height, ball, cameraZoom, cameraY, groundY, lowMotion }, dt) {
  const radius = ball.radius * 1.14 + 16;
  const zoom = Math.min(cameraZoom, Math.max(0.01, Math.min(width * 0.31, height * 0.4) / radius));
  const inset = Math.min(height / 2, radius * zoom + Math.min(8, height * 0.035));
  const naturalY = groundY + (ball.y - groundY) * zoom;
  const target = Math.max(0, height * 0.32 - naturalY);
  const follow = approach(-cameraY * zoom, target, target > -cameraY * zoom ? 14 : 8, dt);
  const y = lowMotion ? height * 0.46 : clamp(naturalY + follow, inset, height - inset);
  return { zoom, y, cameraY: (naturalY - y) / zoom };
}

// A stable field avoids flashes of random stars during resize and rotation.
export function makeSky(width, height) {
  const stars = [];
  const count = Math.min(180, 18 + Math.floor(width * height / 8800));
  let seed = 113;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  for (let i = 0; i < count; i++) {
    stars.push({ x: random() * (width + 16), y: random() * height * 0.76,
      size: 0.5 + random() ** 3 * 1.45, phase: random() * TAU, bright: i % 14 === 0 });
  }
  return stars;
}

function star(ctx, x, y, size) {
  ctx.beginPath();
  ctx.moveTo(x - size, y);
  ctx.quadraticCurveTo(x, y, x, y - size * 1.22);
  ctx.quadraticCurveTo(x, y, x + size, y);
  ctx.quadraticCurveTo(x, y, x, y + size * 1.22);
  ctx.quadraticCurveTo(x, y, x - size, y);
  ctx.fill();
}

export function drawSky(ctx, scene, time) {
  const { width: w, height: h, scrollX, stars, lowMotion } = scene;
  const sky = ctx.createRadialGradient(w * 0.52, h * 0.74, 0, w * 0.52, h * 0.65, Math.max(w * 0.66, h * 0.78));
  sky.addColorStop(0, '#342858');
  sky.addColorStop(0.4, '#211d42');
  sky.addColorStop(0.82, '#10142b');
  sky.addColorStop(1, '#0d1020');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);
  const offset = lowMotion ? 0 : scrollX;
  for (const point of stars) {
    const x = ((point.x - offset * 0.04) % (w + 16) + w + 16) % (w + 16) - 8;
    ctx.globalAlpha = lowMotion ? 0.62 : 0.55 + 0.28 * Math.sin(time * 1.25 + point.phase);
    ctx.fillStyle = point.bright ? '#befff6' : '#d8d9ff';
    if (point.bright) {
      star(ctx, x, point.y, 2.4 + point.size);
    } else {
      ctx.beginPath();
      ctx.arc(x, point.y, point.size, 0, TAU);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;

  // Layered wave paths use the same geometry for edge and fill.
  for (let i = 0; i < 3; i++) {
    const phase = 3.4 * i + 1;
    const u = offset * (0.1 + 0.12 * i);
    const a = Math.min(82, h * 0.11) * (1 - 0.15 * i);
    const f = TAU / clamp(w * 0.9, 470, 1460);
    const baseline = h * (0.57 + i * 0.062);
    ctx.beginPath();
    for (let x = -5; x < w + 10; x += 5) {
      const t = (x + u) * f;
      const y = baseline + a * (0.76 * Math.sin(t + phase) + 0.37 * Math.sin(t * 1.67 - i));
      ctx.lineTo(x, y);
    }
    ctx.strokeStyle = ['#937aff55', '#8d9aff42', '#6ae0d752'][i];
    ctx.lineWidth = 1.3;
    ctx.stroke();
    ctx.lineTo(w + 10, h);
    ctx.lineTo(-5, h);
    const gradient = ctx.createLinearGradient(0, baseline - a, 0, h);
    gradient.addColorStop(0, ['#5843a968', '#333577cd', '#213261cf'][i]);
    gradient.addColorStop(1, '#10132d');
    ctx.fillStyle = gradient;
    ctx.fill();
  }
}

export function drawGround(ctx, { width, height, scrollX, cameraZoom: zoom, ball, groundY, cameraY }) {
  const left = ball.x - ball.x / zoom - 5;
  const right = ball.x + (width - ball.x) / zoom + 5;
  const bottom = groundY + cameraY + (height - groundY) / zoom + 5;
  if (bottom < groundY - 32) return;
  const track = ctx.createLinearGradient(left, 0, right, 0);
  track.addColorStop(0, '#9486d5');
  track.addColorStop(0.4, '#c4aeff');
  track.addColorStop(0.64, '#85c4ef');
  track.addColorStop(1, '#6ce3d1');
  ctx.beginPath();
  const step = 4 / zoom;
  for (let x = left; x <= right + step; x += step) ctx.lineTo(x, groundHeight(scrollX + x, height));
  ctx.lineWidth = 8 / zoom;
  ctx.strokeStyle = '#b09bfd20';
  ctx.stroke();
  ctx.lineWidth = 2 / zoom;
  ctx.strokeStyle = track;
  ctx.stroke();
  // Do not connect an offscreen wave back into the viewport when high in the air.
  const edge = Math.max(bottom, groundY + 33);
  ctx.lineTo(right + step, edge);
  ctx.lineTo(left, edge);
  const shading = ctx.createLinearGradient(0, groundY - 20, 0, edge);
  shading.addColorStop(0, '#272551');
  shading.addColorStop(0.5, '#191b39');
  shading.addColorStop(1, '#111329');
  ctx.fillStyle = shading;
  ctx.fill();
}

export function drawOrb(ctx, scene, intensity) {
  const { ball, ballHue: hue, ballSat: sat, ballLit: lit, lowMotion, trustVividness } = scene;
  const r = ball.radius;
  const squash = lowMotion ? 1 : ball.squash;
  const alpha = clamp(scene._resPresence, 0, 1);
  ctx.save();
  ctx.translate(ball.x, ball.y);
  const glowSize = r * (2.6 + intensity) * (0.8 + 0.2 * trustVividness);
  const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, glowSize);
  glow.addColorStop(0, scene.getBallColor(0.52));
  glow.addColorStop(0.55, scene.getBallColor(0.16));
  glow.addColorStop(1, scene.getBallColor(0));
  ctx.fillStyle = glow;
  ctx.fillRect(-glowSize, -glowSize, glowSize * 2, glowSize * 2);

  ctx.save();
  ctx.scale(1 + (1 - squash) * 0.23, squash);
  ctx.translate(0, r * (1 - squash) * 0.65);
  const body = ctx.createRadialGradient(-0.37 * r, -0.62 * r, 0, 0, 0, r * 1.08);
  body.addColorStop(0, 'hsl(' + (hue - 17) + ', 84%, 92%)');
  body.addColorStop(0.29, 'hsl(' + (hue - 12) + ', ' + sat + '%, ' + Math.min(lit + 22, 88) + '%)');
  body.addColorStop(0.65, scene.getBallColor());
  body.addColorStop(0.88, 'hsl(' + (hue + 22) + ', ' + sat + '%, ' + lit + '%)');
  body.addColorStop(1, '#e1ceff');
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = '#ffffff72';
  ctx.lineWidth = 0.9;
  ctx.stroke();
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#ffffffbc';
  ctx.lineWidth = Math.max(1.4, r * 0.085);
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.74, 3.86, 4.26);
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.arc(-r * 0.19, -r * 0.74, r * 0.045, 0, TAU);
  ctx.fill();
  ctx.restore();

  // One ring for the same control position as the resonance meter.
  // The marker provides a position cue even with color perception differences.
  const ring = r + 8;
  const start = Math.PI * 0.8;
  const span = Math.PI * 1.4;
  ctx.lineWidth = 1.6;
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#ccc8ff54';
  ctx.beginPath();
  ctx.arc(0, 0, ring, start, start + span);
  ctx.stroke();
  if (scene._resDisplayValue != null && alpha > 0) {
    const value = clamp(scene._resDisplayValue, 0, 1);
    const angle = start + span * value;
    const light = scene.colorblindMode ? 56 + value * 28 : 77;
    const tone = scene.colorblindMode ? 215 - value * 161 : 240 + value * 155;
    const color = 'hsl(' + tone + ', 98%, ' + light + '%)';
    ctx.globalAlpha = alpha * (0.65 + 0.35 * clamp(scene.analyzer.resonanceConfidenceV2, 0, 1));
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.arc(0, 0, ring, start, angle);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(Math.cos(angle) * ring, Math.sin(angle) * ring, 3.6, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}
