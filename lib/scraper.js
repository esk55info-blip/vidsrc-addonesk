// lib/scraper.js
// مكتبة خاصة لاستخراج روابط HLS بدون حزم خارجية (Node 18+)

const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// غير الدومين هنا فقط إذا تبدل مستقبلاً
const EMBED_HOST = "vidsrc.sh";

// جلب نص الصفحة مع مهلة زمنية وهيدرز متصفح
async function fetchPage(url, referer, timeoutMs = 4500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent": DEFAULT_UA,
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        Referer: referer || `https://${EMBED_HOST}/`,
      },
    });

    const html = await res.text();
    return {
      ok: res.ok,
      status: res.status,
      finalUrl: res.url,
      html,
    };
  } finally {
    clearTimeout(timer);
  }
}

// توحيد الروابط النسبية إلى روابط كاملة
function resolveUrl(raw, baseUrl) {
  try {
    const cleaned = raw
      .replace(/\\\//g, "/")
      .replace(/&amp;/g, "&")
      .trim();
    if (
      !cleaned ||
      cleaned.startsWith("javascript:") ||
      cleaned.startsWith("about:")
    ) {
      return null;
    }
    return new URL(cleaned, baseUrl).href;
  } catch {
    return null;
  }
}

// البحث عن روابط m3u8 داخل نص الصفحة والسكربتات
function extractM3u8Links(html, baseUrl) {
  const normalized = html.replace(/\\\//g, "/");
  const found = new Set();

  const absRegex = /https?:\/\/[^\s"'<>\\`]+\.m3u8(?:\?[^\s"'<>\\`]*)?/gi;
  for (const match of normalized.match(absRegex) || []) {
    found.add(match);
  }

  const propRegex =
    /(?:file|source|src|url)\s*[:=]\s*["']([^"']*\.m3u8[^"']*)["']/gi;
  let m;
  while ((m = propRegex.exec(normalized)) !== null) {
    const full = resolveUrl(m[1], baseUrl);
    if (full) found.add(full);
  }

  return [...found];
}

// البحث عن iframes أو مسارات /rcp/ و /prorcp/ الشائعة
function extractNextUrls(html, baseUrl) {
  const normalized = html.replace(/\\\//g, "/");
  const next = new Set();

  const iframeRegex = /<iframe[^>]+(?:data-src|src)\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = iframeRegex.exec(normalized)) !== null) {
    const full = resolveUrl(m[1], baseUrl);
    if (full) next.add(full);
  }

  const rcpRegex =
    /["']((?:https?:\/\/[^"'\s]+|\/\/[^"'\s]+)?\/(?:pro)?rcp\/[^"'\s]+)["']/gi;
  while ((m = rcpRegex.exec(normalized)) !== null) {
    const full = resolveUrl(m[1], baseUrl);
    if (full) next.add(full);
  }

  return [...next];
}

// الدالة الرئيسية لتتبع الصفحات واستخراج رابط HLS
export async function scrapeCustomHls({
  type,
  imdbId,
  tmdbId,
  season,
  episode,
  maxDepth = 3,
  maxRequests = 6,
  timeoutMs = 4500,
}) {
  const id = imdbId || tmdbId;
  if (!id) {
    return {
      success: false,
      hlsUrl: null,
      error: "missing imdbId and tmdbId",
      trace: [],
    };
  }

  const startUrl =
    type === "series"
      ? `https://${EMBED_HOST}/embed/tv/${id}/${season}-${episode}`
      : `https://${EMBED_HOST}/embed/movie/${id}`;

  const queue = [{ url: startUrl, referer: `https://${EMBED_HOST}/`, depth: 0 }];
  const visited = new Set();
  const trace = [];

  while (queue.length > 0 && visited.size < maxRequests) {
    const current = queue.shift();
    if (visited.has(current.url) || current.depth > maxDepth) continue;
    visited.add(current.url);

    try {
      const page = await fetchPage(current.url, current.referer, timeoutMs);
      const isCloudflare =
        /cf-browser-verification|challenges\.cloudflare\.com|just a moment/i.test(
          page.html
        );

      const m3u8Links = extractM3u8Links(page.html, page.finalUrl);
      const nextUrls = extractNextUrls(page.html, page.finalUrl);

      trace.push({
        depth: current.depth,
        url: current.url,
        status: page.status,
        finalUrl: page.finalUrl,
        length: page.html.length,
        blockedByChallenge: isCloudflare,
        m3u8Found: m3u8Links.length,
        nextUrlsFound: nextUrls.slice(0, 5),
        // يطبع جزء صغير من الصفحة فقط إذا ما لقى لا m3u8 ولا iframe حتى نعرف شنو بداخلها
        snippet:
          m3u8Links.length === 0 && nextUrls.length === 0
            ? page.html.replace(/\s+/g, " ").slice(0, 350)
            : undefined,
      });

      if (m3u8Links.length > 0) {
        return {
          success: true,
          hlsUrl: m3u8Links[0],
          allUrls: m3u8Links,
          referer: `${new URL(page.finalUrl).origin}/`,
          userAgent: DEFAULT_UA,
          trace,
        };
      }

      if (isCloudflare) continue;

      for (const nextUrl of nextUrls) {
        if (!visited.has(nextUrl)) {
          queue.push({
            url: nextUrl,
            referer: `${new URL(page.finalUrl).origin}/`,
            depth: current.depth + 1,
          });
        }
      }
    } catch (err) {
      trace.push({
        depth: current.depth,
        url: current.url,
        error: err.name === "AbortError" ? "timeout" : err.message,
      });
    }
  }

  return {
    success: false,
    hlsUrl: null,
    error: "No direct m3u8 found in HTML/iframe chain",
    trace,
  };
}
