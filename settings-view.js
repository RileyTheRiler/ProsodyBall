import { normalizePortableSetting, exportPortableSettings, importPortableSettings, resetPortableSettings, portableEntries } from './settings-transfer.js';

import { isGuestSession } from './safe-storage.js';
import { meterGradient } from './voice-color.js';
import { parseResonanceProfile, RESONANCE_PROFILE_KEY } from './resonance-metric.js';

const byId = id => document.getElementById(id);

// One set of inputs across layouts. Keep the selected section and keyboard
// focus when the browser switches between portrait and landscape.
export class SettingsView {
  constructor() {
    this.nav = byId('settingsNav');
    this.pages = byId('settingsPages');
    this.mobile = window.matchMedia('(max-width: 699px)');
    this.current = 0;
    this.groups = [...this.pages.querySelectorAll('.settings-group')].map((group, index) => {
      const label = group.querySelector(':scope > .settings-label');
      const toggle = document.createElement('button');
      const content = document.createElement('div');
      const tab = document.createElement('button');
      toggle.type = tab.type = 'button';
      toggle.className = 'settings-section-toggle';
      tab.id = group.id + 'Tab';
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', group.id);
      tab.textContent = toggle.textContent = label.textContent.trim();
      toggle.id = group.id + 'Toggle';
      content.className = 'settings-section-content';
      content.id = group.id + 'Content';
      toggle.setAttribute('aria-controls', content.id);
      toggle.setAttribute('aria-expanded', String(index === this.current));
      content.setAttribute('aria-labelledby', toggle.id);
      while (group.firstChild) content.appendChild(group.firstChild);
      group.append(toggle, content);
      this.nav.append(tab);
      toggle.addEventListener('click', () => {
        const expanded = content.hidden;
        toggle.setAttribute('aria-expanded', String(expanded));
        content.hidden = !expanded;
        this.current = index;
        if (expanded) toggle.scrollIntoView({ block: 'nearest' });
      });
      tab.addEventListener('click', () => this.select(index));
      tab.addEventListener('keydown', event => {
        const n = this.groups.length;
        const next = { ArrowDown: (index + 1) % n, ArrowUp: (index - 1 + n) % n, Home: 0, End: n - 1 }[event.key];
        if (next == null || event.altKey || event.metaKey || event.ctrlKey) return;
        event.preventDefault();
        this.select(next);
        this.groups[next].tab.focus();
      });
      return { group, toggle, content, tab };
    });
    this.onResize = () => this.sync(true);
    this.mobile.addEventListener('change', this.onResize);
    this.sync();
  }

  dispose() { this.mobile.removeEventListener('change', this.onResize); }

  select(index) {
    this.current = index;
    this.sync();
    this.pages.scrollTop = 0;
  }

  sync(resizing = false) {
    const mobile = this.mobile.matches;
    const active = document.activeElement;
    const focusedIndex = this.groups.findIndex(({ tab, group }) => active === tab || group.contains(active));
    if (resizing && focusedIndex >= 0) this.current = focusedIndex;
    this.nav.hidden = mobile;
    this.groups.forEach(({ group, toggle, content, tab }, index) => {
      const selected = index === this.current;
      toggle.hidden = !mobile;
      tab.tabIndex = selected ? 0 : -1;
      tab.setAttribute('aria-selected', String(selected));
      group.hidden = !mobile && !selected;
      if (mobile) {
        group.removeAttribute('role');
        group.removeAttribute('aria-labelledby');
        if (resizing && selected) toggle.setAttribute('aria-expanded', 'true');
        content.hidden = toggle.getAttribute('aria-expanded') !== 'true';
      } else {
        group.setAttribute('role', 'tabpanel');
        group.setAttribute('aria-labelledby', tab.id);
        content.hidden = false;
      }
    });
    if (resizing && focusedIndex >= 0) {
      const { tab, toggle } = this.groups[focusedIndex];
      const focus = active === tab || active === toggle ? mobile ? toggle : tab : active;
      focus.focus({ preventScroll: true });
      focus.scrollIntoView({ block: 'nearest' });
    }
  }

