import test from 'node:test';
import assert from 'node:assert/strict';
import { approach, baseRadius, canvasScale, frameBall, groundHeight, makeSky } from './voice-scene.js';

const sizes = [[260, 60], [280, 382], [568, 128], [414, 618], [768, 660], [1440, 720], [3840, 1910], [8640, 4320]];

test('the ring fits after applying the actual camera transform even at extreme zoom and altitude', () => {
  for (const [width, height] of sizes) {
    const groundY = height * 0.73;
    const radius = baseRadius(width, height) * 1.6;
    const ball = { x: width * 0.45, radius };
    for (const cameraZoom of [0.55, 1.42, 3.2]) for (const cameraY of [-2 * height, 0, height]) {
      for (const altitude of [0, 0.52, 1.3]) for (const lowMotion of [false, true]) {
        ball.y = groundHeight(ball.x, height) - radius - altitude * height;
        const view = frameBall({ width, height, ball, cameraZoom, cameraY, groundY, lowMotion }, 0.016);
        const y = groundY + view.zoom * (ball.y - groundY - view.cameraY);
        const edge = view.zoom * (radius + 12);
        assert.ok(view.zoom > 0 && view.zoom <= cameraZoom);
        assert.ok(y > edge && y + edge < height, JSON.stringify({ width, height, altitude, view, y, edge }));
        assert.ok(ball.x > edge && ball.x + edge < width);
        assert.ok(Math.abs(view.y - y) < 1e-8);
        if (lowMotion) assert.equal(view.y, 0.46 * height);
      }
    }
  }
});

test('canvas memory and decoration are bounded on retina, 4K and hidden stages', () => {
  for (const [w, h] of [...sizes, [0, 0]]) {
    for (const dpr of [0.8, 1, 1.25, 2, 3, 4]) {
      const k = canvasScale(w, h, dpr);
      assert.ok(k > 0 && k <= dpr);
      assert.ok(w * h * k * k <= 6_000_001 && Math.max(w, h) * k <= 8192);
    }
    const sky = makeSky(w, h);
    assert.deepEqual(makeSky(w, h), sky);
    assert.ok(sky.length <= 180);
  }
});

test('easing is consistent over a second on high and low refresh screens', () => {
  for (const hz of [20, 60, 90, 120, 144]) {
    let z = 1;
    for (let i = 0; i < hz; i++) z = approach(z, 3, 5, 1 / hz);
    assert.ok(Math.abs(z - approach(1, 3, 5, 1)) < 1e-10);
  }
});

test('rapid syllables and orientation changes keep the ball visible, reduced motion keeps it still', async () => {
  globalThis.document = { getElementById: () => null };
  globalThis.window = { devicePixelRatio: 3 };
  const { VoxBallGame } = await import('./app.js');
  for (const lowMotion of [false, true]) {
    const g = Object.assign(Object.create(VoxBallGame.prototype), {
      lowMotion, isRunning: true, width: 0, height: 0, cameraY: 0, cameraZoom: 1.42, userZoomMultiplier: 2.2,
      scrollX: 0, scrollSpeed: 0, particleScale: 1, particles: [], trailPoints: [], sparkles: [],
      analyzer: { lastPitch: 150, smoothPitchHz: 150, pitchConfidence: 1,
        metrics: { bounce: 1, vowel: 1, articulation: 0.8, snrConfidence: 1 } },
      ball: { x: 0, y: 0, radius: 22, baseRadius: 22, vy: 0, squash: 1, onGround: true },
      prosodyScore: 1, trustVividness: 1, ctx: { setTransform() {} },
    });
    for (const [width, height] of sizes.slice(0, -1)) {
      g.canvas = { parentElement: { getBoundingClientRect: () => ({ width, height }) } };
      g.resize();
      for (let i = 0; i < 180; i++) {
        g.analyzer.syllableImpulse = i % 6 < 4 ? 1 : 0;
        g.update(1 / 60);
        const y = g.groundY + g.cameraZoom * (g.ball.y - g.groundY - g.cameraY);
        const edge = g.cameraZoom * (g.ball.radius + 12);
        assert.ok(y > edge && y + edge < height);
        if (lowMotion) {
          assert.ok(Math.abs(y - height * 0.46) < 1e-8);
          assert.equal(g.scrollX, 0);
          assert.equal(g.particles.length + g.sparkles.length + g.trailPoints.length, 0);
        }
      }
      if (!lowMotion) assert.ok(g.scrollX > 0);
    }
  }
});
