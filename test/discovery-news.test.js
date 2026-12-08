'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const discoveryNews = require('../lib/discovery-news');

test('发现页资讯只暴露安全的公开条目', () => {
  const data = discoveryNews.getNews();
  assert.ok(Array.isArray(data.items), 'items should be an array');
  assert.ok(data.items.length > 0, 'should fall back to bundled stories');
  for (const item of data.items) {
    assert.match(item.url, /^https?:\/\//, 'item url should be public http(s)');
    assert.equal(typeof item.title, 'string');
    assert.ok(item.title.length > 0);
    assert.ok(!/[<>]/.test(item.title), 'title should not contain raw tags');
    assert.ok(!/[<>]/.test(item.summary), 'summary should not contain raw tags');
    assert.match(item.publishedAt, /^\d{4}-\d{2}-\d{2}$/);
  }
});
