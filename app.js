const STORAGE_KEY = 'vong_english_studio_v1';
const LAYOUT_STORAGE_KEY = 'vong_english_layout_v1';
const DAILY_PACK_CACHE_KEY = 'vong_english_daily_pack_v9';
const TOPIC_IMG_CACHE_KEY = 'vong_topic_img_cache_v4';
const TRANS_CACHE_KEY = 'vong_trans_cache_v2';
const AI_WORKER_URL = 'https://multi-app-api.saisathomevongvilay.workers.dev';
const GAS_USER_ID = 'vong-english-default';
const DEFAULT_AI_MODEL = 'gemini-3.5-flash-lite';

const topicImgMemoryCache = new Map();
const topicImgInflight = new Map();
const transMemoryCache = new Map();

let _ttsAudioEl = null;
let _ttsAudioBlobUrl = '';
let _ttsKeepAliveTimer = null;
let _ttsFallbackTimer = null;
let _ttsPlaySeq = 0;
let _autoTranslateRunning = false;
let _audioUnlocked = false;
let _gasSyncTimer = null;

const state = {
  lang: 'lo',
  tab: 'lessons',
  category: 'All',
  lessonSearch: '',
  speed: 1.0,
  xp: 0,
  streak: 1,
  practicedIds: [],
  flashcards: { index: 0, flipped: false, status: {} },
  quiz: { index: 0, score: 0, answered: false, questions: [] },
  lastAIOutput: '',
  dailyWords: [],
  remoteItems: [],
  dailyDateKey: '',
  packSource: 'loading',
  packError: '',
  aiCategories: {},
  aiCategorySource: 'rules',
  layout: {
    mode: 'bento',
    density: 'comfortable',
    accent: 'cyan-violet',
    order: ['auto-layout-bar', 'xp-bar', 'active-section', 'ai-dock'],
    hiddenWidgets: ['auto-layout-bar'],
    manualOverride: false,
    lastReason: '',
    lastScore: 0,
  },
  telemetry: {
    tabSwitches: 0,
    aiPrompts: 0,
    quizAnswers: 0,
    flashcardFlips: 0,
    sessionStart: Date.now(),
    lastActiveTab: 'lessons',
  },
};

function getTodayKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function normalizeVocab9000Entry(raw, idx) {
  if (typeof raw === 'string') {
    const en = raw.trim();
    return {
      id: `v9k-${idx}`,
      category: 'Daily Life',
      en,
      ipa: '',
      image: '',
      trans: { lo: '', th: '', vi: '', en },
      note: { lo: '', th: '', vi: '', en: '' },
    };
  }
  const en = String(raw?.en ?? raw?.word ?? raw?.term ?? raw?.vocab ?? '').trim();
  const meaning = String(raw?.meaning ?? raw?.translation ?? raw?.definition ?? '').trim();
  const transObj = typeof raw?.trans === 'object' && raw.trans ? raw.trans : {};
  const noteObj = typeof raw?.note === 'object' && raw.note ? raw.note : {};
  const ipa = String(raw?.ipa ?? raw?.phonetic ?? '').trim();

  return {
    id: String(raw?.id ?? `v9k-${idx}`),
    category: String(raw?.category ?? raw?.pos ?? 'Daily Life'),
    en,
    ipa,
    image: String(raw?.image ?? raw?.imageUrl ?? raw?.thumbnail ?? '').trim(),
    trans: {
      lo: String(transObj.lo ?? meaning ?? '').trim(),
      th: String(transObj.th ?? meaning ?? '').trim(),
      vi: String(transObj.vi ?? meaning ?? '').trim(),
      en: String(transObj.en ?? meaning ?? en).trim(),
    },
    note: {
      lo: String(noteObj.lo ?? ipa ?? '').trim(),
      th: String(noteObj.th ?? ipa ?? '').trim(),
      vi: String(noteObj.vi ?? ipa ?? '').trim(),
      en: String(noteObj.en ?? ipa ?? '').trim(),
    },
  };
}

function getVocab9000List() {
  const candidates = [
    typeof VOCAB_9000 !== 'undefined' ? VOCAB_9000 : undefined,
    typeof vocab_9000 !== 'undefined' ? vocab_9000 : undefined,
    typeof window !== 'undefined' ? window.VOCAB_9000 : undefined,
    typeof window !== 'undefined' ? window.vocab_9000 : undefined,
  ];
  for (const c of candidates) {
    const arr = Array.isArray(c) ? c : (c?.items || c?.words);
    if (Array.isArray(arr) && arr.length) {
      return arr
        .filter((x) => x && (typeof x === 'string' ? x.trim() : (x.en || x.word || x.term || x.vocab)))
        .map(normalizeVocab9000Entry);
    }
  }
  return [];
}

function getBaseLessons() {
  const remote = Array.isArray(state.remoteItems) ? state.remoteItems : [];
  if (remote.length) return remote;
  const local = typeof ITEMS !== 'undefined' && Array.isArray(ITEMS) ? ITEMS : [];
  if (local.length) return local;
  return getVocab9000List();
}

function getAllItems() {
  const dailyAsItems = (state.dailyWords || []).map((w) => ({
    id: w.id,
    category: w.category || 'Daily Life',
    en: w.en,
    ipa: w.ipa || '',
    image: w.image || '',
    trans: w.trans || {},
    note: w.note || { lo: '', th: '', vi: '', en: '' },
    isDaily: true,
  }));
  return [...getBaseLessons(), ...dailyAsItems];
}

function getExternalImageURL(item) {
  const candidates = [item?.image, item?.imageUrl, item?.thumbnail];
  for (const url of candidates) {
    if (typeof url === 'string' && /^https?:\/\//i.test(url.trim())) {
      return url.trim();
    }
  }
  return '';
}

function escapeHTML(str) {
  return String(str ?? '').replace(/[&<>"']/g, (m) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[m]));
}

function getTransCacheKey(en, lang) {
  return `${lang}::${String(en || '').trim().toLowerCase()}`;
}

function loadTransCache() {
  try {
    const raw = localStorage.getItem(TRANS_CACHE_KEY);
    if (!raw) return;
    const obj = JSON.parse(raw);
    Object.entries(obj || {}).forEach(([k, v]) => {
      if (typeof v === 'string' && v.trim()) {
        transMemoryCache.set(k, v.trim());
      }
    });
  } catch {}
}

function saveTransCache() {
  try {
    const entries = Array.from(transMemoryCache.entries()).slice(-600);
    localStorage.setItem(TRANS_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {}
}

function loadTopicImgCache() {
  try {
    const raw = localStorage.getItem(TOPIC_IMG_CACHE_KEY);
    if (!raw) return;
    const obj = JSON.parse(raw);
    Object.entries(obj || {}).forEach(([k, v]) => {
      if (typeof v === 'string' && /^https?:\/\//i.test(v)) {
        topicImgMemoryCache.set(k, v);
      }
    });
  } catch {}
}

function saveTopicImgCache() {
  try {
    const valid = Array.from(topicImgMemoryCache.entries())
      .filter(([, v]) => typeof v === 'string' && /^https?:\/\//i.test(v))
      .slice(-200);
    localStorage.setItem(TOPIC_IMG_CACHE_KEY, JSON.stringify(Object.fromEntries(valid)));
  } catch {}
}

async function fetchTopicImageURL(item) {
  const direct = getExternalImageURL(item);
  if (direct) return direct;

  const query = String(item?.en || '').replace(/[^a-zA-Z0-9\s-]/g, '').trim();
  if (!query) return '';

  const key = query.toLowerCase();
  const cached = topicImgMemoryCache.get(key);
  if (typeof cached === 'string' && /^https?:\/\//i.test(cached)) {
    return cached;
  }
  if (topicImgInflight.has(key)) return topicImgInflight.get(key);

  const req = (async () => {
    try {
      const commonsUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrlimit=3&gsrsearch=${encodeURIComponent(query)}&prop=imageinfo&iiprop=url&iiurlwidth=480&format=json&origin=*`;
      const res = await fetch(commonsUrl);
      if (res.ok) {
        const data = await res.json();
        const pages = Object.values(data?.query?.pages || {});
        const hit = pages.find((p) => p?.imageinfo?.[0]?.thumburl || p?.imageinfo?.[0]?.url);
        const url = hit?.imageinfo?.[0]?.thumburl || hit?.imageinfo?.[0]?.url || '';
        if (/^https?:\/\//i.test(url)) {
          topicImgMemoryCache.set(key, url);
          saveTopicImgCache();
          return url;
        }
      }

      const firstWord = encodeURIComponent(query.split(/\s+/)[0] || '');
      if (firstWord) {
        const wikiRes = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${firstWord}`);
        if (wikiRes.ok) {
          const wiki = await wikiRes.json();
          const thumb = wiki?.thumbnail?.source || '';
          if (/^https?:\/\//i.test(thumb)) {
            topicImgMemoryCache.set(key, thumb);
            saveTopicImgCache();
            return thumb;
          }
        }
      }
      return '';
    } catch {
      return '';
    } finally {
      topicImgInflight.delete(key);
    }
  })();

  topicImgInflight.set(key, req);
  return req;
}

function handleImgFallback(imgEl) {
  if (!imgEl) return;
  imgEl.onerror = null;
  imgEl.classList.add('hidden');
  const wrap = imgEl.closest('[data-img-wrap]');
  if (wrap) wrap.classList.add('hidden');
}

function hydrateTopicImages(container = document) {
  const imgs = Array.from(container.querySelectorAll('img[data-topic-en]'));
  if (!imgs.length) return;

  const loadImg = async (img) => {
    if (img.dataset.topicHydrated === '1') return;
    img.dataset.topicHydrated = '1';
    const en = img.dataset.topicEn || '';
    const url = await fetchTopicImageURL({ en });
    if (!url) {
      handleImgFallback(img);
      return;
    }
    img.onerror = () => handleImgFallback(img);
    img.src = url;
    img.classList.remove('hidden');
    const wrap = img.closest('[data-img-wrap]');
    if (wrap) wrap.classList.remove('hidden');
  };

  imgs.slice(0, 12).forEach(loadImg);

  if (!('IntersectionObserver' in window)) {
    imgs.slice(12).forEach(loadImg);
    return;
  }

  const io = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        io.unobserve(entry.target);
        loadImg(entry.target);
      }
    });
  }, { rootMargin: '400px' });

  imgs.slice(12).forEach((img) => io.observe(img));
}

