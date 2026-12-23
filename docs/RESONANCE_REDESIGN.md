# Resonance: measurement redesign

**Status: Phases 0-4 landed; Phase 5's Tier 1 landed; Phase 6's C++ leg landed; Phase 5's Tier 2 and Phase 6's Kotlin leg are plan.** `resonanceControl` (v2) is the displayed
metric; `resonanceScoreV1` remains computable and is displayed nowhere. Extends `DSP_CONTRACT.md`, which stays the cross-port
contract. This document covers one question: what `smoothResonance` should *be*.

The short version: the acoustic model is right and the arithmetic is right, but the construct
is wrong. One frame's F1–F3 collapsed into a single 0–1 number fuses three separable things —
how large the tract is, what shape it's currently in, and how badly the estimator is doing.
The redesign separates them.

---

## 1. The evidence

### 1.1 Vowel identity dominates the reading

Peterson & Barney (1952) adult-male mean formants. One population, one nominal vocal tract.
Fed as **ground truth** — no estimator, no noise, no smoothing:

| vowel | ΔF | apparent VTL | resonance score |
|---|---|---|---|
| /i/ "heed" | 1268 Hz | 13.8 cm | **0.73** |
| /ɪ/ "hid" | 1092 Hz | 16.0 cm | 0.36 |
| /ɛ/ "head" | 1054 Hz | 16.6 cm | 0.29 |
| /æ/ "had" | 1021 Hz | 17.1 cm | 0.25 |
| /ɑ/ "hod" | 926 Hz | 18.9 cm | 0.19 |
| /ʊ/ "hood" | 840 Hz | 20.8 cm | 0.06 |
| /u/ "who'd" | 806 Hz | 21.7 cm | **0.00** |

One speaker's apparent tract length ranges 13.8–21.7 cm and the meter swings **73 points**.
Moving from the male to the female norms moves it **23 points**. Vowel identity affects the
resonance readout roughly **three times more than speaker sex does**. At /i/, /ɔ/, /ʊ/ and /u/
the male→female separation is 1–3 points: nothing.

Praat's documentation states the same thing independently — apparent VTL differences between
front and back vowels *within one speaker* can exceed the average difference between male and
female speakers.

### 1.2 Only F3 is more speaker-determined than vowel-determined

| | variation across vowels (CV) | male→female shift | ratio |
|---|---|---|---|
| F1 | 32% | +16% | 0.50 |
| F2 | 38% | +19% | 0.51 |
| **F3** | **8%** | +17% | **2.12** |

F1 and F2 *define the vowel*. That is their job. Using them as the primary carriers of a
tract-size estimate in uncontrolled connected speech asks them to do the opposite of what they do.

### 1.3 Discriminability of candidate measures

d′ = (female mean − male mean) ÷ pooled within-sex across-vowel SD, over the P&B vowel set.
Below 1.0 means the measure separates two vowels in one mouth more reliably than it separates
two speakers.

| measure | d′ |
|---|---|
| F3 normalised (2200–3300 Hz) | **1.98** |
| **`resonanceAbsolute` v2 (Phase 1)** | **1.73** |
| ΔF from F3 alone | 1.67 |
| mean(F1,F2,F3) normalised | 0.96 |
| **current app score (v1)** | **0.85** |
| ΔF(F1,F2,F3) alone | 0.81 |
| ΔF(F2,F3) | 0.73 |
| F2 normalised (1000–2400 Hz) | 0.38 |

The benchmark is now committed code, not a table: `resonance-dprime.test.mjs` asserts it and
`node tools/resonance-benchmark.mjs` prints it, both from one implementation in
`tools/resonance-benchmark.mjs`. Re-measured there, v1 is 0.858 and the per-vowel scores in
§1.1 reproduce exactly; the 0.85 above is this document's rounding, not a second measurement.

### 1.4 The nominal weights are not the real weights

`vtlScore·0.55 + f1Score·0.25 + f2Score·0.20`, where `vtlScore` is itself computed from
F1/F2/F3. Numerically differentiating the actual scoring function:

| | score points per kHz | share of total formant sensitivity |
|---|---|---|
| F1 | 0.558 | 30% |
| F2 | 0.566 | 31% |
| F3 | 0.705 | 39% |

F1 and F2 enter twice — once through the ΔF regression, once directly. The published 55/25/20
split describes nothing that exists.

### 1.5 Literature anchors

- The zero-intercept regression of formants on formant index (Reby & McComb) is the recommended
  ΔF estimator. **The current implementation is correct on this point.**
- "F1 and F2 alone produce highly unstable eVTL estimates"; "F3 and F4 produce VTL estimates
  correlated with estimates from F1–F4 at *r* = .97." Upper formants carry the scale.
- eVTL comparison is "most meaningful in vocalizations that have either schwa-like or at least
  the same vowel quality." The app compares across every vowel in running speech.
- The guide describes **normalised residuals around the ΔF regression as tract-shape
  information, separate from tract scale**. That is the decomposition this plan adopts.
- F0 remains the strongest single predictor of perceived gender across the 2018 meta-analysis
  and the 2025 review. Hillenbrand & Clark: shifting F0 *or* formants alone was usually
  ineffective; both together ~82%. Neither cue is sufficient alone.
- F2 is well supported as a *trainable articulatory target* — visual-acoustic F2 biofeedback
  work, and GAVT outcome studies showing F2 rising 1847→1961 Hz with training.
- LPC/Burg is Praat's own formant method, and the TruVox real-time LPC resonance biofeedback
  system is direct precedent for this app's approach.

### 1.6 Feasibility check

On the Rainbow Passage fixture at the live frame rate, F3 is returned on **100%** of estimator
frames under `lpc` and `cepstral`, 78% under `harmonic`. The upper-formant-weighted architecture
below is buildable today. F4 sits inside the current analysis band (LPC runs to ~4961 Hz after
4× downsampling, 6.5 pole pairs) but no estimator extracted it — that was new work.

**Measured after Phase 1.** The downsampled-LPC path now assigns F4 and returns it on **92.4%**
of estimator frames on the same fixture, against 98.4% for F1/F2/F3. The other three estimators
return none, so v2 runs its F1–F3 fallback there; its scale-fit yield is 98.4% under all four —
identical to v1's ΔF-fit yield. `npm run test:resonance-yield` is the standing check.

---

## 2. Accepted without reservation

From the review, corroborated by the measurements above:

1. **Resonance is not aVTL.** Don't equate them.
2. **Don't compute aVTL per frame and compare across vowels.**
3. **Stop double-counting F1/F2** (§1.4 quantifies it).
4. **Don't switch estimators on one displayed scale.** Measured between-method spread is 0.111
   — over half a tier on a five-tier display. Room noise must not move a resonance reading.
5. **Drop centroid as a low-SNR substitute.** It contradicts the app's own ratified D1
   principle: suppress feedback rather than substitute a different quantity.
6. **Weaken the F0-independence claim.** LPC formant estimation has known F0-dependent error
   (harmonic attraction), worst exactly where transfeminine users operate. The current test
   bounds F0-induced movement at 0.20 of scale, which is not a tight bound. F0 belongs in the
   confidence model.
7. **Split `resonanceAbsolute` from `resonanceControl`.** Personal calibration currently
   destroys cross-speaker comparability *and* feeds the gender score.
8. **Six seconds cannot establish a person's range.** Guided sampling across vowels and
   deliberate postures instead.
9. **Two aggregation modes** — exercise (rewards held targets) vs speech (ecological).
10. **Don't label the anchors male→female.** Longer/darker ↔ shorter/brighter.
11. **Gender weights are provisional heuristics.** Say so in the code.
12. **Rename `strainGuard`.** Acoustic incongruence is not strain; strain is a phonatory
    construct that isn't measured here.
13. **Fix the Wear OS metric before its values enter shared statistics.**
14. **Correct the prose** — including my own summary in this conversation. "You can't fake it by
    straining" and "it's what transfers to speaking naturally all day" are both unsupported and
    should go.

---

## 3. Four refinements to the review

### 3.1 Raw F2 cannot be a live feature — vowel conditioning is load-bearing

The review is right that F2 deserves its own treatment and is the best-evidenced *trainable*
target. But raw F2 in connected speech is the **worst** measure tested (d′ = 0.38, §1.3), because
it is mostly reporting which vowel was spoken.

The review's own formula says "vowel-conditioned F2 shift" — the conditioning is the entire
value of the feature, not a qualifier on it. Shipping an "F2 position" meter without it would
make the app worse than it is today.

**Consequence for sequencing:** vowel identification is a *prerequisite* for the F2 feature, not
a parallel workstream. Phase 2 cannot start before Phase 1 produces the residuals that classify
the vowel.

**Measured after Phase 2.** The conditioning does what this section says it does: it removes
**11.4×** of the across-vowel variance that makes raw F2 the worst measure in §1.3 (35.5% of the
mean → 3.10%). What it does *not* do is beat raw F2 on §1.3's male-vs-female contrast, because
that contrast is almost entirely tract size and the conditioned feature has tract size divided
out — see §5's Phase 2 entry for the numbers and for why putting it back was refused.

### 3.2 The scale component should be upper-formant-weighted

The review leaves the ΔF input set open. §1.2 and the r = .97 finding both say the same thing:
**restrict or weight the scale regression toward F3 (and F4 when available).** Equal-leverage
F1–F3 regression is what produces d′ = 0.81.

This is cheap — it's a weight vector on the existing fit — and it is the single largest
validity gain available.

### 3.3 "Fit the weights against listener ratings" is not reachable from here

The app is 100% client-side, privacy-first, with no server and no data collection. Fitting a
perception model against listener ratings requires recorded voices, rated stimuli, and IRB-shaped
process. That is a research programme, not a sprint.

**Revised position:** label the current weights provisional (agreed), but v1 must earn its
validity from *published norms and stratified acoustic testing*, not from a study the app's
architecture forbids. An opt-in research mode could come later; nothing in this plan blocks on it.

### 3.4 Median-of-estimators is the wrong ensemble here

The review cites high-F0 phonetics work that takes the median of three formant algorithms, while
its own recommendation ("use one primary definition; use the others for confidence") points the
other way. The recommendation is right and the median is wrong for this app, for two reasons:

- The estimators carry **systematic bias, not just noise** — measured against a known vowel:
  lpc −0.3, cepstral −1.7, centroid +5.0, harmonic −11.9 points. A median of biased estimators
  is still biased, and *which* estimator the median selects can change frame to frame,
  reintroducing exactly the step-changes the review objects to in §9.
- Three LPC solves per frame at 60 fps on a phone, a watch and an ESP32 is not affordable.

**Resolution:** one primary estimator defines the measurement. The others run at reduced rate as
validity checks that gate confidence and reject corrupt frames. They never redefine the scale.

### 3.5 (Addition) Migration is a real constraint

Not addressed in the review, but it blocks shipping. Existing users have session histories,
learned personal ranges, necklace thresholds ("resonance 30–70%"), and vibration rules
("resonance below 40"). Changing the metric silently invalidates all of it and mis-fires
hardware against the old numbers.

**Corrected in Phase 4, against a grep rather than an assumption, and the correction cuts both
ways.** Two of the four do not exist: nothing persists a session history, and the "learned
personal range" is in-session only — it is reset in the constructor, in `stop()` and by the
settings reset, no `localStorage` key ever holds it, and it dies with the tab. The necklace
controller reads no resonance at all. What *is* persisted is the phone's vibration rules
(`vox:vibration:v1`) and the Wear overlay's own copy (`voxWatch.settings`), both defaulting to
"resonance below 30 / above 70". So the migration surface is **two threshold stores**, and the
real work was the persistence that did not exist — versioned from its first write. See §5's
Phase 4 entry for the table and for the measured mis-fire the versioning prevents.

**Requirement:** the metric carries a version. Stored readings record which version produced
them. Aggregates never mix versions. Threshold-based rules and hardware calibration are migrated
or re-prompted, never silently reinterpreted.

---

## 4. Target architecture

```
                         MIC
                          │
          ┌───────────────┼───────────────┐
      SNR / noise      F0 + voicing   speech / vowel likelihood
          └───────────────┼───────────────┘
                          │  frame admitted
                          ▼
              adaptive-ceiling LPC  (primary)
                          │
              continuity / path selection
                          │
                    F1  F2  F3 [F4]
                          │
              ┌───────────┴───────────┐
              ▼                       ▼
        FORMANT SCALE            FORMANT PATTERN
   ΔF regression, upper-      scale-normalised residuals
   formant weighted,            r_i = F_i / (i-0.5)ΔF
   pooled over a window                │
              │                        ├── vowel identity
        apparentVTL                    └── f2Position
              │                            (vowel-conditioned)
              └───────────┬───────────┘
                          │
                 CONFIDENCE MODEL
        F0 · SNR · path quality · fit residual
        · cross-estimator agreement
                          │
                          ▼
                 resonanceAbsolute ──────► perception model
                          │                (F0 + resonance + …)
                 personal calibration
                          │
                          ▼
                 resonanceControl ───────► ball / HUD / haptics
```

**Three values, never collapsed:**

| value | question it answers | used by |
|---|---|---|
| `resonanceAbsolute` | What acoustic configuration is being produced? | perception model, cross-session progress, cross-device |
| `resonanceControl` | Where is this inside *your own* demonstrated range? | ball, HUD, haptics, exercise feedback |
| `genderAlignment` | How close are several features to the user's chosen target? | gender colour mode, voice map tinting |

Exposed internals: `formantScale`, `apparentVTL`, `formantPattern`, `f2Position`,
`resonanceConfidence`, plus the two resonance values.

---

## 5. Phases

Each phase ships independently and is gated on measurable criteria. The d′ benchmark from §1.3
is the primary regression net; it becomes a committed test.

### Phase 0 — Truth in labelling *(no metric change, no migration)*

- Wear OS value renamed `spectralBrightness`; excluded from anything labelled resonance and from
  shared session statistics.
- `strainGuard` → `incongruencePenalty`, marked provisional.
- Gender cue weights annotated as provisional heuristics with the F0-primacy evidence cited.
- F0-independence claim weakened in `resonance-reliability.test.mjs` and the docs to "designed to
  be independent; synthetic testing shows invariance under controlled F0 manipulation; real-speech
  estimation exhibits F0-dependent error."
- README / UI copy corrected per §2.14.
- Anchors relabelled longer/darker ↔ shorter/brighter.

*Done when:* no user-facing or in-code text asserts something the evidence doesn't support.
Zero behaviour change; existing tests unchanged.

### Phase 1 — Decompose the construct — **LANDED** *(both metrics computed, v1 displayed)*

- **F4 extracted.** The downsampled-LPC root→formant assignment gained a fourth slot
  (`F4_CEILING_HZ` 4800, tighter bandwidth bound than F1–F3, admitted only after F3). Purely
  additive: it reads poles the F1–F3 loop had already discarded, so F1/F2/F3 and the confidence
  built from them are unchanged. **Measured yield: 92.4%** of estimator frames under `lpc`
  (F1/F2/F3: 98.4%), 0% under the other three estimators, which do not produce one. F4 stayed
  optional: the scale falls back to F1–F3 and is still defined.
- **`formantScale`** = weighted zero-intercept fit of `F_i = (2i−1)·ΔF/2`, **pooled over a
  rolling 100-frame (~1.7 s) window** by weighted median. The weights are not hand-picked
  toward the benchmark: they are ordinary weighted least squares, `w_i = 1/σ_i²` with
  `σ_i = CV_i · F̄_i` and the CVs taken from §1.2. Effective per-formant leverage
  (`w_i·x_i²`, normalised): F1 0.06, F2 0.04, F3 1.00, F4 1.00. Pooling is doing real work —
  per-frame ΔF scatters with SD 80.9 Hz on the Rainbow Passage, the pooled value 19.3 Hz.
- **`formantPattern`** = `r_i = F_i / ((i − 0.5)·ΔF)`, kept as a vector. Measured over P&B:
  r₁ travels 0.46 → 1.47 across vowels and 0.02–0.12 between the male and female norms for the
  same vowel. Vowel identity is nearly all of the signal, speaker sex nearly none — the
  inverse of what the scale carries, which is what makes a Phase-2 classifier built on it
  speaker-independent.
- **Double-counting removed.** `resonanceAbsolute` v2 takes ΔF_scale and nothing else, so every
  formant reaches it through the regression and nowhere else.
- **v1 unchanged and still displayed.** Its arithmetic moved into `resonanceScoreV1()` so the
  benchmark scores through the same function users see; the eval-harness golden ranges and the
  dsp-golden vectors pass untouched, and the fixture aggregates are identical to the pre-change
  run (avgResonance 0.370 / 0.422 at the two operating points).
- **Divergence instrumented.** `npm run report:resonance-divergence`.

*Done when:* v2 reaches **d′ ≥ 1.5** on the P&B benchmark (from 0.85), across-vowel swing for a
single speaker **< 25 points** (from 73), and the per-formant sensitivity table shows no formant
entering twice. **Measured** (`node tools/resonance-benchmark.mjs`, seven-vowel §1.1 set):

| | d′ | across-vowel swing (M / F) | M→F shift |
|---|---|---|---|
| v1 | 0.858 | 73.4 / 84.0 pts | 26.8 pts |
| **v2** | **1.734** | **14.5 / 12.7 pts** | 8.0 pts |