  open(storage, guest) {
    byId('settingsLocation').textContent = guest ? 'Guest session' :
      storage.persistent && !storage.unsaved ? 'On this device' : 'This tab only';
    this.pages.scrollTop = this.nav.scrollTop = 0;
    if (this.mobile.matches) {
      const current = this.groups[this.current];
      if (!current.content.hidden) current.toggle.scrollIntoView({ block: 'start' });
    }
    byId('settingsPanel').scrollTop = 0;
  }
}

// Treat both sets of readout controls as views of one choice. A range
// requires an interval. Keep the last range choice when switching to Live.
export function bindDisplaySettings(game, storage) {
  const connect = (key, ids, fallback, apply) => {
    const controls = ids.map(byId);
    const [primary, mirror] = controls;
    if (mirror) mirror.replaceChildren(...[...primary.options].map(option => option.cloneNode(true)));
    const render = value => {
      controls.forEach(el => { el.value = value; });
      apply(value);
      game._avgLastRefresh = -Infinity;
      game._avgLastFrameId = -1;
    };
    render(normalizePortableSetting(key, storage.getItem(key)) ?? fallback);
    for (const el of controls) el.addEventListener('change', () => {
      const value = normalizePortableSetting(key, el.value);
      if (value == null) return;
      storage.setItem(key, value);
      render(value);
    });
  };
  const pitchIds = ['pitchDisplaySelect', 'settingsPitchSelect'];
  let preference = 'hz';
  function updatePitch() {
    const live = !game._avgWindowSecs;
    game.pitchDisplayMode = live && preference === 'range' ? 'hz' : preference;
    for (const id of pitchIds) {
      const display = byId(id);
      display.querySelector('[value="range"]').disabled = live;
      display.value = game.pitchDisplayMode;
    }
  }
  connect('vox:pitchDisplay', pitchIds, 'hz', value => { preference = value; updatePitch(); });
  connect('vox:averageSeconds', ['avgWindowSelect', 'settingsWindowSelect'], '3', value => {
    game._avgWindowSecs = Number(value);
    byId('meterWindow').textContent = game._avgWindowSecs ? value + 's avg' : 'Live';
    updatePitch();
  });
  connect('vox:toneDisplay', ['weightModeSelect'], 'tilt', value => { game.weightMode = value; });
  connect('vox:onsetDisplay', ['attackModeSelect'], 'combined', value => { game.attackMode = value; });
  connect('vox:motionPreference', ['motionToggle'], 'auto', value => {
    game.userMotionPreference = value;
    game._applyMotionPreferences();
  });
  const stageMode = byId('stageMode');
  stageMode.value = game.stageMode = storage.getItem('vox:stageMode') === 'bounce' ? 'bounce' : 'pitch';
  stageMode.addEventListener('change', () => {
    game.stageMode = stageMode.value;
    storage.setItem('vox:stageMode', stageMode.value);
  });
  for (const id of ['showTone','spokenSummary']) {
    const toggle = byId(id);
    const render = () => {
      game[id] = toggle.checked;
      if (id === 'showTone') {
        document.querySelector('[data-metric="weight"]').hidden = byId('toneOptions').hidden = !toggle.checked;
      }
    };
    toggle.checked = storage.getItem('vox:' + id) === 'true';
    render();
    toggle.addEventListener('change', () => { render(); storage.setItem('vox:' + id, String(toggle.checked)); });
  }
  const palette = byId('paletteToggle');
  const cbBtn = byId('cbToggle');
  function setPalette(alt) {
    palette.checked = game.colorblindMode = alt;
    document.documentElement.classList.toggle('colorblind', alt);
    document.documentElement.style.setProperty('--meter-gradient', meterGradient(alt));
    cbBtn.classList.toggle('active', alt);
    cbBtn.setAttribute('aria-pressed', String(alt));
  }
  setPalette(storage.getItem('vox:alternatePalette') === 'true');
  palette.addEventListener('change', () => {
    setPalette(palette.checked);
    storage.setItem('vox:alternatePalette', String(palette.checked));
  });
  cbBtn.addEventListener('click', () => palette.click());
}

