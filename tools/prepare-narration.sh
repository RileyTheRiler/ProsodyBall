#!/usr/bin/env bash
# Only for the optional developer check. See docs/REVIEW_FOLLOWUP.md for credits.
# Requires curl, sha256sum, ffmpeg and Python with praat-parselmouth==0.4.7.
set -euo pipefail
cd "$(dirname "$0")/.."
dir=.cache/narration
mkdir -p "$dir"
url=https://raw.githubusercontent.com/librosa/data/d151e0470d92f6bd3c8822e0f255e4376bdf6184/audio
# SHA256 entries from librosa/util/example_data/registry.txt.
while read -r file hash; do
  if [ ! -f "$dir/$file" ]; then
    curl --fail --silent --show-error --location --retry 2 "$url/$file" -o "$dir/$file.part"
    echo "$hash  $dir/$file.part" | sha256sum -c -
    mv "$dir/$file.part" "$dir/$file"
  fi
  echo "$hash  $dir/$file" | sha256sum -c -
done <<'FILES'
198-209-0000.hq.ogg 6a8d2c16e56dcb27b7f5fe5aa99bfd26b4722a6dabca1968eff951b456936514
198-209-0000.txt c5bf58b2a4aa0d6bf1e6051690312f3238960d455776a6d37e469d80db1da167
3436-172162-0000.hq.ogg 8e034529f2f171c7e5e772df6eccc2d169183c39605b45b351c2bfabddf14162
3436-172162-0000.txt 8cf4b20e148c4366205bc607f447c169256e945d62c64ead43d0a4dfa7d3ab98
5703-47212-0000.hq.ogg f09254a0daf4b14b292868d46dc2e3c8e158d19fafff739ad4c3931e2ce7b1b0
5703-47212-0000.txt 1c5bd5eb792ff0d2fbe895e3a3dd0acf3beb48ee364e64e12cde3a646304a9f4
FILES
for id in 198-209-0000 3436-172162-0000 5703-47212-0000; do
  ffmpeg -nostdin -loglevel error -y -i "$dir/$id.hq.ogg" -c:a pcm_s16le -ar 16000 -ac 1 "$dir/$id.wav"
  python3 tools/reference-pitch.py "$dir/$id.wav"
  python3 tools/reference-pitch.py --floor=50 "$dir/$id.wav"
done
