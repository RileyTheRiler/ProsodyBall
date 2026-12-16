import test from 'node:test';
import assert from 'node:assert/strict';
import { scrollEdges } from './scroll-cue.js';

test('no cue when everything fits', () => {
  assert.deepEqual(scrollEdges(0, 370, 370), { left: false, right: false });
  assert.deepEqual(scrollEdges(0, 370, 371.5), { left: false, right: false });
});

test('cue on the right only at the start of an overflowing bar', () => {
  assert.deepEqual(scrollEdges(0, 370, 720), { left: false, right: true });
});

test('cue on both sides mid-scroll, left only at the end', () => {
  assert.deepEqual(scrollEdges(120, 370, 720), { left: true, right: true });
  assert.deepEqual(scrollEdges(350, 370, 720), { left: true, right: false });
  assert.deepEqual(scrollEdges(349, 370, 720), { left: true, right: false });
});

test('RTL negative scrollLeft is measured from the start', () => {
  assert.deepEqual(scrollEdges(-350, 370, 720), { left: true, right: false });
});