Per-formant sensitivity, differentiated at the same operating point §1.4 used
(F1/F2/F3 = 570/1710/2850 Hz, ΔF 1140; score points per kHz):

| | v1 ∂ | share | via ΔF | **second path** | v2 ∂ | share |
|---|---|---|---|---|---|---|
| F1 | 0.558 | 30% | 0.141 | **0.417** | 0.052 | 23% |
| F2 | 0.566 | 31% | 0.423 | **0.143** | 0.012 | 5% |
| F3 | 0.705 | 39% | 0.705 | 0.000 | 0.168 | 72% |

"Second path" is the sensitivity that survives freezing the ΔF route — nonzero means the
formant enters the score twice. v2 is zero on every row, asserted numerically rather than by
reading the source. With F4 present (3990 Hz) v2's shares are F1 15%, F2 4%, F3 48%, F4 34%.

**Two things Phase 1 did not achieve, recorded rather than smoothed over.**

1. On the **full ten-vowel** P&B set v2 reaches d′ 1.22, not 1.50 (v1: 0.76). One vowel is
   responsible: /ɝ/, whose rhotic constriction drops male F3 to 1690 Hz. An upper-formant-
   weighted tract-*length* estimate has no defence against that — a rhotic's F3 is not a
   statement about tract length, and it reads as an apparent tract 24.9 cm long. Dropping /ɝ/
   alone restores d′ to 1.84. The fix is Phase 2 (vowel conditioning) and Phase 3 (frame
   validity gates), not a different weight vector; both are asserted in the benchmark test so
   the limitation cannot be quietly forgotten. Note the residuals do **not** flag /ɝ/ —
   F3 carries the scale, so the rhotic is absorbed into the scale rather than left in the shape.
2. v2's male→female separation on the absolute axis is **8 points**, against v1's 27. That is
   a deliberate consequence of an axis wide enough that a speaker's across-vowel excursion
   occupies 14.5 points instead of 73, and it is not a loss of discriminability — d′ doubles.
   Restoring display travel is `resonanceControl`'s job (Phase 4), not an absolute scale steep
   enough to put /i/ and /u/ from one mouth at opposite ends.

### Phase 2 — Vowel conditioning — **LANDED** *(instrumented only; v1 still displayed)*

