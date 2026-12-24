import { isGuestSession } from './safe-storage.js';

// Navigation creates a fresh module graph and a fresh in-memory store. The URL
// holds just the mode flag. Never put a name, file, goal or token in it.
export function sessionURL(href, guest) {
  const url = new URL(href);
  if (guest) url.searchParams.set('guest', '1');
  else url.searchParams.delete('guest');
  url.hash = '';
  return url.href;
}

export function setupGuestSession(game) {
  const button = document.getElementById('guestSessionBtn');
  const dialog = document.getElementById('guestSessionDialog');
  const confirm = document.getElementById('guestSessionStart');
  const exit = document.getElementById('guestSessionExit');
  if (isGuestSession) {
    document.documentElement.classList.add('guest');
    document.title = 'Guest · ' + document.title;
    button.querySelector('span').textContent = 'Manage guest';
    document.getElementById('guestNotice').hidden = false;
    document.getElementById('guestTitle').textContent = 'Guest session';
    document.getElementById('guestDescription').textContent =
      'A fresh session clears guest settings, clips and comparisons. Return to saved settings to leave guest mode. Files you downloaded stay on the device.';
    confirm.textContent = 'New guest session';
    exit.hidden = false;
    // Import requires a reload, which clears the in-memory guest store.
    // Keep it out of this session along with the device-wide reset.
    document.getElementById('settingsDataHint').textContent =
      'Guest settings last until reload. An export includes any calibration and practice preferences you set here. Keep it private.';
    document.getElementById('settingsReloadHint').hidden = true;
    document.getElementById('importSettingsBtn').hidden = true;
    document.getElementById('resetSettingsBtn').hidden = true;
  }
  button.addEventListener('click', () => {
    if (game._isStarting || game.isRunning || game.review?.active) return;
    const count = game.recordings.length;
    const warnings = document.getElementById('guestWarnings');
    const clips = count === 1 ? '1 clip' : count + ' clips';
    warnings.textContent = count
      ? 'Continuing will discard ' + clips + ' in this tab. Download any you want to keep first.'
      : 'Continuing reloads this tab and clears any open comparison.';
    dialog.showModal();
    dialog.scrollTop = 0;
  });
  document.getElementById('guestSessionBack').addEventListener('click', () => dialog.close());
  confirm.addEventListener('click', () => {
    if (isGuestSession) location.reload();
    else location.replace(sessionURL(location.href, true));
  });
  exit.addEventListener('click', () => location.replace(sessionURL(location.href, false)));
}
