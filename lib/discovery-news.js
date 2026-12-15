'use strict';

/**
 * 发现页文旅资讯采集器。
 *
 * 只读取公开的 RSS 订阅源（贵州省文化和旅游厅官网），不抓取用户内容、
 * 不绕过任何登录或访问限制。采集结果写入 data/discovery-news.json，
 * 由服务端每 7 天刷新一次；接口读取缓存，失败时回退到内置静态数据。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const CACHE_FILE = path.join(ROOT, 'data', 'discovery-news.json');
const STATIC_FILE = path.join(ROOT, 'public', 'data', 'discovery-knowledge.json');
const MAX_ITEMS = 18;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8000;

const SOURCES = [
  {
    id: 'top',
    label: '文旅头条',
    labelEn: 'Top stories',
    category: '文旅头条',
    categoryEn: 'Top stories',
    url: 'https://whhly.guizhou.gov.cn/xwzx/tt/index.xml'
  },
  {
    id: 'news',
    label: '文旅动态',
    labelEn: 'Culture & tourism',
    category: '文旅动态',
    categoryEn: 'Culture & tourism',
    url: 'https://whhly.guizhou.gov.cn/xwzx/wldt/index.xml'
  },
  {
    id: 'cities',
    label: '市州动态',
    labelEn: 'City updates',
    category: '市州动态',
    categoryEn: 'City updates',
    url: 'https://whhly.guizhou.gov.cn/xwzx/szdt/index.xml'
  },
  {
    id: 'policy',
    label: '政策要闻',
    labelEn: 'Policy news',
    category: '政策要闻',
    categoryEn: 'Policy news',
    url: 'https://whhly.guizhou.gov.cn/xwzx/zwyw/index.xml'
  }
];

function decodeEntities(text) {
  return String(text || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function stripHtml(text) {
  return decodeEntities(text)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pick(block, name) {
  const re = new RegExp(`<${name}[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i');
  const match = block.match(re);
  return match ? stripHtml(match[1]) : '';
}

function normaliseDate(value) {
  const text = String(value || '').trim();
  const match = text.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (!match) return new Date().toISOString().slice(0, 10);
  return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
}

function parseFeed(xml, source) {
  const items = [];
  const blocks = String(xml || '').match(/<item>[\s\S]*?<\/item>/gi) || [];
  for (const block of blocks) {
    const title = pick(block, 'title');
    const url = pick(block, 'link');
    if (!title || !url) continue;
    const summaryText = pick(block, 'description');
    const summary = summaryText.length > 160 ? summaryText.slice(0, 160) + '…' : summaryText;
    const publishedAt = normaliseDate(pick(block, 'pubDate'));
    const category = pick(block, 'category') || source.category;
    items.push({
      category,
      categoryEn: source.categoryEn,
      title,
      titleEn: title,
      summary: summary || `${source.label}最新发布。`,
      summaryEn: summary || `Latest update from ${source.labelEn}.`,
      source: source.label,
      sourceEn: source.labelEn,
      publishedAt,
      url
    });
  }
  return items;
}

async function fetchSource(source) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(source.url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'jiayouhui-discovery-collector/1.0 (+https://familytravelhublz.top)',
        Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.5'
      }
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return parseFeed(await response.text(), source);
  } finally {
    clearTimeout(timer);
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return null;
  }
}

function readCache() {
  const data = readJson(CACHE_FILE);
  if (!data || !Array.isArray(data.items)) return null;
  return data;
}

function staticFallback() {
  const data = readJson(STATIC_FILE);
  if (!data || !Array.isArray(data.items)) return { updatedAt: '', items: [] };
  return data;
}

function mergeItems(fresh, previous) {
  const seen = new Set();
  const merged = [];
  for (const item of [...fresh, ...(previous || [])]) {
    const url = String(item.url || '').trim();
    const title = String(item.title || '').trim();
    if (!url || !title || seen.has(url)) continue;
    seen.add(url);
    merged.push(item);
    if (merged.length >= MAX_ITEMS) break;
  }
  return merged;
}

async function refresh({ force = false } = {}) {
  const cached = readCache();
  if (!force && cached && Date.now() - Date.parse(cached.updatedAt || 0) < MAX_AGE_MS) {
    return cached;
  }

  const results = await Promise.allSettled(SOURCES.map(fetchSource));
  const fresh = [];
  const errors = [];
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') fresh.push(...result.value);
    else errors.push({ source: SOURCES[index].id, error: String(result.reason && result.reason.message || result.reason) });
  });

  if (!fresh.length) {
    return cached || { ...staticFallback(), error: 'discovery_sources_unavailable', errors };
  }

  fresh.sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)));
  const merged = mergeItems(fresh, cached && cached.items);
  const payload = {
    updatedAt: new Date().toISOString(),
    collectedAt: new Date().toISOString(),
    source: '贵州省文化和旅游厅 RSS',
    items: merged
  };

  fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
  const temp = `${CACHE_FILE}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(temp, CACHE_FILE);
  return payload;
}

function getNews() {
  return readCache() || staticFallback();
}

module.exports = { refresh, getNews, readCache, sources: SOURCES, CACHE_FILE };
