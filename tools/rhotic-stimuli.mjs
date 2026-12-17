// The stimuli behind every live-rhotic check: tools/rho-rhotic.mjs, tools/rhotic-assignment.mjs
// and tools/rhotic-diagnostics.mjs build their vowels from this one table, so their reports
// describe the same sounds.
//
// F1–F3 are the Peterson & Barney (1952) adult-male means. P&B measured no F4, and where a
// synthetic vowel puts F4 decides what the LPC hands the F3 slot, so F4 comes from the only
// adult-male F4 data the repository carries: the Hillenbrand et al. (1995) per-vowel mean over
// the men's tokens with F1–F4 all measured (fixtures/hillenbrand-1995.json). The derivation is
// pinned by rhotic-stimuli.test.mjs.
//
// Until December 2026 the fixtures placed F4 at 3.5·ΔF of each vowel's OWN F1–F3 fit. That is a
// uniform tube's F4, and real non-rhotic vowels sit near it (Hillenbrand men / that rule:
// 0.97–1.05, /i/ 0.88). /ɝ/ is the exception the rule cannot represent: its low F3 drags its own
// ΔF down, so the rule put its F4 at ~2457 Hz, where real men's /ɝ/ has it at 3347 Hz (ratio
// 1.35). That synthetic /ɝ/ had F4/F3 = 1.45; the real one has 1.96. The resonator at 2457 Hz
// was not an F4 at all but a second low pole the extractor dutifully reported, which is the
// wrong question to grade a rhotic reader against.
import { fitFormantScale } from '../dsp-utils.js';

export const PB_MALE = {
  i: [270, 2290, 3010], 'ɪ': [390, 1990, 2550], 'ɛ': [530, 1840, 2480], 'æ': [660, 1720, 2410],
  'ɑ': [730, 1090, 2440], 'ɔ': [570, 840, 2410], 'ʊ': [440, 1020, 2240], u: [300, 870, 2240],
  'ʌ': [640, 1190, 2390], 'ɝ': [490, 1350, 1690],
};

// Hillenbrand et al. (1995) adult men: mean F4 (Hz) per vowel over the tokens with F1–F4 all
// measured (32–40 tokens a vowel). Recomputed from the fixture by rhotic-stimuli.test.mjs.
export const HILLENBRAND_MALE_F4 = {
  i: 3652, 'ɪ': 3628, 'ɛ': 3699, 'æ': 3642, 'ɑ': 3684, 'ɔ': 3520, 'ʊ': 3401, u: 3378, 'ʌ': 3564, 'ɝ': 3347,
};

// [F1, F2, F3, F4] for vowel `v`.
//   'hillenbrand' (default) the measured F4 above — what every live check uses
//   'own'         3.5·ΔF of the vowel's own F1–F3 fit — the pre-December-2026 fixture, kept so
//                 tools/rhotic-diagnostics.mjs can still reproduce what the old checks measured
//   'none'        no F4 resonator
export function stimulusFormants(v, f4Mode = 'hillenbrand') {
  const base = PB_MALE[v];
  if (!base) throw new Error(`no stimulus for /${v}/`);
  if (f4Mode === 'none') return base.slice();
  if (f4Mode === 'own') return [...base, 3.5 * fitFormantScale([...base, 0]).deltaF];
  if (f4Mode === 'hillenbrand') return [...base, HILLENBRAND_MALE_F4[v]];
  throw new Error(`unknown F4 mode ${f4Mode}`);
}
