#!/usr/bin/env python3
"""Prepare the original Hillenbrand et al. (1995) hVd files for local testing.

Source, citation and protocol are in docs/RECORDING_REVIEW.md. This script
requires NumPy and SciPy. Keep the recordings in the ignored cache.
"""
import argparse
import hashlib
import io
import json
import re
import struct
import zipfile
from collections import defaultdict
from pathlib import Path

import numpy as np
from scipy.io.wavfile import read, write
from scipy.signal import resample_poly

ARCHIVE_SHA256 = "2560548591e3a726c88549b6dc9d226995616c26874d601c69fee8b9eee9d730"
TOKEN = r"[mwgb]\d\d[a-z]{2}"


def prepare(archive_path: Path, output: Path, wear: bool = False) -> None:
    raw = archive_path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != ARCHIVE_SHA256:
        raise ValueError("Expected the original h95-alldata.zip. Check the source and checksum.")
    output.mkdir(parents=True, exist_ok=True)
    tokens = defaultdict(list)
    timing = {}
    if wear:
        fixture = Path(__file__).resolve().parents[1] / "fixtures/hillenbrand-1995.json"
        corpus = json.loads(fixture.read_text(encoding="utf-8"))
        speakers = {item["id"]: item["tokens"] for item in corpus["speakers"]}
        replay = io.BytesIO()
        count = 0
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        for line in archive.read("timedata.dat").decode().splitlines():
            fields = line.split()
            if len(fields) == 5 and re.fullmatch(TOKEN, fields[0]):
                timing[fields[0]] = [float(ms) for ms in fields[1:]]
        for subset in ("men.zip", "women.zip", "kids.zip"):
            with zipfile.ZipFile(io.BytesIO(archive.read(subset))) as wavs:
                for wav in sorted(wavs.namelist()):
                    if not re.fullmatch(TOKEN + r"\.wav", wav):
                        raise ValueError(f"Unexpected filename {wav}")
                    name = wav[:-4]
                    rate, signal = read(io.BytesIO(wavs.read(wav)))
                    if rate != 16000 or signal.ndim != 1 or signal.dtype != np.int16:
                        raise ValueError(f"Unexpected format for {wav}")
                    # Preserve original 16 kHz PCM for the native watch replay.
                    # Use the same 100 speakers as --split=holdout on the web.
                    if wear and int(name[1:3]) % 4 != 1:
                        ipa = corpus["vowelMap"][name[3:]]["ipa"]
                        hz = speakers[name[:3]][ipa]["f0"]
                        center = round(sum(timing[name][2:]) * rate / 2000)
                        replay.write(struct.pack(">dii", hz, center, len(signal)))
                        replay.write(signal.astype(">i2").tobytes())
                        count += 1
                    # Leave the same headroom for resampling overshoot on every file.
                    audio = resample_poly(signal.astype(float) / 32768 * 0.8, 441, 320)
                    pcm = (np.clip(audio, -1, 1) * 32767).astype(np.int16)
                    write(output / wav, 22050, pcm)
                    tokens[name[:3]].append(dict(file=name, timing=timing[name]))
    if len(tokens) != 139 or not all(len(items) == 12 for items in tokens.values()):
        raise ValueError("Expected twelve words for each of 139 speakers")
    (output / "timing.json").write_text(json.dumps(tokens), encoding="utf-8")
    if wear:
        if count != 1200:
            raise ValueError("Expected 1,200 words for the watch replay")
        with (output / "wear-replay.bin").open("wb") as handle:
            handle.write(struct.pack(">i", count))
            handle.write(replay.getbuffer())
    print(f"Prepared {sum(map(len, tokens.values()))} words for local evaluation in {output}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--output", type=Path, default=Path(".cache/h95-recordings"))
    parser.add_argument("--wear", action="store_true", help="Also stage original PCM for the watch replay")
    args = parser.parse_args()
    prepare(args.archive, args.output, args.wear)