- **Vowel classified from the Phase-1 residuals.** Nearest of ten Peterson & Barney templates in
  a residual space normalised by each dimension's across-vowel SD, softened into a posterior at
  the measured across-speaker scatter (0.195). Speaker-independence is **demonstrated, not
  asserted**: templates built from one sex classify the other, across a 16.5% difference in
  pooled tract scale. **95% correct, 0% abstention, 0 errors outside /ɝ/** over all ten vowels
  in both directions; 100% on the seven-vowel §1.1 set.
- **`f2Position`** = `F2 / (r₂_template(vowel) · 1.5 · ΔF_frame)`. 1.0 is exactly where the
  published norms put that vowel for a tract of that size.
- **Two aggregation modes.** `aggregateExercise` (steady-state weighted, current behaviour) and
  `aggregateSpeech` (one value per vowel nucleus, nuclei weighted equally), plus a streaming
  `ResonanceAggregator` for live sessions that produces identical numbers. Session statistics
  read speech mode, the ball reads exercise mode — for the **v2** stream. v1's displayed
  "Avg Resonance" is untouched; switching the *displayed* statistic is Phase 4's job, since
  there is nothing to switch it to until v2 is displayed at all.
- **v1 unchanged.** avgResonance 0.370 / 0.422 at the two operating points, golden ranges and
  dsp-golden vectors untouched.

#### Two structural results that changed the design

**1. The residual vector has exactly *n*−1 free dimensions.** Not "r₃ is nearly
uninformative" — an identity. The weighted fit forces

```
Σ L_i · r_i ≡ 1,     L_i = w_i x_i² / Σ(w_j x_j²)
```

verified to 1.1e-16 on all ten vowels. F1–F3 therefore carries **two** dimensions, and r₃ is
r₁ and r₂ rearranged. Phase 1's guess that the classifier is "effectively running on (r₁, r₂)"
is exactly right, and now provable rather than effective.

**2. What a residual means depends on what the pooling window contained.** ΔF is pooled over a
rolling window, so in connected speech ρ = Σ L_i r_i ranges 0.73–1.22 across the P&B vowels —
the identity is broken and a third dimension opens. But a **sustained hold** collapses the
window onto one vowel, ΔF converges on that vowel's own fit, and ρ → 1 exactly. Both are
first-class: a held vowel *is* the exercise mode the ball runs. A classifier calibrated to the
pooled frame abstains through an entire sustained vowel — measured, a held /i/ sits 1.011 from
its own pooled-frame template against a 0.585 gate.

The classifier therefore matches in the **scale-invariant frame** (`r′ = r/ρ`), which is what
both operating points have in common. Measured effect: the vowel is named on **93.9%** of a
4-second held /i/ (unanimously /i/) and 91.2% of the running speech beside it.

#### /ɝ/: separable in principle, not by what Phase 2 ships

Phase 1 handed this over as the vowel where Phase 2 "either earns its keep or doesn't". Both
halves of the answer are recorded because either alone is misleading.

| frame | /ɝ/ distance to its nearest neighbour | rest of the set |
|---|---|---|
| pooled window (connected speech) | **1.18 — the most isolated vowel in the set** | 0.35–0.81 |
| scale-invariant (what ships) | **0.40 — tied with the closest pairs**, nearest is /æ/ | 0.38–0.63 |

Against a pooled scale the rhotic cannot be absorbed — the scale comes from the speaker's
*other* vowels — so it lands in r₃ at 0.697 against 0.94–1.24 for everything else. But **the
dimension that isolates /ɝ/ (ρ) is the same dimension a pooling-window mismatch moves.** They
are literally the same number. Using it requires knowing what the window contained, which is a
frame-validity and estimator-discipline question — **Phase 3** — and it is left there rather
than smuggled in. The cost is one confusion in twenty held-out classifications: /ɝ/ → /æ/,
exactly the confusion Phase 1 predicted.

#### f2Position vs raw F2 — the acceptance criterion as written is MISSED

Stated plainly, with the number:

| contrast | raw F2 d′ | f2Position d′ |
|---|---|---|
| **female vs male (§5's criterion), seven-vowel set** | **0.476** | **0.105** |
| female vs male, all ten | 0.459 | 0.242 |
| published GAVT training shift, seven-vowel set | 0.158 | **2.085** |
| published GAVT training shift, all ten | 0.156 | **2.211** |

**f2Position does not beat raw F2 on the male-vs-female contrast, and the reason is
structural.** P&B's two populations differ in tract *size* and barely in vowel *posture*, and
f2Position has size divided out by construction. Sweeping the one parameter that controls this
makes it unarguable — `α` is how much of the speaker's own scale the denominator keeps:

| α | d′ (F vs M) | r with `resonanceAbsoluteV2` |
|---|---|---|
| 0.00 (population-relative) | 5.866 | **0.954** |
| 0.50 | 2.942 | 0.846 |
| **1.00 (shipped)** | **0.105** | **0.057** |

α = 0 would clear the criterion at d′ 5.9 — by re-measuring tract length through F2, correlating
**r = 0.95** with the scale `formantScale` already publishes. That is §1.4's double count rebuilt
through a different door, and it is the whole thing Phase 1 existed to remove. **The knob was
not turned.**

What the conditioning *did* achieve is §3.1's actual claim, and the benchmark's own d′
denominator is the thing it measures: across-vowel SD of raw F2 is **35.5%** of its mean;
of f2Position, **3.10%**. **Vowel variance removed: 11.4×.** And on the contrast the feature is
for — §1.5's published GAVT outcome (F2 1847 → 1961 Hz, a *within-speaker* change at fixed
tract length, which is what an F2 biofeedback target trains) — f2Position beats raw F2 by
**13×**, using the classifier's own decisions rather than oracle labels. Raw F2 detects the very
shift it is promoted as a training target for at d′ 0.16, *worse* than it separates the two P&B
populations, because a 6% F2 change is small against a 35% across-vowel spread.

#### Abstention: the frame-level gates are not sufficient; the nucleus rule is

§6 requires degrading to "no vowel this frame" rather than guessing. Frame by frame it does
**not**: below ~0.5 SD of residual noise the classifier misclassifies more often than it
abstains, because the two gates catch a frame thrown away from every template or landing between
two, but not one thrown squarely onto a neighbour. What meets §6 is the nucleus rule — three
consecutive frames must agree before any nucleus exists — which is why `f2Position` is
aggregated and never read off one frame:

| residual noise SD | per frame: correct / wrong / abstain | per nucleus: correct / wrong / abstain |
|---|---|---|
| 0.0 | 95.0 / 5.0 / 0.0 | 95.0 / 5.0 / 0.0 |
| 0.2 | 84.9 / 13.5 / 1.6 | **92.8 / 4.4 / 2.8** |
| 0.3 | 71.1 / 23.3 / 5.7 | **87.8 / 6.0 / 6.3** |
| 0.5 | 47.9 / 36.1 / 16.0 | 51.6 / **10.5** / 37.9 |
| 1.0 | 14.9 / 44.9 / 40.2 | 4.7 / **2.9** / 92.4 |

Misclassification drops roughly fourfold and abstention overtakes it. Reducing the remainder is
Phase 3's frame-validity work, not a threshold to move here.

**Measured in Phase 3, and the frame-level answer is partly yes.** The gates Phase 3 added do
reject frames that are worse than the ones they admit — 93.6% precision at 12 dB against an 82.3%
base rate — and they removed a fabricated F1 the classifier had been consuming on ~5% of frames.
What they do **not** do is close the specific hole this table describes: at 6 dB they stop
discriminating entirely (82.7% precision against 82.6% base), and a residual thrown squarely onto
a neighbouring vowel is still not a frame the gates can see. The nucleus rule remains what
satisfies §6.

#### F4, and frame yield

F4 **does not degrade** classification (identical within sampling error at 0–100 Hz of formant
noise) and does not improve it either. The reason is structural: the classifier's frame is
pinned to F1–F3 because the templates are F1–F3 — P&B published no F4, so there is no measured
r₄ and inventing one is the fabrication §6 forbids. Normalising a 4-element residual against
3-formant templates compares vectors on two different constraint surfaces; when that was live it
cost **47 points of frame yield** under `lpc`. F4 keeps its Phase 1 job of sharpening
`formantScale`. A measured r₄ is Phase 5's to provide.

Frame yield on the Rainbow Passage, against Phase 1's numbers:

| | `lpc` | `cepstral` | `harmonic` | `centroid` |
|---|---|---|---|---|
| `formantScale` fit (Phase 1) | 98.4% | 98.4% | 98.4% | 98.4% |
| F4 (Phase 1) | 92.4% | 0% | 0% | 0% |
| **vowel named / `f2Position`** | **88.0%** | 81.5% | 74.5% | **0%** |

`centroid` resolves no F3, so it yields one residual dimension and the classifier declines
outright rather than naming a vowel from a scale it cannot fit — the §6 discipline reaching the
right answer without a special case.

#### Aggregation modes, on a hold-plus-speech clip

`tools/resonance-aggregation.mjs` builds the fixture in source (a synthesized 4 s held /i/ —
P&B's male /i/ rescaled to the passage speaker, F2 raised by the GAVT increment — concatenated
with the Rainbow Passage) and reports both modes:

| | exercise | speech | hold-only | passage-only |
|---|---|---|---|---|
| `f2Position` | 0.9993 | 0.9873 | 1.0049 | 0.9873 |
| `resonanceAbsoluteV2` | 0.5584 | 0.5216 | 0.5760 | 0.5242 |

The hold commands **68.1% of exercise-mode weight and 4.2% of speech-mode nuclei** (1 of 24) —
a 16× asymmetry, and the whole difference between the modes. f2Position shows the smaller gap
(1.2%) because this hold happens to sit near the passage's own mean f2Position; resonanceV2
shows 7.1%. The hold is fixed by publication rather than chosen, and requiring both gaps to be
large would be satisfied by shopping for a flattering fixture.

*Done when:* `f2Position` beats raw F2 (d′ 0.38) by a clear margin on the benchmark, and the two
aggregation modes measurably differ on a clip containing one long hold plus running speech.
**Half met.** The aggregation criterion is met and asserted (`npm run test:resonance-aggregation`).
The d′ criterion is **not met on the contrast as written** (0.105 vs 0.476) and is met by 13× on
the contrast the feature is for. Closing it as written would require putting tract length back
into f2Position, which duplicates `formantScale` at r = 0.95. Recommendation for Phase 4: state
the criterion against a within-speaker contrast, since an absolute tract-size axis
(`resonanceAbsolute`) and a trainable-posture axis (`f2Position`) should not both be scored on
how well they separate two populations by tract length.

### Phase 3 — Estimator discipline — **LANDED** *(instrumented only; v1 still displayed)*

- **One estimator defines the measurement.** Root-solved downsampled LPC runs every frame and
  everything the v2 stream reports is built from it, whatever `resonanceMethod` says. The
  canonical path has its own Kalman filters, its own steadiness and its own confidence, so
  nothing downstream can be reached by the estimator the room's noise selected.
- **Cepstral/harmonic are cross-checks at reduced rate**, feeding confidence and never the
  value. **Centroid is demoted** to `spectralBrightness`.
- **Per-user LPC ceiling** by a FormantPath-style multi-ceiling search (`calibrateLpcCeiling`),
  with a low-rate background re-check. Live frames use the one selected ceiling.
- **Frame validity gates**: ordering, bandwidth, trajectory continuity, LPC model residual,
  formant swap. Rejection is per formant where the evidence is per formant.
- **F0 enters the Kalman measurement noise** as (F0/100 Hz)², and enters nothing else.
- **v1 unchanged.** avgResonance 0.370 / 0.422, golden ranges and dsp-golden vectors untouched.

#### Estimator identity no longer reaches the value

Measured on the reference synthesized vowel, each estimator forced, against the same code on
`main`:

| | v1 (displayed) | v2 (canonical) |
|---|---|---|
| spread over all four estimators | 0.1691 → **0.1691** | 0.0224 → **0.0000** |
| spread over the three `auto` can select | 0.0663 → **0.0663** | 0.0020 → **0.0000** |

v1's spread is unchanged **by the same rule that froze it through Phases 1 and 2** — it is the
displayed metric and its output must stay byte-identical until Phase 4 retires it. (§5's Phase 1
entry quotes 0.111 for the ladder; measured on today's `main` it is 0.0663. The 0.111 predates
the Phase 0 confidence-gain calibration. The comparison above is against `main` as it stands, so
both columns are one measurement.)

v2 is **exactly zero, not small**: there is no branch for the estimator identity to take. It is
asserted as an equality, frame by frame, in `resonance-estimator-discipline.test.mjs`.

#### Budget (§3.4 — measured, not assumed)

3 s of held vowel at 60 fps. The frame budget is 16.67 ms; the ms column is the **whole**
`update()`, not the LPC alone.

| case | LPC solves/frame | ms/frame | % of budget |
|---|---|---|---|
| `lpc`, default ceiling — every user today | **0.994** | 4.73 | 28.4% |
| `lpc`, per-user ceiling (post-calibration) | 1.989 | 4.63 | 27.8% |
| v1 forced onto `harmonic` or `centroid` | 0.994 | 4.6 | 27.6% |

The common case pays **nothing**: v1's `lpc` branch and the canonical path want the same ceiling
and share one solve through a per-frame cache. The second solve appears only where v1 is pinned
to a different ceiling than the canonical path — and it exists *solely* because v1 must not move
while it is displayed. Phase 4 retires v1 and takes it with it. §3.4's three solves per frame is
never reached at any setting. The cross-checks add no solve at all (both work off the FFT
magnitudes the frame already has) and run at 10 Hz on alternating slots.

#### Below the floor the app shows nothing

Rainbow Passage under `auto`, at both rates the repo calls live — the 735-sample hop every
Phase 1/2 yield number is measured at (33 ms on this 22.05 kHz fixture) and the rAF loop's true
60 fps:

| condition | 30 fps suppressed | 60 fps suppressed | what collapsed |
|---|---|---|---|
| clean | 11.4% | 4.5% | pool warm-up, brief pauses, 4 low-SNR frames |
| +noise, 12 dB | 37.7% | 45.6% | fit quality, then pool |
| +noise, 3 dB | **100%** | **100%** | nothing left to pool |

**What the user sees is nothing.** A suppressed frame *clears* `resonanceAbsoluteV2`, the pooled
scale, the apparent tract length, the vowel and `f2Position`; it does not freeze them, and it
never substitutes a brightness number computable from noise but wrong — the trap D1 names. It
also closes any open vowel nucleus. Past a real pause (all four formants stale, ~0.2 s of
non-phonation) the same clearing happens without the resonance stage running at all, so a value
from before a pause can never be read as a live one.

Two things are deliberately **not** able to suppress. The cross-estimator agreement is one; see
below. `spectralBrightness` is the other — it is computed and exposed and nothing downstream of
resonance reads it.

#### Frame validity gates: precision, recall, and cost

Labelled on synthesized vowels (5 vowels × 3 tract scales × 4 F0s per condition); a frame is BAD
when its raw-formant ΔF is more than 5% from the synthesized truth — a quarter of v1's meter, per
DSP_CONTRACT's ~5 points per 1% of ΔF. Precision = of what it rejected, how much was bad.

| condition | bad-frame base rate | gate | reject % | precision | recall |
|---|---|---|---|---|---|
| clean | 9.7% | bandwidth | 3.4% | **100%** | 35.3% |
| | | continuity | 0.9% | 0% | 0% |
| 20 dB | 80.5% | swap | 0.2% | 88.9% | 0.3% |
| | | bandwidth | 8.1% | 77.4% | 7.8% |
| | | frame-level, all | 1.4% | **90.6%** | 1.6% |
| 12 dB | 82.3% | residual | 40.5% | **93.5%** | 46.1% |
| | | bandwidth | 8.0% | 90.7% | 8.8% |
| | | frame-level, all | 40.8% | **93.6%** | 46.4% |
| 6 dB | 82.6% | frame-level, all | 85.7% | 82.7% | 85.8% |

**At 6 dB the gates stop discriminating** — 82.7% precision against an 82.6% base rate is
rejecting at random. That is not a gate failure, it is the SNR floor's job instead, and it is
why the committed check asserts down to 12 dB and reports 6 dB without asserting it. A
knife-edge assertion dressed as a claim is worse than a stated limit.

**That detector-only check was insufficient.** It could pass while frame-level recall was 0%
on clean audio and 1.6% at 20 dB, because it asserted precision only when at least ten whole
frames were rejected. The current acceptance report follows each target frame through the
per-formant gates, pooling, and suppression. It separately reports emitted-value precision,
accurate-frame recall, wrong-output rate, abstention, and every vowel/F0 subgroup. At 20 dB the
live output is only 37.4% precise with 48.7% wrong frames; at 12 dB it is 44.6% precise, with
`/i/` and `/u/` at 0% accurate recall. The strict check now fails those conditions. CI names the
temporary quarantine and runs the strict command as a visible non-blocking step; removing the
quarantine requires every aggregate and subgroup to meet the thresholds documented in the tool.

**Noise masking and eligibility (December 2026).** Most noisy failures began at F3. The test vowels
have no energy above F3, so in white noise the F3 band of four of the five vowels lies under the
noise at a nominal 20 dB. The live path then fitted ΔF from F1 and F2 alone, or from a noise pole
in the F3 slot. The canonical path now withholds F3/F4 whose band of the unsubtracted spectrum is
within 3 dB of the calibrated room profile (`formantMaskedByNoise`, gate name `noise`), and no
scale is shown without an upper formant. While masking is active, only a frame that measured an
upper formant itself feeds the pool. The acceptance report counts precision and wrong output over
every frame, and coverage, gate false positives and the base-rate check over frames whose true
F3-band SNR is at least 0 dB (`ELIGIBLE_F3_SNR_DB`). It adds 20 and 12 dB pink noise. 20 dB passes
in both colours and is out of quarantine; 12 dB remains quarantined. Figures are in
docs/PROGRAM_REVIEW.md §1.

**The continuity gate's benefit is not measurable on the corpus that can label frames, and this
is stated rather than papered over.** Sustained synthetic vowels contain no formant transitions,
so a continuity gate has nothing to catch there, and its 0% precision on clean audio is the
corpus's limitation rather than the gate's. On connected speech, where it fires, there is no
ground truth — but its effect is measurable: on the Rainbow Passage, **turning it off costs 6.0
points of vowel yield** (85.3% → 79.3%). It does not cost yield, it buys it, by withholding a
pole that jumped so the rest of the formant set stays coherent. What it catches is real: measured
per-frame steps on that passage reach 1210 Hz on F2, 1565 on F3 and 1266 on F4 in 16.7 ms, while
F1 never exceeds 345 — those are pole reassignments, not articulation.

**The swap gate costs and buys nothing measurable on connected speech** (identical yield with it
on and off, fires on 0% of passage frames once rejection is per formant), and earns its place
only on the labelled corpus, at 88.9–100% precision. It is kept as a zero-cost invariant check
and reported as exactly that. The **order** gate never fires at all, because the LPC assignment
loop enforces ordering by construction; it is kept for the same reason.

**Three gate thresholds were wrong on the first pass and were corrected against measurement, not
against a benchmark.** Recorded because each was a mis-stated expectation rather than a tuning
choice:

| gate | first value | why it was wrong | corrected to |
|---|---|---|---|
| continuity | 25% of the formant's own frequency | a proportional bound is far too loose at F1 and too tight at F2; formant velocity is a rate, not a proportion. Rejected 74% of ordinary read speech | 30 Hz/ms, above the fastest published glide transitions (10–25 Hz/ms), **expressed in Hz/s and multiplied by the caller's own frame interval** |
| bandwidth | `0.25·f + 150` | tighter than Praat's published flat 400 Hz at F1 — stricter than the established rule with no evidence behind it | `max(400, 0.25·f + 150)`: Praat's rule as a floor, loosened only above 1 kHz where F3/F4 bandwidths measurably run wider |
| LPC residual | 0.35, on the claim that clean vowels sit "well below 0.1" | false. Measured median on the Rainbow Passage is 0.161, p90 0.337 | 0.5 — the point where the model fails to predict *more than half* the frame's energy |

#### The confidence model is a geometric mean, and the cross-check does not suppress

§4's diagram reads as a product and the first implementation took it literally. Measured on the
Rainbow Passage the six terms sit at 0.93 / 0.71 / 0.65 / 0.73 / 0.44 / 1.00 and their product is
**0.137** — nothing has failed and the app would have suppressed 48% of a clean recording of read
speech. They are not independent failure probabilities; they are six correlated views of one
frame's quality. The geometric mean is the right aggregator and keeps the property the product
was chosen for: **any term at zero takes the whole thing to zero**, so "below the SNR floor the
app shows no resonance" is exact rather than approximate (`snrToConfidence` returns exactly 0
below the red threshold).

**Cross-estimator agreement feeds the reported confidence and not the suppression decision**, and
that is a measured call, not a compromise. On the Rainbow Passage the cepstral estimator's F3
differs from the canonical LPC's by a **median 25.6%** (F1 and F2 by ~8%), and the weighted scale
fit puts leverage 1.00 on F3 against 0.06 and 0.04 on F1 and F2 — so essentially all of the
between-estimator ΔF disagreement is the *checker's* own F3 imprecision. Letting it suppress the
primary is backwards, and it costs: with agreement in the suppression decision the app declined
26% of clean read speech and vowel yield fell from 87.0% to 71.2%. §5's rule applies —
seventeen points of yield for a term mostly reporting a known property of the checker is more
than it buys. It is kept where it belongs: `tools/frame-validity.mjs` measures that on clean
synthetic frames its lowest agreement quartile is **23.2% bad against 0.2%** for its highest.

Two further corrections along the way, both worth recording because both were mis-scaled
statistics rather than bad ideas:

- **The comparison must be like for like.** Comparing a Kalman-smoothed multi-frame canonical ΔF
  against a raw single-frame check measures the smoothing; comparing a 3-formant fit against a
  2-formant one compares different constraint surfaces — the same error that cost Phase 2 47
  points of yield when F4 reached the classifier. Unmasked and unsmoothed, the "disagreement"
  between LPC and cepstral is a median 28%, almost all of it the comparison's own construction.
- **The tolerance is one formant number, not one estimator's precision.** DSP_CONTRACT's 4%
  spread is measured on a sustained synthetic vowel. Two estimators that have slipped a formant
  number relative to each other disagree by ~1/n of ΔF — about a third — and that is the failure
  worth suppressing for. The evidence for the term is unaffected by the rescaling: a quartile
  split is rank-based.
- **And the cadence must be in seconds.** A 16-reading pool at one check per 6 frames covers
  3.2 s at 30 fps and 1.6 s at 60. Same recording, same estimators, pooled ratio 1.057 against
  1.275 and 10% suppressed against 33%. Exactly the defect DSP_CONTRACT's frame-rate fidelity
  section documents, reproduced in new code.

#### Per-user ceiling vs a fixed one, on a high-F0 test set

The existing fixtures cannot answer this: one speaker at 96–104 Hz with a pooled ΔF near
1000 Hz is the speaker the published default was chosen for. The ceiling is a per-**speaker**
parameter, so the set has to vary the speaker. `tools/lpc-ceiling.mjs` builds it — four tract
scales (0.90–1.30 of P&B's adult male, i.e. ~19.5 cm down to ~13.4 cm apparent tract) × six F0s
(**100 to 300 Hz**) × three SNRs, calibrated on /i ɑ u/ and scored on **held-out** /ɛ ʌ/.

| SNR | mean \|ΔF error\| fixed | chosen | median fixed | median chosen | worst fixed | worst chosen | points improved |
|---|---|---|---|---|---|---|---|
| clean | 1.82% | **1.33%** | 0.62% | 0.61% | 5.11% | 1.67% | 48% |
| 24 dB | 2.47% | **2.42%** | — | — | — | — | 43% |
| 16 dB | 5.36% | **4.99%** | 5.14% | 5.04% | 10.44% | **8.87%** | 43% |

At the two ends of the F0 range, clean: **100 Hz** fixed 0.52% / chosen 1.03%; **300 Hz** fixed
7.57% / chosen 7.65%. At 260 Hz, where the effect is largest, 3.65% → **1.40%**.

**The win is real and it is concentrated, and reporting it as a general improvement would be
overselling it.** Most speaker/F0 points tie or move by under a tenth of a point, which is why
the median barely moves while the mean drops. What the search buys is the minority where a fixed
ceiling is badly wrong: clean, short tract, high F0, where the default cuts into the band F4 is
in, it recovers 4.5 and 5.7 points. The direction *reverses* with noise exactly as the mechanism
predicts — at 16 dB it selects **lower** ceilings for long tracts, because the band above F4 now
carries noise for a spare pole pair to lock onto, which is D2's spurious-pole risk. That is a
per-user parameter behaving like one. It is insurance against the bad cases.

Two things this does **not** establish. The set is synthesized — a Klatt cascade with no
breathiness, nasality, room or coarticulation — so it shows the search picks a better ceiling
when the ceiling is the only thing that differs, not that a real high-F0 speaker gets the same
benefit. That is Phase 5's ladder. And the set had to be run **with noise** to exercise half the
mechanism at all: on a noiseless cascade there is nothing above F4 for a spare pole to find, so
every ceiling above F4 performs identically. Run clean-only, the search "beat" the default by
0.22 points, which is not a measurement of anything.

**A separate limit, named rather than averaged in.** Above F0 220, where F1 and F2 are close
(/ʌ/ at 640/1190 Hz), the model places **one** pole across both and every formant lands a slot
low — ΔF errors of 22–54%. No ceiling touches it; the harmonics needed to separate the two
resonances are not in the signal at any analysis bandwidth. Three of 24 points are excluded from
the comparison for it and reported here instead. Catching it live is what the swap gate is for,
and the swap gate needs a good frame to compare against — a *sustained* merged vowel has none.
That is an open gap.

#### ρ and /ɝ/: the answer is no, and the blocker was never ρ

Phase 2 handed this over as the thing Phase 3 would "either do properly or establish that it
can't be done and say why". Both halves were measured.

**ρ does everything Phase 2 said it would, on the norms.** /ɝ/'s ρ is 0.7212 against 0.9053–1.1882
for every other vowel — and it is *speaker-independent where it matters*: 0.7255 (male) against
0.7169 (female), a 1.2% difference across a 16.5% gap in pooled tract scale, against a 25% gap to
the nearest non-rhotic. Because window composition scales every vowel's ρ by a **common** factor,
dividing by the window's running median removes it. Held out across P&B's two populations, that
takes the classifier from **95% to 100% correct at 0% abstention**, removes the /ɝ/→/æ/ confusion
without introducing another, improves at every noise level to 150 Hz per formant, and survives
window composition down to **three distinct vowels** — breaking at two, where 32 false positives
appear because a median over two points is whichever is larger. The threshold, √(0.7212·0.9053) =
0.8080, is the geometric midpoint of two published norms and sits on a broad plateau (85.0%
against 84.9% at 0.75 and 84.6% at 0.85, swept in `tools/rho-rhotic.mjs`).

**It does not survive the live path, and the failure is not marginal.** Driven over synthesized
vowels whose identity is known by construction, the shipped classifier identifies `/ɝ/` on 0%
of frames at F0 110, 130, and 180. The instrumented detector reaches 0%, 3%, and 11.9% recall,
while false positives on non-rhotics are 4.3%, 4.1%, and 12.6%. At F0 180, `/ɛ/` and `/ɑ/` also
have zero correct frames, so the failure is not isolated to the rhotic. Two causes, neither a
threshold that could be moved:

1. The live pooling window is ~1.7 s and rarely holds enough **distinct** vowels for its running
   median ρ to mean anything. A window holding two vowels has a median that is one of them.
2. **The extractor cannot see the excursion ρ is meant to read.** The LPC assignment admits a
   pole as F3 only above 2000 Hz, and P&B's adult-male /ɝ/ has F3 = **1690 Hz**. Measured on
   `main`, the live path names a synthesized /ɝ/ correctly on **0.0%** of frames — it reads as
   /ʊ/ on 63 of 67 — and the lowest F3 the canonical path ever reported on the Rainbow Passage
   was 2091 Hz. Widening the slot (`F3_RHOTIC_FLOOR_HZ`, a second assignment over the poles the
   same solve already produced, so no extra solve) makes /ɝ/ reachable — **92.5% correct at F0
   110** — but at F0 180 the sparse pole set puts something in the widened slot on most frames
   and manufactures rhotics: /ɔ/ → /ɝ/ on 47 frames in 67.

So the answer to "is ρ now usable for /ɝ/" is **no**, and the binding constraint is not ρ. It is
that the formant assignment has one policy, shared with v1, that cannot admit a rhotic F3 without
admitting spurious ones. Fixing it needs an assignment v1 no longer constrains — **Phase 4**,
when v1 retires — validated against real rhotic recordings rather than a Klatt cascade, which is
**Phase 5**. Everything needed is measured and exposed (`rhoticDetected`, `rhoRelative`,
`rhoReason`, `windowHomogeneityCv`, `measuredRhotic`); **none of it is switched on**. The strict
live check requires at least 50% `/ɝ/` recall at each tested F0, at most 5% detector false
positives, and no vowel with zero correct frames. CI's quarantine is explicit and its completion
condition is those criteria, so turning the detector on later requires evidence rather than a
green norms-only check.

*Superseded December 2026:* the strict live check now passes and is out of quarantine. What
names /ɝ/ is a band rule on the F3 itself, not ρ, and `rhoticDetected` stays instrumented. See
"/ɝ/ on the live path" under Phase 5.

**Phase 2's classification numbers are therefore unchanged**, and the d′ benchmark including its
Phase 2 additions is untouched.

#### A fabricated formant, removed

`_resonanceLPC` substitutes F1 = 500 Hz and F2 = 1500 Hz when it finds none — v1's behaviour,
still unchanged. Phases 1 and 2 fed those substitutes **straight into the v2 stream**, because
v1's age counters reset on the defaulted value, so a fabricated F1 looked freshly measured. The
LPC finds no F1 on **4.9%** of Rainbow Passage estimator frames and **10.0%** of a synthesized
vowel set at F0 180. The canonical path reads the pre-default vector and abstains instead.

This is most of why live-path classification at F0 180 reads lower than `main`'s (64.5% against
76.9%): `main`'s /ɛ/ was named using an F1 the microphone never produced, which happened to sit
30 Hz from /ɛ/'s true F1. The Phase 3 path declines on those frames — 55 of 67 abstentions — which
is what §6 asks for. At F0 110 and 130 the two are within half a point (86.7% and 86.6% against
87.2%).

#### Frame yield, against Phase 2's

| | Phase 2 | Phase 3 | change |
|---|---|---|---|
| `formantScale` fit under `lpc` | 98.4% | **98.4%** | — |
| F4 under `lpc` | 92.4% | **92.4%** | — |
| pooled scale | 92.4% | 88.6% | −3.8 |
| vowel named / `f2Position` | 88.0% | 85.3% | **−2.7** |

**The floor §5 states is met on `formantScale` and missed by 2.7 points on `f2Position`, and the
trade is this.** The whole of the loss is frames the app now declines to read: SNR-floor
suppression, and clearing the reading past a real pause instead of holding the last one. The
validity gates cost nothing net — per-formant rejection recovers what whole-frame rejection took,
and the continuity gate is worth +6.0 points on its own. Against that, the v2 stream's
across-clip swing falls from 5.6 to **4.3 points** on the same passage, and it is now identical
under all four estimator settings instead of varying by 0.0224. Declining 2.7% more frames to
stop the number depending on which estimator the room selected is the trade Phase 3 exists to
make; the alternative on those frames was a reading built on a fabricated formant or on noise.

*Done when:* estimator identity no longer moves the displayed value; below the SNR floor the app
shows no resonance rather than a substitute; per-user ceiling measurably beats a fixed ceiling on
a high-F0 test set. **Met, with one criterion met on the value Phase 3 is making valid rather
than on the one still displayed.** Estimator identity is removed from the canonical value exactly
(0.0000) and is deliberately *unchanged* for v1, which is frozen by the same rule as in Phases 1
and 2. Suppression is exact at the SNR floor and clears rather than freezes. The ceiling beats a
fixed one on the mean at all three SNRs on held-out vowels, and does not move the median — both
reported.

### Phase 4 — Two scales and real calibration — **LANDED** *(v2 displayed; v1 computable, not shown)*

The first phase where the displayed number is allowed to move, and it moved.

- **`resonanceAbsolute` / `resonanceControl` split throughout.** One measurement, two views. The
  perception model and every cross-speaker or cross-device comparison read `resonanceAbsolute`;
  the ball, the HUD, the meter, the bulb and the haptics read `resonanceControl`. Both are
  **`null`** on a frame that produced no reading, never 0 — 0 is a real position on either axis
  and a suppressed frame is not that.
- **The session card is the one place §4 and §6 pull opposite ways, and the resolution is
  recorded rather than fudged.** §4 puts "cross-session progress" on absolute, correctly: control
  moves whenever the span does, so a user who recalibrates between Tuesday and Friday would
  otherwise see progress that is entirely the new span. §6 says the user sees one ring, and the
  end-of-session card is the same surface. So the session accumulates **both** — the statistic is
  absolute, versioned and scale-tagged; the number on the card is the plain mean of **control**,
  the scale the ring showed while they were speaking. Showing an absolute number would put an
  axis the user has never seen on screen with nothing to compare it to, because *this app does
  not persist a session history to compare against*. When it does, the absolute accumulator and
  `resonanceV2Summary()`'s speech mode are what it reads.
- **Control is defined on frame one.** Before calibration it normalises against a
  **population span** built entirely from published numbers: P&B's adult-male and adult-female
  *pooled* dispersions on the absolute axis (0.4607 and 0.5482) each extended outward by half the
  mean within-speaker across-vowel excursion (0.0680), giving **[0.3927, 0.6162]**. By
  construction each published mean lands half an excursion inside its end, so an adult male at
  his pooled mean reads **30.4%** and an adult female at hers **69.6%** — the app's two shipped
  default haptic thresholds are 30 and 70, which is arithmetic rather than a fit: the span comes
  from the norms and the defaults predate it. `resonance-metric.test.mjs` recomputes both ends
  from the committed fixture.
- **Guided vowel-set calibration**, replacing the two-step darkest/brightest flow. Five held
  vowels (ə i u æ ɑ) captured as **five separate segments** drive `calibrateLpcCeiling()` — the
  input that method was built for, and the reason it takes segments rather than a flat frame
  list — then three postures (habitual / comfortably brighter / comfortably darker) on the
  Rainbow Passage's opening sentence produce the personal span, **measured after the ceiling is
  applied**. The order is the design: postures measured first would build a span out of readings
  the next frame invalidates.
- **Metric versioning + migration**, versioned from the first write.
- **v1 retired from the display, kept computable.** `resonanceScoreV1` is untouched, its golden
  vectors are untouched, and the eval-harness aggregates are still **0.370 / 0.422** at the two
  operating points.

#### §3.5 was wrong about what exists, and the correction shrinks the migration and grows the build

§3.5 says existing users have "session histories, learned personal ranges, necklace thresholds
and vibration rules". Grepped on `main` before a line of migrator was written:

| §3.5 claims | actually persisted |
|---|---|
| session histories | **nothing.** `this.session` is rebuilt per session and never written to storage |
| learned personal ranges | **nothing.** `analyzer.resonanceProfile` is in-session only — reset in the constructor, in `stop()`, and by the settings reset — and no `localStorage` key ever holds it. It dies with the tab |
| necklace thresholds | the necklace controller reads no resonance at all |
| vibration rules | **yes** — `vox:vibration:v1`, `resonance` defaults "below 30" / "above 70", whitelisted for export in `settings-transfer.js` |
| — | **and one §3.5 misses:** the Wear overlay's own `voxWatch.settings`, same two defaults |

So the migration surface is **two threshold stores**, and the real work is the persistence that
did not exist: `vox:resonance:profile:v1`, carrying the span, the chosen ceiling, the posture
sample counts and a **metric version**, refused rather than coerced when the version does not
match. A returning user's "learned personal range" was not at risk from the metric change — it
was already being thrown away on every reload.

#### Migration: suspend, never rescale

There is no honest function from a v1 threshold to a v2 one. A stored "below 30" was set against
a 17 cm → 14 cm axis *optionally renormalised against a range learned in that session and then
discarded*; version 2's 30 is a position inside a published population span or the speaker's own.
The v1 number depended on state that no longer exists, so rescaling would be inventing the user's
intent. Resonance rules are therefore **suspended**: the threshold is preserved exactly as typed,
the rule stops firing, and the settings panel offers one button to confirm it against the live
number. Every other metric is untouched — none of them changed.

The same rule covers a **span change**: a control threshold is a position inside a span, so a
recalibration that moves the span suspends the rules set against the old one. Spans carry an id
derived from their own numbers, so a recalibration that lands in the same place re-prompts for
nothing.

**The mis-fire, measured** (`npm run report:resonance-two-scale`). Two synthesized speakers, each
sweeping the same published posture excursion, **uncalibrated** — which is the state every user
is in on every reload, because v1's learned range was never persisted. Each shipped default rule
replayed frame by frame against v1 and against control:

| speaker | rule | frames | v1 median | control median | fires on v1 | fires on control | **verdicts differ** | fires now |
|---|---|---|---|---|---|---|---|---|
| LONG | below 30 | 555 | 52.1 | 12.7 | 65 | 539 | **474 (85.4%)** | **0** |
| LONG | above 70 | 555 | 52.1 | 12.7 | 53 | 0 | 53 (9.5%) | **0** |
| SHORT | below 30 | 527 | 49.8 | 65.3 | 46 | 0 | 46 (8.7%) | **0** |
| SHORT | above 70 | 527 | 49.8 | 65.3 | 67 | 182 | 147 (27.9%) | **0** |

On 85.4% of frames in the worst case, the same stored rule buzzes on one metric and stays silent
on the other. After migration it fires **0** times on any of them, and every threshold comes
through unaltered (30 and 70).

#### Two speakers with different absolute ranges

Built rather than found, because the claim is about vocal tract length and the fixtures contain
one speaker. Both numbers are published: the tracts are P&B's adult-male formant set scaled in
frequency (k = 0.92, a tract ~9% longer; k = 1.18, ~15% shorter), and both sweep the **same**
excursion — §1.5's GAVT outcome, F2 1847 → 1961 Hz (+6.2%), applied in each direction — so the
only thing that differs between them is size.

| | absolute range over all postures | v1 at darkest → brightest | control | absolute |
|---|---|---|---|---|
| LONG | **0.387 – 0.474** | 29.7% → 73.0% | 4.5% → 95.5% | 39.7% → 44.8% |
| SHORT | **0.507 – 0.578** | 27.7% → 74.8% | 4.5% → 95.5% | 51.4% → 57.3% |

**The two ranges are disjoint.** The "BEFORE" column is v1 after the app's *own* guided resonance
calibration — the flow this phase replaces, which takes the medians of the two deliberate
postures as the ends and pads 5%, so a speaker reads at or near the top of the meter at their own
brightest whatever their tract is. The two speakers land **1.8 points apart** there.

Read the criterion carefully, because the obvious reading of it is wrong. Control puts both
speakers at 95.5% at their own brightest, and *that is what control is for* — it is not the
defect §2.7 names. The defect is that a personally-normalised number was **also feeding the
perception model**, so two different vocal tracts produced the same score:

| gap between the two speakers at their own brightest | before | after |
|---|---|---|
| the displayed number | 1.8 pts (v1) | 0.0 pts (control) — by design |
| the number the perception model reads | 1.8 pts (v1) | **12.5 pts (absolute)** |
| the perceived-gender score itself | **0.008** | **0.069** |

#### What the user sees when there is no reading — and the premise was wrong

v1 always had a number; v2 can be absent, and 11.4% of clean read speech is suppressed. The brief
for this phase called that "a ring that blinks out for one frame in nine". **Measured, it is not.**
Those frames are not scattered:

| condition | suppressed | runs | run lengths (frames) | singletons | median run | longest |
|---|---|---|---|---|---|---|
| clean, 30 fps | 11.4% | **3** | 14, 4, 3 | **0** | 133 ms | 467 ms |
| clean, 60 fps | 4.5% | 2 | 13, 1 | 1 | 217 ms | 217 ms |
| +noise, 12 dB | 36.9% | 5 | 34, 13, 6, 3, 3 | 0 | 200 ms | 1133 ms |

The app does not flicker. It declines in contiguous stretches of 100 ms to 1.1 s — pool warm-up
and the pauses between phrases, exactly what §5's Phase 3 entry said collapsed. That measurement
is what sets the design:

- **The number blanks immediately.** The windowed average stops being fed on the first suppressed
  frame, so the HUD readout goes to "—" with no ramp at all. Nothing numeric is ever shown stale.
- **The meter's position indicator fades out** rather than parking. A greyed marker still sitting
  at 62% is a position claim and there is no position to claim.
- **The ring relaxes into a neutral listening ring** — fixed radius, no hue travel, no width
  travel, encoding nothing — over 90 ms, which is shorter than the shortest measured decline, so
  every real one completes the transition. For at most those 90 ms the ring is still partly where
  the last reading put it. That is stated rather than hidden: it is the difference between a ring
  that relaxes and one that cuts out, and a cut reads as a fault in the app rather than as an
  absence of signal. Both ramps are in seconds and integrated against the real frame interval,
  not per-frame coefficients.

#### What displaying v2 costs, on the same fixture

| condition | yield v1 | yield v2 | across-clip swing v1 | v2 | p05–p95 v1 | v2 | median frame-to-frame step v1 | v2 |
|---|---|---|---|---|---|---|---|---|
| clean, 30 fps | 100% | **88.6%** | 0.387 | 0.194 | 0.294 | 0.142 | 0.0013 | **0.0000** |
| clean, 60 fps | 100% | **95.5%** | 0.497 | 0.289 | 0.473 | 0.239 | 0.0016 | **0.0000** |
| +noise, 12 dB | 100% | **63.1%** | 0.273 | 0.062 | 0.260 | 0.062 | 0.0025 | **0.0000** |

v1's yield is 100% by construction — it is an EMA that cannot be absent, which is precisely the
property that let it show a number built on a fabricated formant. **The cost is 11.4 points of
yield on clean read speech and 36.9 at 12 dB.** What it buys is on the other three columns:
across-clip swing roughly halves, the p05–p95 band halves, and the median frame-to-frame step is
**zero** — the displayed number is pooled over a rolling window and does not move at all between
most adjacent frames, where v1 moved on every one. *Displaying v2 does not cost stability. It
costs availability, and it buys stability.*

#### The budget after v1 retires (§3.4)

The second LPC solve existed only because v1's displayed output had to stay byte-identical while
the canonical path used a per-user ceiling. v1 is no longer displayed, so its `lpc` branch reads
the canonical solve and the duplication is gone. Measured on 3 s of held vowel:

| case | Phase 3 | Phase 4 |
|---|---|---|
| `lpc`, default ceiling — every uncalibrated user | 0.994 | **1.000** |
| `lpc`, per-user ceiling (post-calibration) | **1.989** | **1.000** |
| v1 forced onto `harmonic` | 0.994 | **1.000** |
| `harmonic` + per-user ceiling | 1.989 | **1.000** |

ms/frame for the whole `update()`: 2.5–2.6 ms, **15–16% of the 16.67 ms frame budget**, against
Phase 3's 4.6–4.7 ms / 28%. (The absolute ms are not comparable across phases — different
machine, different day — but the *ratio between the calibrated and uncalibrated cases* is, and it
has gone from 2× the solves to 1×.)

#### The formant assignment, and /ɝ/ — the answer is not what Phase 3 predicted

Phase 3 handed this over: "the binding constraint is not ρ. It is that the formant assignment has
one policy, shared with v1, that cannot admit a rhotic F3 without admitting spurious ones. Fixing
it needs an assignment v1 no longer constrains — Phase 4." v1 has retired, so it is a measurement
(`npm run report:resonance-assignment`):

| F0 | assignment | /ɝ/ correct | /ɔ/ → /ɝ/ | /ɪ/ → /ɝ/ | all non-rhotic → /ɝ/ | overall correct |
|---|---|---|---|---|---|---|
| 110 | standard | 0% | 0% | 0% | 0% | 86.7% |
| 110 | **rhotic** | **92.5%** | **0%** | **0%** | 0.2% | **96.0%** |
| 130 | standard | 0% | 0% | 0% | 0% | 86.6% |
| 130 | **rhotic** | **25.4%** | **0%** | **0%** | 0.3% | **89.1%** |
| 180 | standard | 0% | 0% | 0% | 0% | 64.5% |
| 180 | **rhotic** | **31.3%** | **0%** | **0%** | 0.2% | **67.5%** |

**It does not manufacture rhotics.** Phase 3 recorded that widening the slot reads "/ɔ/ → /ɝ/ on
47 frames in 67" at F0 180. Used as the *measurement* rather than as Phase 3's ρ-corroborated
detector, false positives are **0%** on both named vowels at every tested F0 and 0.2–0.3% across
all non-rhotic frames, and overall correctness **rises** at every F0. The manufacturing was a
property of the detector, not of the slot.

**It still ships off**, for three reasons, none of which is "it fabricates rhotics":

1. It misses the ≥50% recall criterion at F0 130 (25.4%) and 180 (31.3%). Above 110 the rhotic
   reads as /æ/ rather than /ʊ/ — a different wrong answer, not a right one — so §6's
   confidently-wrong-vowel failure is reduced, not removed.
2. It is not free on ordinary speech: **3.8 points of vowel yield** (85.3% → 81.5%) and **2.1
   points of movement in the mean displayed value** (0.4718 → 0.4507) on the Rainbow Passage.
3. Decisively: every number above is from a Klatt cascade whose /ɝ/ F3 is placed by construction.
   Phase 3's own condition was an assignment v1 no longer constrains — now provided and measured
   — "validated against real rhotic recordings rather than a Klatt cascade, which is Phase 5".
   The remaining blocker is that validation, and half-building Phase 5 to reach it would be worse
   than leaving a measured, exposed, unused option in place.

A fourth variant was considered and abandoned, recorded because the reason is a limit rather than
a preference: restricting the widened slot to poles corroborated by F4 is a physical claim (a
rhotic lowers F3 and leaves F4) and cannot be evaluated here, because the synthesized corpus
places every vowel's F4 at 3.5·ΔF of *that vowel's own* fit — so the synthetic /ɝ/'s F4 has
already been dragged down with its F3 and shows a gap of 1.09·ΔF against the uniform tube's 1.00.
Fixing the fixture is defensible on its own; doing it in order to make a candidate pass is not.

*December 2026:* the fixture was fixed on its own evidence, before any estimator change, and the
fix alone changed no verdict. See "/ɝ/ on the live path" under Phase 5.

#### Phase 2's d′ recommendation, accepted — and applied asymmetrically

Phase 2 recommended restating the acceptance criterion "against a within-speaker contrast, since
an absolute tract-size axis and a trainable-posture axis should not both be scored on how well
they separate two populations by tract length." Accepted. The split is **not symmetric**:

- **`resonanceAbsolute` keeps the male-vs-female criterion.** It is a tract-size axis, separating
  two populations that differ in tract size is exactly what it claims to do, and d′ 1.73 against
  v1's 0.86 is the claim. Nothing about it is restated, and a test now pins that it still clears
  Phase 1's 1.5 — so the restatement cannot be used to lower a bar.
- **`f2Position` moves to the within-speaker contrast** (§1.5's published GAVT shift), where it
  scores d′ 2.09 / 2.21 against raw F2's 0.16, a margin of 13×. The male-vs-female number
  (0.105 against raw F2's 0.476) is still measured and still asserted, as a **descriptive figure
  with a bound rather than an acceptance gate** — deleting it would hide the axis on which the
  feature is weak, and promoting it back to a gate would require putting tract length back in at
  r = 0.95 with `formantScale`.

#### The span floor, and two wrong values before it

`resonanceControl` normalises against a span, and a span narrower than the measurement's own noise
is not a span — it is a calibration that failed, and normalising against it turns estimator jitter
into display travel. The floor is derived from measurement noise and nothing else. Measured on a
sustained synthesized vowel where the true value is constant by construction, through the live
analyzer:

| SNR | 40 dB | 30 dB | 24 dB | 20 dB | 16 dB | 12 dB |
|---|---|---|---|---|---|---|
| SD of pooled `resonanceAbsolute` | 0.0001 | 0.0085 | 0.0019 | **0.0055** | 0.0158 | 0.0177 |

**Five** of the 20 dB SD — five SD between the two posture medians is a demonstrated difference,
not a coin flip — gives **0.0275**, and the two synthesized speakers' actual posture sweeps
measure 0.051 and 0.059, so it does not bind on a genuine calibration. Both bounds are asserted.

Two earlier values were wrong and both are recorded, because each was a mis-stated expectation
rather than a tuning choice:

| value | why it was wrong |
|---|---|
| 0.127 — one population's across-vowel excursion | the argument was that a deliberate posture change should move a speaker at least as far as changing vowel does. It does not: measured, a posture change moves them **two to four times less**. This floor sat above every real posture excursion and would have bound for every user |
| 0.089 — ten times the pooled scale's scatter on the Rainbow Passage (19.3 Hz) | that number is not measurement noise. The passage is connected speech, so most of its scatter is the speaker genuinely changing vowel. Measured where the true value is *constant*, the noise is three to forty times smaller |

*Done when:* two speakers with different absolute ranges no longer both read 100%; stored readings
carry a version; no hardware threshold fires against a value from a different version. **Met, with
the first criterion met on the axis that compares speakers rather than on the one that shows a
person their own range** — the two speakers' absolute ranges are disjoint (0.387–0.474 against
0.507–0.578) and the perceived-gender score separates them by 0.069 against 0.008 before, while
`resonanceControl` deliberately puts both at 95.5% at their own brightest because that is what it
is for. Stored readings carry a metric version, a scale and a span id; aggregates refuse to mix
them and report how many they refused. No hardware threshold fires against a value from a
different version: measured, the mis-fire reached 85.4% of frames and is now 0. `npm run
test:resonance-two-scale` is the standing check.

### Phase 5 — Validation ladder — **TIER 1 LANDED** *(measurement only; nothing displayed moved)*

| level | establishes | status |
|---|---|---|
| synthetic vowels | algorithmic accuracy | **done** |
| real vowels vs hand-corrected F1–F4 (**Tier 1**) | formant accuracy | **done — this entry** |
| the same corpus's audio through the live extractor (**Tier 2**) | estimator accuracy | not started — and it is now the only blocker on the rhotic |
| connected speech | in-use robustness | not started |
| listener ratings | construct validity for perceived gender | research programme, §3.3 |

Stratify by F0, vowel, SNR, device/microphone, breathiness, nasality, loudness, speaker.

The corpus is **Hillenbrand, Getty, Clark & Wheeler (1995)**, JASA 97(5) 3099–3111:
`fixtures/hillenbrand-1995.json`, 139 speakers (45 men, 48 women, 27 boys, 19 girls) × 12
vowels, hand-corrected F0 and **F1–F4**. Provenance, copyright and what is deliberately absent
are recorded in the fixture the way `fixtures/peterson-barney-1952.json` records them;
`tools/fetch-hillenbrand.mjs` rebuilds it from the author's own file so the committed bytes are
reproducible. Two things about the retrieval are recorded rather than glossed: the canonical
host `homepages.wmich.edu` **does not serve** — WMU points it at a redirect server presenting a
certificate for `redirect.wmich.edu`, and `wmich.edu/~hillenbr/` 404s — so the file comes from
the Internet Archive's capture of the author's own URL; and `vowdata.dat` carries **no licence**,
only the line `(c) 1995 James Hillenbrand`. Free download is not a redistribution grant, the
fixture says so, and the audio (`men.zip` / `women.zip` / `kids.zip`) is neither fetched nor
wanted — Tier 2 is out of scope here.

The benchmark was **extended, not forked**: `realSpeaker()` returns the same object `pbSpeaker()`
does, so every routine in `tools/resonance-benchmark.mjs` runs on either corpus.
`npm run report:resonance-real-speakers` prints it; `npm run test:resonance-real-speakers` and
eleven tests in `resonance-dprime.test.mjs` assert it. **Nothing displayed moved**: `npm run
test:all`, the eval-harness aggregates and the dsp-golden vectors are untouched, and no
threshold, template or weight changed.

#### The corpus that made this possible, and one correction to the brief

The brief for this phase said Hillenbrand's set does not include /ɝ/. **It does** — the author's
key maps `er` to "heard", one token per speaker, 139 of them. That is why the rhotic section
below exists at all, and it is the single most consequential thing this phase found.

| group | n | pooled ΔF | range | apparent VTL |
|---|---|---|---|---|
| men | 45 | 1014.7 ± 39.6 Hz | 920–1101 | 17.2 cm |
| women | 48 | 1154.9 ± 56.3 Hz | 1045–1320 | 15.2 cm |
| boys | 27 | 1211.1 ± 61.7 Hz | 1105–1352 | 14.4 cm |
| girls | 19 | 1277.0 ± 70.6 Hz | 1146–1384 | 13.7 cm |

The children's scales are **disjoint from the men's**, which is what makes them the strongest
available test that the residuals are genuinely scale-normalised. They are reported as their own
group throughout and are not pooled into the adult numbers anywhere.

#### The d′ denominator: both are reported, and they rank the ladder differently

§1.3 divides by the within-sex **across-vowel** SD because two mean speakers expose no other
within-sex variance — which is exactly why conditioning on the vowel inflates d′ almost
tautologically (§5's Phase 2 α-sweep is that effect isolated). 139 speakers give the
**across-speaker** SD the definition always wanted. Both run off one numerator, so the historical
column stays comparable and nothing is restated retroactively.

Only `v1` and `v2` are committed code; on the ten vowels Hillenbrand shares with P&B they
reproduce this document exactly (0.757 against Phase 1's quoted 0.76, 1.220 against 1.22). The
other six rows are the benchmark's restatement of §1.3's one-line descriptions — that table was
prose, not code, so its ranges and clamping are unrecoverable. They reproduce §1.3's **ordering**,
not its values, and the report prints the published figure beside each so the discrepancy is
visible rather than absorbed.

| measure | §1.3 (7-vowel) | P&B (10-vowel) | REAL across-vowel | REAL across-speaker | REAL per-token | AUC |
|---|---|---|---|---|---|---|
| F3 normalised | 1.98 | 1.405 | **1.293** | 3.051 | 1.093 | 0.988 |
| **`resonanceAbsolute` v2** | 1.73 | 1.220 | **1.149** | 3.347 | **1.051** | 0.999 |
| ΔF from F3 alone | 1.67 | 1.171 | 1.001 | 3.063 | 0.977 | 0.999 |
| mean(F1,F2,F3) normalised | 0.96 | 0.905 | 0.851 | 3.498 | 0.806 | 0.981 |
| **current app score (v1)** | 0.85 | 0.757 | 0.906 | **3.934** | 0.889 | 0.999 |
| ΔF(F1,F2,F3) alone | 0.81 | 0.947 | 0.911 | 3.394 | 0.878 | 0.993 |
| ΔF(F2,F3) | 0.73 | 0.913 | 0.708 | 1.928 | 0.547 | 0.945 |
| F2 normalised | 0.38 | 0.459 | 0.456 | 3.366 | 0.462 | 0.998 |

**All eight positions move**, so the across-speaker SD is a different measurement rather than a
rescaling. Which measures change rank, plainly: F3-normalised 1 → 7, v2 2 → 5, ΔF-from-F3 3 → 6,
ΔF(F1,F2,F3) 4 → 3, **v1 5 → 1**, mean(F1,F2,F3) 6 → 2, ΔF(F2,F3) 7 → 8, raw F2 8 → 4.

**The headline is uncomfortable and it is stated rather than buried: under the across-speaker
denominator v1 — the measure this redesign exists to replace — ranks first and v2 fifth.** Two
things make that a fact about the denominator rather than an argument for reverting:

1. **Read the AUC column.** Every scale measure sits at 0.98–1.00. Averaged over a speaker's
   whole ten-vowel inventory they all separate men from women essentially perfectly, and d′ is
   magnifying differences between measures that are already at ceiling. v1 3.934 vs v2 3.347 is
   AUC 0.9991 vs 0.9986.
2. **The app lives in the per-token column**, where v2 is still ahead (1.051 vs 0.889). A frame
   is *one vowel from one speaker*, and §1.1's 73-point across-vowel swing is precisely the
   within-speaker variance the across-speaker denominator averages away by construction.

The two denominators ask different questions — *can a single frame tell two speakers apart
despite the vowel* versus *can a speaker's whole inventory tell them apart* — and the app
displays the first. The second is reported because it is finally measurable, not because it is
the operating point.

#### Speaker-independence does not survive 139 speakers, and the failure splits in two

Phase 2's "95% correct, 0% abstention, held out across sexes" is **n = 20 decisions over two mean
speakers**. Held out across *people*:

| | n | correct | misclassified | abstained |
|---|---|---|---|---|
| **shipped `VOWEL_TEMPLATES` vs all 139 real speakers** | 1390 | **50.9%** | 38.9% | 10.2% |
| templates re-derived from real speakers, 5-fold held out **by speaker** | 1390 | **69.6%** | 21.3% | 9.1% |
| shipped templates, **children only** | 460 | 46.5% | 39.6% | 13.9% |
| trained on **adults only**, tested on **children** | 460 | 59.6% | 25.7% | 14.8% |

By group under the shipped templates: men 59.3%, women 47.1%, boys 48.5%, girls 43.7%. Per vowel:
/i/ 37% /ɪ/ 92% /ɛ/ 64% **/æ/ 6%** /ɑ/ 30% /ɔ/ 24% /ʊ/ 90% /u/ 32% /ʌ/ 68% /ɝ/ 65%.

