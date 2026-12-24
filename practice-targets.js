import { voiceMapZoneFromRules, pitchHzToLogPosition } from './dsp-utils.js';
import { RESONANCE_METRIC_VERSION, confirmResonanceRule, ruleMayFire } from './resonance-metric.js';
import { VIBRATION_METRIC_SPECS, MAX_VIBRATION_RULES } from './vibration-preferences.js';
import { alertValue } from './live-feedback.js';

const specFor = metric => VIBRATION_METRIC_SPECS.find(spec => spec.value === metric);
const byId = id => document.getElementById(id);
const format = (value, unit) => value + (unit === 'Hz' ? ' Hz' : '%');

export function onCurrentScale(rule, spanId) {
  return ruleMayFire(rule) && rule.metric !== 'tempo'
    && !(rule.metric === 'resonance' && rule.spanId && rule.spanId !== spanId);
}

export function targetConflicts(rules, spanId) {
  const conflicts = new Set();
  const bounds = new Map();
  for (const rule of rules) {
    if (!onCurrentScale(rule, spanId)) continue;
    const pair = bounds.get(rule.metric) || [-Infinity, Infinity];
    if (rule.direction === 'below') pair[0] = Math.max(pair[0], rule.threshold);
    else pair[1] = Math.min(pair[1], rule.threshold);
    bounds.set(rule.metric, pair);
    if (pair[0] >= pair[1]) conflicts.add(rule.metric);
  }
  return conflicts;
}

// Describe the middle 80% of a recent sample. A steady tone may have
// effectively no spread. Do not manufacture a range around it.
export function sampledTarget(samples, metric, now) {
  const spec = specFor(metric);
  if (!spec || !['pitch', 'resonance'].includes(metric)) return null;
  const value = s => metric === 'pitch' ? s.v : Number.isFinite(s.res) ? s.res * 100 : null;
  const recent = (samples || []).filter(s => s.t <= now && s.t >= now - 10 &&
    Number.isFinite(value(s)) && value(s) >= spec.min && value(s) <= spec.max);
  if (recent.length < 20 || recent.at(-1).t - recent[0].t < 0.5) return null;
  const values = recent.map(value).sort((a, b) => a - b);
  const low = Math.round(values[Math.round((values.length - 1) * 0.1)]);
  const high = Math.round(values[Math.round((values.length - 1) * 0.9)]);
  return { low, high };
}

export function resetAlert(rule) {
  rule.tripped = false;
  rule.triggerSeconds = 0;
  rule.cooldownTimer = 0;
}

// A brief consonant or an isolated pitch jump should not send an alert.
// Never carry partial evidence through a gap, a pause or a disabled rule.
export function sustainedAlert(rule, value, dt) {
  const outside = value != null &&
    (rule.direction === 'below' ? value < rule.threshold : value > rule.threshold);
  rule.triggerSeconds = outside ? (rule.triggerSeconds || 0) + dt : 0;
  rule.cooldownTimer = Math.max(0, (rule.cooldownTimer || 0) - dt);
  rule.tripped = rule.triggerSeconds >= (rule.metric === 'articulation' ? 0.05 : 0.16);
  return rule.tripped;
}

function setScale(rule, spanId) {
  delete rule.suspended;
  delete rule.suspendedReason;
  delete rule.metricVersion;
  delete rule.spanId;
  if (rule.metric === 'resonance') {
    rule.metricVersion = RESONANCE_METRIC_VERSION;
    rule.spanId = spanId;
  }
  resetAlert(rule);
  return rule;
}

export function rangeIssue(state, spanId, metric, low, high) {
  const spec = specFor(metric);
  if (state.rules.length + 2 > MAX_VIBRATION_RULES) return 'Remove some limits to make room for two more.';
  if (!Number.isFinite(low) || !Number.isFinite(high) || low < spec.min || high > spec.max || low >= high) {
    return 'Choose two values from ' + spec.min + ' to ' + format(spec.max, spec.unit)
      + ' with the lower limit first.';
  }
  if (state.rules.some(r => r.metric === metric && onCurrentScale(r, spanId))) {
    return 'You already have a ' + spec.label.toLowerCase() + ' limit. Edit it below or switch it off first.';
  }
  return '';
}

function showTarget(id, low, high, pitch) {
  const band = byId('target' + id);
  const message = byId('target' + id + 'Text');
  band.hidden = low == null && high == null;
  if (band.hidden) { message.textContent = ''; return; }
  const position = v => pitch ? pitchHzToLogPosition(v, 50, 600) : v;
  band.style.left = (low == null ? 0 : 100 * position(low)) + '%';
  band.style.right = (high == null ? 0 : 100 - 100 * position(high)) + '%';
  const value = v => pitch ? v : Math.round(v * 1000) / 10;
  const range = low == null ? 'up to ' + value(high) : high == null ? 'from ' + value(low) :
    value(low) + '–' + value(high);
  message.textContent = id + ' target ' + range + (pitch ? ' Hz. ' : '%. ');
}