export function bindSettingsTransfer(game, storage) {
  const status = byId('settingsDataStatus');
  const input = byId('importSettingsInput');
  const allowed = () => {
    if (isGuestSession && game.isRunning) status.textContent = 'Return to the menu before importing guest settings.';
    else if (!storage.persistent && !isGuestSession) status.textContent = 'Storage is unavailable here. You can still export settings.';
    else if (game.isRecording || game._recordingFinalizePromise) status.textContent = 'Finish recording before changing saved settings.';
    else return true;
    return false;
  };
  function confirmChanges(text) {
    const effect = game.isRunning ? ' This will end live practice.' : '';
    const clips = game.recordings.length || game.review?.reference ?
      ' Reloading clears clips and the comparison reference. Download any clips you want to keep first.' : '';
    return window.confirm(text + effect + clips);
  }
  const reload = () => {
    if (storage.unsaved || !storage.persistent) {
      status.textContent = 'Some settings could not be saved. Check browser storage or export a copy.';
      return;
    }
    window.location.reload();
  };
  byId('exportSettingsBtn').addEventListener('click', () => {
    const bundle = exportPortableSettings(storage);
    const blobUrl = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }));
    const link = Object.assign(document.createElement('a'), {
      href: blobUrl,
      download: 'prosodyball-settings-' + new Date().toISOString().slice(0, 10) + '.json',
    });
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    status.textContent = 'Exported ' + Object.keys(bundle.settings).length + ' preferences.';
  });
  byId('importSettingsBtn').addEventListener('click', () => { if (allowed()) input.click(); });
  input.addEventListener('change', async () => {
    try {
      const file = input.files?.[0];
      if (!file) return;
      if (file.size > 1024 * 1024) throw new Error('That settings file is over 1 MB. Select a ProsodyBall settings export.');
      const bundle = JSON.parse(await file.text());
      const entries = portableEntries(bundle);
      if (!entries.length) throw new Error('No supported preferences were found in this file.');
      if (isGuestSession) {
        if (!allowed() || !window.confirm('Apply display preferences, goals and calibration to this guest session? Device connections and alerts stay unchanged.')) return;
        const controls = {
          'vox:colorMode':'colorModeSelect', 'vox:stageMode':'stageMode', 'vox:goalMode':'goalModeSelect',
          'vox:motionPreference':'motionToggle', 'vox:alternatePalette':'paletteToggle', 'vox:showTone':'showTone',
          'vox:spokenSummary':'spokenSummary', 'vox:pitchDisplay':'pitchDisplaySelect', 'vox:averageSeconds':'avgWindowSelect',
          'vox:toneDisplay':'weightModeSelect', 'vox:onsetDisplay':'attackModeSelect'
        };
        let applied = 0;
        for (const [key,value] of entries) {
          if (key === RESONANCE_PROFILE_KEY) {
            const {profile} = parseResonanceProfile(value);
            if (!profile || !game.analyzer.applyResonanceProfile(profile)) continue;
            game.resonanceProfileStatus = 'ok';
            storage.setItem(key,value);
          } else {
            const control = controls[key] && byId(controls[key]);
            if (!control) continue;
            if (control.type === 'checkbox') control.checked = value === 'true';
            else control.value = value === 'gender' ? 'blend' : value;
            control.dispatchEvent(new Event('change'));
          }
          applied++;
        }
        status.textContent = 'Applied ' + applied + ' of ' + entries.length + ' preferences in memory until reload.';
        return;
      }
      if (!allowed() || !confirmChanges('Import ' + entries.length + ' preferences and reload? Saved values with the same names will be replaced. Only import settings you trust.')) return;
      importPortableSettings(storage, bundle);
      reload();
    } catch (error) {
      status.textContent = error instanceof SyntaxError ? 'Choose a valid ProsodyBall settings file.' : error.message;
    } finally {
      input.value = '';
    }
  });
  byId('resetSettingsBtn').addEventListener('click', () => {
    if (!allowed() || !confirmChanges('Remove all saved preferences, calibration, practice limits and connected device settings, then reload?')) return;
    resetPortableSettings(storage);
    reload();
  });
}