**Answering the question as asked: no, speaker-independence was substantially an artefact of
averaging.** But only half the loss is about the method. Re-deriving the templates from real
speakers recovers **18.8 points** on the identical test, so most of the gap is that the shipped
*constants* are wrong rather than that residual matching fails on real voices — and the remaining
half is real: 70% is not 95%, because real speakers scatter around a vowel template far more than
two population means implied.

The errors are not random. They are overwhelmingly to the **adjacent** vowel — /i/→/ɪ/ 53%,
/u/→/ʊ/ 58%, /æ/→/ɛ/ 62%, /ɔ/→/ɑ/ 43% — which is what a template set spaced too widely for the
real scatter produces. It is failing to resolve neighbours, not naming vowels at random.

One further §6 finding, from the two vowels P&B has no counterpart for. /e/ ("hayed") and /o/
("hoed") have **no shipped template**, and over 278 such tokens the classifier abstains on only
**5.8%** and confidently names something on the rest (/e/ → /ɪ/ or /ɛ/; /o/ → /ɔ/, /ʊ/ or /u/).
The two abstention gates catch a frame thrown *away* from every template or landing *between*
two; an unmodelled vowel lands squarely on a neighbour, which is the same hole this section's
Phase 2 entry names at the frame level, now measured on real productions.

