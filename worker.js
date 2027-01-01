const ALLOWED_APPS = new Set(["store", "learning", "dorm", "radio", "tv", "calculator"]);
const APP_ALIASES = {
  calc: "calculator",
};
const TV_PULSE_KV_KEY = "tv_pulse:global";
const TV_PULSE_MIN_SEC = 10;
const TV_PULSE_MAX_SEC = 40;
const APK_CACHE_TTL_SEC = 3600;

const ENGLISH_LANGS = new Set(["lo", "th", "vi", "en"]);
const ENGLISH_TOPICS = [
  "daily conversation travel",
  "everyday life shopping food",
  "daily routine home family",
  "workplace communication",
  "health dining directions",
];
const DEFAULT_GEMINI_MODELS = [
  "gemini-2.5-flash",
  "gemini-3-flash-preview",
];

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Admin-Token, Range",
  "Access-Control-Expose-Headers": "Content-Disposition, Content-Length, Content-Type, X-TTS-Source, X-Pack-Refreshed",
};
const MIME_MAP = {
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".html": "text/html; charset=utf-8",
};

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);

    try {
      if (url.pathname === "/api/gas" && (request.method === "GET" || request.method === "POST")) {
        return handleGasProxy(request, url, env);
      }

      if (url.pathname === "/api/tts" && (request.method === "GET" || request.method === "HEAD")) {
        return handleTtsProxy(request, url);
      }

      if (url.pathname === "/api/download-apk" && (request.method === "GET" || request.method === "HEAD")) {
        return handleDownloadApk(request, url, ctx);
      }

      if (url.pathname === "/api/tv-pulse" && request.method === "GET") {
        const pulse = await getOrAdvanceTvPulse(env, false);
        return jsonOk({ ...pulse, serverNowMs: Date.now() });
      }

      if (url.pathname === "/api/english-pack" && request.method === "GET") {
        return handleGetEnglishPack(url, env);
      }

      if (url.pathname === "/api/translate" && request.method === "POST") {
        return handleBatchTranslate(request, env);
      }

      if (
        (url.pathname === "/api/english-tutor" || url.pathname === "/api/ai-tutor") &&
        request.method === "POST"
      ) {
        return handleEnglishTutor(request, env);
      }

      if (url.pathname === "/api/items" && request.method === "GET") {
        const app = normalizeApp(url.searchParams.get("app"));
        if (!ALLOWED_APPS.has(app)) return jsonErr("Invalid or unsupported app", 400);
        const items = await getAppItems(env, app);
        return jsonOk({ app, count: items.length, items });
      }

      if (url.pathname.startsWith("/api/")) {
        if (!isAuthorizedAdmin(request, env)) {
          return jsonErr("Unauthorized: Admin token required", 401);
        }
        if (url.pathname === "/api/english-pack/generate" && request.method === "POST") {
          const dateStr = normalizePackDate(url.searchParams.get("date"));
          const lang = normalizeEnglishLang(url.searchParams.get("lang"));
          const topic = normalizeTopic(url.searchParams.get("topic"), dateStr);
          const pack = await buildAndCacheEnglishPack(env, dateStr, lang, true, topic);
          return jsonOk(pack, 200);
        }
        return handleAdminApi(request, url, env);
      }

      return serveStaticAsset(request, url, env);
    } catch (err) {
      console.error("[worker]", err);
      return jsonErr(err?.message || "Internal Server Error", 500);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      (async () => {
        const pulse = await getOrAdvanceTvPulse(env, true);
        if (env.FIREBASE_SERVICE_ACCOUNT_JSON && env.FIREBASE_PROJECT_ID) {
          await syncPulseToFirestore(env, pulse).catch((err) => {
            console.error("Firestore pulse sync failed:", err);
          });
        }

        const now = new Date(event?.scheduledTime || Date.now());
        const isDailyUtcMidnight = now.getUTCHours() === 0 && now.getUTCMinutes() === 0;
        const dateStr = now.toISOString().slice(0, 10);
        if (isDailyUtcMidnight) {
          for (const lang of ENGLISH_LANGS) {
            await buildAndCacheEnglishPack(env, dateStr, lang, false, "daily conversation travel").catch((err) => {
              console.error(`English pack sync failed (${lang}):`, err);
            });
          }
        }
      })()
    );
  },
};

function getGasExecUrl(env) {
  return String(env?.GAS_EXEC_URL || "").trim();
}

async function callGasUpstream(env, queryObj = null, postBody = null) {
  const baseUrl = getGasExecUrl(env);
  if (!baseUrl) {
    return { ok: false, status: 503, data: { ok: false, error: "GAS_EXEC_URL is not configured" } };
  }

  const target = new URL(baseUrl);
  if (queryObj) {
    for (const [k, v] of Object.entries(queryObj)) {
      if (v !== undefined && v !== null && String(v) !== "") {
        target.searchParams.set(k, String(v));
      }
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(
      target.toString(),
      postBody
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(postBody),
            redirect: "follow",
            signal: controller.signal,
          }
        : {
            method: "GET",
            redirect: "follow",
            signal: controller.signal,
          }
    );
    clearTimeout(timer);
    const rawText = await res.text();
    try {
      const data = JSON.parse(rawText);
      return { ok: res.ok && data?.ok !== false, status: res.status || 200, data };
    } catch {
      return {
        ok: false,
        status: 502,
        data: { ok: false, error: "Invalid JSON from Apps Script", raw: rawText.slice(0, 240) },
      };
    }
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, status: 502, data: { ok: false, error: err?.message || "GAS fetch failed" } };
  }
}

