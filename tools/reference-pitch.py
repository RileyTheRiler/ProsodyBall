"""Regenerate the offline comparison track. Requires praat-parselmouth==0.4.7."""
from pathlib import Path
import json
import math
import parselmouth as pm

root = Path(__file__).resolve().parents[1] / 'fixtures' / 'audio-eval'
sound = pm.Sound(str(root / 'rainbow_passage.wav'))
tracks = [method(time_step=0.005, pitch_floor=60, pitch_ceiling=550)
          for method in (sound.to_pitch_ac, sound.to_pitch_cc)]
# One consensus label every 5 ms. Ignore disagreements and missing context.
def consensus(t):
    freqs = []
    for p in tracks:
        i = round((t - p.x1) / p.dx)
        if not 0 <= i < p.n_frames:
            return None
        freqs.append(p.selected_array['frequency'][i])
    a, b = freqs
    if a == b == 0:
        return 0
    if min(a, b) > 0 and abs(1200 * math.log2(a / b)) < 50:
        return round(math.sqrt(a * b), 2)
    return None

labels = [consensus(i / 200) for i in range(int(sound.duration * 200))]
(root / 'rainbow-pitch.json').write_text(json.dumps(labels) + '\n', encoding='utf8')