function renderExternalVisualBanner(item, heightClass = 'h-32') {
  const src = getExternalImageURL(item);
  const alt = escapeHTML(item?.en || item?.category || 'Lesson');
  return `
    <div data-img-wrap class="${src ? '' : 'hidden '}mb-3 overflow-hidden rounded-xl border border-slate-800/90 bg-black/70">
      <img
        src="${escapeHTML(src)}"
        ${src ? '' : `data-topic-en="${alt}"`}
        alt="${alt}"
        loading="lazy"
        decoding="async"
        referrerpolicy="no-referrer"
        onerror="handleImgFallback(this)"
        class="${src ? '' : 'hidden '}${heightClass} w-full object-cover"
      />
    </div>
  `;
}

function parseJSONFromAIText(rawText) {
  const cleaned = String(rawText || '')
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const arrMatch = cleaned.match(/\[[\s\S]*\]/);
  if (arrMatch) {
    try { return JSON.parse(arrMatch[0]); } catch {}
  }
  const objMatch = cleaned.match(/\{[\s\S]*\}/);
  if (objMatch) {
    try { return JSON.parse(objMatch[0]); } catch {}
  }
  return null;
}

function getItemTransForLang(item, lang) {
  const en = String(item?.en || '').trim();
  if (!en) return '';
  const direct = String(item?.trans?.[lang] || '').trim();
  if (direct && direct !== '—' && direct !== '-' && (lang === 'en' || direct.toLowerCase() !== en.toLowerCase())) {
    return direct;
  }
  const cached = transMemoryCache.get(getTransCacheKey(en, lang));
  if (typeof cached === 'string' && cached.trim()) {
    return cached.trim();
  }
  return lang === 'en' ? en : '';
}

function getItemTrans(item) {
  return getItemTransForLang(item, state.lang);
}

function getItemNote(item) {
  return String(item?.note?.[state.lang] || item?.note?.en || item?.ipa || '').trim();
}

function rerenderTranslatedViews() {
  renderLessons();
  renderFlashcard();
  renderPhrasebook();
  if (!state.quiz.answered && state.quiz.questions.length) {
    renderQuiz();
  }
}

