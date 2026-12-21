import { scrapeCustomHls } from "../lib/scraper.js";
import { buildEmbedUrls, parseStreamId } from "../lib/sources.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "*");
  // وقت الفحص نخليها no-store، وبس يشتغل كل شي ترجعها "public, max-age=1800"
  res.setHeader("Cache-Control", "no-store");

  const { type, id } = req.query;
  if (!type || !id) {
    return res.status(400).json({ streams: [], err: "missing type or id" });
  }

  const parsed = parseStreamId(id);
  if (!parsed || type !== parsed.type) {
    return res.status(200).json({ streams: [] });
  }

  const streams = [];
  const result = await scrapeCustomHls({
    type: parsed.type,
    imdbId: parsed.imdbId,
    season: parsed.season,
    episode: parsed.episode,
  });

  if (result.success && result.hlsUrl) {
    streams.push({
      name: "VidSrc",
      title: "Custom HLS · direct",
      url: result.hlsUrl,
      behaviorHints: {
        notWebReady: false,
        proxyHeaders: {
          request: {
            Referer: result.referer,
            "User-Agent": result.userAgent,
          },
        },
      },
    });
  }

  // روابط المتصفح تبقى كاحتياط
  for (const { name, url } of buildEmbedUrls(parsed)) {
    streams.push({
      name: "VidSrc",
      title: `${name}\nOpens in browser`,
      externalUrl: url,
      behaviorHints: { notWebReady: true },
    });
  }

  return res.status(200).json({
    debug: {
      success: result.success,
      error: result.error || null,
      trace: result.trace,
    },
    streams,
  });
}