async function handleGasProxy(request, url, env) {
  if (request.method === "GET") {
    const query = Object.fromEntries(url.searchParams.entries());
    const result = await callGasUpstream(env, query, null);
    return jsonOk(result.data, result.status);
  }

  const body = await parseJsonBody(request);
  if (!body) return jsonErr("Invalid JSON body", 400);
  const result = await callGasUpstream(env, null, body);
  return jsonOk(result.data, result.status);
}

function hashText(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function sanitizeTtsText(raw) {
  return String(raw || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

async function handleTtsProxy(request, url) {
  const q = sanitizeTtsText(url.searchParams.get("q") || "");
  const slow = url.searchParams.get("slow") === "1" ? "0.6" : "1";
  const tl = /^[a-z]{2}(-[A-Z]{2})?$/.test(url.searchParams.get("tl") || "")
    ? url.searchParams.get("tl")
    : "en";

  if (!q) return jsonErr("Missing q", 400);

  const endpoints = [
    `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(tl)}&ttsspeed=${slow}&q=${encodeURIComponent(q)}`,
    `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=gtx&tl=${encodeURIComponent(tl)}&ttsspeed=${slow}&q=${encodeURIComponent(q)}`,
  ];

  let lastStatus = 502;
  let lastMsg = "upstream error";

  for (const ttsUrl of endpoints) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);

    try {
      const res = await fetch(ttsUrl, {
        signal: controller.signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
          "Referer": "https://translate.google.com/",
          "Accept": "audio/mpeg,audio/*,*/*",
        },
      });
      clearTimeout(timer);

      const contentType = (res.headers.get("content-type") || "").toLowerCase();
      if (!res.ok || !res.body || (!contentType.includes("audio") && !contentType.includes("octet-stream"))) {
        lastStatus = res.status || 502;
        lastMsg = `TTS upstream ${res.status} (${contentType || "no-audio"})`;
        continue;
      }

      const headers = {
        ...CORS_HEADERS,
        "Content-Type": "audio/mpeg",
        "Cache-Control": "public, max-age=86400",
        "Accept-Ranges": "bytes",
        "X-TTS-Source": ttsUrl.includes("googleapis.com") ? "gtx" : "tw-ob",
      };

      if (request.method === "HEAD") {
        return new Response(null, { status: 200, headers });
      }

      return new Response(res.body, { status: 200, headers });
    } catch (err) {
      clearTimeout(timer);
      lastMsg = `TTS timeout/error: ${err?.message || "upstream error"}`;
    }
  }

  console.error("[tts]", lastStatus, lastMsg, q);
  return jsonErr(lastMsg, 502);
}

function requireStorage(env) {
  if (!env?.DB && !env?.APPS_KV) {
    throw new Error("Neither D1 binding DB nor KV binding APPS_KV is configured");
  }
}

async function kvGet(env, key) {
  const nowSec = Math.floor(Date.now() / 1000);
  if (env?.DB) {
    try {
      const row = await env.DB
        .prepare("SELECT v, expires_at FROM kv_store WHERE k = ?1")
        .bind(key)
        .first();
      if (row) {
        if (!row.expires_at || row.expires_at > nowSec) return row.v;
        await env.DB.prepare("DELETE FROM kv_store WHERE k = ?1").bind(key).run().catch(() => {});
      }
    } catch (err) {
      console.error("[d1:get]", key, err);
    }
  }
  if (env?.APPS_KV) {
    return env.APPS_KV.get(key);
  }
  return null;
}

async function kvPut(env, key, value, opts = {}) {
  const ttlSec = Number(opts?.expirationTtl || 0);
  const expiresAt = ttlSec > 0 ? Math.floor(Date.now() / 1000) + ttlSec : null;

  if (env?.DB) {
    await env.DB
      .prepare(
        `INSERT INTO kv_store (k, v, expires_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(k) DO UPDATE SET v = excluded.v, expires_at = excluded.expires_at`
      )
      .bind(key, String(value), expiresAt)
      .run();
    return;
  }

  if (env?.APPS_KV) {
    await env.APPS_KV.put(key, String(value), opts);
    return;
  }

  requireStorage(env);
}

function normalizePackDate(raw) {
  const s = String(raw || "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : new Date().toISOString().slice(0, 10);
}

function normalizeEnglishLang(raw) {
  const k = String(raw || "lo").trim().toLowerCase();
  return ENGLISH_LANGS.has(k) ? k : "lo";
}

function normalizeTopic(raw, dateStr) {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "daily") return "daily conversation travel";
  if (s) return s.slice(0, 60);
  const dayNum = Math.floor(new Date(`${dateStr}T00:00:00Z`).getTime() / 86400000);
  return ENGLISH_TOPICS[((dayNum % ENGLISH_TOPICS.length) + ENGLISH_TOPICS.length) % ENGLISH_TOPICS.length];
}

function englishPackKey(dateStr, lang, topic) {
  const slug = String(topic || "daily").toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 24);
  return `english_pack_v5:${dateStr}:${lang}:${slug}`;
}