async function batchTranslateDynamic(texts, lang) {
  const cleanList = Array.from(
    new Set((texts || []).map((x) => String(x || '').trim()).filter(Boolean))
  );
  if (!cleanList.length || lang === 'en') return {};

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(`${AI_WORKER_URL}/api/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lang, items: cleanList }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      const map = data?.translations;
      if (map && typeof map === 'object' && Object.keys(map).length) {
        return map;
      }
    }
  } catch {
    clearTimeout(timer);
  }

  const out = {};
  let cursor = 0;
  const worker = async () => {
    while (cursor < cleanList.length) {
      const src = cleanList[cursor++];
      const c = new AbortController();
      const tm = setTimeout(() => c.abort(), 2500);
      try {
        const url = `[https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=$](https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=$){encodeURIComponent(lang)}&dt=t&q=${encodeURIComponent(src)}`;
        const r = await fetch(url, { signal: c.signal });
        clearTimeout(tm);
        if (!r.ok) continue;
        const j = await r.json();
        const txt = Array.isArray(j?.[0]) ? j[0].map((row) => row?.[0] || '').join('') : '';
        if (txt.trim()) out[src] = txt.trim();
      } catch {
        clearTimeout(tm);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, cleanList.length) }, worker));
  return out;
}

async function hydrateMissingTranslationsFromAI() {
  if (_autoTranslateRunning || state.lang === 'en') return;

  const all = getAllItems();
  const missing = Array.from(
    new Set(
      all
        .map((it) => String(it?.en || '').trim())
        .filter((en) => en && !getItemTransForLang({ en }, state.lang))
    )
  ).slice(0, 200);
  if (!missing.length) return;

  _autoTranslateRunning = true;
  try {
    for (let i = 0; i < missing.length; i += 20) {
      const chunk = missing.slice(i, i + 20);
      const map = await batchTranslateDynamic(chunk, state.lang);
      let changed = 0;
      for (const src of chunk) {
        const val = String(map?.[src] || map?.[src.toLowerCase()] || '').trim();
        if (val) {
          transMemoryCache.set(getTransCacheKey(src, state.lang), val);
          changed++;
        }
      }
      if (changed > 0) {
        saveTransCache();
        rerenderTranslatedViews();
      }
    }
  } finally {
    _autoTranslateRunning = false;
  }
}

function normalizeRemotePack(payload) {
  const rawWords = Array.isArray(payload?.dailyWords)
    ? payload.dailyWords
    : Array.isArray(payload?.words)
      ? payload.words
      : Array.isArray(payload?.items)
        ? payload.items
        : [];

  const words = rawWords
    .filter((w) => w && (w.en || w.word || w['Word (EN)']))
    .slice(0, 20)
    .map((w, i) => {
      const en = String(w.en ?? w.word ?? w['Word (EN)'] ?? '').trim();
      const ipa = String(w.ipa ?? w.IPA ?? '').trim();
      const transObj = typeof w.trans === 'object' && w.trans ? w.trans : {};
      const lo = String(transObj.lo ?? w.Lao ?? w.LO ?? w.meaning ?? w.translation ?? '').trim();
      const th = String(transObj.th ?? w.Thai ?? w.TH ?? w.meaning ?? w.translation ?? '').trim();
      const vi = String(transObj.vi ?? w.Vietnamese ?? w.VI ?? w.meaning ?? w.translation ?? '').trim();
      const enMeaning = String(transObj.en ?? w.meaning ?? w.translation ?? en).trim();
      const noteText = String(w.note?.lo ?? w.note ?? w.Note ?? w.Level ?? ipa ?? '').trim();
      return {
        id: String(w.id ?? w.No ?? w._row ?? `api-dw-${i}`),
        en,
        ipa,
        image: String(w.image ?? w.Image ?? w.imageUrl ?? w.thumbnail ?? '').trim(),
        category: String(w.category ?? w.Category ?? w.Level ?? 'Daily Life'),
        trans: { lo, th, vi, en: enMeaning },
        note: { lo: noteText, th: noteText, vi: noteText, en: noteText },
      };
    });

  const rawItems = Array.isArray(payload?.items)
    ? payload.items
    : Array.isArray(payload?.lessons)
      ? payload.lessons
      : [];

  const validCategories = typeof CATEGORIES !== 'undefined' && Array.isArray(CATEGORIES)
    ? CATEGORIES
    : ['All', 'Daily Life', 'Travel', 'Work & Tech', 'Phrases'];

  const items = rawItems
    .filter((it) => it && (it.en || it.word || it['Word (EN)']))
    .map((it, i) => {
      const en = String(it.en ?? it.word ?? it['Word (EN)']).trim();
      const transObj = typeof it.trans === 'object' && it.trans ? it.trans : {};
      const noteObj = typeof it.note === 'object' && it.note ? it.note : {};
      const catRaw = String(it.category ?? it.Category ?? it.Level ?? 'Daily Life');
      const noteFallback = String(noteObj.lo ?? it.note ?? it.Note ?? it.Level ?? it.ipa ?? it.IPA ?? '').trim();
      return {
        id: String(it.id ?? it.No ?? it._row ?? `api-it-${i}`),
        category: validCategories.includes(catRaw) ? catRaw : 'Daily Life',
        en,
        ipa: String(it.ipa ?? it.IPA ?? '').trim(),
        image: String(it.image ?? it.Image ?? it.imageUrl ?? it.thumbnail ?? '').trim(),
        trans: {
          lo: String(transObj.lo ?? it.Lao ?? it.LO ?? '').trim(),
          th: String(transObj.th ?? it.Thai ?? it.TH ?? '').trim(),
          vi: String(transObj.vi ?? it.Vietnamese ?? it.VI ?? '').trim(),
          en: String(transObj.en ?? en).trim(),
        },
        note: {
          lo: String(noteObj.lo ?? noteFallback).trim(),
          th: String(noteObj.th ?? noteFallback).trim(),
          vi: String(noteObj.vi ?? noteFallback).trim(),
          en: String(noteObj.en ?? noteFallback).trim(),
        },
      };
    });

  return { words, items };
}

async function syncFromAppsScript(dateKey) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const url = `${AI_WORKER_URL}/api/gas?action=pack&lang=${encodeURIComponent(state.lang)}&date=${encodeURIComponent(dateKey)}`;
    const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
    clearTimeout(timer);
    if (!res.ok) return null;
    const raw = await res.json();
    const normalized = normalizeRemotePack(raw);
    if (normalized.words.length || normalized.items.length) {
      if (normalized.words.length) state.dailyWords = normalized.words;
      if (normalized.items.length) state.remoteItems = normalized.items;
      state.packSource = 'gas';
      state.packError = '';
      return normalized;
    }
    return null;
  } catch {
    return null;
  }
}

async function syncFromSheetAction() {
  const btn = document.getElementById('btn-sync-sheet');
  const todayKey = getTodayKey();
  state.dailyDateKey = todayKey;

  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏳ Đang kéo Sheet...';
  }
  showToast('Đang kéo dữ liệu từ Google Sheets...');

  try {
    let pack = await syncFromAppsScript(todayKey);

    if (!pack) {
      const res = await fetch(
        `${AI_WORKER_URL}/api/english-pack?lang=${encodeURIComponent(state.lang)}&date=${encodeURIComponent(todayKey)}&refresh=1&v=9`,
        { cache: 'no-store' }
      );
      if (res.ok) {
        const data = await res.json();
        pack = normalizeRemotePack(data);
        if (pack.words.length) state.dailyWords = pack.words;
        if (pack.items.length) state.remoteItems = pack.items;
        state.packSource = data?.source || 'api';
      }
    }

    if (pack && (pack.words.length || pack.items.length)) {
      localStorage.setItem(
        DAILY_PACK_CACHE_KEY,
        JSON.stringify({
          dateKey: todayKey,
          words: (state.dailyWords || []).slice(0, 50),
          items: (state.remoteItems || []).slice(0, 200),
        })
      );
      await hydrateMissingTranslationsFromAI();
      state.quiz = { index: 0, score: 0, answered: false, questions: buildQuizQuestions() };
      renderXP();
      renderLessons();
      renderFlashcard();
      renderQuiz();
      renderPhrasebook();
      showToast(`Đã đồng bộ Sheet (${state.remoteItems.length || state.dailyWords.length} mục)`);
    } else {
      showToast('Không có dữ liệu từ Sheet');
    }
  } catch (err) {
    showToast(`Lỗi đồng bộ Sheet: ${err?.message || 'error'}`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '📊 Kéo từ Sheet';
    }
  }
}

async function loadProgressFromAppsScript() {
  try {
    const res = await fetch(
      `${AI_WORKER_URL}/api/gas?action=progress&userId=${encodeURIComponent(GAS_USER_ID)}`,
      { cache: 'no-store' }
    );
    if (!res.ok) return;
    const data = await res.json();
    const p = data?.progress;
    if (!p) return;
    const remoteXp = Number(p.xp || 0);
    const remoteStreak = Number(p.streak || 1);
    const remotePracticed = Array.isArray(p.practicedIds) ? p.practicedIds : [];
    let changed = false;
    if (remoteXp > (state.xp || 0)) {
      state.xp = remoteXp;
      changed = true;
    }
    if (remoteStreak > (state.streak || 1)) {
      state.streak = remoteStreak;
      changed = true;
    }
    if (remotePracticed.length > (state.practicedIds || []).length) {
      state.practicedIds = Array.from(new Set([...(state.practicedIds || []), ...remotePracticed]));
      changed = true;
    }
    if (changed) {
      saveState({ skipGasSync: true });
      renderXP();
    }
  } catch {}
}

function scheduleGasProgressSync() {
  clearTimeout(_gasSyncTimer);
  _gasSyncTimer = setTimeout(async () => {
    try {
      await fetch(`${AI_WORKER_URL}/api/gas`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_progress',
          progress: {
            userId: GAS_USER_ID,
            xp: state.xp || 0,
            streak: state.streak || 1,
            practicedIds: (state.practicedIds || []).slice(-300),
          },
        }),
      });
    } catch {}
  }, 1500);
}

async function generatePackViaAIAPI(dateKey) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const prompt = [
      `Generate a fresh English study pack for date ${dateKey} as strict JSON only (no markdown).`,
      'Schema: {"dailyWords":[{"id":"dw-1","en":"...","ipa":"/.../","trans":{"lo":"...","th":"...","vi":"...","en":"..."}}],"items":[{"id":"it-1","category":"Daily Life","en":"...","ipa":"/.../","trans":{"lo":"...","th":"...","vi":"...","en":"..."},"note":{"lo":"...","th":"...","vi":"...","en":"..."}}]}',
      'Include 12 dailyWords and 8 items across categories: Daily Life, Travel, Work & Tech, Phrases.',
    ].join('\n');

    const res = await fetch(`${AI_WORKER_URL}/api/ai-tutor`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        lang: state.lang,
        model: DEFAULT_AI_MODEL,
        systemInstruction: 'Return valid JSON only.',
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`AI HTTP ${res.status}`);
    const data = await res.json();
    const text = data?.text || data?.reply || '';
    const parsed = parseJSONFromAIText(text);
    return normalizeRemotePack(parsed);
  } catch (err) {
    clearTimeout(timer);
    state.packError = err?.message || 'AI pack error';
    return { words: [], items: [] };
  }
}

async function syncDailyPackFromWorker(force = false) {
  const todayKey = getTodayKey();
  state.dailyDateKey = todayKey;

  if (!force) {
    try {
      const cachedRaw = localStorage.getItem(DAILY_PACK_CACHE_KEY);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw);
        if (
          cached &&
          cached.dateKey === todayKey &&
          ((Array.isArray(cached.words) && cached.words.length) ||
            (Array.isArray(cached.items) && cached.items.length))
        ) {
          state.dailyWords = cached.words || [];
          state.remoteItems = cached.items || [];
          state.packSource = 'cache';
        }
      }
    } catch {}
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const refreshParam = force ? '&refresh=1' : '';
    const url = `${AI_WORKER_URL}/api/english-pack?lang=${encodeURIComponent(state.lang)}&date=${encodeURIComponent(todayKey)}&v=9${refreshParam}`;
    const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const normalized = normalizeRemotePack(data);
    if (normalized.words.length || normalized.items.length) {
      if (normalized.words.length) state.dailyWords = normalized.words;
      if (normalized.items.length) state.remoteItems = normalized.items;
      state.packSource = 'api';
      state.packError = '';
      try {
        localStorage.setItem(DAILY_PACK_CACHE_KEY, JSON.stringify({
          dateKey: todayKey,
          words: state.dailyWords.slice(0, 50),
          items: state.remoteItems.slice(0, 200),
        }));
      } catch {}
      hydrateMissingTranslationsFromAI();
      return true;
    }
    throw new Error('Empty API pack');
  } catch (err) {
    state.packError = err?.message || 'API error';

    const gasPack = await syncFromAppsScript(todayKey);
    if (gasPack) {
      try {
        localStorage.setItem(DAILY_PACK_CACHE_KEY, JSON.stringify({
          dateKey: todayKey,
          words: state.dailyWords.slice(0, 50),
          items: state.remoteItems.slice(0, 200),
        }));
      } catch {}
      hydrateMissingTranslationsFromAI();
      return true;
    }

    const aiPack = await generatePackViaAIAPI(todayKey);
    if (aiPack.words.length || aiPack.items.length) {
      if (aiPack.words.length) state.dailyWords = aiPack.words;
      if (aiPack.items.length) state.remoteItems = aiPack.items;
      state.packSource = 'ai-api';
      state.packError = '';
      try {
        localStorage.setItem(DAILY_PACK_CACHE_KEY, JSON.stringify({
          dateKey: todayKey,
          words: state.dailyWords.slice(0, 50),
          items: state.remoteItems.slice(0, 200),
        }));
      } catch {}
      hydrateMissingTranslationsFromAI();
      return true;
    }

    const vocab9000 = getVocab9000List();
    if (!state.dailyWords.length) {
      if (typeof DAILY_WORDS !== 'undefined' && Array.isArray(DAILY_WORDS) && DAILY_WORDS.length) {
        state.dailyWords = DAILY_WORDS.slice(0, 20);
      } else if (vocab9000.length) {
        state.dailyWords = vocab9000.slice(0, 20);
        state.packSource = 'vocab-9000';
      }
    }
    if (!state.remoteItems.length && vocab9000.length) {
      state.remoteItems = vocab9000;
      state.packSource = 'vocab-9000';
    }
    if (!state.dailyWords.length && !state.remoteItems.length) {
      state.packSource = 'empty';
    }
    hydrateMissingTranslationsFromAI();
    return false;
  }
}

async function shuffleDailyWords() {
  showToast('Fetching from API...');
  const synced = await syncDailyPackFromWorker(true);
  state.quiz = { index: 0, score: 0, answered: false, questions: buildQuizQuestions() };
  saveState();
  renderLessons();
  renderFlashcard();
  renderQuiz();
  renderPhrasebook();
  showToast(synced ? `${t('daily_shuffle')} (${state.packSource})` : `Fallback (${state.packSource}): ${state.packError || 'retry'}`);
}

function practiceAllDailyWords() {
  let added = 0;
  (state.dailyWords || []).forEach((w) => {
    const id = `daily-${w.id}`;
    if (!state.practicedIds.includes(id)) {
      state.practicedIds.push(id);
      added++;
    }
  });
  awardXP(added > 0 ? Math.min(100, added * 5) : 10);
  saveState();
  renderLessons();
}

function classifyItemWithRules(item) {
  const rules = typeof AI_CATEGORY_RULES !== 'undefined' && Array.isArray(AI_CATEGORY_RULES) ? AI_CATEGORY_RULES : [];
  const text = `${item.en || ''} ${item.trans?.en || ''} ${getItemTrans(item)}`.toLowerCase();
  let bestCat = item.category || 'Daily Life';
  let bestScore = 0;
  for (const rule of rules) {
    let score = 0;
    for (const kw of rule.keywords || []) {
      if (text.includes(String(kw).toLowerCase())) score++;
    }
    if (score > bestScore) {
      bestScore = score;
      bestCat = rule.category;
    }
  }
  return { category: bestCat, confidence: bestScore > 0 ? Math.min(0.99, 0.65 + bestScore * 0.1) : 0.55 };
}

function runAICategorizer(notify = false) {
  const all = getAllItems();
  const nextMap = {};
  for (const item of all) {
    nextMap[item.id] = classifyItemWithRules(item);
  }
  state.aiCategories = nextMap;
  state.aiCategorySource = 'ai';
  saveState();
  renderCategoryPills();
  renderLessons();
  renderPhrasebook();
  if (notify) showToast(`${t('ai_cat_title')}: ${all.length}`);
}

function resetAICategories() {
  state.aiCategories = {};
  state.aiCategorySource = 'rules';
  if (state.category === 'AI Suggested') state.category = 'All';
  saveState();
  renderCategoryPills();
  renderLessons();
  renderPhrasebook();
  showToast(t('reset_layout'));
}

function getEffectiveCategory(item) {
  if (state.aiCategorySource === 'ai' && state.aiCategories[item.id]?.category) {
    return state.aiCategories[item.id].category;
  }
  return item.category;
}

function setLessonSearch(value) {
  state.lessonSearch = String(value || '');
  renderLessons();
}

function clearLessonSearch() {
  state.lessonSearch = '';
  const input = document.getElementById('lesson-search');
  if (input) input.value = '';
  renderLessons();
}

function matchesLessonSearch(item, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const allTrans = ['lo', 'th', 'vi', 'en'].map((l) => getItemTransForLang(item, l)).join(' ');
  const haystack = [
    item.en,
    item.ipa,
    item.category,
    state.aiCategories[item.id]?.category,
    allTrans,
    getItemNote(item),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return haystack.includes(q);
}

function t(key) {
  return I18N[state.lang]?.[key] ?? I18N.en?.[key] ?? key;
}

function showToast(msg) {
  const toast = document.getElementById('toast');
  const text = document.getElementById('toast-text');
  if (!toast || !text) return;
  text.textContent = msg;
  toast.classList.remove('opacity-0', 'translate-y-4');
  toast.classList.add('opacity-100', 'translate-y-0');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    toast.classList.remove('opacity-100', 'translate-y-0');
    toast.classList.add('opacity-0', 'translate-y-4');
  }, 2200);
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      Object.assign(state, parsed, {
        flashcards: Object.assign({ index: 0, flipped: false, status: {} }, parsed.flashcards || {}),
        quiz: Object.assign({ index: 0, score: 0, answered: false, questions: [] }, parsed.quiz || {}),
        telemetry: Object.assign({ tabSwitches: 0, aiPrompts: 0, quizAnswers: 0, flashcardFlips: 0, sessionStart: Date.now(), lastActiveTab: 'lessons' }, parsed.telemetry || {}),
      });
    }
  } catch {}
  try {
    const rawLayout = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (rawLayout) {
      state.layout = Object.assign({}, state.layout, JSON.parse(rawLayout));
    }
  } catch {}
  if (!Array.isArray(state.layout.hiddenWidgets)) state.layout.hiddenWidgets = ['auto-layout-bar'];
  if (!state.layout.hiddenWidgets.includes('auto-layout-bar')) state.layout.hiddenWidgets.push('auto-layout-bar');
  const today = getTodayKey();
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  if (state.lastVisit !== today) {
    if (state.lastVisit === yesterday) state.streak = (state.streak || 1) + 1;
    else if (state.lastVisit) state.streak = 1;
    state.lastVisit = today;
  }
}

function saveState(opts = {}) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      lang: state.lang,
      tab: state.tab,
      category: state.category,
      speed: state.speed,
      xp: state.xp,
      streak: state.streak,
      lastVisit: state.lastVisit,
      practicedIds: state.practicedIds,
      flashcards: state.flashcards,
      aiCategories: state.aiCategories,
      aiCategorySource: state.aiCategorySource,
      telemetry: state.telemetry,
    }));
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(state.layout));
  } catch {}
  if (!opts.skipGasSync) scheduleGasProgressSync();
}

function awardXP(amount) {
  state.xp = (state.xp || 0) + amount;
  saveState();
  renderXP();
}

function renderXP() {
  const xp = state.xp || 0;
  const level = Math.floor(xp / 100) + 1;
  const inLevel = xp % 100;
  const xpEl = document.getElementById('xp-count');
  const streakEl = document.getElementById('streak-count');
  const daysEl = document.getElementById('ui-days');
  const lvlEl = document.getElementById('level-label');
  const barEl = document.getElementById('xp-bar');
  const txtEl = document.getElementById('xp-progress-text');
  const sumEl = document.getElementById('mastered-summary');
  if (xpEl) xpEl.textContent = xp;
  if (streakEl) streakEl.textContent = state.streak || 1;
  if (daysEl) daysEl.textContent = t('days');
  if (lvlEl) lvlEl.textContent = `Level ${level}`;
  if (barEl) barEl.style.width = `${inLevel}%`;
  if (txtEl) txtEl.textContent = `${inLevel} / 100 XP`;
  const knownCount = Object.values(state.flashcards.status || {}).filter((v) => v === 'known').length;
  if (sumEl) sumEl.textContent = `${state.practicedIds.length}/${getAllItems().length} ${t('practiced')} • ${knownCount} ${t('fc_known')}`;
}

function scoreLayoutsForContext() {
  const isMobile = window.innerWidth < 768;
  const dwellSec = Math.max(1, Math.round((Date.now() - (state.telemetry.sessionStart || Date.now())) / 1000));
  const scores = { bento: 62, 'focus-study': 60, 'split-tutor': 58, 'compact-mobile': 55, 'zen-reader': 56 };
  if (state.tab === 'ai') scores['split-tutor'] += isMobile ? 6 : 34;
  if (state.tab === 'lessons') {
    scores['focus-study'] += 18;
    if (dwellSec > 45) scores['zen-reader'] += 22;
  }
  if (state.tab === 'flashcards' || state.tab === 'quiz') scores['focus-study'] += 24;
  if (isMobile) {
    scores['compact-mobile'] += 32;
    scores['split-tutor'] -= 22;
  } else {
    scores.bento += 16;
  }
  if ((state.telemetry.aiPrompts || 0) >= 2 && !isMobile) scores['split-tutor'] += 14;
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [bestMode, bestScore] = ranked[0];
  const reasons = {
    bento: isMobile ? 'Compact bento stack for quick mobile scanning.' : 'Balanced bento grid keeps XP, lessons, and AI accessible.',
    'focus-study': 'Focus Study minimizes distractions for flashcards, quiz, and active drills.',
    'split-tutor': 'Split Tutor pairs your active lesson side-by-side with the AI Co-Pilot dock.',
    'compact-mobile': 'Compact Mobile tightens spacing and hides secondary chrome on small screens.',
    'zen-reader': 'Zen Reader expands typography and breathing room for longer reading sessions.',
  };
  return { mode: bestMode, score: Math.min(99, bestScore), reason: reasons[bestMode] || reasons.bento, ranked };
}

function applyLayoutConfig() {
  const root = document.getElementById('ai-layout-root');
  const shell = document.getElementById('ai-workspace-shell');
  if (!root || !shell) return;
  const cfg = state.layout;
  root.dataset.layoutMode = cfg.mode;
  root.dataset.density = cfg.density;
  root.dataset.accent = cfg.accent;
  const order = Array.isArray(cfg.order) && cfg.order.length ? cfg.order : ['auto-layout-bar', 'xp-bar', 'active-section', 'ai-dock'];
  order.forEach((id) => {
    const el = shell.querySelector(`[data-layout-id="${id}"]`);
    if (el) shell.appendChild(el);
  });
  const hiddenSet = new Set(cfg.hiddenWidgets || []);
  hiddenSet.add('auto-layout-bar');
  shell.querySelectorAll('.layout-widget').forEach((el) => {
    const id = el.getAttribute('data-layout-id');
    if (id === 'ai-dock' && cfg.mode === 'split-tutor' && !hiddenSet.has('ai-dock')) {
      el.classList.remove('is-hidden-widget');
    } else {
      el.classList.toggle('is-hidden-widget', hiddenSet.has(id));
    }
  });
  const badge = document.getElementById('active-layout-badge');
  if (badge) badge.textContent = I18N[state.lang]?.presets?.[cfg.mode] || cfg.mode;
  const reasonInline = document.getElementById('ai-layout-reason-inline');
  if (reasonInline) reasonInline.textContent = cfg.lastReason || scoreLayoutsForContext().reason;
  renderLayoutPresetsRow();
  renderLayoutInspector();
}

function aiDecideLayout(notify = false) {
  const decision = scoreLayoutsForContext();
  const preset = (typeof LAYOUT_PRESETS !== 'undefined' && LAYOUT_PRESETS[decision.mode]) || {
    density: 'comfortable',
    accent: 'cyan-violet',
    order: ['auto-layout-bar', 'xp-bar', 'active-section', 'ai-dock'],
    hiddenWidgets: ['auto-layout-bar'],
  };
  state.layout.mode = decision.mode;
  state.layout.density = preset.density;
  state.layout.accent = preset.accent;
  state.layout.order = preset.order.slice();
  const mergedHidden = new Set(preset.hiddenWidgets || []);
  mergedHidden.add('auto-layout-bar');
  state.layout.hiddenWidgets = Array.from(mergedHidden);
  state.layout.manualOverride = false;
  state.layout.lastReason = decision.reason;
  state.layout.lastScore = decision.score;
  saveState({ skipGasSync: true });
  applyLayoutConfig();
  if (notify) showToast(`AI Layout: ${I18N[state.lang]?.presets?.[decision.mode] || decision.mode} (${decision.score}%)`);
}

function selectLayoutPreset(mode) {
  const preset = typeof LAYOUT_PRESETS !== 'undefined' ? LAYOUT_PRESETS[mode] : null;
  if (!preset) return;
  state.layout.mode = mode;
  state.layout.density = preset.density;
  state.layout.accent = preset.accent;
  state.layout.order = preset.order.slice();
  const mergedHidden = new Set(preset.hiddenWidgets || []);
  mergedHidden.add('auto-layout-bar');
  state.layout.hiddenWidgets = Array.from(mergedHidden);
  state.layout.manualOverride = true;
  state.layout.lastReason = `Manual preset: ${I18N[state.lang]?.presets?.[mode] || mode}`;
  state.layout.lastScore = 95;
  saveState({ skipGasSync: true });
  applyLayoutConfig();
}

function setLayoutDensity(density) { state.layout.density = density; state.layout.manualOverride = true; saveState({ skipGasSync: true }); applyLayoutConfig(); }
function setLayoutAccent(accent) { state.layout.accent = accent; state.layout.manualOverride = true; saveState({ skipGasSync: true }); applyLayoutConfig(); }
function toggleWidgetVisibility(widgetId) {
  if (widgetId === 'auto-layout-bar') return;
  const set = new Set(state.layout.hiddenWidgets || []);
  if (set.has(widgetId)) set.delete(widgetId); else set.add(widgetId);
  state.layout.hiddenWidgets = Array.from(set); state.layout.manualOverride = true; saveState({ skipGasSync: true }); applyLayoutConfig();
}
function resetLayoutConfig() { localStorage.removeItem(LAYOUT_STORAGE_KEY); aiDecideLayout(true); }
function toggleLayoutInspector(force) {
  const drawer = document.getElementById('layout-inspector-drawer');
  if (!drawer) return;
  const next = typeof force === 'boolean' ? force : drawer.classList.contains('hidden');
  drawer.classList.toggle('hidden', !next);
  if (next) renderLayoutInspector();
}
function renderLayoutPresetsRow() {
  const row = document.getElementById('layout-presets-row');
  if (!row || typeof LAYOUT_PRESETS === 'undefined') return;
  const presets = I18N[state.lang]?.presets || I18N.en.presets;
  row.innerHTML = Object.keys(LAYOUT_PRESETS).map((key) => {
    const active = state.layout.mode === key;
    return `<button type="button" onclick="selectLayoutPreset('${key}')" class="shrink-0 whitespace-nowrap rounded-xl px-3 py-1.5 text-xs font-semibold transition ${active ? 'ai-accent-btn text-white shadow' : 'border border-slate-800 bg-black/75 text-slate-300 hover:border-cyan-400/40'}">${escapeHTML(presets[key] || key)}</button>`;
  }).join('');
}
function renderLayoutInspector() {
  const decision = scoreLayoutsForContext();
  const scoreLine = document.getElementById('inspector-score-line');
  const rationale = document.getElementById('inspector-rationale');
  const densitySel = document.getElementById('layout-density-select');
  const accentSel = document.getElementById('layout-accent-select');
  const toggles = document.getElementById('layout-widget-toggles');
  if (scoreLine) scoreLine.textContent = `Match score: ${state.layout.lastScore || decision.score}% • ${state.layout.manualOverride ? 'Manual' : 'AI Auto'}`;
  if (rationale) rationale.textContent = state.layout.lastReason || decision.reason;
  if (densitySel) densitySel.value = state.layout.density;
  if (accentSel) accentSel.value = state.layout.accent;
  if (toggles) {
    const names = I18N[state.lang]?.widget_names || I18N.en.widget_names;
    const hidden = new Set(state.layout.hiddenWidgets || []);
    toggles.innerHTML = ['xp-bar', 'ai-dock'].map((id) => {
      const visible = !hidden.has(id);
      return `<button type="button" onclick="toggleWidgetVisibility('${id}')" class="rounded-lg px-2.5 py-1 text-[11px] font-semibold border ${visible ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200' : 'border-slate-800 bg-black/80 text-slate-500'}">${visible ? '✓ ' : ''}${escapeHTML(names?.[id] || id)}</button>`;
    }).join('');
  }
}
function exportLayoutJSON() {
  const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), layout: state.layout }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'vong-english-layout.json';
  a.click();
  URL.revokeObjectURL(url);
  showToast(t('export_layout'));
}

function applyI18n() {
  document.documentElement.lang = state.lang;
  document.documentElement.dataset.lang = state.lang;
  const sub = document.getElementById('ui-subtitle');
  if (sub) sub.textContent = t('subtitle');
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.getAttribute('data-i18n'));
  });
  const pbSearch = document.getElementById('pb-search');
  if (pbSearch) pbSearch.placeholder = t('search_placeholder');
  const lessonSearch = document.getElementById('lesson-search');
  if (lessonSearch) lessonSearch.placeholder = t('lesson_search_placeholder');
  const aiPrompt = document.getElementById('ai-prompt');
  if (aiPrompt) aiPrompt.placeholder = t('ai_placeholder');
  const dockPrompt = document.getElementById('dock-prompt');
  if (dockPrompt) dockPrompt.placeholder = t('ai_placeholder');
  document.querySelectorAll('.lang-btn').forEach((btn) => {
    const active = btn.dataset.lang === state.lang;
    btn.className = `lang-btn shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1 font-medium transition ${active ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'}`;
  });
  ['ai-output', 'dock-output'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.dataset.lang = state.lang;
  });
  renderXP();
  renderCategoryPills();
  renderLessons();
  renderFlashcard();
  renderQuiz();
  renderPhrasebook();
  applyLayoutConfig();
}

