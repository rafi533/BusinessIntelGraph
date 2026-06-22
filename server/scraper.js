const axios = require('axios');
const cheerio = require('cheerio');

const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:126.0) Gecko/20100101 Firefox/126.0',
];

function randomUA() {
  return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
}

async function fetchWithHeaders(url, extraHeaders = {}) {
  const ua = randomUA();
  const parsed = new URL(url);

  return axios.get(url, {
    timeout: 20000,
    maxRedirects: 10,
    headers: {
      'User-Agent': ua,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Accept-Language': 'he-IL,he;q=0.9,en-US;q=0.8,en;q=0.7',
      'Accept-Encoding': 'gzip, deflate, br',
      'Connection': 'keep-alive',
      'Upgrade-Insecure-Requests': '1',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      'Sec-Fetch-User': '?1',
      'Cache-Control': 'max-age=0',
      'Referer': `${parsed.protocol}//${parsed.hostname}/`,
      ...extraHeaders
    },
    responseType: 'arraybuffer',
  });
}

function extractText(html) {
  const $ = cheerio.load(html, { decodeEntities: true });

  $('script, style, nav, footer, header, aside, .ads, .advertisement, .social-share, .comments, .sidebar, iframe, noscript, [class*="banner"], [class*="popup"], [id*="popup"]').remove();

  const title =
    $('meta[property="og:title"]').attr('content') ||
    $('meta[name="twitter:title"]').attr('content') ||
    $('h1').first().text().trim() ||
    $('title').text().trim() || '';

  const articleSelectors = [
    'article',
    '[class*="article-body"]',
    '[class*="article-content"]',
    '[class*="post-content"]',
    '[class*="entry-content"]',
    '[class*="story-body"]',
    '[class*="news-content"]',
    '[itemprop="articleBody"]',
    '.content',
    'main',
  ];

  let text = '';
  for (const sel of articleSelectors) {
    const el = $(sel);
    if (el.length && el.text().trim().length > 300) {
      text = el.text().trim();
      break;
    }
  }

  if (!text || text.length < 200) {
    text = $('body').text().trim();
  }

  text = text.replace(/\s+/g, ' ').trim();
  return { title: title.trim(), text };
}

async function scrapeUrl(url) {
  let lastError;

  // Try 1: normal request
  try {
    const resp = await fetchWithHeaders(url);
    const html = Buffer.from(resp.data).toString('utf-8');
    const { title, text } = extractText(html);
    if (text.length > 200) return { title, text, url };
  } catch (e) {
    lastError = e;
  }

  // Try 2: with googlebot UA (bypasses some paywalls)
  try {
    const resp = await fetchWithHeaders(url, {
      'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    });
    const html = Buffer.from(resp.data).toString('utf-8');
    const { title, text } = extractText(html);
    if (text.length > 200) return { title, text, url };
  } catch (e) {
    lastError = e;
  }

  // Try 3: Google Cache
  try {
    const cacheUrl = `https://webcache.googleusercontent.com/search?q=cache:${encodeURIComponent(url)}`;
    const resp = await fetchWithHeaders(cacheUrl, {
      'Referer': 'https://www.google.com/',
    });
    const html = Buffer.from(resp.data).toString('utf-8');
    const { title, text } = extractText(html);
    if (text.length > 200) return { title, text, url };
  } catch (e) {
    lastError = e;
  }

  // Try 4: archive.org
  try {
    const archiveUrl = `https://timetravel.mementoweb.org/api/json//${url}`;
    const meta = await axios.get(archiveUrl, { timeout: 8000 });
    const closest = meta.data?.mementos?.closest?.uri?.[0];
    if (closest) {
      const resp = await fetchWithHeaders(closest);
      const html = Buffer.from(resp.data).toString('utf-8');
      const { title, text } = extractText(html);
      if (text.length > 200) return { title, text, url };
    }
  } catch (e) {
    lastError = e;
  }

  const statusCode = lastError?.response?.status;
  if (statusCode === 403) {
    throw new Error(`האתר חוסם גישה אוטומטית (403). נסה להעתיק את תוכן הכתבה ישירות לשדה "טקסט חופשי".`);
  }
  if (statusCode === 404) {
    throw new Error(`הדף לא נמצא (404). בדוק שהקישור נכון.`);
  }
  throw new Error(`לא הצלחתי לגשת לכתבה: ${lastError?.message || 'שגיאה לא ידועה'}`);
}

module.exports = { scrapeUrl };
