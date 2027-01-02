const STORAGE_KEY = 'vong_english_studio_v1';
const LAYOUT_STORAGE_KEY = 'vong_english_layout_v1';
const DAILY_PACK_CACHE_KEY = 'vong_english_daily_pack_v9';
const TOPIC_IMG_CACHE_KEY = 'vong_topic_img_cache_v4';
const TRANS_CACHE_KEY = 'vong_trans_cache_v2';
const AI_WORKER_URL = window.AI_WORKER_URL || 'https://multi-app-api.saisathomevongvilay.workers.dev';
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

const state = window.state || (window.state = {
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
});

function getTodayKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function normalizeVocab9000Entry(raw, idx) {
  if (typeof raw === 'string') {
    const en = raw.trim();
    return { id: `v9k-${idx}`, category: 'Daily Life', en, ipa: '', image: '', trans: { lo: '', th: '', vi: '', en }, note: { lo: '', th: '', vi: '', en: '' } };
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
    id: w.id, category: w.category || 'Daily Life', en: w.en, ipa: w.ipa || '',
    image: w.image || '', trans: w.trans || {}, note: w.note || { lo: '', th: '', vi: '', en: '' }, isDaily: true,
  }));
  return [...getBaseLessons(), ...dailyAsItems];
}

function getExternalImageURL(item) {
  const candidates = [item?.image, item?.imageUrl, item?.thumbnail];
  for (const url of candidates) {
    if (typeof url === 'string' && /^https?:\/\//i.test(url.trim())) return url.trim();
  }
  return '';
}

function escapeHTML(str) {
  return String(str ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function getTransCacheKey(en, lang) { return `${lang}::${String(en || '').trim().toLowerCase()}`; }

function loadTransCache() {
  try {
    const obj = JSON.parse(localStorage.getItem(TRANS_CACHE_KEY) || '{}');
    Object.entries(obj || {}).forEach(([k, v]) => { if (typeof v === 'string' && v.trim()) transMemoryCache.set(k, v.trim()); });
  } catch {}
}

function saveTransCache() {
  try {
    localStorage.setItem(TRANS_CACHE_KEY, JSON.stringify(Object.fromEntries(Array.from(transMemoryCache.entries()).slice(-600))));
  } catch {}
}

function loadTopicImgCache() {
  try {
    const obj = JSON.parse(localStorage.getItem(TOPIC_IMG_CACHE_KEY) || '{}');
    Object.entries(obj || {}).forEach(([k, v]) => { if (typeof v === 'string' && /^https?:\/\//i.test(v)) topicImgMemoryCache.set(k, v); });
  } catch {}
}

function saveTopicImgCache() {
  try {
    const valid = Array.from(topicImgMemoryCache.entries()).filter(([, v]) => typeof v === 'string' && /^https?:\/\//i.test(v)).slice(-200);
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
  if (typeof cached === 'string' && /^https?:\/\//i.test(cached)) return cached;
  if (topicImgInflight.has(key)) return topicImgInflight.get(key);

  const req = (async () => {
    try {
      const commonsUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrlimit=3&gsrsearch=${encodeURIComponent(query)}&prop=imageinfo&iiprop=url&iiurlwidth=480&format=json&origin=*`;
      const res = await fetch(commonsUrl);
      if (res.ok) {
        const data = await res.json();
        const hit = Object.values(data?.query?.pages || {}).find((p) => p?.imageinfo?.[0]?.thumburl || p?.imageinfo?.[0]?.url);
        const url = hit?.imageinfo?.[0]?.thumburl || hit?.imageinfo?.[0]?.url || '';
        if (/^https?:\/\//i.test(url)) { topicImgMemoryCache.set(key, url); saveTopicImgCache(); return url; }
      }
      const firstWord = encodeURIComponent(query.split(/\s+/)[0] || '');
      if (firstWord) {
        const wikiRes = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${firstWord}`);
        if (wikiRes.ok) {
          const thumb = (await wikiRes.json())?.thumbnail?.source || '';
          if (/^https?:\/\//i.test(thumb)) { topicImgMemoryCache.set(key, thumb); saveTopicImgCache(); return thumb; }
        }
      }
      return '';
    } catch { return ''; }
    finally { topicImgInflight.delete(key); }
  })();
  topicImgInflight.set(key, req);
  return req;
}

function handleImgFallback(imgEl) {
  if (!imgEl) return;
  imgEl.onerror = null;
  imgEl.classList.add('hidden');
  imgEl.closest('[data-img-wrap]')?.classList.add('hidden');
}

function hydrateTopicImages(container = document) {
  const imgs = Array.from(container.querySelectorAll('img[data-topic-en]'));
  if (!imgs.length) return;
  const loadImg = async (img) => {
    if (img.dataset.topicHydrated === '1') return;
    img.dataset.topicHydrated = '1';
    const url = await fetchTopicImageURL({ en: img.dataset.topicEn || '' });
    if (!url) return handleImgFallback(img);
    img.onerror = () => handleImgFallback(img);
    img.src = url;
    img.classList.remove('hidden');
    img.closest('[data-img-wrap]')?.classList.remove('hidden');
  };
  imgs.slice(0, 12).forEach(loadImg);
  if (!('IntersectionObserver' in window)) return imgs.slice(12).forEach(loadImg);
  const io = new IntersectionObserver((entries) => {
    entries.forEach((entry) => { if (entry.isIntersecting) { io.unobserve(entry.target); loadImg(entry.target); } });
  }, { rootMargin: '400px' });
  imgs.slice(12).forEach((img) => io.observe(img));
}

function renderExternalVisualBanner(item, heightClass = 'h-32') {
  const src = getExternalImageURL(item);
  const alt = escapeHTML(item?.en || item?.category || 'Lesson');
  return `<div data-img-wrap class="${src ? '' : 'hidden '}mb-3 overflow-hidden rounded-xl border border-slate-800/90 bg-black/70"><img src="${escapeHTML(src)}" ${src ? '' : `data-topic-en="${alt}"`} alt="${alt}" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="handleImgFallback(this)" class="${src ? '' : 'hidden '}${heightClass} w-full object-cover" /></div>`;
}

function parseJSONFromAIText(rawText) {
  const cleaned = String(rawText || '').replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim();
  for (const re of [/\[[\s\S]*\]/, /\{[\s\S]*\}/]) {
    const m = cleaned.match(re);
    if (m) { try { return JSON.parse(m[0]); } catch {} }
  }
  return null;
}

function getItemTransForLang(item, lang) {
  const en = String(item?.en || '').trim();
  if (!en) return '';
  const direct = String(item?.trans?.[lang] || '').trim();
  if (direct && direct !== '—' && direct !== '-' && (lang === 'en' || direct.toLowerCase() !== en.toLowerCase())) return direct;
  const cached = transMemoryCache.get(getTransCacheKey(en, lang));
  return typeof cached === 'string' && cached.trim() ? cached.trim() : (lang === 'en' ? en : '');
}

function getItemTrans(item) { return getItemTransForLang(item, state.lang); }
function getItemNote(item) { return String(item?.note?.[state.lang] || item?.note?.en || item?.ipa || '').trim(); }

function rerenderTranslatedViews() {
  if (typeof renderLessons === 'function') renderLessons();
  if (typeof renderFlashcard === 'function') renderFlashcard();
  if (typeof renderPhrasebook === 'function') renderPhrasebook();
  if (!state.quiz.answered && state.quiz.questions.length && typeof renderQuiz === 'function') renderQuiz();
}

async function batchTranslateDynamic(texts, lang) {
  const cleanList = Array.from(new Set((texts || []).map((x) => String(x || '').trim()).filter(Boolean)));
  if (!cleanList.length || lang === 'en') return {};
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(`${AI_WORKER_URL}/api/translate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lang, items: cleanList }), signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      const map = (await res.json())?.translations;
      if (map && typeof map === 'object' && Object.keys(map).length) return map;
    }
  } catch { clearTimeout(timer); }

  const out = {};
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(4, cleanList.length) }, async () => {
    while (cursor < cleanList.length) {
      const src = cleanList[cursor++];
      const c = new AbortController();
      const tm = setTimeout(() => c.abort(), 2500);
      try {
        const r = await fetch(
          `[https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=$](https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=$){encodeURIComponent(lang)}&dt=t&q=${encodeURIComponent(src)}`,
          { signal: c.signal }
        );
        clearTimeout(tm);
        if (!r.ok) continue;
        const j = await r.json();
        const txt = Array.isArray(j?.[0]) ? j[0].map((row) => row?.[0] || '').join('') : '';
        if (txt.trim()) out[src] = txt.trim();
      } catch { clearTimeout(tm); }
    }
  }));

  return out;
}

async function hydrateMissingTranslationsFromAI() {
  if (_autoTranslateRunning || state.lang === 'en') return;
  const missing = Array.from(new Set(getAllItems().map((it) => String(it?.en || '').trim()).filter((en) => en && !getItemTransForLang({ en }, state.lang)))).slice(0, 200);
  if (!missing.length) return;
  _autoTranslateRunning = true;
  try {
    for (let i = 0; i < missing.length; i += 20) {
      const chunk = missing.slice(i, i + 20);
      const map = await batchTranslateDynamic(chunk, state.lang);
      let changed = 0;
      for (const src of chunk) {
        const val = String(map?.[src] || map?.[src.toLowerCase()] || '').trim();
        if (val) { transMemoryCache.set(getTransCacheKey(src, state.lang), val); changed++; }
      }
      if (changed > 0) { saveTransCache(); rerenderTranslatedViews(); }
    }
  } finally { _autoTranslateRunning = false; }
}

function mapSheetCategory(catRaw, levelRaw) {
  const c = String(catRaw || '').trim().toLowerCase();
  if (['travel', 'journey'].includes(c)) return 'Travel';
  if (['tech', 'work', 'business', 'study'].includes(c)) return 'Work & Tech';
  if (['greetings', 'daily', 'food', 'lifestyle'].includes(c)) return 'Daily Life';
  return levelRaw ? 'Phrases' : 'Daily Life';
}

function normalizeRemotePack(payload) {
  const rawList = Array.isArray(payload?.dailyWords)
    ? payload.dailyWords
    : Array.isArray(payload?.words)
      ? payload.words
      : Array.isArray(payload?.items)
        ? payload.items
        : Array.isArray(payload?.lessons)
          ? payload.lessons
          : [];

  const rows = rawList.filter((r) => r && (r.en || r.word || r['Word (EN)'] || r['Daily Sentence (EN)']));
  const validCategories = typeof CATEGORIES !== 'undefined' && Array.isArray(CATEGORIES)
    ? CATEGORIES
    : ['All', 'Daily Life', 'Travel', 'Work & Tech', 'Phrases'];

  const words = rows.slice(0, 20).map((w, i) => {
    const en = String(w.en ?? w.word ?? w['Word (EN)'] ?? w['Daily Sentence (EN)'] ?? '').trim();
    const ipa = String(w.ipa ?? w.IPA ?? '').trim();
    const transObj = typeof w.trans === 'object' && w.trans ? w.trans : {};
    const lo = String(transObj.lo ?? w['Lao Meaning'] ?? w['Lao Translation'] ?? w.Lao ?? w.LO ?? '').trim();
    const th = String(transObj.th ?? w['Thai Meaning'] ?? w['Thai Translation'] ?? w.Thai ?? w.TH ?? '').trim();
    const vi = String(transObj.vi ?? w['Vietnamese Meaning'] ?? w['Vietnamese Translation'] ?? w.Vietnamese ?? w.VI ?? '').trim();
    const noteText = [w.POS, w.Level, w['Daily Sentence (EN)']].filter(Boolean).join(' • ') || String(w.note?.lo ?? w.note ?? w.Note ?? ipa ?? '').trim();

    return {
      id: String(w.id ?? w.No ?? w._row ?? `sheet-dw-${i}`),
      en,
      ipa,
      image: String(w.image ?? w.Image ?? w.imageUrl ?? w.thumbnail ?? '').trim(),
      category: mapSheetCategory(w.category ?? w.Category, w.Level),
      trans: { lo, th, vi, en },
      note: { lo: noteText, th: noteText, vi: noteText, en: noteText },
    };
  });

  const items = rows.map((it, i) => {
    const word = String(it['Word (EN)'] ?? it.word ?? it.en ?? '').trim();
    const sentence = String(it['Daily Sentence (EN)'] ?? '').trim();
    const en = word || sentence;
    const transObj = typeof it.trans === 'object' && it.trans ? it.trans : {};
    const noteObj = typeof it.note === 'object' && it.note ? it.note : {};
    const catMapped = mapSheetCategory(it.category ?? it.Category, it.Level);
    const category = validCategories.includes(catMapped) ? catMapped : 'Daily Life';
    const noteFallback = [it.POS, it.Level, sentence && word ? sentence : ''].filter(Boolean).join(' • ');

    return {
      id: String(it.id ?? it.No ?? it._row ?? `sheet-it-${i}`),
      category,
      en,
      ipa: String(it.ipa ?? it.IPA ?? '').trim(),
      image: String(it.image ?? it.Image ?? it.imageUrl ?? it.thumbnail ?? '').trim(),
      trans: {
        lo: String(transObj.lo ?? it['Lao Meaning'] ?? it['Lao Translation'] ?? it.Lao ?? it.LO ?? '').trim(),
        th: String(transObj.th ?? it['Thai Meaning'] ?? it['Thai Translation'] ?? it.Thai ?? it.TH ?? '').trim(),
        vi: String(transObj.vi ?? it['Vietnamese Meaning'] ?? it['Vietnamese Translation'] ?? it.Vietnamese ?? it.VI ?? '').trim(),
        en,
      },
      note: {
        lo: String(noteObj.lo ?? it['Lao Translation'] ?? noteFallback).trim(),
        th: String(noteObj.th ?? it['Thai Translation'] ?? noteFallback).trim(),
        vi: String(noteObj.vi ?? it['Vietnamese Translation'] ?? noteFallback).trim(),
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
    const res = await fetch(`${AI_WORKER_URL}/api/gas?action=pack&lang=${encodeURIComponent(state.lang)}&date=${encodeURIComponent(dateKey)}`, { signal: controller.signal, cache: 'no-store' });
    clearTimeout(timer);
    if (!res.ok) return null;
    const normalized = normalizeRemotePack(await res.json());
    if (normalized.words.length || normalized.items.length) {
      if (normalized.words.length) state.dailyWords = normalized.words;
      if (normalized.items.length) state.remoteItems = normalized.items;
      state.packSource = 'gas'; state.packError = '';
      return normalized;
    }
    return null;
  } catch { return null; }
}

async function syncFromSheetAction() {
  const btn = document.getElementById('btn-sync-sheet');
  const todayKey = getTodayKey();
  state.dailyDateKey = todayKey;
  if (btn) { btn.disabled = true; btn.textContent = '⏳ ກຳລັງດຶງ...'; }
  showToast('ກຳລັງດຶງຂໍ້ມູນຈາກ Google Sheets...');
  try {
    let pack = await syncFromAppsScript(todayKey);
    if (!pack) {
      const res = await fetch(`${AI_WORKER_URL}/api/english-pack?lang=${encodeURIComponent(state.lang)}&date=${encodeURIComponent(todayKey)}&refresh=1&v=9`, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        pack = normalizeRemotePack(data);
        if (pack.words.length) state.dailyWords = pack.words;
        if (pack.items.length) state.remoteItems = pack.items;
        state.packSource = data?.source || 'api';
      }
    }
    if (pack && (pack.words.length || pack.items.length)) {
      localStorage.setItem(DAILY_PACK_CACHE_KEY, JSON.stringify({ dateKey: todayKey, words: (state.dailyWords || []).slice(0, 50), items: (state.remoteItems || []).slice(0, 200) }));
      await hydrateMissingTranslationsFromAI();
      state.quiz = { index: 0, score: 0, answered: false, questions: typeof buildQuizQuestions === 'function' ? buildQuizQuestions() : [] };
      if (typeof renderXP === 'function') renderXP();
      if (typeof renderLessons === 'function') renderLessons();
      if (typeof renderFlashcard === 'function') renderFlashcard();
      if (typeof renderQuiz === 'function') renderQuiz();
      if (typeof renderPhrasebook === 'function') renderPhrasebook();
      showToast(`ດຶງຈາກຊີດສຳເລັດ (${state.remoteItems.length || state.dailyWords.length} ລາຍການ)`);
    } else showToast('ບໍ່ພົບຂໍ້ມູນໃນຊີດ');
  } catch (err) { showToast(`ດຶງບໍ່ສຳເລັດ: ${err?.message || 'error'}`); }
  finally { if (btn) { btn.disabled = false; btn.textContent = '📊 ດຶງຈາກຊີດ'; } }
}

async function loadProgressFromAppsScript() {
  try {
    const res = await fetch(`${AI_WORKER_URL}/api/gas?action=progress&userId=${encodeURIComponent(GAS_USER_ID)}`, { cache: 'no-store' });
    if (!res.ok) return;
    const p = (await res.json())?.progress;
    if (!p) return;
    let changed = false;
    if (Number(p.xp || 0) > (state.xp || 0)) { state.xp = Number(p.xp || 0); changed = true; }
    if (Number(p.streak || 1) > (state.streak || 1)) { state.streak = Number(p.streak || 1); changed = true; }
    if (Array.isArray(p.practicedIds) && p.practicedIds.length > (state.practicedIds || []).length) {
      state.practicedIds = Array.from(new Set([...(state.practicedIds || []), ...p.practicedIds])); changed = true;
    }
    if (changed) { saveState({ skipGasSync: true }); if (typeof renderXP === 'function') renderXP(); }
  } catch {}
}

function scheduleGasProgressSync() {
  clearTimeout(_gasSyncTimer);
  _gasSyncTimer = setTimeout(async () => {
    try {
      await fetch(`${AI_WORKER_URL}/api/gas`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save_progress', progress: { userId: GAS_USER_ID, xp: state.xp || 0, streak: state.streak || 1, practicedIds: (state.practicedIds || []).slice(-300) } }),
      });
    } catch {}
  }, 1500);
}

async function generatePackViaAIAPI(dateKey) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(`${AI_WORKER_URL}/api/ai-tutor`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: `Generate a fresh English study pack for date ${dateKey} as strict JSON only (no markdown). Schema: {"dailyWords":[{"id":"dw-1","en":"...","ipa":"/.../","trans":{"lo":"...","th":"...","vi":"...","en":"..."}}],"items":[{"id":"it-1","category":"Daily Life","en":"...","ipa":"/.../","trans":{"lo":"...","th":"...","vi":"...","en":"..."}}]}`,
        lang: state.lang, model: DEFAULT_AI_MODEL, systemInstruction: 'Return valid JSON only.',
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`AI HTTP ${res.status}`);
    const data = await res.json();
    return normalizeRemotePack(parseJSONFromAIText(data?.text || data?.reply || ''));
  } catch (err) { clearTimeout(timer); state.packError = err?.message || 'AI pack error'; return { words: [], items: [] }; }
}

async function syncDailyPackFromWorker(force = false) {
  const todayKey = getTodayKey();
  state.dailyDateKey = todayKey;
  if (!force) {
    try {
      const cached = JSON.parse(localStorage.getItem(DAILY_PACK_CACHE_KEY) || 'null');
      if (cached && cached.dateKey === todayKey && ((cached.words?.length) || (cached.items?.length))) {
        state.dailyWords = cached.words || []; state.remoteItems = cached.items || []; state.packSource = 'cache';
      }
    } catch {}
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const res = await fetch(`${AI_WORKER_URL}/api/english-pack?lang=${encodeURIComponent(state.lang)}&date=${encodeURIComponent(todayKey)}&v=9${force ? '&refresh=1' : ''}`, { signal: controller.signal, cache: 'no-store' });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const normalized = normalizeRemotePack(await res.json());
    if (normalized.words.length || normalized.items.length) {
      if (normalized.words.length) state.dailyWords = normalized.words;
      if (normalized.items.length) state.remoteItems = normalized.items;
      state.packSource = 'api'; state.packError = '';
      localStorage.setItem(DAILY_PACK_CACHE_KEY, JSON.stringify({ dateKey: todayKey, words: state.dailyWords.slice(0, 50), items: state.remoteItems.slice(0, 200) }));
      hydrateMissingTranslationsFromAI();
      return true;
    }
    throw new Error('Empty API pack');
  } catch (err) {
    state.packError = err?.message || 'API error';
    const gasPack = await syncFromAppsScript(todayKey);
    if (gasPack) { hydrateMissingTranslationsFromAI(); return true; }
    const aiPack = await generatePackViaAIAPI(todayKey);
    if (aiPack.words.length || aiPack.items.length) {
      if (aiPack.words.length) state.dailyWords = aiPack.words;
      if (aiPack.items.length) state.remoteItems = aiPack.items;
      state.packSource = 'ai-api'; state.packError = '';
      hydrateMissingTranslationsFromAI();
      return true;
    }
    const vocab9000 = getVocab9000List();
    if (!state.dailyWords.length) state.dailyWords = (typeof DAILY_WORDS !== 'undefined' && DAILY_WORDS.length) ? DAILY_WORDS.slice(0, 20) : vocab9000.slice(0, 20);
    if (!state.remoteItems.length && vocab9000.length) { state.remoteItems = vocab9000; state.packSource = 'vocab-9000'; }
    if (!state.dailyWords.length && !state.remoteItems.length) state.packSource = 'empty';
    hydrateMissingTranslationsFromAI();
    return false;
  }
}

if (typeof window.showToast !== 'function') {
  window.showToast = function showToast(msg) {
    const toast = document.getElementById('toast');
    const text = document.getElementById('toast-text');
    if (!toast || !text) {
      console.log('[Toast]', msg);
      return;
    }
    text.textContent = msg;
    toast.classList.remove('opacity-0', 'translate-y-4');
    toast.classList.add('opacity-100', 'translate-y-0');
    clearTimeout(window.showToast._timer);
    window.showToast._timer = setTimeout(() => {
      toast.classList.remove('opacity-100', 'translate-y-0');
      toast.classList.add('opacity-0', 'translate-y-4');
    }, 2200);
  };
}

if (typeof window.getAllItemsSafe !== 'function') {
  window.getAllItemsSafe = function getAllItemsSafeFallback() {
    if (typeof getAllItems === 'function') return getAllItems() || [];
    return Array.isArray(window.VOCAB_9000) ? window.VOCAB_9000 : [];
  };
}

if (typeof window.buildQuizQuestions !== 'function') {
  window.buildQuizQuestions = function buildQuizQuestionsFallback(count = 10) {
    const items = window.getAllItemsSafe();
    return items.slice(0, count).map((item, idx) => ({
      id: item?.id || idx,
      prompt: item?.en || item?.word || `Q${idx + 1}`,
      answer: item?.trans?.[state.lang] || item?.meaning || item?.en || '',
      options: [],
      audioText: item?.en || '',
    }));
  };
}