function openTab(tabName) {
  state.tab = tabName;
  state.telemetry.tabSwitches = (state.telemetry.tabSwitches || 0) + 1;
  state.telemetry.lastActiveTab = tabName;
  saveState({ skipGasSync: true });
  ['lessons', 'flashcards', 'quiz', 'phrasebook', 'ai'].forEach((name) => {
    const sec = document.getElementById(`section-${name}`);
    if (sec) sec.classList.toggle('hidden', name !== tabName);
  });
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.className = `tab-btn flex shrink-0 whitespace-nowrap items-center gap-2 rounded-xl px-4 py-2 text-sm font-medium transition ${active ? 'ai-accent-btn text-white shadow-md' : 'text-slate-400 hover:bg-slate-900 hover:text-white'}`;
  });
  if (tabName === 'flashcards') renderFlashcard();
  if (tabName === 'quiz') renderQuiz();
  if (tabName === 'phrasebook') renderPhrasebook();
  hydrateMissingTranslationsFromAI();
  if (!state.layout.manualOverride) aiDecideLayout(false);
  else applyLayoutConfig();
}

function unlockAudioOnce() {
  if (_audioUnlocked) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      const buf = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(0);
    }
  } catch {}
  _audioUnlocked = true;
}

function pickEnglishVoice() {
  if (!('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices() || [];
  return (
    voices.find((v) => /en-US/i.test(v.lang) && /google|natural|neural|online/i.test(v.name)) ||
    voices.find((v) => /en-US/i.test(v.lang)) ||
    voices.find((v) => /^en/i.test(v.lang)) ||
    null
  );
}

function stopAllAudio() {
  _ttsPlaySeq += 1;
  clearInterval(_ttsKeepAliveTimer);
  _ttsKeepAliveTimer = null;
  clearTimeout(_ttsFallbackTimer);
  _ttsFallbackTimer = null;

  if (_ttsAudioEl) {
    try {
      _ttsAudioEl.onended = null;
      _ttsAudioEl.onerror = null;
      _ttsAudioEl.pause();
      _ttsAudioEl.currentTime = 0;
    } catch {}
  }
  if (_ttsAudioBlobUrl) {
    try { URL.revokeObjectURL(_ttsAudioBlobUrl); } catch {}
    _ttsAudioBlobUrl = '';
  }
  if ('speechSynthesis' in window) {
    try { window.speechSynthesis.cancel(); } catch {}
  }
}

function cleanSpeechText(text, maxLen = 360) {
  return String(text || '')
    .replace(/[#*_`~]/g, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

async function playWorkerTTSAudio(text, rate, seq) {
  const slow = rate < 0.85 ? '1' : '0';
  const parts = String(text)
    .match(/[^.!?]+[.!?]?/g)
    ?.map((s) => s.trim())
    .filter(Boolean) || [String(text)];

  for (const part of parts.slice(0, 3)) {
    if (seq !== _ttsPlaySeq) return;
    const url = `${AI_WORKER_URL}/api/tts?q=${encodeURIComponent(part.slice(0, 180))}&slow=${slow}`;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('audio') && !ct.includes('mpeg') && !ct.includes('ogg') && !ct.includes('wav') && !ct.includes('octet-stream')) {
      throw new Error('TTS not audio');
    }
    const blob = await res.blob();
    if (seq !== _ttsPlaySeq) return;
    if (_ttsAudioBlobUrl) URL.revokeObjectURL(_ttsAudioBlobUrl);
    _ttsAudioBlobUrl = URL.createObjectURL(blob);

    if (!_ttsAudioEl) _ttsAudioEl = new Audio();
    _ttsAudioEl.pause();
    _ttsAudioEl.src = _ttsAudioBlobUrl;
    _ttsAudioEl.playbackRate = rate >= 0.85 ? 1.0 : 0.85;

    await new Promise((resolve, reject) => {
      _ttsAudioEl.onended = () => resolve();
      _ttsAudioEl.onerror = () => reject(new Error('Audio play error'));
      _ttsAudioEl.play().catch(reject);
    });
  }
}

function speak(text, rate = state.speed) {
  unlockAudioOnce();
  const clean = cleanSpeechText(text, 360);
  if (!clean) return;
  const targetRate = Number(rate) || Number(state.speed) || 1.0;

  stopAllAudio();
  const seq = _ttsPlaySeq;

  playWorkerTTSAudio(clean, targetRate, seq).catch(() => {
    if (seq !== _ttsPlaySeq) return;
    if ('speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined') {
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(clean);
        utter.lang = 'en-US';
        utter.rate = targetRate;
        const voice = pickEnglishVoice();
        if (voice) utter.voice = voice;
        utter.onerror = () => showToast('Không thể phát âm thanh');
        window.speechSynthesis.speak(utter);
      } catch {
        showToast('Không thể phát âm thanh');
      }
    } else {
      showToast('Không thể phát âm thanh');
    }
  });
}

function speakAttr(text) {
  return `data-speak="${encodeURIComponent(String(text || ''))}"`;
}

function bindGlobalSpeakDelegation() {
  if (document.body.dataset.speakBound === '1') return;
  document.body.dataset.speakBound = '1';
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-speak]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const raw = btn.getAttribute('data-speak') || '';
    try {
      speak(decodeURIComponent(raw));
    } catch {
      speak(raw);
    }
  });
}