function buildQueryVariants(query) {
  const base = String(query || "").trim().toLowerCase();
  const presets = {
    receipt: ["paper receipt", "shopping invoice", "supermarket"],
    errand: ["grocery shopping", "shopping basket", "running errands"],
    affordable: ["price tag", "sale discount", "shopping"],
    convenient: ["convenience store", "mini market", "shop"],
    apologize: ["sorry", "handshake", "conversation"],
  };
  if (presets[base]) return presets[base];
  const firstWord = base.split(/\s+/)[0];
  return Array.from(new Set([base, firstWord, `${firstWord} photo`].filter(Boolean)));
}

async function fetchPexelsImage(query, usedUrls, apiKey) {
  const url = `https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&per_page=8&orientation=landscape`;
  const res = await fetch(url, {
    headers: { Authorization: apiKey, "User-Agent": "multi-app-api/1.0" },
  });
  if (!res.ok) return "";
  const data = await res.json().catch(() => null);
  const photos = Array.isArray(data?.photos) ? data.photos : [];
  for (const p of photos) {
    const src = String(p?.src?.large || p?.src?.medium || "").trim();
    if (/^https?:\/\//i.test(src) && !usedUrls.has(src)) {
      return src;
    }
  }
  return "";
}

async function fetchWikimediaImage(query, usedUrls) {
  const apiUrl =
    `https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*` +
    `&generator=search&gsrnamespace=6&gsrlimit=8&gsrsearch=${encodeURIComponent(query)}` +
    `&prop=imageinfo&iiprop=url&iiurlwidth=800`;
  const res = await fetch(apiUrl, {
    headers: { "User-Agent": "multi-app-api/1.0 (contact@example.com)" },
  });
  if (!res.ok) return "";
  const data = await res.json().catch(() => null);
  const pages = data?.query?.pages ? Object.values(data.query.pages) : [];
  for (const page of pages) {
    const info = page?.imageinfo?.[0];
    const imgUrl = String(info?.thumburl || info?.url || "").trim();
    if (/^https?:\/\//i.test(imgUrl) && !/\.(svg|pdf|ogv|webm)$/i.test(imgUrl) && !usedUrls.has(imgUrl)) {
      return imgUrl;
    }
  }
  return "";
}

async function fetchExternalImageForQuery(query, usedUrls, env) {
  const variants = buildQueryVariants(query);
  if (!variants.length) return "";

  for (const q of variants) {
    if (env?.PEXELS_API_KEY) {
      try {
        const pexelsUrl = await fetchPexelsImage(q, usedUrls, String(env.PEXELS_API_KEY).trim());
        if (pexelsUrl) {
          usedUrls.add(pexelsUrl);
          return pexelsUrl;
        }
      } catch {}
    }

    try {
      const wikiUrl = await fetchWikimediaImage(q, usedUrls);
      if (wikiUrl) {
        usedUrls.add(wikiUrl);
        return wikiUrl;
      }
    } catch {}
  }

  return "";
}

async function enrichSectionWithExternalImages(arr, queryBuilder, env) {
  const list = Array.isArray(arr) ? arr : [];
  const usedUrls = new Set();
  const out = [];

  for (let i = 0; i < list.length; i++) {
    const row = list[i];
    const existing = typeof row?.image === "string" ? row.image.trim() : "";
    if (/^https?:\/\//i.test(existing) && !usedUrls.has(existing)) {
      usedUrls.add(existing);
      out.push({ ...row, image: existing });
      continue;
    }
    const query = queryBuilder(row, i);
    const fetched = await fetchExternalImageForQuery(query, usedUrls, env);
    out.push({ ...row, image: fetched || "" });
  }

  return out;
}

async function enrichPackWithExternalImages(pack, env) {
  const [words, lessons, quiz, phrasebook] = await Promise.all([
    enrichSectionWithExternalImages(pack.words, (r) => r?.en || r?.trans?.en || "", env),
    enrichSectionWithExternalImages(pack.lessons, (r) => r?.en || r?.category || "", env),
    enrichSectionWithExternalImages(pack.quiz, (r) => r?.answer || r?.prompt || "", env),
    enrichSectionWithExternalImages(pack.phrasebook, (r) => r?.en || r?.category || "", env),
  ]);

  return {
    ...pack,
    words,
    dailyWords: words,
    lessons,
    quiz,
    phrasebook,
  };
}

async function handleGetEnglishPack(url, env) {
  requireStorage(env);
  const dateStr = normalizePackDate(url.searchParams.get("date"));
  const lang = normalizeEnglishLang(url.searchParams.get("lang"));
  const topic = normalizeTopic(url.searchParams.get("topic"), dateStr);
  const force = url.searchParams.get("refresh") === "1";
  const seedNum = Number(url.searchParams.get("seed") || 0) || 0;
  const key = englishPackKey(dateStr, lang, topic);

  if (!force) {
    const cached = await kvGet(env, key);
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        if (!parsed.dailyWords && Array.isArray(parsed.words)) {
          parsed.dailyWords = parsed.words;
        }
        return new Response(JSON.stringify(parsed), {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "public, max-age=3600, s-maxage=3600",
          },
        });
      } catch {
        return new Response(cached, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "public, max-age=3600, s-maxage=3600",
          },
        });
      }
    }
  }

  if (getGasExecUrl(env)) {
    const gasRes = await callGasUpstream(env, { action: "pack", lang, date: dateStr }, null);
    if (gasRes.ok && (Array.isArray(gasRes.data?.items) || Array.isArray(gasRes.data?.dailyWords))) {
      const gasPack = {
        date: dateStr,
        lang,
        topic,
        source: "google-apps-script",
        words: gasRes.data.dailyWords || gasRes.data.items || [],
        dailyWords: gasRes.data.dailyWords || gasRes.data.items || [],
        items: gasRes.data.items || [],
      };
      await kvPut(env, key, JSON.stringify(gasPack), { expirationTtl: 60 * 30 }).catch(() => {});
      return jsonOk(gasPack, 200);
    }
  }

  const pack = await buildAndCacheEnglishPack(env, dateStr, lang, force, topic, seedNum);
  return new Response(JSON.stringify(pack), {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": force ? "no-store" : "public, max-age=600",
      ...(force ? { "X-Pack-Refreshed": "1" } : {}),
    },
  });
}