#### The shipped constants against the real corpus — reported, not swapped

Re-derived by the identical definitions. **Nothing is applied**: all three feed `f2Position` and
therefore a displayed statistic, so §3.5's versioning makes changing them a separate, versioned
change and the user's call.

| constant | shipped (P&B) | real (139 speakers) | gap |
|---|---|---|---|
| `VOWEL_TEMPLATES` | — | — | mean **0.312** across-vowel SDs, worst **/æ/ 0.635** |
| `VOWEL_RESIDUAL_SD` | [0.3325, 0.3092, 0.0219] | [0.2934, 0.2650, 0.0181] | shipped is **12–18% wide** |
| `VOWEL_SPEAKER_SCATTER` | 0.195 | **0.277** (0.423 against the shipped templates) | shipped is **42% small** |

Three consequences, each a number rather than an adjective:

- `VOWEL_ABSTAIN_MAX_DISTANCE` is 0.585. **The shipped /æ/ template sits 0.635 from the real /æ/
  centroid — further than the classifier's own "this is not a vowel" gate**, which is most of why
  /æ/ scores 6%.
- Distances are divided by `VOWEL_RESIDUAL_SD`, so every distance the classifier reports is ~13%
  smaller than it is and **both abstention gates are correspondingly looser than specified**.
- The shipped scatter is one difference (the P&B male norm against the female norm for the same
  vowel). Measured as what it is meant to be — how far a genuine production sits from the
  template because the speaker is a different person — it is 0.277, and it is largest for the
  population it was never shown: men 0.233, women 0.282, **boys 0.317, girls 0.312**.

**Proposal, with the number:** all three are wrong in the same direction — two population means
understate how far real speakers sit from a template — and re-deriving them from this corpus is
worth **~19 points of classifier accuracy on real speakers**. It moves `f2Position`, therefore
the vowel-nucleus statistics, therefore a displayed metric. §3.5 applies.

#### F4: the first measured one. It sharpens the scale and does not earn a template

Every F4 claim in Phases 1–2 rests on either the live extractor's own output or a synthetic F4
placed at 3.5·ΔF of *the vowel's own fit* — an F4 constructed to agree with the other three
formants cannot answer whether F4 adds anything. Hillenbrand measured it by hand on **85.4%** of
tokens.

**1. Does it make the scale better determined? Yes, and this is the first non-circular evidence.**
The test is not whether ΔF changes but whether the speaker's scale stops depending on which vowel
they said — the within-speaker across-vowel CV of per-token ΔF, on the same F4-complete tokens
scored both ways:

| | F1–F3 | F1–F4 | |
|---|---|---|---|
| mean within-speaker CV of ΔF | 0.1250 | **0.0899** | **28.1% tighter** |
| speakers improved | — | **131 / 136 (96.3%)** | |
| men / women / boys / girls | .1215 / .1209 / .1292 / .1372 | .0823 / .0844 / .1029 / .1019 | |

§3.2 called upper-formant weighting "the single largest validity gain available". On real
speakers F4 removes 28% of the vowel-dependence of the scale.

**2. Is there a measured r₄ template? No — §7's open question 2, answered.** A dimension carries
vowel identity when its across-vowel spread exceeds its across-speaker scatter within a vowel:

| dim | across-vowel SD | across-speaker SD | separability |
|---|---|---|---|
| r₁ | 0.2804 | 0.1047 | **2.68** |
| r₂ | 0.2649 | 0.0847 | **3.13** |
| r₃ | 0.0554 | 0.0414 | 1.34 |
| **r₄** | 0.0508 | 0.0429 | **1.18** |

r₄ reports who is talking nearly as much as what they said, and the direct test agrees: held out
by speaker, a nearest-template classifier scores 71.4% on 2 dimensions, **74.5% on 3** and 68.2%
on 4. `VOWEL_TEMPLATE_FORMANTS` stays at 3, now for a measured reason rather than because P&B
published no F4. **§7's question 2 is answered: F4 is worth its miss rate for the scale and is
not worth a template.**

**3. One exception, and it is the one Phase 4 had to abandon.** The r₄ templates are 0.94–1.03 for
every vowel except **/ɝ/ at 1.142**. A real rhotic lowers F3 and *leaves F4 up*. This section's
Phase 4 entry abandoned exactly this test — "restricting the widened slot to poles corroborated by
F4 is a physical claim and cannot be evaluated here, because the synthesized corpus places every
vowel's F4 at 3.5·ΔF of that vowel's own fit, so the synthetic /ɝ/'s F4 has already been dragged
down with its F3". On real speakers it has not been. **The physical claim holds.**

#### /ɝ/ — the blocker is the extractor, and nothing else

Phase 4 left the rhotic assignment measured, exposed and switched off with one stated blocker:
"every number above is from a Klatt cascade whose /ɝ/ F3 is placed by construction … The remaining
blocker is that validation." Here it is, at the formant level.

| group | n | mean F3 | median | below the 2000 Hz standard floor | below the 1500 Hz widened floor |
|---|---|---|---|---|---|
| men | 40 | **1711 Hz** | 1716 | **40 / 40** | 1 |
| women | 40 | 1930 Hz | 1928 | 31 / 40 | 0 |
| boys | 26 | 2078 Hz | 2074 | 8 / 26 | 0 |
| girls | 18 | 2264 Hz | 2278 | 1 / 18 | 0 |
| **all** | **124** | 1939 Hz | 1928 | **80 (64.5%)** | **1 (0.8%)** |

- **Every one of the 40 men is below the standard floor.** P&B's adult-male /ɝ/ F3 of 1690 Hz was
  not an averaging artefact — the real adult-male mean is 1711 Hz. The shipped assignment
  structurally cannot resolve an F3 for a rhotic in an adult male voice.
- **The widened floor's false-positive surface is empty: 0 of 1232 non-rhotic tokens have an F3
  in [1500, 2000) Hz.** Phase 3 predicted the widening "manufactures rhotics"; Phase 4 measured
  that it does not on synthetic vowels; real speakers say there is not even a candidate to be
  wrong about.
- **ρ separates the rhotic across 139 real speakers**: /ɝ/ 0.727 against 0.926–1.170 for every
  other vowel. The shipped threshold √(0.7212·0.9053) = 0.8080 — derived from two published norms
  and never tuned — gives **87.8% recall at 0.1% false positives**, clearing Phase 3's strict
  criterion (≥50% recall, ≤5% false positives) on both counts.
- The shipped classifier names a real /ɝ/ correctly on **65%** of tokens, against **0%** on the
  live path.

**What this does not settle, stated rather than implied.** Every number above starts from the
author's *hand-corrected* formants. The live path's 0% /ɝ/ recall is not a thresholding failure,
it is an extraction failure: whether a root-solved LPC can produce a pole at 1700 Hz and have the
assignment loop accept it as F3 *from audio*. This corpus contains that audio and this phase
deliberately does not fetch it. **Tier 2 is now the only remaining blocker on the rhotic**, and
it is a narrower one than Phase 4 left: the thresholds, the ρ statistic and the widened floor are
all validated on real voices, and what is unvalidated is the pole-finding.

