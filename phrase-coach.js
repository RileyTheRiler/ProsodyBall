// Prompts give the speaker a listening task. The analyzer has no transcript
// or word alignment. Keep observations at the level of the decoded take.
import { classifyPhraseFinalContour } from './dsp-utils.js';
import { recordingGuidance } from './recording-review.js';

export const PRACTICE_PHRASES = [
  {
    label: 'Resonance',
    text: 'Heat from fire, fire from heat.',
    focus: 'resonance',
    tip: 'Listen for the two “heat” sounds. Try repeating them at a similar, comfortable pitch.',
  },
  {
    label: 'Steady vowel',
    text: '“Eh” as in “bed”',
    focus: 'vowel',
    tip: 'Hold one comfortable vowel for two or three seconds. Pause, then try the same vowel again.',
  },
  {
    label: 'Vowel length',
    text: 'We were away a year ago.',
    focus: 'elongation',
    tip: 'Try taking a little more time over “away”. Notice how it changes the rhythm.',
  },
  {
    label: 'Pitch at the end',
    text: 'Where are you going on Wednesday?',
    focus: 'intonation',
    tip: 'Try a gentle lift on “Wednesday”. How does that change the question?',
  },
  {
    label: 'Greeting',
    text: 'Hello! It is so nice to see you again.',
    focus: 'intonation',
    tip: 'Let the pitch move on “Hello”. Try a different ending on “again”.',
  },
  {
    label: 'Consonants',
    text: 'I really loved that little yellow umbrella.',
    focus: 'articulation',
    tip: 'Listen to the L and T sounds in “little”. Try changing just one of them.',
  },
  {
    label: 'Expression',
    text: 'Oh no — you are never going to believe this!',
    focus: 'intonation',
    tip: 'Try saying it once with surprise and once with amusement. Listen for the difference.',
  },
];

export function practiceGoal(value) {
  return value === 'feminization' || value === 'masculinization' ? value : 'explore';
}

export function practicePrompt({ index, custom }) {
  if (custom) return {
    text: custom, focus: 'custom', label: 'Your phrase',
    tip: 'Choose one sound you want to explore. Repeat the same words and notice what feels comfortable.',
  };
  return PRACTICE_PHRASES[index] || PRACTICE_PHRASES[0];
}

export function practiceTipForGoal(phraseDef = {}, goalMode) {
  if (phraseDef.focus === 'resonance' && practiceGoal(goalMode) !== 'explore') {
    const quality = goalMode === 'masculinization' ? 'darker' : 'brighter';
    return 'Try a slightly ' + quality + ' sound on both “heat” vowels, if it feels comfortable.';
  }
  return phraseDef.tip || '';
}

// Compare the medians of the last 0.4 s and the preceding 0.8 s. Require
// evidence on both sides and don't bridge a long pause. A missing comparison
// and a measured level ending are different outcomes.
export function pitchEnding(result) {
  const { pitch, pitchTrack, stepSec } = result || {};
  if (!pitch || !pitchTrack?.length || !Number.isFinite(stepSec) || stepSec <= 0) return null;
  const points = [];
  let end = null, last = null;
  for (let i = pitchTrack.length - 1; i >= 0; i--) {
    const hz = pitchTrack[i];
    if (!Number.isFinite(hz) || hz <= 0) continue;
    const t = i * stepSec;
    if (end == null) end = t;
    if (end - t >= 1.2 || (last != null && last - t > 0.24)) break;
    points.push({ t, hz });
    last = t;
  }
  const before = points.filter(p => p.t <= end - 0.4).length;
  const minimum = Math.max(3, Math.ceil(0.12 / stepSec));
  if (before < minimum || points.length - before < minimum) return null;
  return classifyPhraseFinalContour(points.reverse(), { minPoints: minimum });
}

const endingNames = {
  rising: 'Pitch rose near the end.',
  falling: 'Pitch fell near the end.',
  flat: 'Pitch stayed fairly level near the end.',
};

export function phraseFeedback(result, prompt) {
  const focus = prompt?.focus;
  const { pitch, resonance, clippedSec } = result;
  if (!pitch || clippedSec > 0.1) return { takeaway: recordingGuidance(result) };
  const ending = focus === 'vowel' ? null : pitchEnding(result);
  const movement = 12 * Math.log2(pitch.highHz / pitch.lowHz);
  const melody = endingNames[ending] || 'Too little continuous pitch to describe the ending.';
  let takeaway;
  if (focus === 'intonation') {
    takeaway = melody + ' Listen back, then try a different pitch shape on the same words.';
  } else if (focus === 'articulation') {
    takeaway = 'Play the take and listen for the L and T sounds. You decide which version you prefer.';
  } else if (focus === 'elongation') {
    takeaway = 'Listen for the rhythm of “away”. Try a shorter or longer vowel and compare by ear.';
  } else if (focus === 'custom') {
    takeaway = 'Listen to the part you chose. What would you keep for your next take?';
  } else if (resonance && result.coverage >= 0.35 && resonance.pairedPitchHz < 260 &&
      resonance.fourFormantSec >= result.supportedSec / 2) {
    takeaway = 'Listen back first. To compare spacing, open Review, set this take as your reference and repeat the same sounds.';
  } else {
    takeaway = recordingGuidance(result);
  }
  return { takeaway, ending, endingText: endingNames[ending], movement };
}