function getGeminiModelCandidates(env) {
  const mappedEnv = env?.GEMINI_MODEL
    ? String(env.GEMINI_MODEL).trim().replace("gemini-3.5-flash-lite", "gemini-2.5-flash")
    : "";
  return Array.from(new Set([...(mappedEnv ? [mappedEnv] : []), ...DEFAULT_GEMINI_MODELS].filter(Boolean)));
}

async function handleBatchTranslate(request, env) {
  const body = await parseJsonBody(request);
  if (!body) return jsonErr("Invalid JSON body", 400);

  const lang = normalizeEnglishLang(body.lang || body.targetLang);
  const items = Array.isArray(body.items)
    ? body.items.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 40)
    : [];

  if (!items.length) return jsonOk({ lang, translations: {} });
  if (lang === "en") {
    return jsonOk({ lang, translations: Object.fromEntries(items.map((x) => [x, x])) });
  }

  const hasStorage = Boolean(env?.DB || env?.APPS_KV);
  const translations = {};
  const missing = [];

  for (const text of items) {
    const cacheKey = `tr_v1:${lang}:${hashText(text.toLowerCase())}`;
    if (hasStorage) {
      const cached = await kvGet(env, cacheKey).catch(() => null);
      if (cached) {
        translations[text] = cached;
        continue;
      }
    }
    missing.push(text);
  }

  if (missing.length) {
    const apiKey = String(env.GEMINI_API_KEY || "").trim();
    if (apiKey) {
      const langNames = { lo: "Lao", th: "Thai", vi: "Vietnamese", en: "English" };
      const targetName = langNames[lang] || "Lao";
      const prompt = [
        `Translate each English string in this JSON array into concise natural ${targetName}.`,
        "Return ONLY a JSON array of strings in the exact same order. No markdown.",
        JSON.stringify(missing),
      ].join("\n");

      for (const model of getGeminiModelCandidates(env)) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12000);
        try {
          const res = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: { responseMimeType: "application/json" },
              }),
              signal: controller.signal,
            }
          );
          clearTimeout(timer);
          if (!res.ok) continue;
          const data = await res.json();
          const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
          const parsed = parseGeminiJson(rawText);
          if (Array.isArray(parsed) && parsed.length === missing.length) {
            await Promise.all(
              missing.map(async (src, i) => {
                const val = String(parsed[i] || "").trim();
                if (!val) return;
                translations[src] = val;
                if (hasStorage) {
                  await kvPut(env, `tr_v1:${lang}:${hashText(src.toLowerCase())}`, val, {
                    expirationTtl: 60 * 60 * 24 * 7,
                  }).catch(() => {});
                }
              })
            );
            break;
          }
        } catch {
          clearTimeout(timer);
        }
      }
    }
  }

  const stillMissing = missing.filter((src) => !translations[src]);
  if (stillMissing.length) {
    for (const src of stillMissing.slice(0, 20)) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      try {
        const gUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=${encodeURIComponent(lang)}&dt=t&q=${encodeURIComponent(src)}`;
        const r = await fetch(gUrl, { signal: controller.signal });
        clearTimeout(timer);
        if (!r.ok) continue;
        const j = await r.json();
        const txt = Array.isArray(j?.[0]) ? j[0].map((row) => row?.[0] || "").join("") : "";
        if (txt.trim()) {
          translations[src] = txt.trim();
          if (hasStorage) {
            await kvPut(env, `tr_v1:${lang}:${hashText(src.toLowerCase())}`, txt.trim(), {
              expirationTtl: 60 * 60 * 24 * 7,
            }).catch(() => {});
          }
        }
      } catch {
        clearTimeout(timer);
      }
    }
  }

  return jsonOk({ lang, translations });
}

async function handleEnglishTutor(request, env) {
  const body = await parseJsonBody(request);
  if (!body) return jsonErr("Invalid JSON body", 400);

  const prompt = String(body.prompt || "").trim() || "Give me a daily English speaking tip.";
  const lang = normalizeEnglishLang(body.lang);
  const customInstruction =
    typeof body.systemInstruction === "string" ? body.systemInstruction.trim().slice(0, 600) : "";
  const apiKey = String(env.GEMINI_API_KEY || "").trim();

  if (!apiKey) {
    return jsonErr("GEMINI_API_KEY is not configured on Worker", 503);
  }

  const models = getGeminiModelCandidates(env);

  const instruction = [
    "You are Vong English Tutor. Respond concisely and practically for everyday English learning.",
    `Primary explanation language: ${lang} (lo=Lao, th=Thai, vi=Vietnamese, en=English).`,
    "Include IPA pronunciation when giving English examples.",
    customInstruction,
  ]
    .filter(Boolean)
    .join(" ");

  let lastError = "Gemini tutor request failed";

  for (const model of models) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: instruction }] },
            contents: [{ parts: [{ text: prompt }] }],
          }),
          signal: controller.signal,
        }
      );
      clearTimeout(timer);

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        lastError = `${model} HTTP ${res.status}: ${errText.slice(0, 180)}`;
        continue;
      }

      const data = await res.json();
      const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "";
      if (reply) {
        return jsonOk({ reply, text: reply, model, lang });
      }
      lastError = `${model} returned empty text`;
    } catch (err) {
      clearTimeout(timer);
      lastError = `${model}: ${err?.message || "network error"}`;
    }
  }

  console.error("[ai-tutor]", lastError);
  return jsonErr(lastError, 502);
}

async function fetchDatamuseWords(topic, dateStr, seedNum = 0) {
  const dayNum = Math.floor(new Date(`${dateStr}T00:00:00Z`).getTime() / 86400000) + seedNum * 13;
  try {
    const res = await fetch(
      `https://api.datamuse.com/words?topics=${encodeURIComponent(topic)}&max=80`,
      { headers: { "User-Agent": "multi-app-api/1.0" } }
    );
    if (!res.ok) throw new Error(`Datamuse ${res.status}`);
    const data = await res.json();
    const list = (Array.isArray(data) ? data : [])
      .map((x) => String(x.word || "").trim().toLowerCase())
      .filter((w) => /^[a-z]{3,15}$/.test(w));

    const picked = [];
    for (let i = 0; i < 20; i++) {
      picked.push(list.length ? list[(dayNum * 7 + i * 3) % list.length] : `word${i + 1}`);
    }
    const unique = Array.from(new Set(picked));
    while (unique.length < 20 && list.length) {
      const candidate = list[(dayNum + unique.length * 5) % list.length];
      if (!unique.includes(candidate)) unique.push(candidate);
      else break;
    }
    return unique.slice(0, 20);
  } catch {
    return [
      "schedule", "commute", "receipt", "errand", "affordable", "convenient", "apologize", "recommend",
      "deadline", "hydrate", "neighbor", "borrow", "return", "forecast", "crowded", "patient",
      "decision", "improve", "reminder", "grateful",
    ];
  }
}