export class PracticeTargets {
  constructor(game, persist) {
    this.game = game;
    this.persist = persist;
    this.state = game.vibration;
    this.panel = byId('vibPanel');
    this.panel.addEventListener('keydown', event => {
      if (event.key !== 'Tab') return;
      const controls = [...this.panel.querySelectorAll('button:enabled,input:enabled,select:enabled')]
        .filter(el => el.getClientRects().length);
      const atEnd = event.shiftKey ? controls[0] : controls.at(-1);
      if (document.activeElement !== atEnd) return;
      event.preventDefault();
      (event.shiftKey ? controls.at(-1) : controls[0]).focus();
    });
    this.status = byId('vibStatus');
    this.list = byId('vibRulesList');
    this.master = byId('vibMasterToggle');
    this.master.checked = this.state.enabled;
    this.master.addEventListener('change', () => {
      this.state.enabled = this.master.checked;
      this.state.rules.forEach(resetAlert);
      this.changed();
    });
    byId('vibMasterLabel').textContent = this.state.hasHaptic ? 'Pulse & vibrate' : 'Visual pulse';
    byId('vibTestBtn').addEventListener('click', () => {
      const vibrated = game._triggerVibration('Test');
      byId('vibTestStatus').textContent = vibrated
        ? 'Pulse sent. Vibration depends on device settings.' : 'Visual pulse only on this device.';
    });
    byId('vibAddRule').addEventListener('click', () => {
      if (this.state.rules.length >= MAX_VIBRATION_RULES) return;
      const rule = this.add('pitch', 'below', 150, false);
      this.changed();
      this.render();
      this.rows.get(rule.id).querySelector('.vib-metric').focus();
    });
    this.metric = byId('vibRangeMetric');
    this.low = byId('vibLow');
    this.high = byId('vibHigh');
    this.metric.addEventListener('change', () => this.configure());
    this.configure();
    byId('vibRecent').addEventListener('click', () => {
      const metric = this.metric.value;
      const sample = sampledTarget(game._avgBuffers[metric], metric, performance.now() / 1000);
      if (!sample) {
        this.status.textContent = 'Try a few seconds of steady speech, then sample again.';
        return;
      }
      const unit = specFor(metric).unit;
      if (sample.low === sample.high) {
        this.status.textContent = 'Your recent readings were close to ' + format(sample.low, unit)
          + '. Choose your own limits around that value.';
        return;
      }
      this.low.value = sample.low;
      this.high.value = sample.high;
      this.status.textContent = 'Middle 80% of recent readings, up to 10 seconds. Adjust before adding.';
    });
    byId('vibRangeForm').addEventListener('submit', event => {
      event.preventDefault();
      const metric = this.metric.value;
      const low = this.low.valueAsNumber;
      const high = this.high.valueAsNumber;
      this.status.textContent = rangeIssue(this.state, this.spanId, metric, low, high);
      if (this.status.textContent) return;
      this.add(metric, 'below', low, true);
      this.add(metric, 'above', high, true);
      this.changed();
      this.render();
      this.status.textContent = specFor(metric).label + ' target added. Edit the limits below.';
      this.low.value = this.high.value = '';
    });
    this.render();
  }

  get spanId() { return this.game.analyzer.resonanceSpanId; }

  configure() {
    const spec = specFor(this.metric.value);
    for (const input of [this.low, this.high]) {
      input.min = spec.min;
      input.max = spec.max;
      input.value = '';
    }
    byId('vibBounds').textContent = spec.min + '–' + format(spec.max, spec.unit);
    this.status.textContent = '';
  }

  add(metric, direction, threshold, enabled) {
    const rule = setScale({ id: this.state.nextId++, metric, direction, threshold, enabled }, this.spanId);
    this.state.rules.push(rule);
    return rule;
  }

  refreshTargets() {
    this.lastSpanId = this.spanId;
    const rules = this.state.rules;
    const conflicts = targetConflicts(rules, this.spanId);
    this.game._targetConflicts = conflicts;
    const valid = rules.filter(r => onCurrentScale(r, this.spanId) && !conflicts.has(r.metric));
    const zone = voiceMapZoneFromRules(valid);
    showTarget('Pitch', zone?.pitchMinHz, zone?.pitchMaxHz, true);
    showTarget('Resonance', zone?.resMin, zone?.resMax, false);
    byId('vibToggle').classList.toggle('active', this.state.enabled || !!zone);
    byId('vibConflict').textContent = [...conflicts].map(m => specFor(m).label
      + ' limits are paused. Set the lower bound below the upper one.').join(' ');
    const add = byId('vibAddRule');
    add.disabled = rules.length >= MAX_VIBRATION_RULES;
    add.textContent = add.disabled ? 'All ' + MAX_VIBRATION_RULES + ' limits in use' : '+ Add single limit';
    byId('vibEmptyHint').hidden = rules.length > 0;
  }

