import { parseResonanceProfile } from './resonance-metric.js';
import { parseVibrationPreferences, serializeVibrationPreferences } from './vibration-preferences.js';

const PORTABLE_KEY_PATTERNS = [
  /^vox:colorMode$/,
  /^vox:(showTone|spokenSummary|stageMode)$/,
  /^vox:daf:(delayMs|bassFilter)$/,
  /^vox:goalMode$/,
  /^vox:motionPreference$/,
  /^vox:(pitchDisplay|averageSeconds|alternatePalette|toneDisplay|onsetDisplay)$/,
  /^vox:(echoCancellation|noiseSuppression|autoGainControl|speechGate)$/,
  /^vox:vibration:v1$/,
  // The calibrated personal span. It travels with the vibration rules DELIBERATELY: those
  // thresholds are on `resonanceControl` (docs/RESONANCE_REDESIGN.md §7 question 3), so a rule
  // exported without its span would mean something different on the receiving device — the
  // per-device divergence D1 exists to prevent. It carries its own metric version inside, and
  // the importing build refuses a version it cannot interpret rather than reinterpreting it.
  /^vox:resonance:profile:v1$/,
  /^vox:bulb:(enabled|transport|hueLightId|bleNamePrefix|bleServiceUuid|bleWriteUuid|autoReconnect|throttleMs)$/,
];

const BOOLEAN_KEYS = new Set([
  'vox:alternatePalette', 'vox:showTone', 'vox:spokenSummary',
  'vox:daf:bassFilter',
  'vox:echoCancellation',
  'vox:noiseSuppression',
  'vox:autoGainControl',
  'vox:speechGate',
  'vox:bulb:enabled',
  'vox:bulb:autoReconnect',
]);

const BULB_TRANSPORTS = new Set([
  'mock', 'hue', 'homeassistant', 'http', 'webbluetooth', 'genericble', 'esp32',
]);

function normalizeBoolean(value) {
  if (value === 'true' || value === '1') return 'true';
  if (value === 'false' || value === '0') return 'false';
  return null;
}

export function normalizePortableSetting(key, value) {
  if (!isPortableSettingKey(key) || typeof value !== 'string') return null;
  if (BOOLEAN_KEYS.has(key)) return normalizeBoolean(value);

  if (key === 'vox:stageMode') return ['pitch','bounce'].includes(value) ? value : null;
  if (key === 'vox:colorMode') return new Set(['pitch', 'gender', 'resonance', 'blend']).has(value) ? value : null;
  if (key === 'vox:goalMode') return new Set(['explore', 'feminization', 'masculinization']).has(value) ? value : null;
  if (key === 'vox:motionPreference') return new Set(['auto', 'low', 'full']).has(value) ? value : null;
  if (key === 'vox:pitchDisplay') return ['hz', 'note', 'range'].includes(value) ? value : null;
  if (key === 'vox:averageSeconds') return ['0', '3', '5', '10'].includes(value) ? value : null;
  if (key === 'vox:toneDisplay') return ['tilt', 'h1h2'].includes(value) ? value : null;
  if (key === 'vox:onsetDisplay') return ['combined', 'rise', 'abrupt'].includes(value) ? value : null;
  if (key === 'vox:daf:delayMs') {
    const delay = Number(value);
    return Number.isInteger(delay) && delay >= 0 && delay <= 200 ? String(delay) : null;
  }
  if (key === 'vox:bulb:throttleMs') {
    const delay = Number(value);
    return Number.isInteger(delay) && delay >= 50 && delay <= 5000 ? String(delay) : null;
  }
  if (key === 'vox:bulb:hueLightId') return /^\d{1,4}$/.test(value) ? value : null;
  if (key === 'vox:bulb:bleServiceUuid' || key === 'vox:bulb:bleWriteUuid') {
    if (!value) return '';
    if (/^(?:0x)?[0-9a-f]{4}$/i.test(value)) return value.toLowerCase().replace(/^0x/, '');
    return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : null;
  }
  if (key === 'vox:bulb:transport') return BULB_TRANSPORTS.has(value) ? value : null;
  if (key === 'vox:resonance:profile:v1') {
    // Validated by the module that owns the schema, not by a second copy of its rules here. A
    // profile from another metric version fails to parse and is dropped from the bundle, which
    // is the correct outcome: it would be refused on import anyway.
    if (value.length > 100000) return null;
    return parseResonanceProfile(value).profile ? value : null;
  }
  if (key === 'vox:vibration:v1') {
    if (value.length > 100000) return null;
    try {
      const parsed = JSON.parse(value);
      if (!Array.isArray(parsed?.rules)) return null;
      const checked = parseVibrationPreferences(parsed);
      if (checked.rules.length !== parsed.rules.length) return null;
      return serializeVibrationPreferences(checked);
    } catch {
      return null;
    }
  }
  return value.length <= 512 ? value : null;
}

export function isPortableSettingKey(key) {
  return PORTABLE_KEY_PATTERNS.some((pattern) => pattern.test(key));
}

export function exportPortableSettings(storage) {
  const settings = {};
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key) continue;
    const value = normalizePortableSetting(key, storage.getItem(key));
    if (value !== null) settings[key] = value;
  }
  return {
    app: 'ProsodyBall',
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    settings,
  };
}

export function portableEntries(bundle) {
  if (!bundle || bundle.app !== 'ProsodyBall' || bundle.schemaVersion !== 1 ||
      !bundle.settings || typeof bundle.settings !== 'object' || Array.isArray(bundle.settings)) {
    throw new Error('This is not a supported ProsodyBall settings file.');
  }
  if (Object.keys(bundle.settings).length > 60) throw new Error('Too many settings in this file.');
  const entries = [];
  for (const [key, value] of Object.entries(bundle.settings)) {
    const normalized = normalizePortableSetting(key, value);
    if (normalized === null) continue;
    entries.push([key, normalized]);
  }
  return entries;
}

export function importPortableSettings(storage, bundle) {
  const entries = portableEntries(bundle);
  for (const [key, value] of entries) storage.setItem(key, value);
  return entries.length;
}

export function resetPortableSettings(storage) {
  const keys = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (key?.startsWith('vox:')) keys.push(key);
  }
  for (const key of keys) storage.removeItem(key);
  return keys.length;
}