#### /ɝ/ on the live path (December 2026)

Per-frame diagnostics of the live check (`tools/rhotic-diagnostics.mjs`) showed that the
extractor's pole-finding was not the blocker on these stimuli. The rhotic-capable assignment put
the synthetic /ɝ/'s F3 within 5% on every frame. Four other things were wrong, and each was fixed
with a regression test that fails on the code before it.

1. **The fixture's /ɝ/ had an F4 no real /ɝ/ has.** The Phase 4 entry above records the problem:
   F4 at 3.5·ΔF of each vowel's own fit. For the non-rhotic vowels that rule lands within
   0.88–1.05 of the Hillenbrand men's mean F4. For /ɝ/ it gave ~2457 Hz against a measured
   3347 Hz (F4/F3 1.45 against 1.96). The live stimuli now take F4 from the Hillenbrand men's
   per-vowel means (`tools/rhotic-stimuli.mjs`, pinned by `rhotic-stimuli.test.mjs`). This
   changed no verdict on its own: /ɝ/ was still named on 0% of frames, read as /u/.
2. **A harmonic-locked F1 was thrown away.** At F0 180 the solve returns /ɑ/'s F1 as 719 Hz with
   a 24 Hz bandwidth, and /ɛ/'s as 536 Hz with 27 Hz. Pole admission required `bw > 30`, so /ɑ/
   took its F2 as F1 on every frame (read /æ/) and /ɛ/ had no F1 (abstained). Poles at or under
   30 Hz are now admitted to the F1 slot only. On frame-validity, clean precision went from 95.0%
   to 96.5% and wrong output from 4.2% to 2.9%. The noise conditions are unchanged within
   0.2 points.
3. **Nothing could name /ɝ/.** Without an F3 the pattern has no /ɝ/ axis, and the template
   classifier read the vowel as /u/ or /ʊ/. A band rule (`_rhoticBandFrame`) now names /ɝ/ when
   three conditions hold:
   - the rhotic-capable F3 lies in [1500, 2000) Hz;
   - F3/F2 ≤ 1.6;
   - the standard pass found no F3 in 2000–3000 Hz. On a real /ɝ/ it finds only F4, at ≥ 3000 Hz.

   Both numbers come from the corpus above. No non-rhotic token has F3 in the band (the lowest is
   2013 Hz), and /ɝ/'s F3/F2 never exceeds 1.48. The ratio keeps /u/ at tract scale 0.9 (F3 2016,
   which LPC puts just under 2000) from reading as rhotic. The standard-F3 condition keeps out a
   broad spurious 1969 Hz pole beside /ɛ/'s real F3 at F0 260.
4. **/ɝ/ moved the shown scale.** Its own fit, with no F3 and its low F4, went into the scale pool.
   The pooled ΔF climbed 8–32% over a held /ɝ/. Rhotic frames now add nothing to the pool or to
   the ρ window, so the shown scale stays flat through the vowel.

| `rho-rhotic` live check (corrected fixture) | F0 110 | F0 130 | F0 180 |
|---|---:|---:|---:|
| /ɝ/ correct, before → after | 0 → 100% | 0 → 100% | 0 → 100% |
| All vowels correct, before → after | 86.9 → 96.9% | 86.6 → 96.7% | 64.2 → 95.2% |
| ρ detector false positives, before → after | 6 → 0% | 5 → 0% | 15.9 → 0.5% |

No non-rhotic frame of the check is named /ɝ/, and the strict check is out of quarantine. The ρ
detector stays instrumented. It is no longer what anything would turn on: it reads a window
median, while the band rule reads the F3. `canonicalAssignment` stays `'standard'`. The band rule
runs under either setting, and `'rhotic'` now only changes the other sub-2000 Hz frames. On the
Rainbow Passage that costs 2.3 points of vowel yield and 2.4 points of the mean displayed value.

**What this does not settle.** The live evidence is still Klatt-cascade synthesis; the thresholds
are from measured tokens. On the Rainbow Passage the app names /ɝ/ on 11 of 129 frames, which have
not been checked against the words. Applied to the corpus's reference formants, the rule names
35 of 40 men's /ɝ/, 31 of 40 women's, 7 of 26 boys' and 1 of 18 girls'. Most misses have F3 at
or above 2000 Hz (9 women, 18 boys, 17 girls), where only the template classifier can name the
vowel. The other four men's misses have F4 below 3000 Hz, which the standard-F3 condition
rejects. Recorded rhotics (Tier 2) remain the measurement that would settle live accuracy.

#### f2Position: the GAVT result survives, at a much smaller margin

| contrast | raw F2 d′ | f2Position d′ (shipped classifier) | f2Position d′ (oracle vowel) |
|---|---|---|---|
| women vs men, across-vowel SD | 0.456 | −0.008 | **0.106** |
| **GAVT within-speaker shift, across-vowel SD** | **0.186** | **0.908** | **0.584** |
| GAVT, across-speaker SD | 0.525 | 1.108 | — |

**Contrast 1 reproduces P&B exactly**: with an oracle vowel the real-speaker figure is 0.106
against P&B's 0.105. f2Position carries no tract size on real speakers either, which is what it
is designed not to carry, and the criterion as originally written is still missed and still
deliberately.

**Contrast 2 survives, and the effect size does not.** On P&B, f2Position beat raw F2 by **13×**.
On 139 real speakers it is **4.9×** (3.1× with the vowel supplied). §3.1's across-vowel variance
removal is **3.4×** against P&B's 11.4×. The direction and the conclusion hold; the margin is
about a third of what two mean speakers suggested. Two reasons, both stated:

- the classifier is right on about half of real tokens, so `f2Position` is often computed against
  the wrong template;
- **and the shipped, classifier-driven figure is partly self-fulfilling** — picking the *nearest*
  template makes the observed r₂ close to the template r₂ by construction, narrowing
  `f2Position`'s own spread. That is why the oracle column is *lower* and is the one to quote
  against a future estimator.

*Done when:* the benchmark runs against real speakers as well as P&B; d′ is reported on both
denominators; the classifier's speaker-independence is measured across real speakers including
children; the gap between the shipped P&B-derived constants and the real-corpus ones is written
down; nothing displayed has moved. **Met on all five**, and the two most load-bearing answers are
negative ones: speaker-independence was substantially an artefact of averaging (50.9%, not 95%),
and under an across-speaker denominator the §1.3 ladder does not hold its order. Neither is
acted on here — this phase measures and does not tune.

#### Phase 5 follow-up (December 17, 2026) — the vowel constants re-derived

The proposal above is now applied, in the form the user chose: **P&B and Hillenbrand averaged with
equal weight per corpus**. `VOWEL_TEMPLATES` is the per-vowel mean of the P&B template and the
139-speaker Hillenbrand template; `VOWEL_RESIDUAL_SD` is the across-vowel SD of those blended rows.
`VOWEL_SPEAKER_SCATTER` keeps its definition (the P&B male↔female distance) and is restated in
the new SD units, 0.195 → **0.2098**, so the distance gate is 0.585 → **0.629**. It is the same
measurement, not a looser one; re-deriving it from Hillenbrand (≈0.32, ≈24% abstention) is a
separate decision and was not made. `shippedTemplateRecipe()` in tools/resonance-benchmark.mjs
recomputes all three from the fixtures and resonance-dprime.test.mjs pins the constants to it.
The figures quoted above under "Phase 5" and in §6 (0.585, 0.195, 50.9%, "/æ/ 0.635 past the gate")
describe the P&B-only constants and stay as the record of what was measured.

| Held out by speaker, 139 real speakers | correct | wrong | abstain |
|---|---:|---:|---:|
| P&B-only (shipped until this change) | 50.9% | 39.0% | 10.1% |
| Hillenbrand-only, 5-fold | 69.6% | 21.3% | 9.1% |
| **Blend (shipped), 5-fold** | **61.2%** | **29.1%** | **9.7%** |
| Blend, children only | 58.0% | 30.4% | 11.5% |

Why not Hillenbrand-only: the corpus is mostly southern Michigan, whose raised /æ/ sits on top of
/ɛ/ (men's means /æ/ 583/1922 Hz vs /ɛ/ 584/1792 Hz), and Hillenbrand-only templates fail the live
synthetic check (tools/rho-rhotic.mjs: /ɛ/ 0%, /æ/ ≈1%). The blend passes it. Every blended
template sits inside the gate of its real centroid (worst /æ/ at 0.342), where P&B's /æ/ sat
0.635 beyond its own. /æ/ is still the weakest vowel (17% correct held out). Out-of-inventory
/e/ and /o/ still mostly land on a neighbour (6.1% abstention, was 5.8%).

f2Position: the women−men shift is unchanged (0.0103 vs 0.0102 under P&B-only templates). Its
d′ reads 0.237 instead of 0.105 because the blended templates centre real vowels better and the
across-vowel denominator halved (0.096 → 0.043). The oracle GAVT d′ rises 0.584 → 1.277 for the
same reason; the classifier-driven one 0.910 → 1.032. Variance removal 3.4× → 4.0×.

**The tracker overshoot it exposed, fixed in the same change.** With the blend alone, the live
synthetic check fell from 96.9 / 96.7 / 95.2% to 96.4 / 96.1 / 96.1% at F0 110 / 130 / 180, all of
it /ʌ/ (≈96% → 86%). The extracted formants were right (649 / 1198 / 2379 Hz). The canonical
Kalman filters are constant-velocity, and on a step that model overshoots by 14–18% of the step at
any measurement noise: after /u/ the tracked F1 peaked at 696 Hz for about ten frames, r₁ reached
1.42, and the blend's /ʌ/–/ɑ/ boundary sits below that where P&B's sat just above. The canonical
filters now drop their velocity once the estimate has passed the measurement in the direction it
is moving (`noOvershoot` in `_kalmanUpdate`). Step overshoot falls to 2–4%; rise time and glide lag
are identical, because a glide never trips it; steady-state noise is no higher. v1's filters are
untouched. Two alternatives were measured and rejected: velocity damping (ρ 0.7–0.9) cured /ʌ/ but
slowed every other onset and left the total below the old figure; re-acquiring the track on a
persistent jump scored 98% on the stepped stimuli but fired 34 times in 129 Rainbow Passage frames
and changed the vowel on 54 of them, with no ground truth to say that was better.

| Live check (rho-rhotic) | F0 110 | F0 130 | F0 180 |
|---|---:|---:|---:|
| P&B templates (before) | 96.9% | 96.7% | 95.2% |
| Blend, tracker unchanged | 96.4% | 96.1% | 96.1% |
| **Blend + tracker fix (shipped)** | **97.5%** | **97.2%** | **96.1%** |

`RHOTIC_LIVE_ACCEPTANCE` gains `minPerVowelCorrect: 90`: every vowel right on at least 90% of its
67-frame hold. The /ʌ/ loss passed every existing criterion because the overall figure stayed at
96%. Frame-validity: clean unchanged (96.5% precision, 2.9% wrong); 20 dB white 87.3 → 87.1%
precision over all frames, wrong 3.1% either way; 20 dB pink 87.8 → 88.1%, wrong 3.8% either way;
only the quarantined 12 dB conditions fail. Rainbow Passage: vowel yield 90.7% as before, displayed
mean 0.4737 → 0.4704.

**Tier 2: real recordings, and the tracker carry-over they found.** `tools/real-audio-benchmark.mjs`
plays each of the 139 Hillenbrand speakers' twelve /hVd/ recordings (vowel-only cuts, 16 kHz, from
the MLSpeech/hillenbrand_vowels dataset; not redistributable, so fetched into a git-ignored
`.cache/` and never committed) through a fresh analyzer, one vowel after another with 150 ms gaps,
and scores every voiced frame against the corpus's own formant tracks. The scale is right: 139/139
speakers, median |error| 1.6%, p90 4.4%, every group within 1.6% median. Vowel identity was not:
45.5% of frames. The loss was mostly the canonical tracker. On frames whose window lies inside the
vowel, F2 within 10% of the reference was 83.3% raw and 87.4% after the gates, but 68.7% tracked;
by frame since voicing resumed it climbed 13 → 35 → 43 → … → 77% over ten frames while the raw
estimate sat flat at 84%. The filters kept their state through any gap shorter than the 12-frame
stale bound and, never predicting while unmeasured, kept full confidence in it — so every vowel
after a pause started as the one before it. A canonical formant unmeasured for more than
`FORMANT_REACQUIRE_FRAMES` (4, ~67 ms) now restarts its filter at the next measurement
(`_reacquireIfLost`); 2 and 8 frames measured within 0.4 points of 4.

| Hillenbrand, 139 speakers | Before | After |
|---|---:|---:|
| Tracked F1 / F2 / F3 within 10% | 79.9 / 68.7 / 79.8% | 90.4 / 82.3 / 82.6% |
| Vowel per frame: correct / wrong / abstain | 45.5 / 45.1 / 9.4% | 50.8 / 36.4 / 12.8% |
| Vowel per token (majority of frames) | 53.8% | 59.5% |
| Scale median absolute error (p90) | 1.6% (4.7%) | 1.6% (4.4%) |
| Scale shown on voiced frames | 95.9% | 93.4% |

Live check 97.5 / 97.2 / 96.3% at F0 110 / 130 / 180 (was 96.1% at 180). Frame-validity: clean
unchanged; 20 dB white 87.1 → 87.5% precision, pink 88.1 → 88.5%, wrong 3.0% and 3.6%. Rainbow
Passage: displayed-value yield 92.2% either way, vowel yield 90.7 → 87.6%, displayed mean 0.4704 →
0.4667 (cost only; no ground truth). What is left is the classifier, not the tracker: on the
corpus's published steady-state formants the templates score 61.6% on the nine non-rhotic vowels
(this paragraph first said 58%, which is the "Blend, children only" row above; corrected below),
with /i/→/ɪ/, /u/→/ʊ/ and /æ/→/ɛ/ the main confusions (/æ/ 17%). Those pairs differ in duration and
formant movement, which a single-frame spectral pattern cannot see. The next entry measures what
those cues are worth.

#### Phase 5 follow-up: vowel pairs (December 17, 2026)

**Diagnosis first.** Scratch scripts and the full report live outside the repo; the numbers that
matter are here. "Oracle" means a Gaussian classifier (pooled covariance) trained and tested 5-fold
held out by speaker: a measure of how much a feature set carries, not a proposed classifier.

- *61.6%, not 58%.* Shipped templates on the published steady states, nine non-rhotic vowels, all
  1251 tokens: 61.6% correct, /æ/ 17%.
- *The static gap is template placement, not the metric.* Oracle on steady-state r′: Hillenbrand
  means 76.6%, shipped means 67.6%; swapping the distance metric changes neither by more than a
  point. /æ/ goes 33% → 70% with Hillenbrand means — the Michigan raised /æ/ again. That is the
  dialect decision the blend already made, so it is left alone.
- *Cue ceiling on the corpus's own tracks:* 76.6% static → 87.2% + speaker-relative duration →
  85.5% + movement (r′ at 80% − 20%) → 91.7% with both; every pair confusion falls to ~2%. Raw
  milliseconds buy only 3 points: duration has to be relative to the speaker.
- *On live tracks it shrinks.* Token level: 74.0% static → 80.6% with live relative duration
  (voiced span; r = 0.68 with the true duration), +3 points for movement against +9 on the
  corpus tracks. The 93 ms window and the tracker smooth the excursion away.
- *Causally it arrives late.* Using only frames up to τ after voicing onset, the cues add nothing
  before 150 ms; the /æ/–/ɛ/ gain needs the vowel's end, because it is the duration cue.
- *In a hold the cues are poison.* A steady vowel at its corpus mean r′, read with duration in the
  model: a 1 s /ɪ/ or /ɛ/ becomes /æ/, /ʌ/ becomes /ɔ/, /ʊ/ and /u/ become /ɔ/.
- *What a confusion costs is f2Position*, and it scales with the pair's r′₂ gap: /æ/–/ɛ/ 0.6%,
  /i/–/ɪ/ 4.6%, /u/–/ʊ/ 10.1%, against the +6.2% GAVT shift. The largest single bias in the live
  data was /o/, which has no template: named /ʊ/ 50%, /u/ 22%, /ɔ/ 16% of its frames, moving
  f2Position −13% on average.

**Applied: /o/ as a decline-only template.** `VOWEL_REJECT_TEMPLATES` holds /o/'s mean
scale-normalised residual over the 139 speakers (`rejectTemplateRecipe`). A frame nearer to it than
to every named vowel returns `vowel: null, reason: 'out-of-inventory'`; it never enters the
posterior, so no decision on a frame nearer a named vowel changes. /e/ was measured the same way
and not added: its mislabel moves f2Position by ~2%, and declining it cost three points on the
named vowels against one for /o/.

