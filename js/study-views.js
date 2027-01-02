(() => {
  const IMPORT_STORAGE_KEY = 'vong_english_imported_vocab_v1';
  const IMPORT_BATCH_SIZE = 150;
  const IMPORT_MIN_BATCH_SIZE = 25;

  const ALLOWED_STATE_KEYS = [
    'lang',
    'voiceLang',
    'theme',
    'level',
    'streak',
    'xp',
    'progress',
    'practicedIds',
    'bookmarks',
    'notes',
    'quizStats',
    'appsScriptUrl',
    'flashcardIndex'
  ];

  const state = window.state || (window.state = {
    lang: 'lo',
    voiceLang: 'en-US',
    theme: 'dark',
    level: 1,
    streak: 0,
    xp: 0,
    progress: {},
    practicedIds: [],
    bookmarks: {},
    notes: {},
    quizStats: { correct: 0, total: 0 },
    flashcards: { index: 0, flipped: false, status: {} },
    activeCategory: 'ALL',
    searchQuery: '',
    appsScriptUrl: '',
    flashcardIndex: 0
  });

  let listenersBound = false;

  function escapeHTML(str = '') {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(msg) {
    if (typeof window.showToast === 'function' && window.showToast !== showToast) {
      window.showToast(msg);
      return;
    }
    console.log('[Toast]', msg);
  }

  function saveState() {
    if (typeof window.saveState === 'function' && window.saveState !== saveState) {
      window.saveState();
      return;
    }
    try {
      localStorage.setItem('study_app_state_v1', JSON.stringify(state));
    } catch (err) {
      console.warn('saveState error:', err);
    }
  }

  function isPlainObject(val) {
    return val !== null && typeof val === 'object' && !Array.isArray(val);
  }

  function looksLikeVocabEntry(val) {
    if (!isPlainObject(val)) return false;
    return Boolean(
      val['Word (EN)'] ||
        val.word ||
        val.en ||
        val.term ||
        val.English ||
        val.Translations ||
        val.translations
    );
  }

  function sleepMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function normalizeVocabItem(raw, fallbackIdx = 0) {
    if (typeof raw === 'string') {
      const word = raw.trim();
      return {
        id: `remote-${fallbackIdx + 1}`,
        en: word,
        word,
        category: 'Daily'
      };
    }
    if (!isPlainObject(raw)) return null;

    const transObj = isPlainObject(raw.Translations)
      ? raw.Translations
      : isPlainObject(raw.translations)
        ? raw.translations
        : {};

    const en = String(
      raw.en || raw['Word (EN)'] || raw.word || raw.term || raw.English || ''
    ).trim();
    if (!en) return null;

    const no = Number(raw.No ?? raw.no ?? fallbackIdx + 1);
    const id = raw.id
      ? String(raw.id)
      : Number.isFinite(no) && no > 0
        ? `vocab-${no}`
        : `remote-${fallbackIdx + 1}`;

    const lo = String(
      raw.lo || raw['Lao Meaning'] || (transObj.lo && transObj.lo.word) || ''
    ).trim();
    const th = String(
      raw.th || raw['Thai Meaning'] || (transObj.th && transObj.th.word) || ''
    ).trim();
    const vi = String(
      raw.vi || raw['Vietnamese Meaning'] || (transObj.vi && transObj.vi.word) || ''
    ).trim();

    const sentenceEn = String(
      raw.exampleEn || raw['Daily Sentence (EN)'] || (transObj.en && transObj.en.sentence) || ''
    ).trim();
    const sentenceLo = String(
      raw.exampleLo || raw['Lao Translation'] || (transObj.lo && transObj.lo.sentence) || ''
    ).trim();
    const sentenceTh = String(
      raw.exampleTh || raw['Thai Translation'] || (transObj.th && transObj.th.sentence) || ''
    ).trim();
    const sentenceVi = String(
      raw.exampleVi || raw['Vietnamese Translation'] || (transObj.vi && transObj.vi.sentence) || ''
    ).trim();

    const category = String(
      raw.category || raw.Category || raw['Sentence Category'] || 'Daily'
    ).trim();

    return {
      ...raw,
      id,
      No: Number.isFinite(no) && no > 0 ? no : fallbackIdx + 1,
      en,
      word: en,
      ipa: String(raw.ipa ?? raw.IPA ?? '').trim(),
      pos: String(raw.pos ?? raw.POS ?? '').trim(),
      level: String(raw.level ?? raw.Level ?? 'A1').trim(),
      category,
      lo,
      th,
      vi,
      trans: {
        ...(isPlainObject(raw.trans) ? raw.trans : {}),
        en: en,
        lo: lo || (raw.trans && raw.trans.lo) || '',
        th: th || (raw.trans && raw.trans.th) || '',
        vi: vi || (raw.trans && raw.trans.vi) || ''
      },
      examples: {
        en: sentenceEn,
        lo: sentenceLo,
        th: sentenceTh,
        vi: sentenceVi
      }
    };
  }

  function loadPersistedRemoteItems() {
    try {
      const saved = localStorage.getItem(IMPORT_STORAGE_KEY);
      if (!saved) return;
      const parsed = JSON.parse(saved);
      const rows = extractVocabRows(parsed);
      if (rows.length) {
        window.remoteItems = rows;
      }
    } catch (_) {}
  }

  function getAllItemsSafe() {
    if (typeof window.getAllItems === 'function') {
      const res = window.getAllItems();
      if (Array.isArray(res) && res.length) return res;
    }
    const base = Array.isArray(window.LESSONS) ? window.LESSONS : [];
    const daily = Array.isArray(window.DAILY_WORDS)
      ? window.DAILY_WORDS.map((w) => ({
          ...w,
          id: String(w.id || '').startsWith('daily-') ? w.id : `daily-${w.id}`
        }))
      : [];
    const remote = Array.isArray(window.remoteItems) ? window.remoteItems : [];
    const vocab9000 = Array.isArray(window.VOCAB_9000) ? window.VOCAB_9000 : [];
    const map = new Map();

    [...base, ...daily, ...remote, ...vocab9000].forEach((item, idx) => {
      if (!item) return;
      if (typeof item === 'string') {
        const id = `v9k-${idx}`;
        if (!map.has(id)) map.set(id, { id, en: item, category: 'Daily Life' });
        return;
      }
      const norm = normalizeVocabItem(item, idx) || item;
      const id = norm.id ? String(norm.id) : `item-${idx}`;
      if (!map.has(id)) map.set(id, { ...norm, id });
    });

    return Array.from(map.values());
  }

  function getCategoriesSafe() {
    if (Array.isArray(window.CATEGORIES) && window.CATEGORIES.length) {
      return ['ALL', ...window.CATEGORIES];
    }
    const set = new Set(['ALL']);
    getAllItemsSafe().forEach((item) => {
      if (item && item.category) set.add(String(item.category));
    });
    return Array.from(set);
  }

  function getItemMeaning(item) {
    if (!item) return '';
    const lang = state.lang || 'lo';
    return (
      (item.trans && item.trans[lang]) ||
      item[lang] ||
      item[`${lang === 'lo' ? 'Lao' : lang === 'th' ? 'Thai' : 'Vietnamese'} Meaning`] ||
      item.meaning ||
      (item.trans && item.trans.lo) ||
      item.lo ||
      (item.trans && item.trans.vi) ||
      item.vi ||
      item.en ||
      ''
    );
  }

  function getSpeakAttr(text) {
    if (typeof window.speakAttr === 'function') {
      return window.speakAttr(text);
    }
    return `data-speak="${encodeURIComponent(String(text || ''))}"`;
  }

  function sanitizeImportedState(rawState = {}) {
    if (!isPlainObject(rawState)) return {};
    const clean = {};

    for (const key of ALLOWED_STATE_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(rawState, key)) continue;
      const val = rawState[key];

      switch (key) {
        case 'lang':
        case 'voiceLang':
        case 'theme':
        case 'appsScriptUrl':
          if (typeof val === 'string') clean[key] = val.trim();
          break;
        case 'level':
        case 'streak':
        case 'xp':
        case 'flashcardIndex':
          if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
            clean[key] = Math.floor(val);
          }
          break;
        case 'progress':
        case 'bookmarks':
        case 'notes':
          if (isPlainObject(val)) clean[key] = val;
          break;
        case 'practicedIds':
          if (Array.isArray(val)) clean[key] = val.map(String);
          break;
        case 'quizStats':
          if (isPlainObject(val)) {
            clean[key] = {
              correct: Number.isFinite(Number(val.correct)) ? Number(val.correct) : 0,
              total: Number.isFinite(Number(val.total)) ? Number(val.total) : 0
            };
          }
          break;
      }
    }
    return clean;
  }

  function getAppsScriptEndpoint() {
    return (
      window.APPS_SCRIPT_URL ||
      state.appsScriptUrl ||
      localStorage.getItem('apps_script_url') ||
      ''
    ).trim();
  }

  function getGasProxyEndpoint() {
    const workerUrl = String(
      window.AI_WORKER_URL ||
        (typeof AI_WORKER_URL !== 'undefined' ? AI_WORKER_URL : '') ||
        '[https://multi-app-api.saisathomevongvilay.workers.dev](https://multi-app-api.saisathomevongvilay.workers.dev)'
    )
      .trim()
      .replace(/\/+$/, '');
    return workerUrl ? `${workerUrl}/api/gas` : '';
  }

  function extractVocabRows(parsed) {
    if (Array.isArray(parsed)) {
      return parsed
        .map((item, idx) => normalizeVocabItem(item, idx))
        .filter(Boolean);
    }
    if (!isPlainObject(parsed)) return [];

    const buckets = [
      parsed.vocabRows,
      parsed.items,
      parsed.rows,
      parsed.words,
      parsed.dailyWords,
      parsed.lessons,
      isPlainObject(parsed.payload) ? parsed.payload.vocabRows : null,
      isPlainObject(parsed.payload) ? parsed.payload.items : null,
      isPlainObject(parsed.payload) ? parsed.payload.rows : null,
      isPlainObject(parsed.payload) ? parsed.payload.words : null,
      isPlainObject(parsed.payload) ? parsed.payload.dailyWords : null
    ];

    for (const arr of buckets) {
      if (Array.isArray(arr) && arr.length) {
        return arr.map((item, idx) => normalizeVocabItem(item, idx)).filter(Boolean);
      }
    }

    const entries = Object.entries(parsed).filter(([, v]) => looksLikeVocabEntry(v));
    if (entries.length) {
      entries.sort(([a], [b]) => {
        const na = Number(a);
        const nb = Number(b);
        if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
        return String(a).localeCompare(String(b));
      });
      return entries
        .map(([k, v], idx) => normalizeVocabItem({ No: Number(k) || idx + 1, ...v }, idx))
        .filter(Boolean);
    }

    return [];
  }

  function isCache1To1100Payload(parsedBackup, vocabRows) {
    if (parsedBackup && parsedBackup.overwriteRange === '1-1100') return true;
    if (!Array.isArray(vocabRows) || vocabRows.length === 0) return false;
    const nos = vocabRows
      .map((r) => Number(r && (r.No ?? r.no)))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (!nos.length) return false;
    const allInRange = nos.every((n) => n >= 1 && n <= 1100);
    const hasMapKeys =
      isPlainObject(parsedBackup) &&
      !Array.isArray(parsedBackup.vocabRows) &&
      !Array.isArray(parsedBackup.items) &&
      !Array.isArray(parsedBackup.rows) &&
      Object.keys(parsedBackup).some((k) => /^\d+$/.test(k));
    return allInRange && (hasMapKeys || nos.length >= 50);
  }

  async function postAppsScriptJson(endpoint, bodyObj, timeoutMs = 45000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        signal: controller.signal,
        body: JSON.stringify(bodyObj)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function postImportBatch(bodyObj) {
    const proxyUrl = getGasProxyEndpoint();
    const directUrl = getAppsScriptEndpoint();
    const endpoints = [proxyUrl, directUrl].filter(Boolean);
    if (!endpoints.length) {
      return { ok: false, skipped: true, reason: 'missing_endpoint' };
    }

    let lastErr;
    for (const endpoint of endpoints) {
      for (let attempt = 0; attempt <= 2; attempt++) {
        try {
          return await postAppsScriptJson(endpoint, bodyObj, 45000);
        } catch (err) {
          lastErr = err;
          if (attempt < 2) await sleepMs(1500 * Math.pow(2, attempt));
        }
      }
    }
    throw lastErr;
  }

  async function sendRowsInChunks(rows, buildPayload, batchSize = IMPORT_BATCH_SIZE) {
    let idx = 0;
    let currentSize = batchSize;
    let totalUpdated = 0;
    let totalAppended = 0;
    let totalAdded = 0;
    let totalSkipped = 0;

    while (idx < rows.length) {
      const slice = rows.slice(idx, idx + currentSize);
      try {
        const res = await postImportBatch(buildPayload(slice));
        if (res && res.skipped) return res;
        if (res && res.ok === false) {
          throw new Error(res.error || 'Apps Script returned ok:false');
        }
        totalUpdated += Number((res && res.updated) || 0);
        totalAppended += Number((res && res.appended) || 0);
        totalAdded += Number((res && res.added) || 0);
        totalSkipped += Number((res && res.skippedDuplicates) || 0);
        idx += slice.length;
        currentSize = Math.min(batchSize, Math.max(currentSize, IMPORT_MIN_BATCH_SIZE));
        await sleepMs(250);
      } catch (err) {
        if (currentSize > IMPORT_MIN_BATCH_SIZE) {
          currentSize = Math.max(IMPORT_MIN_BATCH_SIZE, Math.floor(currentSize / 2));
          console.warn(`Batch failed, shrinking chunk to ${currentSize}:`, err);
          await sleepMs(1200);
        } else {
          throw err;
        }
      }
    }

    return {
      ok: true,
      updated: totalUpdated,
      appended: totalAppended,
      added: totalAdded,
      skippedDuplicates: totalSkipped
    };
  }

  async function pushImportToAppsScript(parsedBackup, vocabRows) {
    if (!getGasProxyEndpoint() && !getAppsScriptEndpoint()) {
      return { ok: false, skipped: true, reason: 'missing_endpoint' };
    }

    const rawState = isPlainObject(parsedBackup.state)
      ? parsedBackup.state
      : isPlainObject(parsedBackup.payload) && isPlainObject(parsedBackup.payload.state)
        ? parsedBackup.payload.state
        : parsedBackup;

    const safeState = sanitizeImportedState(rawState);
    const importedAt = new Date().toISOString();
    const useOverwrite1To1100 = isCache1To1100Payload(parsedBackup, vocabRows);

    if (Object.keys(safeState).length > 0) {
      const stateRes = await postImportBatch({
        action: 'import_backup',
        source: 'study-views.importBackupJSON',
        importedAt,
        payload: {
          version: parsedBackup.version || 1,
          state: safeState,
          vocabRows: []
        }
      });
      if (stateRes && stateRes.skipped) return stateRes;
    }

    if (!Array.isArray(vocabRows) || vocabRows.length === 0) {
      return { ok: true, mode: 'state_only' };
    }

    if (useOverwrite1To1100) {
      const rangeRes = await sendRowsInChunks(
        vocabRows,
        (chunk) => ({
          action: 'overwrite_1_1100',
          minNo: 1,
          maxNo: 1100,
          rows: chunk
        })
      );
      return { ...rangeRes, mode: 'overwrite_1_1100' };
    }

    const bulkRes = await sendRowsInChunks(
      vocabRows,
      (chunk) => ({
        action: 'bulk_save',
        rows: chunk
      })
    );
    return { ...bulkRes, mode: 'bulk_save' };
  }

  function exportBackupJSON() {
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      state: sanitizeImportedState(state),
      vocabRows: Array.isArray(window.remoteItems) ? window.remoteItems : []
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8'
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `study-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('ສົ່ງອອກໄຟລ໌ JSON ສຳເລັດ');
  }

  function triggerImportJSON() {
    const input =
      document.getElementById('importBackupJSON') ||
      document.getElementById('import-json-file');
    if (input) {
      input.click();
      return;
    }
    const fallback = document.createElement('input');
    fallback.type = 'file';
    fallback.accept = 'application/json,.json';
    fallback.addEventListener('change', importBackupJSON, { once: true });
    fallback.click();
  }

  async function importBackupJSON(fileOrEvent) {
    const file =
      fileOrEvent && fileOrEvent.target && fileOrEvent.target.files
        ? fileOrEvent.target.files[0]
        : fileOrEvent;
    if (!file) return;

    let localApplied = false;

    try {
      const text = await file.text();
      const parsed = JSON.parse(text);

      const rawState = isPlainObject(parsed.state)
        ? parsed.state
        : isPlainObject(parsed.payload) && isPlainObject(parsed.payload.state)
          ? parsed.payload.state
          : parsed;

      const safeState = sanitizeImportedState(rawState);
      const vocabRows = extractVocabRows(parsed);
      const hasState = Object.keys(safeState).length > 0;
      const hasVocab = vocabRows.length > 0;

      if (!hasState && !hasVocab) {
        throw new Error('ບໍ່ພົບຂໍ້ມູນ state ຫຼື vocabRows/items ໃນໄຟລ໌ JSON');
      }

      if (hasState) {
        Object.assign(state, safeState);
        if (state.appsScriptUrl) {
          try {
            localStorage.setItem('apps_script_url', state.appsScriptUrl);
          } catch (_) {}
        }
        saveState();
        localApplied = true;
      }

      if (hasVocab) {
        const existing = Array.isArray(window.remoteItems) ? window.remoteItems : [];
        const mergedMap = new Map();

        existing.forEach((item, idx) => {
          const norm = normalizeVocabItem(item, idx);
          if (!norm) return;
          mergedMap.set(norm.en.toLowerCase(), norm);
        });

        vocabRows.forEach((row) => {
          const key = String(row.en || '').toLowerCase();
          if (!key) return;
          mergedMap.set(key, { ...(mergedMap.get(key) || {}), ...row });
        });

        const merged = Array.from(mergedMap.values()).sort(
          (a, b) => (Number(a.No) || 0) - (Number(b.No) || 0)
        );
        window.remoteItems = merged;

        try {
          localStorage.setItem(IMPORT_STORAGE_KEY, JSON.stringify(merged));
        } catch (_) {}

        localApplied = true;
      }

      renderAll();

      try {
        const syncRes = await pushImportToAppsScript(parsed, vocabRows);
        if (syncRes && syncRes.skipped) {
          showToast(`ອິມພອດ ${vocabRows.length} ຄຳສັບໃນເຄື່ອງແລ້ວ (ຍັງບໍ່ໄດ້ຕັ້ງຄ່າ Apps Script)`);
        } else {
          showToast(`ອິມພອດ ${vocabRows.length} ຄຳສັບ ແລະ ບັນທຶກລົງ Google Sheets ສຳເລັດ`);
        }
      } catch (syncErr) {
        console.warn('pushImportToAppsScript failed:', syncErr);
        showToast(`ອິມພອດ ${vocabRows.length} ຄຳສັບໃນເຄື່ອງແລ້ວ ແຕ່ສົ່ງໄປ Google Sheets ບໍ່ສຳເລັດ`);
      }
    } catch (err) {
      console.error('importBackupJSON error:', err);
      showToast(
        localApplied
          ? 'ອິມພອດໃນເຄື່ອງແລ້ວ ແຕ່ສົ່ງໄປ Google Sheets ບໍ່ສຳເລັດ'
          : `ນຳເຂົ້າ JSON ບໍ່ສຳເລັດ: ${err.message || err}`
      );
    } finally {
      if (fileOrEvent && fileOrEvent.target) {
        fileOrEvent.target.value = '';
      }
    }
  }

  function buildQuizQuestions(count = 10) {
    const items = getAllItemsSafe();
    if (!items.length) return [];

    const pool = items.slice().sort(() => Math.random() - 0.5);
    const chosen = pool.slice(0, Math.min(count, pool.length));

    return chosen.map((item, idx) => {
      const prompt = item.en || item.term || item.word || item.id || `Q${idx + 1}`;
      const answer = getItemMeaning(item) || prompt;

      const distractors = items
        .filter((x) => x !== item)
        .sort(() => Math.random() - 0.5)
        .slice(0, 3)
        .map((x) => getItemMeaning(x) || x.en || 'Option');

      const options = Array.from(new Set([answer, ...distractors])).sort(
        () => Math.random() - 0.5
      );

      return {
        id: item.id || idx,
        prompt,
        answer,
        options,
        audioText: prompt
      };
    });
  }

  function renderCategoryPills() {
    const container =
      document.getElementById('categoryPills') ||
      document.getElementById('category-pills');
    if (!container) return;

    const cats = getCategoriesSafe();
    const active = state.activeCategory || 'ALL';
    const catDict = (window.I18N && window.I18N[state.lang] && window.I18N[state.lang].cats) || {};

    container.innerHTML = cats
      .map((cat) => {
        const isActive = cat === active;
        const label = cat === 'ALL' ? 'ທັງໝົດ' : (catDict[cat] || cat);
        return `<button type="button" class="pill shrink-0 whitespace-nowrap rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
          isActive
            ? 'ai-accent-btn text-white shadow'
            : 'border border-slate-800 bg-black/75 text-slate-300 hover:border-cyan-400/40'
        }" data-cat="${escapeHTML(cat)}">${escapeHTML(label)}</button>`;
      })
      .join('');
  }

  function renderLessons() {
    const container =
      document.getElementById('lessonsList') ||
      document.getElementById('lessons-grid');
    if (!container) return;

    const query = String(state.searchQuery || '').trim().toLowerCase();
    const activeCat = state.activeCategory || 'ALL';
    const progress = state.progress || {};
    const practicedArr = Array.isArray(state.practicedIds) ? state.practicedIds : [];
    const catDict = (window.I18N && window.I18N[state.lang] && window.I18N[state.lang].cats) || {};

    const items = getAllItemsSafe().filter((item) => {
      const catMatch = activeCat === 'ALL' || item.category === activeCat;
      if (!catMatch) return false;
      if (!query) return true;
      const haystack = [
        item.id,
        item.term,
        item.word,
        item.en,
        item.ipa,
        item.lo,
        item.th,
        item.vi,
        item.meaning,
        item.trans && item.trans.lo,
        item.trans && item.trans.th,
        item.trans && item.trans.vi
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });

    const countEl = document.getElementById('lesson-search-count');
    if (countEl) countEl.textContent = String(items.length);

    if (!items.length) {
      container.innerHTML = `<div class="empty-state col-span-full">ບໍ່ພົບບົດຮຽນ ຫຼື ຄຳສັບທີ່ຄົ້ນຫາ</div>`;
      return;
    }

    container.innerHTML = items
      .slice(0, 120)
      .map((item) => {
        const done = Boolean(progress[item.id] || practicedArr.includes(item.id));
        const title = item.en || item.term || item.word || item.id;
        const ipa = item.ipa ? String(item.ipa).trim() : '';
        const meaning = getItemMeaning(item);
        const note = (item.note && (item.note[state.lang] || item.note.en)) || '';
        const cat = catDict[item.category] || item.category || 'Daily Life';

        return `
          <article class="lesson-card ${done ? 'is-done' : ''}" data-id="${escapeHTML(item.id)}">
            <div>
              <div class="lesson-meta">
                <span class="badge">${escapeHTML(cat)}</span>
                <span class="status ${done ? 'done' : ''}">${done ? '✓ ຝຶກແລ້ວ' : 'ໃໝ່'}</span>
              </div>

              <div class="lesson-head">
                <h3 class="lesson-title">${escapeHTML(title)}</h3>
                ${ipa ? `<span class="ipa lesson-ipa">${escapeHTML(ipa)}</span>` : ''}
              </div>

              ${meaning ? `<p class="lesson-meaning">${escapeHTML(meaning)}</p>` : ''}
              ${note && note !== ipa ? `<p class="lesson-note">${escapeHTML(note)}</p>` : ''}
            </div>

            <div class="lesson-actions">
              <button type="button" class="btn-listen" ${getSpeakAttr(title)}>🔊 ຟັງ</button>
              <button type="button" class="btn-practice ${done ? 'done' : ''}" data-action="practice" data-id="${escapeHTML(item.id)}">
                ${done ? 'ຝຶກອີກຄັ້ງ' : 'ບັນທຶກ'}
              </button>
              <button type="button" class="btn-copy" data-copy="${escapeHTML(title)}" title="ຄັດລອກ">📋</button>
            </div>
          </article>
        `;
      })
      .join('');

    if (typeof window.hydrateTopicImages === 'function') {
      window.hydrateTopicImages(container);
    }
  }

  function markPracticed(itemId) {
    if (!itemId) return;
    state.progress = state.progress || {};
    state.practicedIds = Array.isArray(state.practicedIds) ? state.practicedIds : [];

    const alreadyDone = Boolean(state.progress[itemId] || state.practicedIds.includes(itemId));
    state.progress[itemId] = { done: true, updatedAt: new Date().toISOString() };
    if (!state.practicedIds.includes(itemId)) {
      state.practicedIds.push(itemId);
    }
    if (!alreadyDone) {
      state.xp = (Number(state.xp) || 0) + 10;
    }

    saveState();
    if (typeof window.renderXP === 'function') window.renderXP();
    renderLessons();
    showToast(alreadyDone ? 'ອັບເດດການຝຶກແລ້ວ' : 'ບັນທຶກການຝຶກແລ້ວ (+10 XP)');
  }

  function renderQuiz() {
    const container =
      document.getElementById('quiz-card') ||
      document.getElementById('quizContainer');
    if (!container) return;

    const items = getAllItemsSafe();
    const totalEl = document.getElementById('quiz-total');
    const scoreEl = document.getElementById('quiz-score');

    if (items.length < 4) {
      container.innerHTML = `<div class="empty-state">ຂໍ້ມູນບໍ່ພຽງພໍສຳລັບສ້າງ Quiz</div>`;
      return;
    }

    const q = buildQuizQuestions(1)[0];
    if (!q) return;

    const stats = state.quizStats || { correct: 0, total: 0 };
    if (totalEl) totalEl.textContent = String(stats.total);
    if (scoreEl) scoreEl.textContent = String(stats.correct);

    container.innerHTML = `
      <div class="quiz-card space-y-4" data-answer="${escapeHTML(q.answer)}">
        <div class="flex items-center justify-between gap-2">
          <div class="quiz-question text-xl font-extrabold text-white">${escapeHTML(q.prompt)}</div>
          <button type="button" class="rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500" ${getSpeakAttr(q.audioText)}>🔊 ຟັງ</button>
        </div>
        <div class="quiz-options grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          ${q.options
            .map(
              (text) => `
                <button type="button" class="quiz-option rounded-xl border border-slate-700 bg-slate-900/90 px-4 py-3 text-left text-sm font-semibold text-slate-100 hover:border-cyan-400 transition" data-option-value="${escapeHTML(text)}">
                  ${escapeHTML(text)}
                </button>`
            )
            .join('')}
        </div>
        <div class="flex justify-end">
          <button type="button" onclick="renderQuiz()" class="rounded-xl border border-slate-700 bg-black/80 px-4 py-2 text-xs font-semibold text-cyan-200 hover:border-cyan-400">ຂໍ້ຕໍ່ໄປ →</button>
        </div>
      </div>
    `;
  }

  window.renderFlashcard = function renderFlashcard() {
    const items = getAllItemsSafe();
    const frontEl = document.getElementById('fc-front-text');
    const ipaEl = document.getElementById('fc-front-ipa');
    const backTransEl = document.getElementById('fc-back-trans');
    const backNoteEl = document.getElementById('fc-back-note');
    const badgeEl = document.getElementById('fc-category-badge');
    const counterEl = document.getElementById('fc-counter');
    const knownEl = document.getElementById('fc-known-count');
    const reviewEl = document.getElementById('fc-review-count');
    const pillEl = document.getElementById('fc-status-pill');

    if (!frontEl || !backTransEl) return;

    if (!items.length) {
      frontEl.textContent = 'ບໍ່ມີຂໍ້ມູນ Flashcard';
      backTransEl.textContent = '';
      if (counterEl) counterEl.textContent = '0 / 0';
      return;
    }

    const idx = (((Number(state.flashcardIndex) || 0) % items.length) + items.length) % items.length;
    state.flashcardIndex = idx;
    const item = items[idx];

    const word = item.en || item.term || item.word || item.id || '';
    const meaning = getItemMeaning(item);
    const note = (item.note && (item.note[state.lang] || item.note.en)) || item.ipa || '';

    frontEl.textContent = word;
    if (ipaEl) ipaEl.textContent = item.ipa || '';
    backTransEl.textContent = meaning;
    if (backNoteEl) backNoteEl.textContent = note;
    if (badgeEl) badgeEl.textContent = item.category || 'Daily Life';
    if (counterEl) counterEl.textContent = `${idx + 1} / ${items.length}`;

    const statusMap = (state.flashcards && state.flashcards.status) || {};
    const curStatus = statusMap[word] || 'new';
    if (pillEl) {
      pillEl.textContent = curStatus === 'known' ? 'ຈື່ແລ້ວ' : curStatus === 'review' ? 'ທົບທວນ' : 'ໃໝ່';
    }
    const vals = Object.values(statusMap);
    if (knownEl) knownEl.textContent = String(vals.filter((v) => v === 'known').length);
    if (reviewEl) reviewEl.textContent = String(vals.filter((v) => v === 'review').length);
  };

  window.renderPhrasebook = function renderPhrasebook() {
    const listEl =
      document.getElementById('phrasebook-list') ||
      document.getElementById('phrasebookList');
    const selectEl = document.getElementById('pb-category');
    const searchEl = document.getElementById('pb-search');
    if (!listEl) return;

    const allItems = getAllItemsSafe();

    if (selectEl && !selectEl.dataset.populated) {
      const cats = getCategoriesSafe();
      selectEl.innerHTML = cats
        .map((c) => `<option value="${escapeHTML(c)}">${c === 'ALL' ? 'ທຸກໝວດ' : escapeHTML(c)}</option>`)
        .join('');
      selectEl.dataset.populated = '1';
    }

    const selectedCat = selectEl ? selectEl.value : 'ALL';
    const q = String((searchEl ? searchEl.value : state.searchQuery) || '').trim().toLowerCase();

    const items = allItems.filter((item) => {
      const catOk = selectedCat === 'ALL' || item.category === selectedCat;
      if (!catOk) return false;
      if (!q) return true;
      return JSON.stringify(item).toLowerCase().includes(q);
    });

    if (!items.length) {
      listEl.innerHTML = `<div class="empty-state col-span-full">ບໍ່ມີຂໍ້ມູນ Phrasebook</div>`;
      return;
    }

    listEl.innerHTML = items
      .slice(0, 80)
      .map((item) => {
        const title = item.en || item.term || item.word || item.id;
        const meaning = getItemMeaning(item);
        return `
          <article class="lesson-card">
            <div>
              <div class="lesson-meta">
                <span class="badge">${escapeHTML(item.category || 'Phrases')}</span>
              </div>
              <h3 class="lesson-title">${escapeHTML(title)}</h3>
              <p class="lesson-meaning">${escapeHTML(meaning)}</p>
            </div>
            <div class="lesson-actions">
              <button type="button" class="btn-listen" ${getSpeakAttr(title)}>🔊 ຟັງ</button>
              <button type="button" class="btn-copy" data-copy="${escapeHTML(title)}">📋 ຄັດລອກ</button>
            </div>
          </article>
        `;
      })
      .join('');
  };

  function bindEventsOnce() {
    if (listenersBound) return;
    listenersBound = true;

    document.addEventListener('click', (e) => {
      const pill = e.target.closest('#categoryPills [data-cat], #category-pills [data-cat]');
      if (pill) {
        state.activeCategory = pill.dataset.cat || 'ALL';
        renderCategoryPills();
        renderLessons();
        return;
      }

      const practiceBtn = e.target.closest('[data-action="practice"][data-id]');
      if (practiceBtn) {
        markPracticed(practiceBtn.dataset.id);
        return;
      }

      const prevCard = e.target.closest('[data-action="prev-flashcard"]');
      if (prevCard) {
        const items = getAllItemsSafe();
        if (items.length) {
          state.flashcardIndex = ((Number(state.flashcardIndex) || 0) - 1 + items.length) % items.length;
          saveState();
          window.renderFlashcard();
        }
        return;
      }

      const nextCard = e.target.closest('[data-action="next-flashcard"]');
      if (nextCard) {
        const items = getAllItemsSafe();
        if (items.length) {
          state.flashcardIndex = ((Number(state.flashcardIndex) || 0) + 1) % items.length;
          saveState();
          window.renderFlashcard();
        }
        return;
      }

      const quizOpt = e.target.closest('.quiz-option');
      if (quizOpt) {
        const card = quizOpt.closest('.quiz-card');
        if (!card || card.dataset.answered === '1') return;
        card.dataset.answered = '1';

        const correctAns = card.dataset.answer;
        const pickedAns = quizOpt.dataset.optionValue || quizOpt.textContent.trim();
        const isCorrect = pickedAns === correctAns;

        state.quizStats = state.quizStats || { correct: 0, total: 0 };
        state.quizStats.total += 1;
        if (isCorrect) {
          state.quizStats.correct += 1;
          state.xp = (Number(state.xp) || 0) + 15;
          quizOpt.classList.add('border-emerald-400', 'bg-emerald-950/60', 'text-emerald-200');
          showToast('ຖືກຕ້ອງ! +15 XP');
        } else {
          quizOpt.classList.add('border-rose-400', 'bg-rose-950/60', 'text-rose-200');
          showToast(`ຍັງບໍ່ຖືກ — ຄຳຕອບ: ${correctAns}`);
        }

        const totalEl = document.getElementById('quiz-total');
        const scoreEl = document.getElementById('quiz-score');
        if (totalEl) totalEl.textContent = String(state.quizStats.total);
        if (scoreEl) scoreEl.textContent = String(state.quizStats.correct);

        saveState();
        if (typeof window.renderXP === 'function') window.renderXP();
      }
    });

    const importInput =
      document.getElementById('importBackupJSON') ||
      document.getElementById('import-json-file');
    if (importInput) {
      importInput.addEventListener('change', importBackupJSON);
    }

    const exportBtn = document.getElementById('exportBackupJSON');
    if (exportBtn) {
      exportBtn.addEventListener('click', exportBackupJSON);
    }
  }

  function renderAll() {
    bindEventsOnce();
    renderCategoryPills();
    renderLessons();
    renderQuiz();
    if (typeof window.renderFlashcard === 'function') window.renderFlashcard();
    if (typeof window.renderPhrasebook === 'function') window.renderPhrasebook();
  }

  window.getAllItemsSafe = getAllItemsSafe;
  window.getCategoriesSafe = getCategoriesSafe;
  window.getItemMeaning = getItemMeaning;
  window.buildQuizQuestions = buildQuizQuestions;
  window.exportBackupJSON = exportBackupJSON;
  window.triggerImportJSON = triggerImportJSON;
  window.importBackupJSON = importBackupJSON;
  window.pushImportToAppsScript = pushImportToAppsScript;
  window.markPracticed = markPracticed;
  window.renderCategoryPills = renderCategoryPills;
  window.renderLessons = renderLessons;
  window.renderQuiz = renderQuiz;
  window.renderAll = renderAll;

  function boot() {
    loadPersistedRemoteItems();
    renderAll();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