function setSpeed(speed) {
  state.speed = speed;
  saveState({ skipGasSync: true });
  const n = document.getElementById('speed-normal');
  const s = document.getElementById('speed-slow');
  if (n) n.className = `speed-btn rounded-lg px-3 py-1.5 font-semibold transition ${speed === 1.0 ? 'bg-indigo-600 text-white' : 'text-slate-300 hover:bg-slate-900'}`;
  if (s) s.className = `speed-btn rounded-lg px-3 py-1.5 font-semibold transition ${speed === 0.65 ? 'bg-indigo-600 text-white' : 'text-slate-300 hover:bg-slate-900'}`;
}

function renderCategoryPills() {
  const wrap = document.getElementById('category-pills');
  if (!wrap) return;
  const cats = typeof CATEGORIES !== 'undefined' && Array.isArray(CATEGORIES)
    ? CATEGORIES
    : ['All', 'Daily Life', 'Travel', 'Work & Tech', 'Phrases'];
  const catLabels = I18N[state.lang]?.cats || I18N.en.cats;
  const hasAI = state.aiCategorySource === 'ai' && Object.keys(state.aiCategories || {}).length > 0;
  const pills = cats.map((cat) => {
    const active = state.category === cat;
    return `<button type="button" onclick="selectCategory('${cat}')" class="shrink-0 whitespace-nowrap rounded-xl px-3.5 py-1.5 text-xs font-semibold transition ${active ? 'ai-accent-btn text-white shadow' : 'border border-slate-800 bg-black/75 text-slate-300 hover:border-cyan-400/40'}">${escapeHTML(catLabels[cat] || cat)}</button>`;
  });
  if (hasAI) {
    const active = state.category === 'AI Suggested';
    pills.push(`<button type="button" onclick="selectCategory('AI Suggested')" class="shrink-0 whitespace-nowrap rounded-xl px-3.5 py-1.5 text-xs font-semibold transition ${active ? 'bg-indigo-600 text-white shadow' : 'border border-indigo-500/40 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25'}">✦ ${escapeHTML(t('ai_suggested_cat'))}</button>`);
  }
  wrap.innerHTML = pills.join('');
}

function selectCategory(cat) {
  state.category = cat;
  saveState({ skipGasSync: true });
  renderCategoryPills();
  renderLessons();
}

