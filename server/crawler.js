const axios = require('axios');
const cheerio = require('cheerio');
const { URL } = require('url');
const Anthropic = require('@anthropic-ai/sdk');

let aiClient = null;
function getAI() {
  if (!aiClient && process.env.ANTHROPIC_API_KEY)
    aiClient = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return aiClient;
}

const SKIP_EXTENSIONS = /\.(jpg|jpeg|png|gif|svg|webp|pdf|zip|doc|docx|xls|mp4|mp3|css|js|ico|woff|ttf)$/i;
const SKIP_PATHS = /\/(privacy|terms|cookie|legal|sitemap|robots|login|signup|register|cart|checkout|wp-admin|wp-login|xmlrpc)/i;

const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9,he;q=0.8',
  'Accept-Encoding': 'gzip, deflate, br',
};

// Fetch a single page and extract text + internal links
async function fetchPage(url, hostname) {
  const resp = await axios.get(url, {
    headers: BROWSER_HEADERS,
    timeout: 15000,
    maxContentLength: 2_000_000,
  });

  const $ = cheerio.load(resp.data);
  $('script,style,nav,footer,header,.nav,.menu,.footer,.header,.sidebar,noscript').remove();

  const title = $('title').text().trim() || $('h1').first().text().trim() || url;
  const text = $('body').text().replace(/\s+/g, ' ').trim().substring(0, 10000);

  // Extract internal links
  const links = new Set();
  $('a[href]').each((_, el) => {
    try {
      const href = $(el).attr('href');
      if (!href) return;
      const abs = new URL(href, url).toString().split('#')[0].split('?')[0];
      const u = new URL(abs);
      if (u.hostname === hostname && !SKIP_EXTENSIONS.test(u.pathname) && !SKIP_PATHS.test(u.pathname))
        links.add(abs);
    } catch {}
  });

  return { title, text, links: [...links] };
}

// Quick relevance check with Claude Haiku (cheap + fast)
async function isRelevant(title, snippet, siteContext) {
  const ai = getAI();
  if (!ai) return true; // no AI → accept all
  try {
    const resp = await ai.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 10,
      messages: [{
        role: 'user',
        content: `Site topic: "${siteContext}"\nPage: "${title}" — ${snippet.substring(0, 300)}\nIs this page relevant for business intelligence (companies, people, investments, deals)? Reply ONLY "yes" or "no".`
      }]
    });
    return resp.content[0].text.trim().toLowerCase().startsWith('y');
  } catch {
    return true; // on error → include
  }
}

/**
 * Crawl a site and return an array of { url, title, text } objects.
 *
 * @param {string} rootUrl
 * @param {object} options
 *   - depth: number | 'auto'  (auto = AI-gated, no hard depth limit up to maxPages)
 *   - maxPages: number        (hard cap, default 40)
 *   - onProgress: (state) => void  called after each page
 */
async function crawlSite(rootUrl, { depth = 2, maxPages = 40, onProgress } = {}) {
  const root = new URL(rootUrl);
  const hostname = root.hostname;
  const autoMode = depth === 'auto';
  const maxDepth = autoMode ? 99 : Number(depth);

  const visited = new Set();
  // Queue: { url, d }
  const queue = [{ url: rootUrl, d: 0 }];
  const pages = [];
  let siteContext = '';

  const progress = (msg) => onProgress && onProgress({ msg, done: pages.length, total: Math.min(queue.length + pages.length, maxPages) });

  while (queue.length > 0 && pages.length < maxPages) {
    const { url, d } = queue.shift();
    if (visited.has(url)) continue;
    visited.add(url);

    if (d > maxDepth) continue;

    progress(`סורק: ${url}`);

    let page;
    try {
      page = await fetchPage(url, hostname);
    } catch (err) {
      progress(`שגיאה: ${url} (${err.message})`);
      continue;
    }

    // First page: establish site context
    if (pages.length === 0) {
      siteContext = `${page.title} — ${page.text.substring(0, 500)}`;
    }

    // Relevance check (skip root page check — always include)
    if (autoMode && d > 0) {
      const rel = await isRelevant(page.title, page.text, siteContext);
      if (!rel) {
        progress(`דולג (לא רלוונטי): ${page.title}`);
        continue;
      }
    }

    pages.push({ url, title: page.title, text: page.text });
    progress(`✓ נוסף: ${page.title}`);

    // Enqueue child links
    if (d < maxDepth || autoMode) {
      for (const link of page.links) {
        if (!visited.has(link) && pages.length + queue.length < maxPages * 2)
          queue.push({ url: link, d: d + 1 });
      }
    }

    // Small delay to be polite
    await new Promise(r => setTimeout(r, 300));
  }

  return pages;
}

module.exports = { crawlSite };