| | Before | After |
|---|---:|---:|
| Published formants, /o/ declined (held out by speaker) | 5.8% | 71.2% |
| Published formants, named vowels held out: correct / wrong / abstain | 61.2 / 29.1 / 9.7% | 59.4 / 28.3 / 12.4% |
| Real audio, per frame: correct / wrong / abstain | 50.8 / 36.4 / 12.8% | 49.8 / 34.6 / 15.6% |
| Real audio, per token correct | 59.5% | 59.6% |
| Real audio, /o/ frames abstained | 7.9% (with /e/) | 72.5% |
| Real audio, named frames with an f2Position label error > 3% (11 vowels) | 34.2% | 28.6% |
| Live check (rho-rhotic) F0 110 / 130 / 180 | 97.5 / 97.2 / 96.3% | 97.3 / 97.0 / 96.0% |
| Rainbow Passage: vowel yield / displayed mean | 87.6% / 0.4667 | 82.2% / 0.4667 |

This is a trade, made knowingly: about one point of correct naming for fewer wrong names and a
quarter fewer large f2Position errors. The live check's per-vowel floor (90%) still holds for every
vowel; /ʊ/ is lowest at 94.0% (F0 180), with the lost frames declined, not misnamed.

**Measured and not applied: relabelling a closed nucleus with duration and movement.** Restricted to
the three pairs and trained on the corpus tracks, it lifts Hillenbrand tokens 49.0 → 54.8% and cuts
large f2Position errors 29.8 → 27.2%. On the Rainbow Passage it would relabel 10 of the 15 voiced
runs that carry a pair label, nearly all lax → tense. The reason is structural: in connected speech
a voiced run is the vowel plus its voiced neighbours ("rain", "form"), so its length is not the
vowel's duration, and the app has no vowel boundary to measure from. Every gain was measured on
/hVd/ citation tokens. It would be active only in connected speech (it must be off in a homogeneous
window), and that is the one place with no ground truth to check it. Not shipped until labelled
connected speech exists to test it on.

#### Phase 5 follow-up: vowel-pair cues re-measured, and /i/ moved (December 18, 2026)

`tools/vowel-cue-diagnostics.mjs` re-runs the vowel-pair measurements above from committed code
(the earlier scripts were not kept). The cue ceilings reproduce: on the corpus tracks, ten named
vowels, an LDA oracle held out by speaker goes 75.3% static → 85.9% with speaker-relative duration →
85.1% with movement → 90.4% with both. Three things the earlier entry did not separate:

- *The largest live pair error was a template, not a missing cue.* Fed the corpus's own formant
  tracks for the same frames, the shipped classifier named real /i/ on 51% of frames (47% live), and
  on real recordings it read /i/ as /ɪ/ on 45% of tokens and /ɪ/ as /i/ on 0%. An oracle on a single
  frame's shape, no duration and no movement, cuts that to 6%. The blended /i/ sat at r′1 0.541
  because P&B measured /i/'s F1 lower than Hillenbrand did (0.466 against 0.616); the live LPC
  path measures it the way Hillenbrand did (live /i/ frames: 0.66).
- *Most of the /u/–/ʊ/ movement cue is the /d/.* /ʊ/'s r′₂ rises 0.057 over 20–50% of the vowel and
  0.132 over 50–80%; movement to 80% leaves 1–2% pair confusion, movement to 50% about 11%. A
  steady /ʊ/ reads as /u/ under any movement model.
- */æ/–/ɛ/ needs duration, so the vowel's end.* Causally, from frames up to τ after voicing onset,
  the pair stays at 50–60% correct through 300 ms. Duration in the model turns a 1 s hold of /i/,
  /ɪ/ or /ɛ/ into /æ/.

**Applied: /i/ is Hillenbrand's alone** (`HILLENBRAND_ONLY_VOWELS` in tools/resonance-benchmark.mjs;
every other vowel keeps the blend). By its definitions, `VOWEL_RESIDUAL_SD` is then
[0.2949, 0.2884, 0.0193] (r₁ 0.3086 → 0.2949) and the P&B scatter in those units 0.2098 → 0.2159,
gate 0.629 → 0.648. The regression check is symmetry: the best linear boundary on these formants
confuses /i/ and /ɪ/ about equally (11% / 12%), so /i/ may not be lost to /ɪ/ more than twice as
often as /ɪ/ is lost to /i/ (resonance-dprime.test.mjs). It failed at 33 tokens against 2.

| | Before | After |
|---|---:|---:|
| Published formants held out by speaker ('blended'): correct / wrong / abstain | 59.4 / 28.3 / 12.4% | 60.2 / 27.3 / 12.4% |
| Same: /i/ correct; /i/→/ɪ/ and /ɪ/→/i/ tokens | 66%; 34 and 2 | 80%; 15 and 9 |
| Real audio, per frame: correct / wrong / abstain | 49.8 / 34.6 / 15.6% | 52.1 / 32.3 / 15.5% |
| Real audio, per token correct | 59.6% | 61.4% |
| Real audio, /i/ / /ɪ/ frames correct | 41 / 84% | 63 / 83% |
| Real audio, named frames with an f2Position label error > 3% (12 vowels) | 28.6% | 26.0% |
| Real audio, /e/ frames named /i/ | 3.9% | 11.1% |
| /o/ declined, published formants held out | 71.2% | 69.8% |
| Live check (rho-rhotic) F0 110 / 130 / 180 | 97.3 / 97.0 / 96.0% | 97.2 / 96.9 / 95.8% |
| Rainbow Passage: vowel yield / displayed mean / frames relabelled | 82.2% / 0.4667 / — | 81.4% / 0.4667 / 6 of 129 |

The scale and frame-validity are unchanged (clean, 20 dB white and pink; 12 dB still quarantined).
One cost the live check cannot see, because it plays P&B male vowels: P&B's female /æ/ norm now
reads as /ɝ/. It was on the edge before (0.478 from /æ/, 0.482 from /ɝ/, posterior 0.509) and the
narrower r₁ SD tips it (0.499 against 0.491). On Hillenbrand's recordings /æ/→/ɝ/ stays at 11% of
frames. /u/ was measured the same way and left blended: Hillenbrand's /u/ takes /u/→/ʊ/ from 39%
to 25% of tokens but makes P&B's female /ʊ/ read as /u/ and costs live /ʊ/ six points.

Not applied: duration and movement. Neither is available while a vowel is being held, duration
inverts a hold, and on the Rainbow Passage a duration relabel would change 13 of 34 pair-labelled
voiced runs (mean run 39 ms, so a run is not a vowel). No /e/ template: with a static template /e/
takes 18% of /ɪ/, and its mislabel moves f2Position by ~2%.

#### Phase 5 follow-up: the user's own /æ/ (December 18, 2026)

The /æ/–/ɛ/ gap is template placement: the corpora disagree about /æ/ by dialect, and no
population template fits both. The calibration wizard already records a held /æ/, so a calibrated
user's /æ/ template now moves toward it (`adaptVowelTemplates` in dsp-utils.js). Nothing else
moves: not the other templates, not the norm f2Position divides by (that stays the population's,
or the user's habitual /æ/ would read 1.0 by construction), and nothing at all for a user who has
not calibrated.

*How far*: per dimension, w = speaker variance / (speaker variance + retest variance), from the
corpora (`tools/vowel-adaptation.mjs`). P&B recorded each vowel twice, so it gives retest directly
(SD 0.26 and 0.16 across-vowel SDs on r′₁, r′₂); speakers spread 0.73 and 0.29. w = 0.89, 0.75.
*Whether*: the hold must lie in the 99% region of the corpora's own /æ/ productions (keeps 287 of
291). That refuses "ahh" for "aaa" (/ɑ/, /ʌ/ and the back vowels), but not /e/ or /ɪ/ ("ay"):
a raised /æ/ sits there too.

*Evaluation.* Hillenbrand has one token per vowel per speaker, so calibrating on a speaker's /æ/
and scoring it is in-sample. Three ways round it: P&B retest (calibrate on one repetition, score
the other, fully held out); Hillenbrand with P&B's measured retest difference added to the
calibration (20 draws per speaker; every vowel but /æ/ fully held out); and the live path with the
same noise. The tokens are /hVd/ citation forms, not the wizard's multi-second holds.

| | Shipped | Adapted |
|---|---:|---:|
| P&B retest, 10 vowels: correct / abstain | 61.1 / 15.4% | 65.5 / 11.6% |
| P&B retest: /æ/, /ɛ/, /ɝ/ | 36.2, 59.2, 65.1% | 79.6, 65.1, 59.9% |
| Hillenbrand + retest noise, 9 vowels | 60.8% | 65.8% |
| Same: /æ/, /ɛ/, /ɪ/ | 16.5, 62.6, 92.1% | 66.4, 61.0, 89.3% |
| Live, calibrated, + retest noise: per frame / per token | 52.2 / 60.7% | 53.2 / 62.5% |
| Same: /æ/, /ɛ/, /ɪ/ frames | 29.8, 55.1, 83.4% | 42.5, 50.4, 81.5% |
| Live, /æ/ in-sample (upper bound): per frame / per token | 52.2 / 60.7% | 54.7 / 64.0% |
| Wrong hold, Hillenbrand: "ay" (/e/) / /ɪ/ / /ɑ/ for "aaa" | 60.8% | 58.9 / 51.0 / 59.5% |
| Rainbow Passage, 138 plausible calibrations: frames relabelled (of 129) | — | median 6, p90 33, max 43 |
| Rainbow Passage displayed mean | 0.4679 | 0.4679 |

It is a trade. /æ/ gains far more than /ɛ/ loses, but /ɛ/ and /ɪ/ do lose on the live path, and a
user who says "ay" for "aaa" loses about 2 points (an /ɪ/ hold, 10). The uncalibrated path, the
live check, frame validity and the scale are untouched by construction: the adaptation exists only
inside a calibration profile. The regression check (vowel-adaptation.test.mjs) is a synthetic
southern-Michigan man: before, his held /æ/ read /ɛ/ on 59 of 67 frames after calibrating.

#### Phase 5 follow-up: connected speech with ground truth (December 18, 2026)

`tools/connected-speech-benchmark.mjs` runs LibriSpeech dev-clean (40 speakers, 5.4 h of read
speech, CC BY 4.0) through the live path and scores it against Montreal Forced Aligner phone
alignments (CC BY 4.0). The audio is fetched into the git-ignored `.cache/`. Truth is the dictionary
vowel with primary stress, and the boundaries are forced, not hand-labelled, so read the numbers as
a regression baseline rather than an absolute accuracy. It is the first connected-speech number
with ground truth; the Rainbow Passage has none.

| Primary-stressed vowels, content words (20,393) | |
|---|---:|
| Per vowel (majority of its voiced frames): correct / wrong / no label | 26.2 / 47.1 / 26.7% |
| Per voiced frame: correct / wrong / abstain | 27.6 / 49.5 / 22.9% |
| The three pairs: named as the other member / another vowel / no label | 13.1 / 32.8 / 25.1% |

On Hillenbrand's isolated vowels the same path names 61.4% of tokens. Most of the connected-speech
loss is not the pairs.

**The duration relabel is closed.** The segments the app can find around a vowel do not measure
it: a voiced run is a median 1.8× the aligned vowel and correlates r = 0.10 with its length (label
nuclei: 0.07), against 0.68 on Hillenbrand. On these tokens the relabel described above, trained on
Hillenbrand, takes within-pair accuracy from 66.3% to 60.9% on voiced runs and to 62.1% on label
nuclei. No segment-length gate brings it above 66.3%. Even with the aligned boundaries it gains
only 1.3 points, and blurring them to r = 0.7 already falls below shipped. Most of its changes
are lax → tense, as on the Rainbow Passage, and most of those are wrong.

#### Phase 5 follow-up: the resonance stage's voicing check follows the LPC window (December 18, 2026)

Displayed pitch (YIN) reads only the newest ~43 ms of the 4096-sample buffer, but the LPC that
feeds the v2 stream reads the whole 93 ms window, whose centre is ~25 ms older. So in connected
speech a frame was let into the resonance stage, or kept out, by audio its formants do not
describe. `VoiceAnalyzer._resonanceVoicing()` now runs the same YIN, level floor and speech gate
on the 43 ms centred on the window's centre, and only the canonical/v2 stream (the one the app
shows) is gated on it, through `resonanceVoiced`. The legacy v1 path keeps its gate on displayed
pitch, so its golden vectors are unchanged; displayed pitch itself is unchanged (centring it
fails `tools/pitch-accuracy.mjs` latency).

Regression check: `resonance-voicing-alignment.test.mjs` alternates synthetic vowels with
fricatives. On the old gate the stage ran on 90% of frames centred inside a vowel (72 of 80);
it now runs on all 80 and on none of the 54 centred on a fricative. The test requires ≥95%.

| measure | before | after |
|---|---|---|
| LibriSpeech, stressed content-word vowels named correctly | 26.2% | 28.0% |
| LibriSpeech, all words | 23.8% | 25.4% |
| Hillenbrand tokens (default / calibrated ceiling) | 61.4 / 64.0% | 61.9 / 64.6% |
| Hillenbrand frames (default / calibrated) | 52.1 / 54.7% | 52.5 / 54.7% |
| Hillenbrand shown scale, p90 \|error\| (default / calibrated) | 4.4 / 4.5% | 5.0 / 5.2% |
| Hillenbrand shown scale, median \|error\| | 1.6 / 1.4% | 1.5 / 1.4% |
| Rainbow Passage displayed mean | 0.4667 | 0.4761 |

The cost is the tail of the shown scale on isolated vowels: more frames at vowel onsets and
offsets now reach the scale pool.

**Follow-up: creaky voice.** The centred check still used displayed pitch's YIN thresholds (a dip
under 0.30 and a confidence above 0.4). Irregular, creaky phonation, mostly at vowel edges and
phrase ends, gives shallow dips. On LibriSpeech, 12% of frames inside stressed vowels had no dip
under 0.30 and 8% one between 0.18 and 0.30, up to 39% and 17% for some speakers. Those frames'
formants name vowels as well as any others (28.6% vs 28.5% correct), and H1–H2 is not raised, so
they are creaky, not breathy. The resonance stage now accepts any dip under
`RESONANCE_VOICING_MAX_CMND` = 0.45 (two new `estimatePitchYin` options; displayed pitch keeps
its defaults). With no pitch check at all the benchmark reaches only 29.1%, so going looser than
this buys nothing. Regression check: `resonance-creaky-voicing.test.mjs` (synthetic creak with ±15%
period jitter: the stage ran on 38% of vowel-centred frames, now on 82%; still 0% on fricatives).

| measure | before | after |
|---|---|---|
| LibriSpeech, stressed content-word vowels named correctly / no label | 28.0 / 22.6% | 29.5 / 18.5% |
| LibriSpeech, all words | 25.4% | 27.0% |
| LibriSpeech speakers 652 / 777 / 6313 | 23.7 / 22.3 / 19.6% | 29.0 / 26.4 / 22.6% |
| Hillenbrand tokens (default / calibrated ceiling) | 61.9 / 64.6% | 61.8 / 64.3% |
| Hillenbrand frames (default / calibrated) | 52.5 / 54.6% | 52.6 / 54.8% |
| Hillenbrand shown scale, p90 \|error\| (default / calibrated) | 5.0 / 5.2% | 4.6 / 4.9% |
| Rainbow Passage: estimator frames / f2Position yield | 135 / 85.5% | 177 / 90.7% |
| frame-validity (clean, 20 dB white, 20 dB pink), rho-rhotic | pass | identical |

The resonance ring on natural speech is unchanged by this (speaker values within 0.1 point).

### Phase 6 — Port alignment — **C++ LANDED; Kotlin still open**

- **C++ extended from ΔF-only to the scale/pattern split.** `voxFitFormantScale`,
  `voxFormantPatternResiduals`, `voxResidualScaleFactor`, `voxResonanceAbsolute` and
  `voxPoolFormantScale` ported to `hardware/twatch_voxball/` from `dsp-utils.js`, with the
  pooled scale wired into the frame loop and exposed on `VoxResult`.
- **Cross-port golden vectors extended past ΔF to the full feature set.** The same vectors are
  now asserted on all three legs — `dsp-golden.test.mjs`, the T-Watch host test, and the
  necklace host test — including the `Σ L_i·r_i ≡ 1` identity, which is what catches a port
  whose weights are subtly wrong: such a port still reproduces every residual vector and fails
  only there.
- **A third port was found outside the contract entirely.** `hardware/prosody_necklace/` was
  still computing ΔF as `(F3−F1)/2` with an `F2−F1` fallback — the exact bug the contract
  records as fixed — because it had **no host test and no CI job**, so no golden vector ever
  reached it. Fixed, given both, and folded into the shared vectors. Worst measured case: /i/
  with F3 missing returned an apparent tract of **8.7 cm**, pinned at the bright rail, against
  12.3 cm from the fit on the same two formants.

*Still open:* the **Kotlin leg**. `SpectralBrightnessEstimator.kt` remains brightness-primary
(`0.65·formantScore + 0.35·brightness`), fits no ΔF anywhere, and so has no scale to split.
Moving it onto the decomposed model is the D1 debt and needs the Android toolchain to verify —
writing a formant tracker that has never been compiled, let alone run against the golden
vectors, would put the watch in exactly the position the necklace was just found in. It is
named `spectralBrightness` rather than resonance and is excluded from shared statistics, so the
divergence is visible rather than silently miscoaching; that is containment, not a fix.

