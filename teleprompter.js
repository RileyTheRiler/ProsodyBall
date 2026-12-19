// Keep prompts reproducible across orientation changes. Each newline is a
// deliberate boundary, and long sentences break at words where possible.
function splitFallback(line) {
  const sentences = [];
  let start = 0;
  for (const match of line.matchAll(/[.!?。！？؟।॥…]+["'”’»）)\]」』]*/gu)) {
    const end = match.index + match[0].length;
    // Leave decimal points, initials and website names within a word.
    if (match[0] === '.' && end < line.length && !/\s/u.test(line[end])) continue;
    sentences.push(line.slice(start, end));
    start = end;
  }
  if (start < line.length) sentences.push(line.slice(start));
  return sentences;
}

function splitLong(sentence, segmenter) {
  const limit = 76;
  if (sentence.length <= limit / 2) return [sentence];
  const chars = segmenter ? Array.from(segmenter.segment(sentence), part => part.segment) : Array.from(sentence);
  const widths = chars.map(char =>
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}]/u.test(char) ? 2 : 1);
  let remaining = widths.reduce((total, n) => total + n, 0);
  const parts = [];
  let start = 0;
  while (remaining > limit) {
    // Balance the rest of the sentence, preferring pauses near that break.
    // A greedy maximum would leave "a rainbow." alone on the next screen.
    const target = remaining / Math.ceil(remaining / limit);
    let best = Infinity, split = start, width = 0;
    for (let i = start; i < chars.length && width + widths[i] <= limit; i++) {
      width += widths[i];
      const pause = /[,;:—、，؛،]/u.test(chars[i]);
      const word = chars[i + 1] === ' ';
      const cost = Math.abs(width - target) + (pause ? -12 : word ? 0 : 25);
      if (cost < best) {
        best = cost;
        split = i + 1;
      }
    }
    parts.push(chars.slice(start, split).join('').trim());
    if (chars[split] === ' ') split++;
    while (start < split) remaining -= widths[start++];
  }
  parts.push(chars.slice(start).join('').trim());
  return parts;
}

export function promptLines(text, Segmenter = globalThis.Intl?.Segmenter) {
  const sentences = Segmenter && new Segmenter(undefined, { granularity: 'sentence' });
  const graphemes = Segmenter && new Segmenter(undefined, { granularity: 'grapheme' });
  const lines = [];
  for (const raw of text.split(/\r\n?|\n|\u2028|\u2029/u)) {
    const line = raw.trim().replace(/\s+/gu, ' ');
    if (!line) continue;
    const pieces = sentences ? Array.from(sentences.segment(line), part => part.segment) : splitFallback(line);
    for (const part of pieces) lines.push(...splitLong(part.trim(), graphemes));
  }
  return lines.filter(Boolean);
}

const el = id => document.getElementById(id);

export class Teleprompter {
  constructor() {
    this.stack = el('teleprompterStack');
    this.text = el('teleprompterOverlay');
    this.select = el('teleprompterModeSelect');
    this.editor = el('promptEditor');
    this.input = el('promptText');
    this.custom = '';
    this.setMode('off');

    this.select.addEventListener('change', () => {
      const mode = this.select.value;
      if (mode === 'custom' && !this.custom) {
        this.select.value = this.mode;
        this.edit();
      } else {
        this.setMode(mode, true);
      }
    });
    el('teleprompterCustomBtn').addEventListener('click', () => this.edit());
    el('promptCancel').addEventListener('click', () => this.editor.close());
    this.editor.addEventListener('close', () => {
      this.input.value = '';
      if (this.editor.returnValue === 'saved') this.focus();
      else el('toolsBtn').focus({ preventScroll: true });
    });
    this.input.addEventListener('input', () => this.updateEditor());
    el('promptClear').addEventListener('click', () => {
      this.input.value = '';
      this.updateEditor();
      this.input.focus();
    });
    el('promptSave').addEventListener('click', () => {
      this.custom = this.input.value.trim();
      this.setMode(this.custom ? 'custom' : 'off');
      this.editor.close('saved');
    });
    el('promptHide').addEventListener('click', () => this.setMode('off', true));
    el('promptPrevious').addEventListener('click', () => this.advance(-1));
    el('promptNext').addEventListener('click', () => this.advance());
    this.text.addEventListener('click', () => this.advance());
    this.stack.addEventListener('keydown', event => {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        this.advance(event.key === 'ArrowLeft' ? -1 : 1);
      }
    });
  }

  updateEditor() {
    const empty = !this.input.value.trim();
    const save = el('promptSave');
    save.textContent = empty && this.custom ? 'Remove text' : 'Use text';
    save.disabled = empty && !this.custom;
    el('promptClear').disabled = !this.input.value;
    el('promptCount').textContent = this.input.value.length + ' / ' + this.input.maxLength;
  }

  edit() {
    this.input.value = this.custom;
    this.updateEditor();
    this.editor.returnValue = '';
    this.editor.showModal();
    this.input.focus();
  }

  setMode(mode, focus = false) {
    this.lines = mode === 'off' ? [] : promptLines(mode === 'custom' ? this.custom : el('rainbowExcerpt').textContent);
    this.mode = this.lines.length ? mode : 'off';
    this.select.value = this.mode;
    this.stack.hidden = this.mode === 'off';
    this.reset();
    if (focus) this.focus();
  }

  focus() {
    if (!this.stack.hidden && el('app').classList.contains('meters-open')) el('metersExpandToggle').click();
    const target = this.stack.hidden ? el('toolsBtn') : this.text;
    target.focus({ preventScroll: true });
  }

  reset() {
    this.index = 0;
    this.render();
  }

  advance(step = 1) {
    if (!this.lines.length) return;
    this.index = (this.index + step + this.lines.length) % this.lines.length;
    this.render();
  }

  render() {
    this.text.textContent = this.lines[this.index] || '';
    this.text.scrollTop = 0;
    el('promptPosition').textContent = this.lines.length ? (this.index + 1) + ' of ' + this.lines.length : '';
    el('promptPrevious').disabled = el('promptNext').disabled = this.lines.length < 2;
    el('promptNext').setAttribute('aria-label', this.index === this.lines.length - 1 ? 'First line' : 'Next line');
  }
}