async function fetchDictionaryExamples(words) {
  const map = new Map();
  const slice = words.slice(0, 20);
  let cursor = 0;
  const worker = async () => {
    while (cursor < slice.length) {
      const w = slice[cursor++];
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      try {
        const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(w)}`, {
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (!res.ok) continue;
        const json = await res.json();
        const entry = Array.isArray(json) ? json[0] : null;
        const ipa = entry?.phonetic || entry?.phonetics?.find((p) => p?.text)?.text || "";
        let example = "";
        for (const m of entry?.meanings || []) {
          for (const d of m?.definitions || []) {
            if (d?.example) {
              example = String(d.example).trim();
              break;
            }
          }
          if (example) break;
        }
        map.set(w, { ipa, example });
      } catch {
        clearTimeout(timer);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(5, slice.length) }, worker));
  return map;
}

function buildFallbackEnglishPack(dateStr, lang, topic, seedWords, dictMap = new Map()) {
  const words = seedWords.slice(0, 20).map((en, i) => {
    const info = dictMap.get(en) || {};
    return {
      id: `dw-${dateStr}-${i + 1}`,
      en,
      ipa: info.ipa || "",
      category: "Daily Life",
      trans: { en, [lang]: en },
    };
  });

  const lessons = words.slice(0, 6).map((w, i) => {
    const info = dictMap.get(w.en) || {};
    return {
      id: `l-${dateStr}-${i + 1}`,
      category: "Daily Life",
      en: info.example || `I use "${w.en}" in my daily routine.`,
      ipa: w.ipa || "",
      trans: `${w.en} (${topic})`,
      note: `Everyday word #${i + 1}: ${w.en}`,
    };
  });

  const quiz = Array.from({ length: 20 }, (_, i) => {
    const target = words[i % words.length];
    const distractors = words.filter((w) => w.en !== target.en).slice(0, 3).map((w) => w.en);
    return {
      id: `q-${dateStr}-${i + 1}`,
      type: i % 2 === 0 ? "meaning" : "listening",
      category: "Daily Life",
      prompt: `Select the word for: ${target.en}`,
      answer: target.en,
      options: [target.en, ...distractors],
    };
  });

  const phrasebook = words.map((w, i) => {
    const info = dictMap.get(w.en) || {};
    return {
      id: `pb-${dateStr}-${i + 1}`,
      category: "Daily Life",
      en: info.example || `Could we ${w.en} this before noon?`,
      trans: w.en,
    };
  });

  return {
    date: dateStr,
    lang,
    topic,
    source: "Datamuse + DictionaryAPI + Worker",
    words,
    dailyWords: words,
    lessons,
    quiz,
    phrasebook,
  };
}

