#!/usr/bin/env python3
"""Make take pairs for tools/matched-take-benchmark.mjs.

Two sources, either or both:

  --ravdess DIR   RAVDESS speech audio (Livingstone & Russo 2018, CC BY-NC-SA 4.0,
                  https://zenodo.org/records/1188976, Audio_Speech_Actors_01-24.zip,
                  unzipped). 24 actors say two sentences twice each. Neutral and calm
                  takes are used. Repeat 1 is the reference, repeat 2 the new take,
                  so the timing differs as it does between real takes.
  --librispeech DIR  The cache made by tools/connected-speech-benchmark.mjs --fetch.
                  The same recording before and after a change, so timing matches.

Changes are made with Praat "Change gender" (via parselmouth): every formant scaled
by a factor, pitch optionally scaled. Both takes of a pair go through Praat, so the
resynthesis itself is not mistaken for a change. Output and audio stay in .cache/.

  pip install praat-parselmouth
  python3 tools/prepare-matched-takes.py --ravdess ~/ravdess --librispeech .cache/librispeech-dev-clean
"""
import argparse, glob, json, math, os

import parselmouth
from parselmouth.praat import call

p = argparse.ArgumentParser()
p.add_argument('--ravdess')
p.add_argument('--librispeech')
p.add_argument('--out', default='.cache/matched-takes')
args = p.parse_args()
OUT = os.path.abspath(args.out)

def change(src, dst, formants, pitch):
    if os.path.exists(dst):
        return dst
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    s = parselmouth.Sound(src)
    if s.n_channels > 1:
        s = s.convert_to_mono()
    median = call(call(s, 'To Pitch', 0.0, 75, 600), 'Get quantile', 0, 0, 0.5, 'Hertz')
    out = call(s, 'Change gender', 75, 600, formants, median * pitch, 1.0, 1.0)
    call(out, 'Resample', 16000, 50).save(dst, 'WAV')
    return dst

def plain(src, dst):
    if os.path.exists(dst):
        return dst
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    s = parselmouth.Sound(src)
    if s.n_channels > 1:
        s = s.convert_to_mono()
    call(s, 'Resample', 16000, 50).save(dst, 'WAV')
    return dst

pairs = []
def pair(group, truth, a, b):
    pairs.append({'group': group, 'truth': truth, 'a': a, 'b': b})

CHANGES = [('formants+8%', 1.08, 1.0), ('formants+16%', 1.16, 1.0),
           ('pitch+4st', 1.0, 1.26), ('pitch+4st formants+8%', 1.08, 1.26)]

if args.ravdess:
    # 03-01-EE-II-SS-RR-AA.wav: audio-only speech, emotion, intensity, statement, repetition, actor
    for src in sorted(glob.glob(os.path.join(args.ravdess, '**', '03-01-0[12]-*-01-*.wav'), recursive=True)):
        name = os.path.basename(src)[:-4]
        parts = name.split('-')
        parts[5] = '02'
        second = os.path.join(os.path.dirname(src), '-'.join(parts) + '.wav')
        if not os.path.exists(second):
            continue
        pair('ravdess repeat', 0.0, plain(src, f'{OUT}/ravdess/plain/{name}.wav'),
             plain(second, f'{OUT}/ravdess/plain/{"-".join(parts)}.wav'))
        ref = change(src, f'{OUT}/ravdess/f100/{name}.wav', 1.0, 1.0)
        pair('ravdess repeat, both resynthesised', 0.0, ref,
             change(second, f'{OUT}/ravdess/f100/{"-".join(parts)}.wav', 1.0, 1.0))
        for label, f, pitch in CHANGES:
            tag = label.replace(' ', '_').replace('+', 'p').replace('%', '')
            pair('ravdess repeat, ' + label, math.log(f), ref,
                 change(second, f'{OUT}/ravdess/{tag}/{"-".join(parts)}.wav', f, pitch))
        if parts[4] == '01':
            other = parts[:]
            other[4] = '02'
            third = os.path.join(os.path.dirname(src), '-'.join(other) + '.wav')
            if os.path.exists(third):
                pair('ravdess different sentence', 0.0, pairs[-6]['a'],
                     plain(third, f'{OUT}/ravdess/plain/{"-".join(other)}.wav'))

if args.librispeech:
    meta = [json.loads(line) for line in open(os.path.join(args.librispeech, 'alignments.jsonl'))]
    speakers = ['1272', '2086', '3000', '8297', '1919', '3536', '5895', '7850']  # 4 men, 4 women
    chosen = {}
    for m in meta:
        if m['sp'] in speakers:
            chosen.setdefault(m['sp'], []).append(m['id'])
    for sp in speakers:
        ids = sorted(chosen.get(sp, []))[:16]
        for i in ids:
            src = os.path.join(args.librispeech, i + '.wav')
            ref = change(src, f'{OUT}/librispeech/f100/{i}.wav', 1.0, 1.0)
            for label, f, pitch in CHANGES + [('pitch+7st', 1.0, 1.5), ('pitch+7st formants+16%', 1.16, 1.5)]:
                tag = label.replace(' ', '_').replace('+', 'p').replace('%', '')
                pair('librispeech same recording, ' + label, math.log(f), ref,
                     change(src, f'{OUT}/librispeech/{tag}/{i}.wav', f, pitch))
        for a, b in zip(ids, ids[1:]):
            pair('librispeech different sentence', 0.0, f'{OUT}/librispeech/f100/{a}.wav', f'{OUT}/librispeech/f100/{b}.wav')

os.makedirs(OUT, exist_ok=True)
with open(os.path.join(OUT, 'manifest.json'), 'w') as f:
    json.dump(pairs, f, indent=0)
print(f'{len(pairs)} pairs in {OUT}/manifest.json')
