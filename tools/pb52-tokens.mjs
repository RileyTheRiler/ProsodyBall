// Peterson & Barney (1952) PER TOKEN: 76 speakers × 10 vowels × 2 repetitions, F0 and F1–F3.
//
// fixtures/peterson-barney-1952.json holds the published MEANS, which is all the shipped
// templates need. Two questions need the tokens: how far one production of a vowel sits from the
// same speaker's next production of it (test-retest), and how far speakers' productions spread
// around a template. Both set how much a user's own calibration hold should move a template
// (tools/vowel-adaptation.mjs), and P&B is the only corpus here with a repetition per speaker.
//
// SOURCE. The `pb52` data set of the CRAN package phonTools (Santiago Barreda, GPL-2), which is
// the corpus as distributed with Praat and by Hillenbrand ("verified" P&B). It is downloaded into
// the git-ignored .cache/ and read from there; nothing derived from it is committed except the
// measurements printed by the tools that use it.
//
//   node tools/pb52-tokens.mjs --fetch     # once (≈180 kB)
//
// The archive holds an R data file (.rda: gzip around R's XDR serialisation). The reader below
// handles exactly what a data.frame of integer and factor columns needs, and refuses anything else.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
export const PB52_URL = 'https://cran.r-project.org/src/contrib/Archive/phonTools/phonTools_0.2-2.1.tar.gz';
export const PB52_DIR = path.join(ROOT, '.cache', 'phontools');
const RDA = path.join(PB52_DIR, 'pb52.rda');

// P&B's ARPAbet-like codes as phonTools spells them, to the IPA the fixtures use.
const CODE_TO_IPA = { i: 'i', I: 'ɪ', E: 'ɛ', '{': 'æ', V: 'ʌ', A: 'ɑ', O: 'ɔ', U: 'ʊ', u: 'u', "3'": 'ɝ' };

export async function fetchPb52() {
  fs.mkdirSync(PB52_DIR, { recursive: true });
  const r = await fetch(PB52_URL);
  if (!r.ok) throw new Error(`${r.status} ${PB52_URL}`);
  const tar = zlib.gunzipSync(Buffer.from(await r.arrayBuffer()));
  // A tar archive is 512-byte headers, each followed by its file padded to 512.
  for (let off = 0; off + 512 <= tar.length;) {
    const name = tar.toString('utf8', off, off + 100).replace(/\0.*$/s, '');
    if (!name) break;
    const size = parseInt(tar.toString('ascii', off + 124, off + 136).replace(/\0.*$/s, '').trim(), 8) || 0;
    if (name.endsWith('/data/pb52.rda')) {
      fs.writeFileSync(RDA, tar.subarray(off + 512, off + 512 + size));
      return RDA;
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error('pb52.rda not found in the phonTools archive');
}

// --- a minimal reader for R's XDR serialisation (format version 2) --------------------------
function unserialize(buf) {
  let p = 0;
  const int = () => { const v = buf.readInt32BE(p); p += 4; return v; };
  if (buf.toString('ascii', 0, 5) !== 'RDX2\n' || buf.toString('ascii', 5, 7) !== 'X\n') throw new Error('not an RDX2/XDR file');
  p = 7;
  if (int() !== 2) throw new Error('only serialisation format 2 is supported');
  int(); int();                                   // writer and minimum reader R versions
  const refs = [];
  const item = () => {
    const flags = int(), type = flags & 0xff;
    const hasAttr = (flags & (1 << 9)) !== 0, hasTag = (flags & (1 << 10)) !== 0;
    switch (type) {
      case 254: return null;                       // NILVALUE
      case 255: { const i = flags >> 8; return refs[(i || int()) - 1]; }
      case 1: { const s = item(); refs.push(s); return s; }                       // SYMSXP
      case 9: { const n = int(); if (n < 0) return null; const s = buf.toString('utf8', p, p + n); p += n; return s; }
      case 2: {                                    // LISTSXP: a pairlist, read as { tag: value }
        const out = {};
        if (hasAttr) item();                       // a pairlist's own attributes: not needed
        const tag = hasTag ? item() : `#${refs.length}`;
        out[tag] = item();
        const rest = item();
        if (rest && typeof rest === 'object' && !rest.__vector) Object.assign(out, rest);
        return out;
      }
      case 10: case 13: case 14: case 16: case 19: {
        const n = int(), v = new Array(n);
        for (let i = 0; i < n; i++) {
          if (type === 14) { v[i] = buf.readDoubleBE(p); p += 8; } else if (type === 16 || type === 19) v[i] = item();
          else { const x = int(); v[i] = x === -2147483648 ? null : x; }
        }
        return { __vector: true, type, values: v, attr: hasAttr ? item() : {} };
      }
      default: throw new Error(`unsupported R SEXP type ${type}`);
    }
  };
  return item();
}

// [{ speaker, type: 'm'|'w'|'c', vowel (IPA), repetition: 1|2, f0, f1, f2, f3 }]
export function loadPb52Tokens() {
  if (!fs.existsSync(RDA)) throw new Error(`no ${path.relative(ROOT, RDA)}: run node tools/pb52-tokens.mjs --fetch first`);
  const top = unserialize(zlib.gunzipSync(fs.readFileSync(RDA)));
  const df = top.pb52;
  if (!df || !df.__vector || df.type !== 19) throw new Error('pb52 is not a data.frame');
  const names = df.attr.names.values;
  const col = (name) => {
    const c = df.values[names.indexOf(name)];
    const levels = c.attr && c.attr.levels ? c.attr.levels.values : null;
    return levels ? c.values.map((k) => levels[k - 1]) : c.values;
  };
  const cols = Object.fromEntries(['type', 'speaker', 'vowel', 'repetition', 'f0', 'f1', 'f2', 'f3'].map((n) => [n, col(n)]));
  return cols.speaker.map((_, i) => ({
    speaker: cols.speaker[i], type: cols.type[i], vowel: CODE_TO_IPA[cols.vowel[i]],
    repetition: cols.repetition[i], f0: cols.f0[i], f1: cols.f1[i], f2: cols.f2[i], f3: cols.f3[i],
  }));
}

if (process.argv[1] && process.argv[1].endsWith('pb52-tokens.mjs')) {
  if (process.argv.includes('--fetch')) console.log(`wrote ${path.relative(ROOT, await fetchPb52())}`);
  const t = loadPb52Tokens();
  console.log(`${t.length} tokens, ${new Set(t.map((x) => x.speaker)).size} speakers, vowels ${[...new Set(t.map((x) => x.vowel))].join(' ')}`);
}
