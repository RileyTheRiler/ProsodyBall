// These words divide the existing meter into equal parts. They describe
// the selected scale only. Never convert them into goals or alert limits.
export function positionWord(value) {
  if (!Number.isFinite(value) || value < 0 || value > 1) return '—';
  return value < 1 / 3 ? 'Lower' : value < 2 / 3 ? 'Middle' : 'Upper';
}

export function meterRange(span) {
  return span?.source === 'calibrated' ? 'Personal range' : 'Default range';
}

export function recordedNumbers(result) {
  const r = result?.resonance;
  if (!r || positionWord(r.control) === '—' || !(Number.isFinite(r.spacingHz) && r.spacingHz > 0)) return '';
  const hz = n => Math.round(n).toLocaleString();
  const range = r.lowHz > 0 && r.highHz >= r.lowHz ? ' · middle half ' + hz(r.lowHz) + '–' + hz(r.highHz) + ' Hz' : '';
  return 'Median formant spacing ' + hz(r.spacingHz) + ' Hz' + range + '. ' +
    meterRange(result.span) + ' · ' + Math.round(100 * r.control) + '% along the meter.';
}
