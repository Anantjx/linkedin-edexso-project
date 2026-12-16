import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalPostUrl,
  canonicalProfileUrl,
  csvCell,
  csvRows,
  isoDaysAgo,
  normalizeText,
  tokenize
} from '../src/lib/text.js';

test('profile URLs are canonicalised so duplicates collapse', () => {
  const variants = [
    'https://www.linkedin.com/in/Asha-Rao/',
    'http://linkedin.com/in/asha-rao',
    'https://linkedin.com/in/asha-rao/?utm_source=share&trk=abc',
    'linkedin.com/in/asha-rao'
  ];
  const keys = new Set(variants.map(canonicalProfileUrl));
  assert.equal(keys.size, 1);
  assert.equal([...keys][0], 'linkedin.com/in/asha-rao');
});

test('profile URL canonicalisation rejects junk', () => {
  assert.equal(canonicalProfileUrl(''), null);
  assert.equal(canonicalProfileUrl('not a url'), null);
  assert.equal(canonicalProfileUrl('javascript:alert(1)'), null);
  assert.equal(canonicalProfileUrl('https://demo.invalid/'), null);
});

test('post URLs drop tracking parameters but keep meaningful ones', () => {
  assert.equal(
    canonicalPostUrl('https://www.linkedin.com/posts/foo-bar-123?utm_source=share&trk=public'),
    'linkedin.com/posts/foo-bar-123'
  );
  assert.equal(
    canonicalPostUrl('https://www.linkedin.com/feed/update/urn:li:activity:123?foo=bar'),
    'linkedin.com/feed/update/urn:li:activity:123?foo=bar'
  );
});

test('text normalisation handles case, diacritics and whitespace', () => {
  assert.equal(normalizeText('  Café   ÉDUCATION '), 'cafe education');
  assert.deepEqual(tokenize('K-12 B2B sales, 2025!'), ['k-12', 'b2b', 'sales', '2025']);
});

test('CSV escaping follows RFC 4180 rules', () => {
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell('has, comma'), '"has, comma"');
  assert.equal(csvCell('has "quote"'), '"has ""quote"""');
  assert.equal(csvCell('line\nbreak'), '"line\nbreak"');
  assert.equal(csvRows([['a', 'b'], ['c', 'd']]), 'a,b\r\nc,d');
});

test('isoDaysAgo produces a valid recent timestamp', () => {
  const iso = isoDaysAgo(3);
  const delta = Date.now() - Date.parse(iso);
  assert.ok(delta > 2.9 * 86400000 && delta < 3.1 * 86400000);
});