function parseGeminiJson(rawText) {
  if (!rawText) return null;
  const cleaned = String(rawText)
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

async function generatePackWithGemini(env, dateStr, lang, topic, seedWords) {
  const apiKey = String(env.GEMINI_API_KEY || "").trim();
  if (!apiKey) return { pack: null, error: "GEMINI_API_KEY is missing" };

  const models = getGeminiModelCandidates(env);

  const prompt = [
    `Return JSON only (no markdown). Date=${dateStr}, topic="${topic}", primaryLang="${lang}".`,
    `Focus strictly on everyday life vocabulary, lessons, and practical phrases. Use these 20 English words: ${seedWords.join(", ")}.`,
    'Schema: {"words":[{"id":"w1","en":"","ipa":"","category":"Daily Life","trans":{"lo":"","th":"","vi":"","en":""}}] (20 items),',
    '"lessons":[{"id":"l1","category":"Daily Life","en":"","ipa":"","trans":"","note":""}] (6 items),',
    '"quiz":[{"id":"q1","type":"meaning","category":"Daily Life","prompt":"","answer":"","options":["","","",""]}] (20 items),',
    '"phrasebook":[{"id":"p1","category":"Daily Life","en":"","trans":""}] (20 items)}',
  ].join(" ");

  let lastError = "Gemini request failed";

  for (const model of models) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14000);
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: "application/json" },
          }),
          signal: controller.signal,
        }
      );
      clearTimeout(timer);

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        lastError = `${model} HTTP ${res.status}: ${errText.slice(0, 180)}`;
        continue;
      }

      const data = await res.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      const parsed = parseGeminiJson(rawText);
      if (Array.isArray(parsed?.words) && parsed.words.length >= 20) {
        return { pack: parsed, model, error: null };
      }
      lastError = `${model} returned invalid words schema`;
    } catch (err) {
      clearTimeout(timer);
      lastError = `${model}: ${err?.message || "network error"}`;
    }
  }

  console.error("[english-pack]", lastError);
  return { pack: null, error: lastError };
}

async function buildAndCacheEnglishPack(env, dateStr, lang, force, topicOverride = "", seedNum = 0) {
  requireStorage(env);
  const topic = normalizeTopic(topicOverride, dateStr);
  const key = englishPackKey(dateStr, lang, topic);

  if (!force) {
    const existing = await kvGet(env, key);
    if (existing) {
      try {
        const parsed = JSON.parse(existing);
        if (!parsed.dailyWords && Array.isArray(parsed.words)) parsed.dailyWords = parsed.words;
        return parsed;
      } catch {}
    }
  }

  const seedWords = await fetchDatamuseWords(topic, dateStr, seedNum);
  const [dictMap, geminiResult] = await Promise.all([
    fetchDictionaryExamples(seedWords),
    generatePackWithGemini(env, dateStr, lang, topic, seedWords),
  ]);

  const fallback = buildFallbackEnglishPack(dateStr, lang, topic, seedWords, dictMap);

  let pack = fallback;
  if (geminiResult.pack) {
    const parsed = geminiResult.pack;
    pack = {
      date: dateStr,
      lang,
      topic,
      source: `Datamuse + DictionaryAPI + Gemini (${geminiResult.model})`,
      words: parsed.words.slice(0, 20),
      lessons: Array.isArray(parsed.lessons) && parsed.lessons.length ? parsed.lessons : fallback.lessons,
      quiz: Array.isArray(parsed.quiz) && parsed.quiz.length >= 20 ? parsed.quiz.slice(0, 20) : fallback.quiz,
      phrasebook:
        Array.isArray(parsed.phrasebook) && parsed.phrasebook.length
          ? parsed.phrasebook.slice(0, 20)
          : fallback.phrasebook,
    };
  } else {
    pack = {
      ...fallback,
      geminiWarning: geminiResult.error,
    };
  }

  pack = await enrichPackWithExternalImages(pack, env);
  const hasAnyImage = (pack.words || []).some((w) => /^https?:\/\//i.test(String(w?.image || "")));
  await kvPut(env, key, JSON.stringify(pack), { expirationTtl: hasAnyImage ? 60 * 60 * 48 : 60 * 10 });
  return pack;
}

async function handleDownloadApk(request, url, ctx) {
  const fileId = sanitizeDriveId(url.searchParams.get("id") || "");
  if (!fileId) {
    return jsonErr("Missing or invalid Google Drive file id", 400);
  }

  const fileName = sanitizeFileName(url.searchParams.get("name") || `${fileId}.apk`, `${fileId}.apk`);
  const cache = caches.default;
  const cacheKey = new Request(
    `${url.origin}/api/download-apk?id=${encodeURIComponent(fileId)}&name=${encodeURIComponent(fileName)}`,
    { method: "GET" }
  );

  if (request.method === "GET") {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return withApkHeaders(cached, fileName, false);
    }
  }

  const driveUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download`;
  let upstream = await fetch(driveUrl, {
    headers: { "User-Agent": "Mozilla/5.0", Accept: "*/*" },
    redirect: "follow",
  });

  const contentType = upstream.headers.get("content-type") || "";
  if (upstream.ok && contentType.includes("text/html")) {
    const html = await upstream.text();
    const confirmedUrl = extractConfirmDownloadUrl(html, fileId);
    if (!confirmedUrl) {
      return jsonErr("Google Drive returned HTML instead of APK. Check sharing permissions.", 502);
    }
    const cookieHeader = extractCookieHeader(upstream.headers);
    upstream = await fetch(confirmedUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0",
        Accept: "*/*",
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
      redirect: "follow",
    });
  }

  if (!upstream.ok || !upstream.body) {
    return jsonErr(`Upstream download failed (${upstream.status})`, 502);
  }

  const res = withApkHeaders(upstream, fileName, true);
  if (request.method === "GET" && ctx?.waitUntil) {
    ctx.waitUntil(cache.put(cacheKey, res.clone()));
  }

  return request.method === "HEAD"
    ? new Response(null, { status: res.status, headers: res.headers })
    : res;
}

function withApkHeaders(upstreamRes, fileName, includeCacheControl) {
  const headers = new Headers(upstreamRes.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    headers.set(k, v);
  }
  headers.set("Content-Type", "application/vnd.android.package-archive");
  headers.set(
    "Content-Disposition",
    `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
  );
  headers.set("X-Content-Type-Options", "nosniff");
  if (includeCacheControl) {
    headers.set("Cache-Control", `public, max-age=${APK_CACHE_TTL_SEC}`);
  }
  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    statusText: upstreamRes.statusText,
    headers,
  });
}