**What the C++ port does NOT yet do, and why it is not a shortfall to be quietly closed.** The
split is computed on every frame and displayed nowhere: `r.resonance` (v1) still drives the LED,
the haptics and the gender blend on both firmware ports. Two things gate the display switch, and
neither is a porting detail:

1. **The formants underneath it are unmeasured on this path.** Both firmware ports use
   harmonic-envelope peak-picking — a documented approximation tier, no LPC, no F4. The scale
   fit is F3-dominated by design, so its accuracy here is bounded by an F3 nobody has measured
   on this path. Moving the displayed value onto that is the "more valid, less available" trap
   §6 warns about, and Phase 5's validation ladder is what would answer it.
2. **The web app displays `resonanceControl`, not `resonanceAbsolute`.** The absolute axis is
   deliberately shallow — a speaker's whole across-vowel excursion occupies ~14 points — and
   neither firmware port has the personal calibration that restores display travel. Whether the
   watch/necklace haptic threshold belongs on absolute or control is **open question #3**, a
   product call.

So Phase 6 lands the canonical computation and the shared vectors — the part with a contract to
break — and leaves the Layer B display switch to whichever phase answers those two.

---

## 6. Risks

**The measure gets harder to estimate as it gets more valid.** F3/F4 are lower-amplitude and
missed more often than F1/F2 — construct validity and measurement reliability pull opposite ways.
Phase 1's acceptance criteria must include a frame-yield floor, not just d′.

**Measured through Phase 3, and the risk is real but it is not F3/F4.** `formantScale`'s fit
yield has stayed at 98.4% and F4's at 92.4% through three phases. What has fallen is the yield of
the things built *on top* of the formants — the pooled scale 92.4% → 88.6%, `f2Position`
88.0% → 85.3% — and every point of that is the app declining to read a frame rather than failing
to find a formant in it. The trade is stated with its numbers in §5's Phase 3 entry: 2.7 points
of frame yield for a value that no longer depends on which estimator the room's noise selected,
and that clears rather than freezes when there is nothing to measure.

**And now it reaches the user, which is what Phase 4 changed.** Through Phases 1–3 that yield loss
was invisible: v1 was displayed and v1 cannot be absent. With v2 displayed, the risk stops being
an internal statistic and becomes 11.4% of clean read speech with nothing on the ring — and the
number that matters for a UI turned out not to be the percentage. Measured (§5's Phase 4 entry),
those frames are **three contiguous runs of 100–467 ms, with zero singletons**, not a flicker.
The other half of the trade is the same table's right-hand columns: across-clip swing halves and
the median frame-to-frame step of the displayed value is **zero**, against v1's 0.0013. Displaying
v2 costs availability and buys stability.

**Decomposition can leak into the UI.** The user should still see one ring. Five internal
variables is an implementation detail; if it reaches the interface the redesign has failed.

**Held through Phase 4, which is where it was most at risk.** The split is two views of one
measurement, not two meters: the ball, the meter, the bulb and the haptics all read
`resonanceControl` and nothing else, and `formantScale`, `apparentVTL`, `formantPattern`,
`f2Position` and `resonanceConfidence` are still computed, still exposed and still undrawn. The
one interface change is a **third state** on the same ring — a reading, no reading, and the
transition — which is not a second variable but the honest rendering of a metric that can be
absent. The resonance status line, which used to print v1's learned F1 range, now says only
whether the span is the population's or the user's own and how wide it is; it does not print a
tract length, a vowel or an f2Position.

**Existing users' numbers change.** Unavoidable — the current numbers are wrong. Handled by
versioning, not by pretending continuity.

**Done in Phase 4, and §3.5's inventory of what changes was itself wrong.** Two of the four
things it lists as at risk were never persisted at all (§3.5's correction). The one real risk —
a stored haptic threshold reinterpreted against a new metric — is measured rather than asserted:
the same stored rule disagrees with itself across the two metrics on up to **85.4% of frames**,
and after migration it fires **0** times until the user confirms it, with the threshold they
typed preserved verbatim.

**And the inventory was wrong in the other direction too — it missed the SPAN.** Found by a
user, not by the plan: *"resonance is now reading darker than it should be."* The measurement
was not at fault. Driven through the live analyzer, a sustained /i/ tracks to **ΔF 1236 Hz
against a true 1238**, names the vowel on 100% of frames, and reads **45.6 points brighter** than
the same speaker's running speech. What had changed was the axis underneath it.

v1 learned a personal range **automatically**, after ~6 s of voicing, every session, with nothing
to opt into. Phase 4 replaced that with a guided calibration that has to be run deliberately —
and `resonanceControl` falls back to the POPULATION span until one exists. That span is the
published adult range, so a speaker mid-transition is squeezed into its bottom third and reads 0
below it: their whole session goes dark at once, exactly as this section's own note on the
population axis predicted. `clearResonanceProfile()` drops a user there silently for a second
reason as well — a stored profile refused for being on another metric version.

§3.5 says *"migrated or re-prompted, never silently reinterpreted."* `migrateResonanceRules`
did that for haptic thresholds. **The span had no such path**, and the only thing the app offered
was a passive status line. v1's learned range was never persisted — it lived in memory and died
with the tab — so there is nothing to migrate, which leaves re-prompting as the only option the
rule allows. `resonanceSpanNotice()` now decides it, and two halves are asserted rather than
assumed: a returning user with no calibration is told once and handed the flow, and a
**first-time user is not told at all**, because nothing was reinterpreted for them and the
population span is the honest default for a voice the app has never heard. A refused profile now
names its reason instead of reading identically to never having calibrated.

The lesson is the same one Phase 6 recorded about the untested port: **the migration inventory
listed the state it knew about.** The span was created by the same phase that broke it, so it was
never on the list.

**And fixing that exposed a second defect immediately underneath it — the personal span had no
across-vowel allowance.** The same user, having taken the advice above and calibrated, reported
the voice-map firefly slamming into the left and right edges. `RESONANCE_POPULATION_SPAN` is
built by extending each published mean outward by half the mean across-vowel excursion (0.0680),
and its own comment gives the reason: *"so that a speaker sitting exactly at one population's
mean does not rail when they produce that population's most extreme vowel."* `spanFromPostures`
carried none of that. It sized the span from the POSTURE excursion and padded it by 5% — about
0.3 points — while what pours through it is posture **plus vowel**, and vowel is the larger.

Measured on the live analyzer, one speaker holding four vowels:

| /i/ | /ɛ/ | /ɑ/ | /u/ | travel |
|---|---|---|---|---|
| 0.5470 | 0.4667 | 0.4555 | 0.4015 | **14.5 pts** |

Pooling does not absorb it, because a sustained hold collapses the pooling window onto the vowel
being held — the Phase 2 result — and holding a vowel is exactly what the voice map invites.
Against spans of each width, how many of those rail:

| span | width | railed |
|---|---|---|
| floored | 3.0 pts | 3 of 4 |
| typical calibrated | 6.6 pts | **2 of 4** |
| population (before calibrating) | 22.3 pts | 0 of 4 |

**So calibrating made the display worse, which is the opposite of what calibration is for.** The
fix takes the allowance from the speaker rather than from the literature: the guided vowel set
already captures five held vowels for the LPC ceiling search, so `measureVowelSetExcursion()`
replays those same segments at the chosen ceiling and returns this speaker's own excursion.
Measured end to end, 14.5 pts from five vowels; the span goes 6.6 → 21.1 pts and railing 3/5 →
**0/5**, with a deliberate posture change still travelling 28% of the meter. It falls back to the
published 0.0680 when too few vowels survive — a worse number than the speaker's own, never a
fabricated one.

The pattern is worth naming, because it is now three for three: **each of these was a property
one part of the system had and an adjacent part silently lacked.** The untested third port, the
missing span migration, and now the missing across-vowel allowance — in every case the correct
behaviour was already written down nearby, and nothing checked that the neighbour had it.

**Vowel classification is a new failure mode.** A misclassified vowel produces a confidently
wrong `f2Position`. It must degrade to "no F2 feature this frame" rather than guess — the same
discipline applied to the centroid's fabricated F3.

**Measured after Phase 2, and the answer has two parts.** Two abstention gates (distance to the
nearest template beyond three across-speaker scatters; posterior below 0.5) are *not* sufficient
on their own: frame by frame, below ~0.5 SD of residual noise, the classifier misclassifies more
often than it declines, because neither gate catches a residual thrown squarely onto a
neighbouring vowel. What satisfies this risk is that `f2Position` is never read off one frame —
a vowel nucleus requires three consecutive frames to agree, which cuts misclassification roughly
fourfold and puts abstention above it. The per-frame and per-nucleus rates are tabulated in §5's
Phase 2 entry and asserted in `resonance-dprime.test.mjs`. Tightening the frame-level gates
further is Phase 3.

**And Phase 5 measured it on real voices, where it is worse than either synthetic estimate.**
Held out across 139 real speakers the shipped templates are **50.9%** correct at 10.2%
abstention, against Phase 2's 95% / 0% on two mean speakers — so the gates decline on a tenth of
real productions while a further 38.9% are named wrongly, almost always as the *adjacent* vowel.
Two measurements say the gates are the wrong place to look for the fix. First, most of the loss
is the constants rather than the method: re-deriving the templates from real speakers recovers
18.8 points on the identical test, and the shipped /æ/ template sits **0.635** from the real /æ/
centroid — past the 0.585 distance gate itself. Second, on the two vowels with no template at
all (/e/, /o/) the gates abstain on only **5.8%** of 278 tokens: an unmodelled vowel lands
squarely on a neighbour, which is the one failure neither gate can see. The nucleus rule remains
what satisfies this risk; the constants are §5's Phase 5 proposal and a versioned change under
§3.5.
*December 17, 2026:* the templates and SDs are now re-derived (P&B + Hillenbrand, equal weight;
§5, Phase 5 follow-up): 61.2% correct, 29.1% wrong, 9.7% abstained held out by speaker.

---

## 7. Open questions

**Phase 4 decided 1 and 3, because the split makes them unavoidable rather than theoretical.
2 and 4 stay open, with what is now known about each.**

### 1. Should `resonanceControl` remain the default display? — **DECIDED: yes, control.**

Control is the displayed number, and absolute is what the perception model, the session summary
and every cross-speaker or cross-device comparison read. Three reasons, in order of weight:

1. **Absolute cannot be a display axis without a dishonest gain.** It puts a whole adult
   population inside about 22 points (P&B's two pooled means are 46.1 and 54.8) and one speaker's
   entire across-vowel excursion occupies 14.5 of them. A meter on that axis barely moves when
   the user does the thing they are practising. Steepening it is exactly what §5's Phase 1 entry
   refused — an absolute scale steep enough to put /i/ and /u/ from one mouth at opposite ends is
   v1's defect rebuilt.
2. **The two speakers make the alternative concrete.** Measured (§5's Phase 4 entry): sweeping
   the same published posture excursion, the LONG speaker travels 39.7% → 44.8% on absolute and
   4.5% → 95.5% on control. A five-point ball is not a biofeedback instrument.
3. **"Once the calibration is good enough to trust" turns out not to be the axis of the
   question.** Control is not less trustworthy than absolute; it is the *same* measurement
   expressed against a span. What calibration buys is that the span is the user's own instead of
   the population's — and until it is, control is still defined, on published ends, so the ball
   works out of the box.

The cost, stated: control is not comparable between people or across a recalibration. That is
why absolute exists, why stored readings carry a span id, and why §3.5's machinery treats a span
change exactly as it treats a version change.

### 2. Is F4 worth its miss rate? — **DECIDED by Phase 5: yes for the scale, no for a template.**

Phase 4 left this needing "a *measured* r₄, which is Phase 5's to provide". Provided, from 1425
hand-measured F4s across 139 speakers, and the answer splits:

1. **For `formantScale`, F4 earns its miss rate outright.** Including it cuts the within-speaker
   across-vowel CV of ΔF from 0.1250 to **0.0899** — 28% less of the speaker's scale depending on
   which vowel they said — and it improves for **131 of 136** speakers. Every prior datum for
   this was circular: the synthetic F4 was placed at 3.5·ΔF of the vowel's own fit, i.e.
   constructed to agree with the other three formants.
2. **There is no measured r₄ template worth having.** r₄'s across-vowel spread is only **1.18×**
   its across-speaker scatter, against 2.68 for r₁ and 3.13 for r₂ — it reports who is talking
   nearly as much as what they said. A 4-dimension nearest-template classifier held out by
   speaker scores 68.2% against 74.5% for 3 dimensions. `VOWEL_TEMPLATE_FORMANTS` stays at 3 for
   a measured reason now, not for want of published data.
3. **Phase 4's datum against dropping F4 is confirmed, on the one thing it could not test.** The
   F3–F4 gap *is* the natural discriminator for a rhotic F3: real /ɝ/ has r₄ **1.142** against
   0.94–1.03 for every other vowel. A real rhotic lowers F3 and leaves F4 up. The synthesized
   corpus could not show this because it had dragged the synthetic /ɝ/'s F4 down with its F3.

See §5's Phase 5 entry for the tables.

### 3. Does the haptic threshold belong on absolute or control? — **DECIDED: control.**

Both halves of the original framing are true; the tie is broken by what a haptic *is* — an
instruction to move, fired while the user is speaking and cannot look at a screen.

1. **On absolute the shipped defaults are unreachable for most people.** "Buzz below 30" on an
   axis where a whole adult population sits inside 22 points would never fire for a great many
   speakers and would fire permanently for the rest. A threshold that cannot be crossed is not a
   coaching signal.
2. **D1's cross-surface argument is satisfied by the span, not by the axis.** D1 objects to
   "resonance 50%" meaning VTL on the desktop and brightness on the watch — a different
   *quantity* per device. Control is the same quantity everywhere; what it needs in order to
   travel identically is the same *span* everywhere, which is why the calibrated profile is
   persisted and whitelisted for export alongside the rules that depend on it. A rule and the
   span it was set against travel together or neither does.
3. **Control is defined on frame one**, so a fresh install has working haptics with defensible
   ends rather than an inert feature and a nag screen.

The cost, stated: a control threshold means something different after a recalibration. That is
§3.5's machinery doing its job — the span has an id, a stored reading records which span it was
taken on, and a rule set against a superseded span is re-prompted rather than reinterpreted.

### 4. What replaces the five-tier descriptor? — **still open, and deliberately untouched.**

Phase 4 changed *what* the one ring shows and not *how many* things it shows. §6's risk is
explicit — "if the decomposition reaches the interface the redesign has failed" — and a two-scale
metric is not permission for two meters, so `formantScale`, `apparentVTL`, `formantPattern`,
`f2Position` and `resonanceConfidence` remain internal and undrawn. The one interface change is
that the ring now has a **third state**: a reading, no reading, and the transition between them
(§5's Phase 4 entry). Answering this question properly needs the Phase 5 validation to say which
of the internals is trustworthy enough to earn a place, and inventing a 2D map before that would
be drawing a picture of numbers nobody has validated on a real voice.

## Follow-up: the ring follows a brighter voice

**Finding.** On LibriSpeech sentences shifted with Praat's "Change gender" (formants only, pitch
kept), the ring under-reported brightening: a +16% formant shift moved the shown scale by only
~7.3%, and one bright female voice read *darker*. Two causes were measured. The analysis ceiling
stays at 5.5 kHz for the whole session (the background recheck needs ~25 minutes to decide), and
`_resonanceLPC` has fixed limits (poles ≤ 5000 Hz, F3 ≤ 4500 Hz, F4 ≤ 4800 Hz), so a raised F3/F4
falls out of its slot and the fit leans on the lower formants. Moving the limits alone does little;
the ceiling has to move with them.

**Change.** The ring gets its own formant pass, run on frames already accepted for the scale pool.
Its ceiling is `5.11 × pooled ΔF` (5512.5 Hz at the reference 1078 Hz, clamped 4.5–7 kHz) and its
pole, F3 and F4 limits are 95% of that ceiling. Its frames feed a separate pool whose ΔF drives
`formantScaleHz`, `apparentVtlV2Cm` and `resonanceAbsolute` (the ring). Vowel naming, `f2Position`
and `formantPattern` keep the fixed pass, so their outputs are unchanged.

| Measure | Before | After |
|---|---|---|
| +16% shift, ring ratio (16 utterances) | 1.073 | 1.112 |
| +16% shift, Rainbow passage (regression test) | 1.086 | 1.105 |
| +32% shift, Rainbow passage | 1.160 | 1.200 |
| Hillenbrand shown ΔF p90 \|error\| (calibrated) | 5.0% (5.2%) | 4.5% (4.6%) |
| Hillenbrand naming, frames / tokens | 52.5 / 61.9% | 52.5 / 61.9% |
| Natural speech vs Praat, sentence p90 | 4.2 pts | 4.7 pts |
| Cost per frame | 1.49 ms | 1.52 ms |

The extra solve runs only on pooled frames and is counted in `_ringSolveCount`, kept apart from `_lpcSolveCount`, which tracks
the naming path's once-per-frame discipline. Still open: whether F4 being present or absent
changes the fit (median 1.2%, p10–p90 −6% to +8.5%), and the remaining ~20% under-tracking at +16%.