function renderDailyWordsFeed() {
  const wrap = document.getElementById('daily-feed-section');
  if (!wrap) return;
  const words = state.dailyWords || [];
  const sourceLabel = state.packSource === 'api'
    ? 'API Live'
    : state.packSource === 'gas'
      ? 'Google Sheets (GAS)'
      : state.packSource === 'json-import'
        ? 'JSON Import'
        : state.packSource === 'ai-api'
          ? 'AI Generated'
          : state.packSource === 'cache'
            ? 'API Cache'
            : state.packSource === 'vocab-9000'
              ? 'Vocab 9000 Fallback'
              : `API Required${state.packError ? ` (${state.packError})` : ''}`;

  wrap.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-3">
      <div class="min-w-0">
        <h3 class="text-base font-bold text-white sm:text-lg">${escapeHTML(t('daily_feed_title'))}</h3>
        <p class="text-xs text-slate-400">${escapeHTML(t('daily_feed_desc'))} • <span class="font-mono text-cyan-300">${escapeHTML(state.dailyDateKey || getTodayKey())}</span> • <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-emerald-300">${escapeHTML(sourceLabel)}</span></p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button type="button" id="btn-sync-sheet" onclick="syncFromSheetAction()" class="shrink-0 whitespace-nowrap rounded-xl border border-cyan-500/40 bg-cyan-950/40 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-900/50 transition">📊 Kéo từ Sheet</button>
        <button type="button" id="btn-import-json" onclick="triggerImportJSON()" class="shrink-0 whitespace-nowrap rounded-xl border border-indigo-500/40 bg-indigo-950/40 px-3 py-1.5 text-xs font-semibold text-indigo-200 hover:bg-indigo-900/50 transition">📥 Nhập JSON</button>
        <input type="file" id="import-json-file" accept=".json,application/json" class="hidden" onchange="importBackupJSON(event)" />
        <button type="button" onclick="shuffleDailyWords()" class="shrink-0 whitespace-nowrap rounded-xl border border-slate-800 bg-black/80 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:border-cyan-400/50 transition">🔀 ${escapeHTML(t('daily_shuffle'))}</button>
        <button type="button" onclick="practiceAllDailyWords()" class="shrink-0 whitespace-nowrap rounded-xl ai-accent-btn px-3 py-1.5 text-xs font-semibold text-white hover:opacity-95 transition">⚡ ${escapeHTML(t('daily_mark_all'))}</button>
      </div>
    </div>
    ${!words.length
      ? `<div class="rounded-xl border border-slate-800 bg-black/75 p-6 text-center text-sm text-slate-400">Waiting for API words, translations, and images...</div>`
      : `<div class="grid gap-2.5 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
          ${words.map((w, idx) => {
            const practiced = state.practicedIds.includes(`daily-${w.id}`);
            const meaning = getItemTrans(w) || w.en;
            const imgSrc = getExternalImageURL(w);
            return `
              <div class="min-w-0 rounded-xl border ${practiced ? 'border-emerald-500/40 bg-emerald-950/20' : 'border-slate-800/90 bg-black/75'} p-3 flex flex-col justify-between gap-2">
                <div class="min-w-0">
                  <div data-img-wrap class="${imgSrc ? '' : 'hidden '}mb-2 overflow-hidden rounded-lg border border-slate-800/80 bg-black/70">
                    <img
                      src="${escapeHTML(imgSrc)}"
                      ${imgSrc ? '' : `data-topic-en="${escapeHTML(w.en)}"`}
                      alt="${escapeHTML(w.en)}"
                      loading="lazy"
                      decoding="async"
                      referrerpolicy="no-referrer"
                      onerror="handleImgFallback(this)"
                      class="${imgSrc ? '' : 'hidden '}h-20 w-full object-cover"
                    />
                  </div>
                  <div class="flex items-center justify-between gap-1">
                    <span class="text-[11px] font-mono text-slate-500">#${idx + 1}</span>
                    <button type="button" ${speakAttr(w.en)} class="shrink-0 rounded-md bg-indigo-600/80 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-indigo-500">🔊</button>
                  </div>
                  <div class="mt-1 text-sm font-bold text-white break-words">${escapeHTML(w.en)}</div>
                  <div class="ipa text-[11px] text-cyan-300 break-words">${escapeHTML(w.ipa)}</div>
                  <div class="mt-1 text-xs text-cyan-200 break-words">${escapeHTML(meaning)}</div>
                </div>
                <button type="button" onclick="markPracticed('daily-${w.id}')" class="w-full rounded-lg px-2 py-1 text-[11px] font-semibold ${practiced ? 'bg-emerald-500/20 text-emerald-300' : 'border border-slate-800 bg-slate-900/80 text-slate-300 hover:text-white'}">${practiced ? '✓ ' + escapeHTML(t('practiced')) : '+5 XP'}</button>
              </div>
            `;
          }).join('')}
        </div>`
    }
  `;
  hydrateTopicImages(wrap);
}

function renderAIStatusBar() {
  const summary = document.getElementById('ai-cat-summary');
  if (!summary) return;
  const count = Object.keys(state.aiCategories || {}).length;
  summary.textContent = count ? `${count} items • ${state.aiCategorySource === 'ai' ? 'AI' : 'Rules'}` : '';
}

function renderLessons() {
  const grid = document.getElementById('lessons-grid');
  const clearBtn = document.getElementById('lesson-search-clear');
  const countEl = document.getElementById('lesson-search-count');
  if (!grid) return;
  grid.classList.add('grid-cols-1', 'sm:grid-cols-2');
  loadTopicImgCache();
  const query = state.lessonSearch || '';
  if (clearBtn) clearBtn.classList.toggle('hidden', !query.trim());
  const catLabels = I18N[state.lang]?.cats || I18N.en.cats;
  const allItems = getAllItems();
  const filtered = allItems.filter((item) => {
    const effCat = getEffectiveCategory(item);
    const catMatch = state.category === 'All' || (state.category === 'AI Suggested' ? Boolean(state.aiCategories[item.id]) : effCat === state.category);
    return catMatch && matchesLessonSearch(item, query);
  });
  if (countEl) countEl.textContent = `${filtered.length} / ${allItems.length}`;
  renderAIStatusBar();
  if (!filtered.length) {
    grid.innerHTML = `<div class="sm:col-span-2 rounded-2xl border border-slate-800 bg-black/75 p-8 text-center text-sm text-slate-400">${escapeHTML(t('no_search_results'))}</div>`;
  } else {
    const visibleItems = filtered.slice(0, 120);
    grid.innerHTML = visibleItems.map((item) => {
      const practiced = state.practicedIds.includes(item.id);
      const aiMeta = state.aiCategories[item.id];
      const effCat = getEffectiveCategory(item);
      const meaning = getItemTrans(item) || item.en;
      return `
        <article class="min-w-0 flex flex-col justify-between rounded-2xl border glass-panel p-4 sm:p-5 transition hover:border-cyan-400/40">
          <div class="min-w-0">
            ${renderExternalVisualBanner(item, 'h-28 sm:h-32')}
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="rounded-lg bg-cyan-500/15 px-2.5 py-1 text-xs font-semibold text-cyan-300">${escapeHTML(catLabels[effCat] || effCat)}</span>
                ${aiMeta ? `<span class="rounded-lg bg-indigo-500/15 px-2 py-0.5 text-[11px] font-medium text-indigo-200">✦ ${Math.round((aiMeta.confidence || 0.7) * 100)}%</span>` : ''}
              </div>
              ${practiced ? `<span class="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-semibold text-emerald-300">✓ ${escapeHTML(t('practiced'))}</span>` : ''}
            </div>
            <h3 class="mt-3 text-base sm:text-lg font-bold text-white break-words">${escapeHTML(item.en)}</h3>
            <p class="ipa mt-1 text-xs text-slate-400 break-words">${escapeHTML(item.ipa)}</p>
            <p class="mt-3 text-sm font-medium text-cyan-200 break-words">${escapeHTML(meaning)}</p>
            <p class="mt-1.5 text-xs text-slate-400 break-words">${escapeHTML(getItemNote(item))}</p>
          </div>
          <div class="mt-5 flex flex-wrap gap-2">
            <button type="button" ${speakAttr(item.en)} class="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500 transition">🔊 ${escapeHTML(t('listen'))}</button>
            <button type="button" onclick="markPracticed('${item.id}')" class="rounded-xl border border-slate-800 bg-black/80 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-900 transition">${practiced ? '✓ ' + escapeHTML(t('practiced')) : escapeHTML(t('mark_practiced'))}</button>
          </div>
        </article>
      `;
    }).join('');
    hydrateTopicImages(grid);
  }
  renderDailyWordsFeed();
}

function markPracticed(id) {
  if (!state.practicedIds.includes(id)) {
    state.practicedIds.push(id);
    awardXP(String(id).startsWith('daily-') ? 5 : 15);
    showToast(t('correct_msg').replace('25', String(id).startsWith('daily-') ? '5' : '15'));
  } else {
    awardXP(3);
  }
  saveState();
  renderLessons();
}

function renderFlashcard() {
  const deck = getAllItems();
  if (!deck.length) return;
  const idx = ((state.flashcards.index || 0) % deck.length + deck.length) % deck.length;
  state.flashcards.index = idx;
  const item = deck[idx];
  const inner = document.getElementById('flashcard-inner');
  if (inner) inner.classList.toggle('rotate-y-180', Boolean(state.flashcards.flipped));
  const catLabels = I18N[state.lang]?.cats || I18N.en.cats;
  const badge = document.getElementById('fc-category-badge');
  const counter = document.getElementById('fc-counter');
  const front = document.getElementById('fc-front-text');
  const ipa = document.getElementById('fc-front-ipa');
  const backTrans = document.getElementById('fc-back-trans');
  const backNote = document.getElementById('fc-back-note');
  const pill = document.getElementById('fc-status-pill');
  const visual = document.getElementById('fc-visual');
  if (badge) badge.textContent = catLabels[item.category] || item.category;
  if (counter) counter.textContent = `${idx + 1} / ${deck.length}`;
  if (front) front.textContent = item.en;
  if (ipa) ipa.textContent = item.ipa;
  if (backTrans) backTrans.textContent = getItemTrans(item) || item.en;
  if (backNote) backNote.textContent = getItemNote(item);
  if (visual) {
    const imgSrc = getExternalImageURL(item);
    const wrap = visual.closest('[data-img-wrap]');
    if (imgSrc) {
      visual.referrerPolicy = 'no-referrer';
      visual.src = imgSrc;
      visual.alt = item.en;
      visual.classList.remove('hidden');
      if (wrap) wrap.classList.remove('hidden');
      visual.onerror = () => handleImgFallback(visual);
    } else {
      visual.dataset.topicEn = item.en;
      visual.dataset.topicHydrated = '0';
      hydrateTopicImages(wrap || document);
    }
  }
  const status = state.flashcards.status[item.id] || 'new';
  if (pill) {
    const map = {
      known: ['bg-emerald-500/20 text-emerald-300', t('status_known')],
      review: ['bg-amber-500/20 text-amber-300', t('status_review')],
      new: ['bg-slate-800 text-slate-400', t('status_new')],
    };
    const [cls, label] = map[status] || map.new;
    pill.className = `rounded-full px-2.5 py-0.5 text-[11px] font-medium ${cls}`;
    pill.textContent = label;
  }
  const statuses = Object.values(state.flashcards.status || {});
  const knownEl = document.getElementById('fc-known-count');
  const revEl = document.getElementById('fc-review-count');
  if (knownEl) knownEl.textContent = statuses.filter((s) => s === 'known').length;
  if (revEl) revEl.textContent = statuses.filter((s) => s === 'review').length;
}

function flipFlashcard() {
  state.flashcards.flipped = !state.flashcards.flipped;
  state.telemetry.flashcardFlips = (state.telemetry.flashcardFlips || 0) + 1;
  saveState({ skipGasSync: true });
  renderFlashcard();
}
function nextFlashcard() {
  const len = getAllItems().length;
  if (!len) return;
  state.flashcards.index = (state.flashcards.index + 1) % len;
  state.flashcards.flipped = false;
  saveState({ skipGasSync: true });
  renderFlashcard();
}
function prevFlashcard() {
  const len = getAllItems().length;
  if (!len) return;
  state.flashcards.index = (state.flashcards.index - 1 + len) % len;
  state.flashcards.flipped = false;
  saveState({ skipGasSync: true });
  renderFlashcard();
}
function markFlashcard(status) {
  const deck = getAllItems();
  const item = deck[state.flashcards.index % deck.length];
  if (!item) return;
  state.flashcards.status[item.id] = status;
  awardXP(status === 'known' ? 10 : 4);
  nextFlashcard();
}
function speakCurrentFlashcard() {
  const deck = getAllItems();
  const item = deck[state.flashcards.index % deck.length];
  if (item) speak(item.en);
}

function buildQuizQuestions() {
  const all = getAllItems();
  const pool = all.filter((it) => Boolean(getItemTrans(it)));
  const src = (pool.length >= 4 ? pool : all).slice(0, 50);
  if (!src.length) return [];
  return src.map((item, i) => {
    const distractors = src.filter((x) => x.id !== item.id).sort(() => Math.random() - 0.5).slice(0, 3);
    const isListening = i % 2 === 1;
    const options = [item, ...distractors].sort(() => Math.random() - 0.5);
    return {
      type: isListening ? 'listening' : 'meaning',
      item,
      options,
      answerId: item.id,
    };
  });
}

function renderQuiz() {
  const card = document.getElementById('quiz-card');
  if (!card) return;
  if (!state.quiz.questions.length) state.quiz.questions = buildQuizQuestions();
  if (!state.quiz.questions.length) {
    card.innerHTML = `<div class="p-6 text-center text-sm text-slate-400">Waiting for API lessons to build quiz...</div>`;
    return;
  }
  const q = state.quiz.questions[state.quiz.index % state.quiz.questions.length];
  const scoreEl = document.getElementById('quiz-score');
  const totalEl = document.getElementById('quiz-total');
  if (scoreEl) scoreEl.textContent = state.quiz.score;
  if (totalEl) totalEl.textContent = state.quiz.questions.length;
  const visualItem = q.type === 'listening' ? null : q.item;
  card.innerHTML = `
    ${visualItem ? renderExternalVisualBanner(visualItem, 'h-28 sm:h-32') : ''}
    <div class="flex items-center justify-between text-xs text-slate-400">
      <span>Q${state.quiz.index + 1} / ${state.quiz.questions.length}</span>
      <span class="rounded-lg bg-indigo-500/15 px-2.5 py-1 font-semibold text-indigo-300">${q.type === 'listening' ? '🎧 Listening' : '💡 Meaning'}</span>
    </div>
    ${q.type === 'listening'
      ? `<div class="mt-5 text-center"><p class="text-sm text-slate-300">${escapeHTML(t('listening_q'))}</p><button type="button" data-quiz-speak="1" class="mt-3 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500">🔊 ${escapeHTML(t('play_audio'))}</button></div>`
      : `<h3 class="mt-4 text-lg sm:text-xl font-bold text-white break-words">${escapeHTML(q.item.en)}</h3><p class="ipa mt-1 text-xs text-slate-400 break-words">${escapeHTML(q.item.ipa)}</p>`}
    <div class="mt-6 grid gap-3">
      ${q.options.map((opt) => {
        const label = q.type === 'listening' ? opt.en : (getItemTrans(opt) || opt.en);
        return `<button type="button" data-quiz-option="${escapeHTML(opt.id)}" class="quiz-opt w-full rounded-xl border border-slate-800 bg-black/80 px-4 py-3 text-left text-sm font-medium text-slate-200 hover:border-cyan-400/50 transition break-words">${escapeHTML(label)}</button>`;
      }).join('')}
    </div>
    <div id="quiz-feedback" class="mt-4 text-sm font-semibold"></div>
    <div class="mt-5 flex flex-wrap justify-end gap-2">
      <button type="button" data-quiz-restart="1" class="rounded-xl border border-slate-800 bg-black/80 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-900">${escapeHTML(t('restart_quiz'))}</button>
      <button type="button" data-quiz-next="1" class="rounded-xl ai-accent-btn px-4 py-2 text-xs font-semibold text-white">${escapeHTML(t('next_q'))} →</button>
    </div>
  `;
  hydrateTopicImages(card);
}

function answerQuiz(chosenId, btnEl) {
  if (state.quiz.answered || !state.quiz.questions.length) return;
  const q = state.quiz.questions[state.quiz.index % state.quiz.questions.length];
  state.quiz.answered = true;
  state.telemetry.quizAnswers = (state.telemetry.quizAnswers || 0) + 1;
  const fb = document.getElementById('quiz-feedback');
  const correct = chosenId === q.answerId;
  if (correct) {
    state.quiz.score += 1;
    awardXP(25);
    if (btnEl) btnEl.classList.add('border-emerald-400', 'bg-emerald-500/20', 'text-emerald-200');
    if (fb) { fb.className = 'mt-4 text-sm font-semibold text-emerald-300'; fb.textContent = t('correct_msg'); }
  } else {
    if (btnEl) btnEl.classList.add('border-rose-400', 'bg-rose-500/20', 'text-rose-200');
    if (fb) { fb.className = 'mt-4 text-sm font-semibold text-rose-300'; fb.textContent = `${t('wrong_msg')}: ${q.item.en}`; }
  }
  saveState();
}

function nextQuizQuestion() { state.quiz.index += 1; state.quiz.answered = false; renderQuiz(); }
function restartQuiz() { state.quiz = { index: 0, score: 0, answered: false, questions: buildQuizQuestions() }; renderQuiz(); }

function getPhrasebookDisplayText(item) {
  const en = String(item?.en || '').trim();
  const langOrder = [state.lang, 'lo', 'th', 'vi', 'en'].filter((v, i, a) => v && a.indexOf(v) === i);

  for (const code of langOrder) {
    if (code === 'en' && state.lang !== 'en') continue;
    const val = code === 'en' ? en : String(getItemTransForLang(item, code) || '').trim();
    if (val && val !== '—' && val !== '-') {
      return { code: code.toUpperCase(), text: val };
    }
  }
  return { code: 'EN', text: en };
}

function renderPhrasebook() {
  const list = document.getElementById('phrasebook-list');
  const sel = document.getElementById('pb-category');
  if (!list || !sel) return;

  const cats = typeof CATEGORIES !== 'undefined' && Array.isArray(CATEGORIES)
    ? CATEGORIES
    : ['All', 'Daily Life', 'Travel', 'Work & Tech', 'Phrases'];
  const catLabels = I18N[state.lang]?.cats || I18N.en.cats;
  const prevVal = sel.value || 'All';

  sel.innerHTML = cats
    .map((c) => `<option value="${c}">${escapeHTML(c === 'All' ? t('all_categories') : (catLabels[c] || c))}</option>`)
    .join('');
  sel.value = cats.includes(prevVal) ? prevVal : 'All';

  const q = (document.getElementById('pb-search')?.value || '').trim().toLowerCase();
  const rows = getAllItems().filter((item) => {
    const effCat = getEffectiveCategory(item);
    const catOk = sel.value === 'All' || effCat === sel.value;
    const allTrans = ['lo', 'th', 'vi', 'en']
      .map((l) => getItemTransForLang(item, l))
      .join(' ')
      .toLowerCase();
    const textOk =
      !q ||
      item.en.toLowerCase().includes(q) ||
      item.ipa.toLowerCase().includes(q) ||
      allTrans.includes(q);
    return catOk && textOk;
  }).slice(0, 120);

  list.innerHTML = rows.map((item) => {
    const imgSrc = getExternalImageURL(item);
    const currentTrans = getPhrasebookDisplayText(item);

    return `
      <div class="min-w-0 flex flex-col gap-3 rounded-2xl border glass-panel p-4">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="flex items-center gap-3 min-w-0 flex-1">
            <div data-img-wrap class="${imgSrc ? '' : 'hidden '}h-14 w-24 sm:h-16 sm:w-28 shrink-0 overflow-hidden rounded-xl border border-slate-800/80 bg-black/70">
              <img
                src="${escapeHTML(imgSrc)}"
                ${imgSrc ? '' : `data-topic-en="${escapeHTML(item.en)}"`}
                alt="${escapeHTML(item.en)}"
                loading="lazy"
                decoding="async"
                referrerpolicy="no-referrer"
                onerror="handleImgFallback(this)"
                class="${imgSrc ? '' : 'hidden '}h-full w-full object-cover"
              />
            </div>
            <div class="min-w-0">
              <div class="text-sm sm:text-base font-bold text-white break-words">${escapeHTML(item.en)}</div>
              <div class="ipa text-xs text-slate-400 break-words">${escapeHTML(item.ipa)}</div>
            </div>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <button type="button" ${speakAttr(item.en)} class="rounded-xl bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-500">🔊</button>
            <button type="button" onclick="copyText(${JSON.stringify(`${item.en} — ${currentTrans.text}`)})" class="rounded-xl border border-slate-800 bg-black/80 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-900">${escapeHTML(t('copy'))}</button>
          </div>
        </div>
        <div class="rounded-xl border border-slate-800/80 bg-black/65 px-3.5 py-2.5 text-sm text-slate-100">
          <span class="mr-2 rounded bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-cyan-300">${escapeHTML(currentTrans.code)}</span>
          <span class="break-words">${escapeHTML(currentTrans.text)}</span>
        </div>
      </div>
    `;
  }).join('');

  hydrateTopicImages(list);
}

function copyText(text) {
  navigator.clipboard?.writeText(text).catch(() => {});
  showToast(t('copied'));
}

function exportBackupJSON() {
  const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), state, items: getBaseLessons() }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'vong-english-backup.json';
  a.click();
  URL.revokeObjectURL(url);
  showToast(t('export_json'));
}

function triggerImportJSON() {
  const input = document.getElementById('import-json-file');
  if (!input) return;
  input.value = '';
  input.click();
}

function importBackupJSON(event) {
  const file = event.target?.files?.[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const parsed = JSON.parse(String(reader.result || '{}'));

      if (parsed.state && typeof parsed.state === 'object') {
        Object.assign(state, parsed.state, {
          flashcards: Object.assign({ index: 0, flipped: false, status: {} }, parsed.state.flashcards || {}),
          quiz: Object.assign({ index: 0, score: 0, answered: false, questions: [] }, parsed.state.quiz || {}),
        });
      }

      const normalized = Array.isArray(parsed)
        ? normalizeRemotePack({ items: parsed })
        : normalizeRemotePack(parsed);

      if (normalized.words.length) state.dailyWords = normalized.words;
      if (normalized.items.length) state.remoteItems = normalized.items;

      if (normalized.words.length || normalized.items.length) {
        state.packSource = 'json-import';
        state.dailyDateKey = parsed.date || getTodayKey();
        localStorage.setItem(
          DAILY_PACK_CACHE_KEY,
          JSON.stringify({
            dateKey: state.dailyDateKey,
            words: (state.dailyWords || []).slice(0, 50),
            items: (state.remoteItems || []).slice(0, 200),
          })
        );
      }

      saveState({ skipGasSync: true });
      await hydrateMissingTranslationsFromAI();
      state.quiz = { index: 0, score: 0, answered: false, questions: buildQuizQuestions() };
      applyI18n();
      showToast('Nhập JSON thành công');
    } catch {
      showToast('File JSON không hợp lệ');
    }
  };
  reader.readAsText(file);
}

function presetAIPrompt(topic) {
  const map = {
    Travel: 'Give me 3 polite English phrases for asking directions and booking a hotel, with IPA and Lao translation.',
    Interview: 'Give me 3 strong answers for a software/IoT engineering job interview, with IPA and Lao translation.',
    IoT: 'Explain ESP32 MQTT telemetry in simple English with 3 example sentences and Lao translation.',
  };
  const el = document.getElementById('ai-prompt');
  if (el) el.value = map[topic] || topic;
}

function buildOfflineTutorReply(prompt) {
  const clean = prompt.trim() || 'Daily English';
  return [
    `### ${clean}`,
    `- **Can you help me practice "${clean}" slowly?** — ຊ່ວຍຝຶກ "${clean}" ແບບຊ້າໆໄດ້ບໍ່?`,
    `- **Could you give me a natural example for work?** — ຂໍຕົວຢ່າງແບບທຳມະຊາດສຳລັບການເຮັດວຽກໄດ້ບໍ່?`,
  ].join('\n');
}

