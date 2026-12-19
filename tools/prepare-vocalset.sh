#!/usr/bin/env bash
# Optional developer evaluation. Keep CC BY 4.0 recordings and attribution
# in the ignored cache. See docs/REVIEW_FOLLOWUP.md for source and protocol.
set -euo pipefail
cd "$(dirname "$0")/.."
dir=.cache/vocalset
base=https://raw.githubusercontent.com/mblackman/vocalset-vowel-voicebanks/c48ab544e94e9788fec11be52b365026bb4a017c/source
mkdir -p "$dir"
download() {
  if [ ! -f "$dir/$2" ]; then
    curl --fail --silent --show-error --location --retry 2 "$base/$1" -o "$dir/$2.part"
    mv "$dir/$2.part" "$dir/$2"
  fi
}
download ATTRIBUTION.md ATTRIBUTION.md
files=()
for id in f{1..9} m{1..11}; do
  for vowel in a e i o u; do
    name="${id}_long_straight_${vowel}.wav"
    download "vocalset/$name" "$name"
    files+=("$dir/$name")
  done
done
# Digest of the 100 complete files concatenated in the fixed order above.
echo "883ed5d97b22c8bd20c30b77dcf8b4b9896abfcf93393584ce8a13ed1dfb4c1c  $dir/ATTRIBUTION.md" | sha256sum -c -
expected=b39df896152084b663d247e29ce6db15f4852a404dcd5f404241347d7f361967
actual=$(cat "${files[@]}" | sha256sum)
if [[ ${actual%% *} != "$expected" ]]; then
  echo "Unexpected VocalSet download. Inspect $dir before continuing." >&2
  exit 1
fi
python3 tools/reference-pitch.py --floor=50 --ceiling=800 "${files[@]}"