function sanitizeDriveId(id) {
  const cleaned = String(id).trim();
  return /^[a-zA-Z0-9_-]{10,100}$/.test(cleaned) ? cleaned : "";
}

function sanitizeFileName(name, fallback) {
  const base = String(name).replace(/[\\/:*?"<>|\r\n]+/g, "_").trim();
  if (!base) return fallback;
  return base.toLowerCase().endsWith(".apk") ? base : `${base}.apk`;
}

function extractCookieHeader(headers) {
  if (typeof headers.getSetCookie === "function") {
    const cookies = headers.getSetCookie();
    if (cookies.length) return cookies.map((c) => c.split(";")[0]).join("; ");
  }
  const raw = headers.get("set-cookie") || "";
  if (!raw) return "";
  return raw
    .split(/,(?=\s*[^;=]+=[^;=]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

function extractConfirmDownloadUrl(html, fileId) {
  const actionMatch = html.match(/action="([^"]+)"/i);
  const confirmMatch =
    html.match(/name="confirm"\s+value="([^"]+)"/i) || html.match(/confirm=([a-zA-Z0-9_-]+)/i);
  const uuidMatch = html.match(/name="uuid"\s+value="([^"]+)"/i);

  if (actionMatch && confirmMatch) {
    const actionUrl = actionMatch[1].replace(/&amp;/g, "&");
    try {
      const u = new URL(actionUrl);
      u.searchParams.set("id", fileId);
      u.searchParams.set("confirm", confirmMatch[1]);
      if (uuidMatch) u.searchParams.set("uuid", uuidMatch[1]);
      return u.toString();
    } catch (_) {}
  }

  if (confirmMatch) {
    return `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=${encodeURIComponent(confirmMatch[1])}`;
  }
  return "";
}

async function handleAdminApi(request, url, env) {
  const queryApp = normalizeApp(url.searchParams.get("app"));

  if (url.pathname === "/api/items" && request.method === "POST") {
    const body = await parseJsonBody(request);
    if (!body) return jsonErr("Invalid JSON body", 400);

    const app = normalizeApp(body.app ?? queryApp);
    if (!ALLOWED_APPS.has(app)) return jsonErr("Invalid or unsupported app", 400);

    const title = String(body.title ?? "").trim();
    if (!title) return jsonErr("Title is required", 400);

    const now = new Date().toISOString();
    const genre = body.genre !== undefined ? String(body.genre).trim() : "";
    const item = {
      id: crypto.randomUUID(),
      app,
      title,
      detail: String(body.detail ?? "").trim(),
      ...(genre ? { genre } : {}),
      createdAt: now,
      updatedAt: now,
    };

    const items = await getAppItems(env, app);
    items.unshift(item);
    await saveAppItems(env, app, items);
    return jsonOk({ message: "Created", item }, 201);
  }

  const match = url.pathname.match(/^\/api\/items\/([^/]+)$/);
  if (!match) return jsonErr("Endpoint not found", 404);
  const id = decodeURIComponent(match[1]).trim();

  if (request.method === "PUT") {
    const body = await parseJsonBody(request);
    if (!body) return jsonErr("Invalid JSON body", 400);

    const app = normalizeApp(body.app ?? queryApp);
    if (!ALLOWED_APPS.has(app)) return jsonErr("Invalid or unsupported app", 400);

    const items = await getAppItems(env, app);
    const idx = items.findIndex((it) => it.id === id);
    if (idx === -1) return jsonErr("Item not found", 404);

    const cur = items[idx];
    const title = body.title !== undefined ? String(body.title).trim() : cur.title;
    if (!title) return jsonErr("Title cannot be empty", 400);

    const genre = body.genre !== undefined ? String(body.genre).trim() : cur.genre;
    const updated = {
      ...cur,
      title,
      detail: body.detail !== undefined ? String(body.detail).trim() : cur.detail,
      ...(genre ? { genre } : {}),
      updatedAt: new Date().toISOString(),
    };

    items[idx] = updated;
    await saveAppItems(env, app, items);
    return jsonOk({ message: "Updated", item: updated });
  }

  if (request.method === "DELETE") {
    if (!ALLOWED_APPS.has(queryApp)) return jsonErr("Invalid or unsupported app", 400);
    const items = await getAppItems(env, queryApp);
    const next = items.filter((it) => it.id !== id);
    if (next.length === items.length) return jsonErr("Item not found", 404);
    await saveAppItems(env, queryApp, next);
    return jsonOk({ message: "Deleted", id, app: queryApp });
  }

  return jsonErr("Endpoint not found", 404);
}

async function serveStaticAsset(request, url, env) {
  if (!env.ASSETS) return jsonErr("Endpoint not found", 404);

  const assetRes = await env.ASSETS.fetch(request);
  if (!assetRes || assetRes.status === 404) return jsonErr("Endpoint not found", 404);

  const headers = new Headers(assetRes.headers);
  const path = decodeURIComponent(url.pathname).toLowerCase();
  const ext = Object.keys(MIME_MAP).find((k) => path.endsWith(k));
  if (ext) headers.set("Content-Type", MIME_MAP[ext]);
  else if (path.endsWith("/")) headers.set("Content-Type", MIME_MAP[".html"]);

  return new Response(assetRes.body, {
    status: assetRes.status,
    statusText: assetRes.statusText,
    headers,
  });
}

function randomPulseSec() {
  const span = TV_PULSE_MAX_SEC - TV_PULSE_MIN_SEC + 1;
  const r = Math.pow(Math.random(), 0.75);
  const sec = TV_PULSE_MIN_SEC + Math.floor(r * span);
  return Math.min(TV_PULSE_MAX_SEC, Math.max(TV_PULSE_MIN_SEC, sec));
}

async function getOrAdvanceTvPulse(env, forceAdvance) {
  requireStorage(env);
  const nowMs = Date.now();
  let cur = null;
  try {
    const raw = await kvGet(env, TV_PULSE_KV_KEY);
    if (raw) cur = JSON.parse(raw);
  } catch {
    cur = null;
  }

  if (!cur || typeof cur.pulseId !== "number" || forceAdvance || nowMs >= Number(cur.nextPulseAtMs || 0)) {
    const intervalSec = randomPulseSec();
    cur = {
      pulseId: (Number(cur?.pulseId) || 0) + 1,
      intervalSec,
      jitterSeed: crypto.randomUUID().slice(0, 8),
      updatedAtMs: nowMs,
      nextPulseAtMs: nowMs + intervalSec * 1000,
    };
    await kvPut(env, TV_PULSE_KV_KEY, JSON.stringify(cur));
  }
  return cur;
}

async function syncPulseToFirestore(env, pulse) {
  const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
  const token = await getGoogleAccessToken(sa);
  const projectId = env.FIREBASE_PROJECT_ID || sa.project_id;
  const endpoint =
    `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/tv_viewer_sync/global_pulse` +
    `?updateMask.fieldPaths=pulseId&updateMask.fieldPaths=intervalSec&updateMask.fieldPaths=jitterSeed&updateMask.fieldPaths=updatedAt&updateMask.fieldPaths=nextPulseAt`;

  const res = await fetch(endpoint, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      fields: {
        pulseId: { integerValue: String(pulse.pulseId) },
        intervalSec: { integerValue: String(pulse.intervalSec) },
        jitterSeed: { stringValue: String(pulse.jitterSeed || "") },
        updatedAt: { timestampValue: new Date(pulse.updatedAtMs).toISOString() },
        nextPulseAt: { timestampValue: new Date(pulse.nextPulseAtMs).toISOString() },
      },
    }),
  });
  if (!res.ok) throw new Error(`Firestore PATCH ${res.status}: ${await res.text()}`);
}