function renderMarkdownLite(md) {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const html = [];
  let inUl = false;
  let inOl = false;
  const closeLists = () => {
    if (inUl) { html.push('</ul>'); inUl = false; }
    if (inOl) { html.push('</ol>'); inOl = false; }
  };
  const inlineFmt = (s) => escapeHTML(s)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) { closeLists(); continue; }
    if (/^---+$/.test(line)) { closeLists(); html.push('<hr />'); continue; }
    const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) { closeLists(); const lvl = Math.min(4, hMatch[1].length); html.push(`<h${lvl}>${inlineFmt(hMatch[2])}</h${lvl}>`); continue; }
    const ulMatch = line.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) { if (inOl) { html.push('</ol>'); inOl = false; } if (!inUl) { html.push('<ul>'); inUl = true; } html.push(`<li>${inlineFmt(ulMatch[1])}</li>`); continue; }
    const olMatch = line.match(/^\d+[.)]\s+(.+)$/);
    if (olMatch) { if (inUl) { html.push('</ul>'); inUl = false; } if (!inOl) { html.push('<ol>'); inOl = true; } html.push(`<li>${inlineFmt(olMatch[1])}</li>`); continue; }
    closeLists();
    html.push(`<p>${inlineFmt(line)}</p>`);
  }
  closeLists();
  return html.join('');
}

