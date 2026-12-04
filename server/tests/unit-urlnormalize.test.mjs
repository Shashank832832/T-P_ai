import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUrl } from '../src/urlNormalize.js';

test('strips known tracking params', () => {
  assert.equal(
    normalizeUrl('https://www.youtube.com/watch?v=abc123&utm_source=share&si=xyz'),
    'https://youtube.com/watch?v=abc123'
  );
});

test('strips www. and trailing slash, keeps meaningful query params', () => {
  assert.equal(normalizeUrl('https://www.example.com/page/?ref=foo&sort=asc'), 'https://example.com/page?sort=asc');
});

test('query params are order-independent', () => {
  const a = normalizeUrl('https://example.com/x?b=2&a=1');
  const b = normalizeUrl('https://example.com/x?a=1&b=2');
  assert.equal(a, b);
});

test('fragment is stripped', () => {
  assert.equal(normalizeUrl('https://example.com/page#section-2'), 'https://example.com/page');
});

test('non-URL input degrades to a stable lowercase/trim rather than throwing', () => {
  assert.equal(normalizeUrl('  Not A Real URL  '), 'not a real url');
});

test('empty input returns empty string', () => {
  assert.equal(normalizeUrl(''), '');
  assert.equal(normalizeUrl(null), '');
});
