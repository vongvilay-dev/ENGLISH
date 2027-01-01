/* study-views.js */
(() => {
  const ALLOWED_STATE_KEYS = [
    'lang',
    'voiceLang',
    'theme',
    'level',
    'streak',
    'xp',
    'progress',
    'bookmarks',
    'notes',
    'quizStats',
    'appsScriptUrl'
  ];

  const state = window.state || (window.state = {
    lang: 'lo',
    voiceLang: 'en-US',
    theme: 'dark',
    level: 1,
    streak: 0,
    xp: 0,
    progress: {},
    bookmarks: {},
    notes: {},
    quizStats: { correct: 0, total: 0 },
    activeCategory: 'ALL',
    searchQuery: '',
    appsScriptUrl: ''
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

  function getAllItemsSafe() {
    if (typeof window.getAllItems === 'function') {
      return window.getAllItems() || [];
    }
    const base = Array.isArray(window.LESSONS) ? window.LESSONS : [];
    const daily = Array.isArray(window.DAILY_WORDS)
      ? window.DAILY_WORDS.map((w) => ({
          ...w,
          id: String(w.id || '').startsWith('daily-') ? w.id : `daily-${w.id}`
        }))
      : [];
    const map = new Map();
    [...base, ...daily].forEach((item, idx) => {
      const id = item && item.id ? String(item.id) : `item-${idx}`;
      if (!map.has(id)) map.set(id, { ...item, id });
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

  function isPlainObject(val) {
    return val !== null && typeof val === 'object' && !Array.isArray(val);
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
          if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
            clean[key] = Math.floor(val);
          }
          break;
        case 'progress':
        case 'bookmarks':
        case 'notes':
          if (isPlainObject(val)) clean[key] = val;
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

  async function pushImportToAppsScript(parsedBackup) {
    const endpoint = getAppsScriptEndpoint();
    if (!endpoint) {
      return { ok: false, skipped: true, reason: 'missing_endpoint' };
    }

    const safeState = sanitizeImportedState(parsedBackup.state || parsedBackup);
    const vocabRows = Array.isArray(parsedBackup.vocabRows)
      ? parsedBackup.vocabRows
      : Array.isArray(parsedBackup.items)
        ? parsedBackup.items
        : [];

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        signal: controller.signal,
        body: JSON.stringify({
          action: 'import_backup',
          source: 'study-views.importBackupJSON',
          importedAt: new Date().toISOString(),
          payload: {
            version: parsedBackup.version || 1,
            state: safeState,
            vocabRows
          }
        })
      });

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  function exportBackupJSON() {
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      state: sanitizeImportedState(state)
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
    const input = document.getElementById('importBackupJSON');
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

    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const safeState = sanitizeImportedState(parsed.state || parsed);

      if (!Object.keys(safeState).length) {
        throw new Error('ບໍ່ພົບຂໍ້ມູນ state ທີ່ຖືກຕ້ອງໃນໄຟລ໌ JSON');
      }

      Object.assign(state, safeState);
      if (state.appsScriptUrl) {
        try {
          localStorage.setItem('apps_script_url', state.appsScriptUrl);
        } catch (_) {}
      }
      saveState();
      renderAll();

      const syncRes = await pushImportToAppsScript(parsed);
      if (syncRes && syncRes.skipped) {
        showToast('ອິມພອດໃນເຄື່ອງແລ້ວ (ຍັງບໍ່ໄດ້ຕັ້ງຄ່າ URL Apps Script)');
      } else {
        showToast('ອິມພອດ ແລະ ບັນທຶກລົງ Google Sheets ສຳເລັດ');
      }
    } catch (err) {
      console.error('importBackupJSON error:', err);
      if (state && state.progress) {
        showToast('ອິມພອດໃນເຄື່ອງແລ້ວ ແຕ່ສົ່ງໄປ Google Sheets ບໍ່ສຳເລັດ');
      } else {
        showToast(`ອິມພອດ JSON ບໍ່ສຳເລັດ: ${err.message || err}`);
      }
    } finally {
      if (fileOrEvent && fileOrEvent.target) {
        fileOrEvent.target.value = '';
      }
    }
  }

  function renderCategoryPills() {
    const container = document.getElementById('categoryPills');
    if (!container) return;

    const cats = getCategoriesSafe();
    const active = state.activeCategory || 'ALL';

    container.innerHTML = cats
      .map((cat) => {
        const isActive = cat === active;
        const label = cat === 'ALL' ? 'ທັງໝົດ' : cat;
        return `<button type="button" class="pill ${isActive ? 'active' : ''}" data-cat="${escapeHTML(cat)}">${escapeHTML(label)}</button>`;
      })
      .join('');
  }

  function renderLessons() {
    const container = document.getElementById('lessonsList');
    if (!container) return;

    const query = String(state.searchQuery || '').trim().toLowerCase();
    const activeCat = state.activeCategory || 'ALL';
    const progress = state.progress || {};

    const items = getAllItemsSafe().filter((item) => {
      const catMatch = activeCat === 'ALL' || item.category === activeCat;
      if (!catMatch) return false;
      if (!query) return true;
      const haystack = [
        item.id,
        item.term,
        item.word,
        item.en,
        item.lo,
        item.th,
        item.vi,
        item.meaning
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });

    if (!items.length) {
      container.innerHTML = `<div class="empty-state">ບໍ່ພົບບົດຮຽນ ຫຼື ຄຳສັບທີ່ຄົ້ນຫາ</div>`;
      return;
    }

    container.innerHTML = items
      .slice(0, 120)
      .map((item) => {
        const done = Boolean(progress[item.id]);
        const title = item.term || item.word || item.en || item.id;
        const meaning = item[state.lang] || item.meaning || item.lo || item.vi || '';
        const cat = item.category || 'General';

        return `
          <article class="lesson-card ${done ? 'is-done' : ''}" data-id="${escapeHTML(item.id)}">
            <div class="lesson-meta">
              <span class="badge">${escapeHTML(cat)}</span>
              <span class="status">${done ? 'ຝຶກແລ້ວ' : 'ໃໝ່'}</span>
            </div>
            <h3 class="lesson-title">${escapeHTML(title)}</h3>
            <p class="lesson-meaning">${escapeHTML(meaning)}</p>
            <div class="lesson-actions">
              <button type="button" class="btn-practice" data-action="practice" data-id="${escapeHTML(item.id)}">
                ${done ? 'ຝຶກອີກຄັ້ງ' : 'ບັນທຶກວ່າຝຶກແລ້ວ'}
              </button>
            </div>
          </article>
        `;
      })
      .join('');
  }

  function markPracticed(itemId) {
    if (!itemId) return;
    state.progress = state.progress || {};
    const alreadyDone = Boolean(state.progress[itemId]);

    state.progress[itemId] = {
      done: true,
      updatedAt: new Date().toISOString()
    };

    if (!alreadyDone) {
      state.xp = (Number(state.xp) || 0) + 10;
    }

    saveState();
    renderLessons();
    showToast(alreadyDone ? 'ອັບເດດການຝຶກແລ້ວ' : 'ບັນທຶກການຝຶກແລ້ວ (+10 XP)');
  }

  function renderQuiz() {
    const container = document.getElementById('quizContainer');
    if (!container) return;

    const items = getAllItemsSafe();
    if (items.length < 4) {
      container.innerHTML = `<div class="empty-state">ຂໍ້ມູນບໍ່ພຽງພໍສຳລັບສ້າງ Quiz</div>`;
      return;
    }

    const target = items[Math.floor(Math.random() * items.length)];
    const options = [target];
    const pool = items.filter((x) => x.id !== target.id);

    while (options.length < 4 && pool.length) {
      const idx = Math.floor(Math.random() * pool.length);
      options.push(pool.splice(idx, 1)[0]);
    }
    options.sort(() => Math.random() - 0.5);

    const question = target.en || target.term || target.word || target.id;
    container.innerHTML = `
      <div class="quiz-card" data-answer="${escapeHTML(target.id)}">
        <div class="quiz-question">${escapeHTML(question)}</div>
        <div class="quiz-options">
          ${options
            .map((opt) => {
              const text = opt[state.lang] || opt.meaning || opt.lo || opt.vi || opt.en || opt.id;
              return `<button type="button" class="quiz-option" data-option-id="${escapeHTML(opt.id)}">${escapeHTML(text)}</button>`;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  if (typeof window.renderPhrasebook !== 'function') {
    window.renderPhrasebook = function renderPhrasebook() {
      const container =
        document.getElementById('phrasebookList') ||
        document.getElementById('phrasebookContainer');
      if (!container) return;

      const q = String(state.searchQuery || '').trim().toLowerCase();
      const items = getAllItemsSafe().filter((item) => {
        if (!q) return true;
        return JSON.stringify(item).toLowerCase().includes(q);
      });

      container.innerHTML = items.length
        ? items
            .slice(0, 80)
            .map((item) => {
              const title = item.en || item.term || item.word || item.id;
              const meaning =
                item[state.lang] ||
                (item.trans && item.trans[state.lang]) ||
                item.meaning ||
                item.lo ||
                item.vi ||
                '';
              return `
                <div class="phrase-item">
                  <strong>${escapeHTML(title)}</strong>
                  <div>${escapeHTML(meaning)}</div>
                </div>
              `;
            })
            .join('')
        : `<div class="empty-state">ບໍ່ມີຂໍ້ມູນ Phrasebook</div>`;
    };
  }

  function bindEventsOnce() {
    if (listenersBound) return;
    listenersBound = true;

    document.addEventListener('click', (e) => {
      const pill = e.target.closest('#categoryPills [data-cat]');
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

      const quizOpt = e.target.closest('.quiz-option[data-option-id]');
      if (quizOpt) {
        const card = quizOpt.closest('.quiz-card');
        if (!card || card.dataset.answered === '1') return;
        card.dataset.answered = '1';

        const correctId = card.dataset.answer;
        const pickedId = quizOpt.dataset.optionId;
        const isCorrect = pickedId === correctId;

        state.quizStats = state.quizStats || { correct: 0, total: 0 };
        state.quizStats.total += 1;
        if (isCorrect) {
          state.quizStats.correct += 1;
          state.xp = (Number(state.xp) || 0) + 15;
          quizOpt.classList.add('is-correct');
          showToast('ຖືກຕ້ອງ! +15 XP');
        } else {
          quizOpt.classList.add('is-wrong');
          const rightBtn = card.querySelector(`.quiz-option[data-option-id="${CSS.escape(correctId)}"]`);
          if (rightBtn) rightBtn.classList.add('is-correct');
          showToast('ຍັງບໍ່ຖືກ ລອງໃໝ່ໃນຄຳຖາມຕໍ່ໄປ');
        }
        saveState();
      }
    });

    const importInput = document.getElementById('importBackupJSON');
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
    if (typeof window.renderPhrasebook === 'function') {
      window.renderPhrasebook();
    }
  }

  window.exportBackupJSON = exportBackupJSON;
  window.triggerImportJSON = triggerImportJSON;
  window.importBackupJSON = importBackupJSON;
  window.pushImportToAppsScript = pushImportToAppsScript;
  window.markPracticed = markPracticed;
  window.renderCategoryPills = renderCategoryPills;
  window.renderLessons = renderLessons;
  window.renderQuiz = renderQuiz;
  window.renderAll = renderAll;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', renderAll);
  } else {
    renderAll();
  }
})();
