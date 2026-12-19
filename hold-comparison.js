// Nonoverlapping quartiles alone can call a sub-Hz difference a change
// on a very steady vowel. Compare ratios symmetrically when swapping takes.
// The 3% display margin is a practice heuristic, not a perceptual threshold.
export function spacingDirection(reference, repeat) {
  if (repeat.low <= reference.high && reference.low <= repeat.high) return 'overlap';
  const larger = Math.max(reference.median, repeat.median);
  const smaller = Math.min(reference.median, repeat.median);
  if (larger <= 1.03 * smaller) return 'close';
  return repeat.median > reference.median ? 'higher' : 'lower';
}

export function spacingMessage(direction) {
  if (direction === 'overlap') return 'The spacing ranges overlap.';
  if (direction === 'close') return 'The spacing readings were close.';
  return 'Spacing was ' + direction + ' on the repeat.';
}

export function holdCaution(firstPitch, secondPitch) {
  return Math.max(firstPitch, secondPitch) >= 260
    ? 'At higher pitches, formants can be harder to measure. Try another pair at a comfortable pitch.'
    : 'Small differences can come from pitch, pronunciation or the microphone.';
}

// Reuse the rows while a live preview is changing. Only the announcement
// outside this list is a live region.
export function showMeasurements(list, rows) {
  if (list.children.length !== rows.length) {
    list.replaceChildren(...rows.map(() => {
      const row = document.createElement('div');
      row.append(document.createElement('dt'), document.createElement('dd'));
      return row;
    }));
  }
  rows.forEach(([label, value], i) => {
    const row = list.children[i];
    if (row.firstChild.textContent !== label) row.firstChild.textContent = label;
    if (row.lastChild.textContent !== value) row.lastChild.textContent = value;
  });
}
