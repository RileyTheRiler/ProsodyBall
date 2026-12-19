"""Regenerate offline comparison tracks. Requires praat-parselmouth==0.4.7."""
import argparse
import json
import math
from pathlib import Path

import parselmouth as pm


def pitch_reference(path, floor=60, ceiling=550):
    sound = pm.Sound(str(path))
    tracks = [method(time_step=0.005, pitch_floor=floor, pitch_ceiling=ceiling)
              for method in (sound.to_pitch_ac, sound.to_pitch_cc)]
    frequencies = [track.selected_array['frequency'] for track in tracks]

    # One consensus label every 5 ms. Ignore disagreements and missing context.
    def consensus(t):
        freqs = []
        for track, values in zip(tracks, frequencies):
            i = round((t - track.x1) / track.dx)
            if not 0 <= i < track.n_frames:
                return None
            freqs.append(values[i])
        a, b = freqs
        if a == b == 0:
            return 0
        if min(a, b) > 0 and abs(1200 * math.log2(a / b)) < 50:
            return round(math.sqrt(a * b), 2)
        return None

    return [consensus(i / 200) for i in range(int(sound.duration * 200))]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--floor', type=int, choices=(50, 60), default=60,
                        help='Use 50 Hz to also check very low pitch. Writes a separate -pitch-50.json.')
    parser.add_argument('--ceiling', type=int, choices=(550, 800), default=550,
                        help='Use 800 Hz for an extended reference including out-of-range high notes.')
    parser.add_argument('inputs', type=Path, nargs='*',
                        help='Write <stem>-pitch.json beside each WAV. Defaults to the Rainbow fixture.')
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1] / 'fixtures' / 'audio-eval'
    for source in args.inputs or [root / 'rainbow_passage.wav']:
        stem = source.stem if args.inputs else 'rainbow'
        suffix = '-pitch.json' if args.floor == 60 else '-pitch-50.json'
        if args.ceiling != 550:
            suffix = f'-pitch-{args.floor}-{args.ceiling}.json'
        target = source.with_name(stem + suffix)
        target.write_text(json.dumps(pitch_reference(source, args.floor, args.ceiling)) + '\n', encoding='utf8')
