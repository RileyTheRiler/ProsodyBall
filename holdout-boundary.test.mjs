import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

test('only the holdout evaluator references the reserved manifest and corpus', () => {
  const dir = new URL('./tools/', import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL('./fixtures/holdout/manifest.json', import.meta.url)));
  assert.equal(manifest.schema, 1);
  for (const file of readdirSync(dir, { recursive:true })) {
    if (file === 'holdout-eval.mjs' || !file.endsWith('.mjs')) continue;
    const source = readFileSync(new URL(file, dir), 'utf8');
    assert.doesNotMatch(source, /fixtures[\\/]+holdout|diapix|10\.7488\/ds\/139|14411925/i, file);
  }
});