  changed() {
    this.status.textContent = '';
    this.persist();
    this.refreshTargets();
  }

  render() {
    this.rows = new Map();
    this.list.replaceChildren();
    this.refreshTargets();
    this.state.rules.forEach((rule, index) => {
      const row = byId('vibTemplate').content.firstElementChild.cloneNode(true);
      this.rows.set(rule.id, row);
      row.dataset.ruleId = rule.id;
      row.setAttribute('aria-label', 'Limit ' + (index + 1));
      const find = selector => row.querySelector(selector);
      const info = specFor(rule.metric);
      const metric = find('.vib-metric');
      for (const spec of VIBRATION_METRIC_SPECS) {
        if (spec.value === 'tempo' && info.value !== 'tempo') continue;
        const option = new Option(spec.value === 'tempo' ? 'Tempo (paused)' : spec.label, spec.value);
        option.disabled = spec.value === 'tempo';
        metric.add(option);
      }
      metric.value = rule.metric;
      const direction = find('.vib-dir');
      direction.value = rule.direction;
      const threshold = find('.vib-threshold');
      threshold.value = rule.threshold;
      threshold.min = info.min;
      threshold.max = info.max;
      threshold.setAttribute('aria-label', info.label + ' limit in ' + info.unit);
      find('.vib-rule-unit').textContent = info.unit;
      const toggle = find('.vib-rule-toggle');
      toggle.checked = rule.enabled;
      const notice = find('.vib-rule-notice');
      const confirm = find('.vib-confirm-btn');
      const otherRange = rule.metric === 'resonance' && rule.spanId && rule.spanId !== this.spanId;
      if (rule.suspended || otherRange) {
        notice.textContent = 'Paused on this resonance scale. Check your reading before using the limit.';
        confirm.hidden = false;
        confirm.addEventListener('click', () => {
          if (!threshold.reportValidity()) return;
          Object.assign(rule, confirmResonanceRule(rule, { threshold: threshold.valueAsNumber }));
          rule.spanId = this.spanId;
          delete rule.suspendedReason;
          this.game.resonanceRulesNeedingReprompt =
            (this.game.resonanceRulesNeedingReprompt || []).filter(r => r.id !== rule.id);
          this.changed();
          this.render();
          this.rows.get(rule.id).querySelector('.vib-rule-toggle').focus();
        });
      }
      metric.addEventListener('change', () => {
        rule.metric = metric.value;
        // Changing units invalidates the old threshold. Require the user
        // to enable the replacement explicitly after checking its value.
        const spec = specFor(rule.metric);
        rule.threshold = rule.direction === 'below' ? spec.defaultBelow : spec.defaultAbove;
        rule.enabled = false;
        setScale(rule, this.spanId);
        this.changed();
        this.render();
        this.rows.get(rule.id).querySelector('.vib-metric').focus();
      });
      direction.addEventListener('change', () => {
        rule.direction = direction.value;
        resetAlert(rule);
        this.changed();
      });
      threshold.addEventListener('change', () => {
        if (!threshold.validity.valid) {
          threshold.value = rule.threshold;
          find('.vib-input-error').textContent = 'Limit unchanged. Enter ' + info.min + '–' + format(info.max, info.unit) + '.';
          return;
        }
        rule.threshold = threshold.valueAsNumber;
        find('.vib-input-error').textContent = '';
        resetAlert(rule);
        this.changed();
      });
      toggle.addEventListener('change', () => {
        rule.enabled = toggle.checked;
        resetAlert(rule);
        this.changed();
      });
      find('.vib-rule-del').addEventListener('click', event => {
        event.stopPropagation();
        this.state.rules.splice(index, 1);
        this.changed();
        this.render();
        (this.list.children[index]?.querySelector('.vib-metric') || byId('vibAddRule')).focus();
      });
      this.list.append(row);
    });
    this.update();
  }

  update() {
    if (this.lastSpanId !== this.spanId) { this.render(); return; }
    if (!this.panel.classList.contains('show')) return;
    const now = performance.now();
    const current = m => this.game.calibrationWizard?.isWizardLoopActive
      ? null : alertValue(this.game.analyzer, m, now);
    const display = m => {
      const value = current(m);
      return value == null ? '—' : format(Math.round(value), specFor(m).unit);
    };
    const put = (el, text) => { if (el.textContent !== text) el.textContent = text; };
    put(byId('vibReading'), display(this.metric.value));
    for (const rule of this.state.rules) {
      const row = this.rows.get(rule.id);
      if (!row) continue;
      put(row.querySelector('.vib-live-val'), display(rule.metric));
      row.classList.toggle('tripped', rule.tripped);
    }
  }
}