async function callAIWorker(prompt) {
  const langNames = { lo: 'Lao', th: 'Thai', vi: 'Vietnamese', en: 'English' };
  const targetLang = langNames[state.lang] || 'Lao';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(`${AI_WORKER_URL}/api/ai-tutor`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        lang: state.lang,
        targetLang,
        model: DEFAULT_AI_MODEL,
        systemInstruction: `You are Vong English AI Tutor. Respond clearly in ${targetLang} paired with natural English examples and IPA phonetics. Keep formatting concise with short headings and bullet points.`,
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const text = data?.text || data?.reply || data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!text) throw new Error('Empty AI response');
    return { text: String(text).trim(), mode: 'Online AI' };
  } catch (err) {
    clearTimeout(timer);
    return { text: buildOfflineTutorReply(prompt), mode: `Offline Fallback (${err?.message || 'network'})` };
  }
}

async function askAITutor() {
  const promptEl = document.getElementById('ai-prompt');
  const outEl = document.getElementById('ai-output');
  const statusEl = document.getElementById('ai-status');
  const btn = document.getElementById('ai-send-btn');
  const prompt = (promptEl?.value || '').trim() || 'Travel English';
  state.telemetry.aiPrompts = (state.telemetry.aiPrompts || 0) + 1;
  saveState({ skipGasSync: true });
  if (btn) btn.disabled = true;
  if (statusEl) statusEl.textContent = 'Connecting to Auto Online AI...';
  const result = await callAIWorker(prompt);
  state.lastAIOutput = result.text;
  if (outEl) { outEl.dataset.lang = state.lang; outEl.innerHTML = renderMarkdownLite(result.text); }
  if (statusEl) statusEl.textContent = result.mode;
  if (btn) btn.disabled = false;
  awardXP(10);
}

async function askDockTutor() {
  const promptEl = document.getElementById('dock-prompt');
  const outEl = document.getElementById('dock-output');
  const prompt = (promptEl?.value || '').trim() || 'Quick English tip';
  if (outEl) outEl.innerHTML = '<p class="text-slate-400">Thinking...</p>';
  const result = await callAIWorker(prompt);
  state.lastAIOutput = result.text;
  if (outEl) { outEl.dataset.lang = state.lang; outEl.innerHTML = renderMarkdownLite(result.text); }
  const mainOut = document.getElementById('ai-output');
  if (mainOut) { mainOut.dataset.lang = state.lang; mainOut.innerHTML = renderMarkdownLite(result.text); }
  awardXP(5);
}

function speakAIOutput() {
  if (!state.lastAIOutput) return;
  const plain = cleanSpeechText(state.lastAIOutput, 320);
  if (plain) speak(plain);
}
function copyAIOutput() { if (state.lastAIOutput) copyText(state.lastAIOutput); }

function initBackgroundCanvas() {
  const canvas = document.getElementById('ai-bg-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(window.innerWidth * dpr);
    canvas.height = Math.floor(window.innerHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  window.addEventListener('resize', resize);
  const count = window.innerWidth < 640 ? 22 : 42;
  const pts = Array.from({ length: count }, () => ({
    x: Math.random() * window.innerWidth,
    y: Math.random() * window.innerHeight,
    vx: (Math.random() - 0.5) * 0.35,
    vy: (Math.random() - 0.5) * 0.35,
    r: Math.random() * 1.8 + 0.8,
  }));
  const tick = () => {
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      p.x += p.vx; p.y += p.vy;
      if (p.x < 0 || p.x > window.innerWidth) p.vx *= -1;
      if (p.y < 0 || p.y > window.innerHeight) p.vy *= -1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(103, 232, 249, 0.45)';
      ctx.fill();
      for (let j = i + 1; j < pts.length; j++) {
        const q = pts[j];
        const dist = Math.hypot(p.x - q.x, p.y - q.y);
        if (dist < 120) {
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(q.x, q.y);
          ctx.strokeStyle = `rgba(99, 102, 241, ${(1 - dist / 120) * 0.16})`;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
    }
    requestAnimationFrame(tick);
  };
  tick();
}

function applyResponsiveViewportGuards() {
  const syncViewportVar = () => {
    const vh = window.innerHeight * 0.01;
    document.documentElement.style.setProperty('--vh', `${vh}px`);
    if (!state.layout.manualOverride) {
      aiDecideLayout(false);
    } else {
      applyLayoutConfig();
    }
  };

  let resizeTimer = null;
  const onResize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(syncViewportVar, 180);
  };

  window.addEventListener('resize', onResize, { passive: true });
  window.addEventListener('orientationchange', () => setTimeout(syncViewportVar, 250), { passive: true });
  syncViewportVar();
}

document.addEventListener('DOMContentLoaded', async () => {
  loadState();
  loadTransCache();
  loadTopicImgCache();
  bindGlobalSpeakDelegation();
  applyResponsiveViewportGuards();

  if ('speechSynthesis' in window) {
    try {
      window.speechSynthesis.getVoices();
      window.speechSynthesis.addEventListener('voiceschanged', () => {
        pickEnglishVoice();
      });
    } catch {}
  }
  initBackgroundCanvas();

  document.querySelectorAll('.lang-btn').forEach((btn) => btn.addEventListener('click', async () => {
    state.lang = btn.dataset.lang;
    saveState({ skipGasSync: true });
    applyI18n();
    await syncDailyPackFromWorker(false);
    await hydrateMissingTranslationsFromAI();
    state.quiz = { index: 0, score: 0, answered: false, questions: buildQuizQuestions() };
    renderLessons();
    renderFlashcard();
    renderQuiz();
    renderPhrasebook();
  }));
  document.querySelectorAll('.tab-btn').forEach((btn) => btn.addEventListener('click', () => openTab(btn.dataset.tab)));
  document.getElementById('speed-normal')?.addEventListener('click', () => setSpeed(1.0));
  document.getElementById('speed-slow')?.addEventListener('click', () => setSpeed(0.65));
  document.getElementById('quiz-card')?.addEventListener('click', (e) => {
    const target = e.target.closest('button');
    if (!target) return;
    if (target.dataset.quizSpeak) {
      const q = state.quiz.questions[state.quiz.index % state.quiz.questions.length];
      if (q) speak(q.item.en);
    } else if (target.dataset.quizOption) {
      answerQuiz(target.dataset.quizOption, target);
    } else if (target.dataset.quizRestart) {
      restartQuiz();
    } else if (target.dataset.quizNext) {
      nextQuizQuestion();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (state.tab !== 'flashcards' || ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if (e.code === 'Space') { e.preventDefault(); flipFlashcard(); }
    if (e.code === 'ArrowRight') nextFlashcard();
    if (e.code === 'ArrowLeft') prevFlashcard();
  });

  setSpeed(state.speed || 1.0);
  openTab(state.tab || 'lessons');
  applyI18n();

  await loadProgressFromAppsScript();
  await syncDailyPackFromWorker(false);
  await hydrateMissingTranslationsFromAI();
  state.quiz.questions = buildQuizQuestions();
  renderXP();
  renderLessons();
  renderFlashcard();
  renderQuiz();
  renderPhrasebook();

  setTimeout(() => { if (!state.layout.manualOverride) aiDecideLayout(false); }, 1200);
});
