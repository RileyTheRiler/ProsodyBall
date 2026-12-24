import assert from 'node:assert/strict';

export async function checkSettings(page) {
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('vox:micDeviceId', 'saved-external-mic');
    localStorage.setItem('vox:resonance:profile:v1', JSON.stringify({
      metricVersion: 2, span: { min: 0.38, max: 0.58 }, spanSource: 'calibrated', ceilingHz: 5000,
    }));
    const rule = { metric: 'resonance', enabled: true, metricVersion: 2, direction: 'below', threshold: 43 };
    localStorage.setItem('vox:vibration:v1', JSON.stringify({
      enabled: false, rules: [
        { ...rule, id: 1, spanId: 'calibrated/0.3800-0.5800' },
        { ...rule, id: 2, spanId: 'population/pb1952' },
      ],
    }));
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.voxGame);
  await page.click('#settingsBtn');
  await page.waitForFunction(() => document.getElementById('micDeviceSelect').value === 'saved-external-mic',
    { timeout: 4000 });
  assert.deepEqual(await page.evaluate(() => {
    const g = window.voxGame;
    return [g.analyzer.resonanceSpanId, ...g.vibration.rules.map(r => !!r.suspended),
      document.getElementById('targetResonance').hidden, localStorage.getItem('vox:micDeviceId')];
  }), ['calibrated/0.3800-0.5800', false, true, false, 'saved-external-mic']);
  await page.focus('#settingsCalibrationTab');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'settingsLiveTab');
  await page.select('#settingsPitchSelect', 'range');
  await page.select('#settingsWindowSelect', '0');
  assert.deepEqual(await page.evaluate(() => [window.voxGame.pitchDisplayMode, window.voxGame._avgWindowSecs,
    document.getElementById('pitchDisplaySelect').value, document.getElementById('avgWindowSelect').value]), ['hz', 0, 'hz', '0']);
  await page.focus('#settingsWindowSelect');
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
  await page.waitForFunction(() => !document.getElementById('settingsLiveToggle').hidden);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'settingsWindowSelect');
  await page.select('#settingsWindowSelect', '5');
  await page.setViewport({ width: 1024, height: 768, deviceScaleFactor: 1 });
  await page.waitForFunction(() => document.getElementById('settingsLiveToggle').hidden);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'settingsWindowSelect');
  await page.click('#settingsAppearanceTab');
  await page.select('#motionToggle', 'low');
  await page.click('#paletteToggle');
  await page.keyboard.press('Escape');
  await page.reload({ waitUntil: 'domcontentloaded' });
  assert.deepEqual(await page.evaluate(() => {
    const g = window.voxGame;
    return [g.pitchDisplayMode, g._avgWindowSecs, g.lowMotion, g.colorblindMode,
      document.getElementById('cbToggle').getAttribute('aria-pressed'), g.analyzer.lpcCeilingHz];
  }), ['range', 5, true, true, 'true', 5000]);
  await page.click('#settingsBtn');
  await page.evaluate(() => {
    const original = window.confirm;
    const g = window.voxGame;
    try {
      const remove = document.getElementById('clearRangeBtn');
      window.confirm = () => false;
      remove.click();
      if (!g.analyzer.resonanceProfileV2) throw new Error('Cancel removed a profile');
      window.confirm = () => true;
      remove.click();
      if (g.analyzer.resonanceProfileV2 || !g.vibration.rules[0].suspended ||
          !document.getElementById('targetResonance').hidden ||
          localStorage.getItem('vox:resonance:profile:v1') || localStorage.getItem('vox:averageSeconds') !== '5') {
        throw new Error('Calibration-only reset did not respect other preferences and suspend old coordinates');
      }
      g.recordings.push({ sessionId: 'mock' });
      let warning;
      window.confirm = text => { warning = text; return false; };
      document.getElementById('resetSettingsBtn').click();
      g.recordings.pop();
      if (!warning?.includes('clips') || !localStorage.getItem('vox:vibration:v1')) throw new Error('Reset could lose unsaved clips');
    } finally { window.confirm = original; }
    localStorage.clear();
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  console.log('Settings keyboard, rotation, persistence, microphone choice and calibrated targets passed');
}