async function getGoogleAccessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const input = `${b64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64Url(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/datastore",
      aud: sa.token_uri || "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    })
  )}`;

  const pem = String(sa.private_key || "")
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const keyBytes = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    keyBytes.buffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(input));
  const jwt = `${input}.${b64UrlBytes(new Uint8Array(sig))}`;

  const res = await fetch(sa.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });
  if (!res.ok) throw new Error(`OAuth token error ${res.status}`);
  return (await res.json()).access_token;
}

const b64Url = (s) => b64UrlBytes(new TextEncoder().encode(s));
const b64UrlBytes = (bytes) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const normalizeApp = (v) => {
  const k = String(v ?? "").trim().toLowerCase();
  return APP_ALIASES[k] || k;
};
const parseJsonBody = (req) => req.json().catch(() => null);
const kvKey = (app) => `app_items:${app}`;

function isAuthorizedAdmin(request, env) {
  if (!env.ADMIN_TOKEN) return false;
  const auth = request.headers.get("Authorization") || "";
  const xTok = request.headers.get("X-Admin-Token") || "";
  return auth === `Bearer ${env.ADMIN_TOKEN}` || xTok === env.ADMIN_TOKEN;
}

async function getAppItems(env, app) {
  requireStorage(env);
  const raw = await kvGet(env, kvKey(app));
  if (!raw) return [];
  try {
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

const saveAppItems = (env, app, items) => kvPut(env, kvKey(app), JSON.stringify(items));
const jsonOk = (data, status = 200) =>
  Response.json(data, { status, headers: { ...CORS_HEADERS, "Cache-Control": "no-store" } });
const jsonErr = (error, status) => Response.json({ error }, { status, headers: CORS_HEADERS });
