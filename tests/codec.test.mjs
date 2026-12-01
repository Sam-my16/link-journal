// Run with: node --test tests/codec.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  utf8ToBase64, base64ToUtf8, extractUrl, normalizeUrl, urlKey, parseModelJson, cleanTags, applyOps,
} from '../js/codec.js';
import { buildPrompt } from '../js/ai.js';

test('base64 round trip keeps accents, emoji and non-Latin text', () => {
  const text = JSON.stringify({ why: 'Tesis: método de clasificación PolSAR 🛰️ — 日本語', n: 1 });
  const encoded = utf8ToBase64(text);
  assert.equal(base64ToUtf8(encoded), text);
  // GitHub returns base64 wrapped at 60 characters
  assert.equal(base64ToUtf8(encoded.replace(/(.{60})/g, '$1\n')), text);
  // Matches Node's own UTF-8 base64
  assert.equal(encoded, Buffer.from(text, 'utf8').toString('base64'));
});

test('extractUrl pulls the link out of shared text', () => {
  assert.equal(extractUrl('Mira esto https://arxiv.org/abs/2401.00001.'), 'https://arxiv.org/abs/2401.00001');
  assert.equal(extractUrl('(see https://en.wikipedia.org/wiki/Foo_(bar))'), 'https://en.wikipedia.org/wiki/Foo_(bar)');
  assert.equal(extractUrl('no link here'), '');
});

test('normalizeUrl accepts http(s) only', () => {
  assert.equal(normalizeUrl('  https://github.com/x  '), 'https://github.com/x');
  assert.equal(normalizeUrl('javascript:alert(1)'), '');
  assert.equal(normalizeUrl('github.com'), '');
});

test('urlKey treats tracking params, www and trailing slash as the same link', () => {
  assert.equal(urlKey('https://www.youtube.com/watch?v=abc&si=xyz'), urlKey('http://youtube.com/watch?v=abc'));
  assert.equal(urlKey('https://example.com/a/'), urlKey('https://example.com/a?utm_source=wa'));
  assert.notEqual(urlKey('https://example.com/a'), urlKey('https://example.com/b'));
});

test('parseModelJson reads fenced, bare and wrapped JSON', () => {
  const fenced = '```json\n{"readable": true, "title": "T", "summary": "S.", "tags": ["AI", " ai ", "#Vision"]}\n```';
  assert.deepEqual(parseModelJson(fenced), { readable: true, title: 'T', summary: 'S.', tags: ['ai', 'vision'] });
  const wrapped = 'Here you go: {"readable": true, "title": "T", "summary": "S", "tags": []} Hope it helps.';
  assert.equal(parseModelJson(wrapped).summary, 'S');
  assert.equal(parseModelJson('not json'), null);
});

test('parseModelJson drops a summary the model admits it could not read', () => {
  const out = parseModelJson('{"readable": false, "title": "", "summary": "Probably about cats", "tags": ["cats"]}');
  assert.equal(out.readable, false);
  assert.equal(out.summary, '');
});

test('cleanTags dedupes, trims and caps', () => {
  assert.deepEqual(cleanTags('Deep Learning, deep learning,  thesis ,'), ['deep learning', 'thesis']);
  assert.equal(cleanTags(Array.from({ length: 20 }, (_, i) => `t${i}`)).length, 8);
});

test('applyOps is idempotent and sorts newest first', () => {
  const a = { id: 'a', savedAt: '2026-01-01T00:00:00Z' };
  const b = { id: 'b', savedAt: '2026-02-01T00:00:00Z' };
  const ops = [{ kind: 'upsert', link: a }, { kind: 'upsert', link: b }, { kind: 'upsert', link: { ...a, title: 'x' } }];
  const once = applyOps([], ops);
  assert.deepEqual(applyOps(once, ops), once);
  assert.deepEqual(once.map((l) => l.id), ['b', 'a']);
  assert.equal(once[1].title, 'x');
  assert.deepEqual(applyOps(once, [{ kind: 'delete', id: 'b' }]).map((l) => l.id), ['a']);
});

test('prompt includes the link, the note and the no-guessing rule', () => {
  const prompt = buildPrompt({ url: 'https://x.com/y', why: 'for "chapter" 3', knownTags: ['thesis'] });
  assert.match(prompt, /https:\/\/x\.com\/y/);
  assert.match(prompt, /for 'chapter' 3/);
  assert.match(prompt, /Do not guess/);
  assert.match(prompt, /thesis/);
});
