/* layout-audio.js */
(() => {
  const storageKey =
    typeof STORAGE_KEY !== 'undefined'
      ? STORAGE_KEY
      : window.STORAGE_KEY || 'vong_english_studio_v1';
  const layoutStorageKey =
    typeof LAYOUT_STORAGE_KEY !== 'undefined'
      ? LAYOUT_STORAGE_KEY
      : window.LAYOUT_STORAGE_KEY || 'vong_english_layout_v1';
  const aiWorkerUrl = String(
    (typeof AI_WORKER_URL !== 'undefined' ? AI_WORKER_URL : window.AI_WORKER_URL) || ''
  ).replace(/\/+$/, '');

  const getStateObj = () =>
    window.state ||
    (window.state = {
      lang: 'lo',
      tab: 'lessons',
      category: 'All',
      speed: 1.0,
      xp: 0,
      streak: 1,
      lastVisit: '',
      practicedIds: [],
      progress: {},
      flashcards: { index: 0, flipped: false, status: {} },
      quiz: { index: 0, score: 0, answered: false, questions: [] },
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

  window.I18N = window.I18N || {
    en: {
      subtitle: '4-language English learning workspace',
      days: 'days',
      practiced: 'practiced',
      fc_known: 'known',
      search_placeholder: 'Search...',
      lesson_search_placeholder: 'Search lessons...',
      ai_placeholder: 'Ask AI Tutor...',
      export_layout: 'Export Layout',
      presets: {
        bento: 'Bento',
        'focus-study': 'Focus',
        'split-tutor': 'Split Tutor',
        'compact-mobile': 'Compact',
        'zen-reader': 'Zen',
      },
      widget_names: { 'xp-bar': 'XP Bar', 'ai-dock': 'AI Dock' },
    },
  };

  let audioUnlocked = false;
  let ttsPlaySeq = 0;
  let ttsKeepAliveTimer = null;
  let ttsFallbackTimer = null;
  let ttsAudioEl = null;
  let ttsAudioBlobUrl = '';

  function getTodayKeyLocal() {
    if (typeof window.getTodayKey === 'function' && window.getTodayKey !== getTodayKeyLocal) {
      return window.getTodayKey();
    }
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  function escapeHTMLLocal(str = '') {
    if (typeof escapeHTML === 'function' && escapeHTML !== escapeHTMLLocal) {
      return escapeHTML(str);
    }
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function t(key) {
    const state = getStateObj();
    const lang = state.lang || 'lo';
    const dict = window.I18N || {};
    return dict[lang]?.[key] ?? dict.en?.[key] ?? key;
  }

  function callRenderFn(name) {
    const fn = window[name];
    if (typeof fn === 'function') {
      try {
        return fn();
      } catch (err) {
        console.warn(`[${name}] error:`, err);
      }
    }
  }

  function showToast(msg) {
    const toast = document.getElementById('toast');
    const text = document.getElementById('toast-text');
    if (!toast || !text) {
      console.log('[Toast]', msg);
      return;
    }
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
    const state = getStateObj();
    state.layout = state.layout || {};
    try {
      const parsed = JSON.parse(localStorage.getItem(storageKey) || 'null');
      if (parsed) {
        Object.assign(state, parsed, {
          flashcards: Object.assign({ index: 0, flipped: false, status: {} }, parsed.flashcards || {}),
          quiz: Object.assign({ index: 0, score: 0, answered: false, questions: [] }, parsed.quiz || {}),
          telemetry: Object.assign(
            {
              tabSwitches: 0,
              aiPrompts: 0,
              quizAnswers: 0,
              flashcardFlips: 0,
              sessionStart: Date.now(),
              lastActiveTab: 'lessons',
            },
            parsed.telemetry || {}
          ),
        });
      }
    } catch {}

    try {
      const rawLayout = JSON.parse(localStorage.getItem(layoutStorageKey) || 'null');
      if (rawLayout) state.layout = Object.assign({}, state.layout, rawLayout);
    } catch {}

    if (!Array.isArray(state.layout.hiddenWidgets)) state.layout.hiddenWidgets = ['auto-layout-bar'];
    if (!state.layout.hiddenWidgets.includes('auto-layout-bar')) state.layout.hiddenWidgets.push('auto-layout-bar');

    const today = getTodayKeyLocal();
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    if (state.lastVisit !== today) {
      if (state.lastVisit === yesterday) state.streak = (state.streak || 1) + 1;
      else if (state.lastVisit) state.streak = 1;
      state.lastVisit = today;
    }
  }

  function saveState(opts = {}) {
    const state = getStateObj();
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({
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
        })
      );
      localStorage.setItem(layoutStorageKey, JSON.stringify(state.layout || {}));
    } catch {}
    if (!opts.skipGasSync && typeof scheduleGasProgressSync === 'function') {
      scheduleGasProgressSync();
    }
  }

  function awardXP(amount) {
    const state = getStateObj();
    state.xp = (state.xp || 0) + amount;
    saveState();
    renderXP();
  }

  function renderXP() {
    const state = getStateObj();
    const xp = state.xp || 0;
    const level = Math.floor(xp / 100) + 1;
    const inLevel = xp % 100;
    const setText = (id, v) => {
      const el = document.getElementById(id);
      if (el) el.textContent = v;
    };
    setText('xp-count', xp);
    setText('streak-count', state.streak || 1);
    setText('ui-days', t('days'));
    setText('level-label', `Level ${level}`);
    setText('xp-progress-text', `${inLevel} / 100 XP`);
    const barEl = document.getElementById('xp-bar');
    if (barEl) barEl.style.width = `${inLevel}%`;
    const knownCount = Object.values(state.flashcards?.status || {}).filter((v) => v === 'known').length;
    const totalItems = typeof getAllItems === 'function' ? getAllItems().length : 0;
    const practicedCount = Array.isArray(state.practicedIds)
      ? state.practicedIds.length
      : Object.keys(state.progress || {}).length;
    setText('mastered-summary', `${practicedCount}/${totalItems} ${t('practiced')} • ${knownCount} ${t('fc_known')}`);
  }

  function scoreLayoutsForContext() {
    const state = getStateObj();
    const isMobile = window.innerWidth < 768;
    const dwellSec = Math.max(1, Math.round((Date.now() - (state.telemetry?.sessionStart || Date.now())) / 1000));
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
    if ((state.telemetry?.aiPrompts || 0) >= 2 && !isMobile) scores['split-tutor'] += 14;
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
    const state = getStateObj();
    const root = document.getElementById('ai-layout-root');
    const shell = document.getElementById('ai-workspace-shell');
    if (!root || !shell) return;
    const cfg = state.layout || {};
    root.dataset.layoutMode = cfg.mode || 'bento';
    root.dataset.density = cfg.density || 'comfortable';
    root.dataset.accent = cfg.accent || 'cyan-violet';
    (cfg.order?.length ? cfg.order : ['auto-layout-bar', 'xp-bar', 'active-section', 'ai-dock']).forEach((id) => {
      const el = shell.querySelector(`[data-layout-id="${id}"]`);
      if (el) shell.appendChild(el);
    });
    const hiddenSet = new Set(cfg.hiddenWidgets || ['auto-layout-bar']);
    hiddenSet.add('auto-layout-bar');
    shell.querySelectorAll('.layout-widget').forEach((el) => {
      const id = el.getAttribute('data-layout-id');
      el.classList.toggle(
        'is-hidden-widget',
        id === 'ai-dock' && cfg.mode === 'split-tutor' && !hiddenSet.has('ai-dock') ? false : hiddenSet.has(id)
      );
    });
    const badge = document.getElementById('active-layout-badge');
    const dict = window.I18N || {};
    if (badge) badge.textContent = dict[state.lang]?.presets?.[cfg.mode] || cfg.mode || 'bento';
    const reasonInline = document.getElementById('ai-layout-reason-inline');
    if (reasonInline) reasonInline.textContent = cfg.lastReason || scoreLayoutsForContext().reason;
    renderLayoutPresetsRow();
    renderLayoutInspector();
  }

  function aiDecideLayout(notify = false) {
    const state = getStateObj();
    state.layout = state.layout || {};
    const decision = scoreLayoutsForContext();
    const preset =
      (typeof LAYOUT_PRESETS !== 'undefined' && LAYOUT_PRESETS?.[decision.mode]) || {
        density: 'comfortable',
        accent: 'cyan-violet',
        order: ['auto-layout-bar', 'xp-bar', 'active-section', 'ai-dock'],
        hiddenWidgets: ['auto-layout-bar'],
      };
    Object.assign(state.layout, {
      mode: decision.mode,
      density: preset.density,
      accent: preset.accent,
      order: preset.order.slice(),
      manualOverride: false,
      lastReason: decision.reason,
      lastScore: decision.score,
    });
    const merged = new Set(preset.hiddenWidgets || []);
    merged.add('auto-layout-bar');
    state.layout.hiddenWidgets = Array.from(merged);
    saveState({ skipGasSync: true });
    applyLayoutConfig();
    if (notify) {
      const dict = window.I18N || {};
      showToast(`AI Layout: ${dict[state.lang]?.presets?.[decision.mode] || decision.mode} (${decision.score}%)`);
    }
  }

  function selectLayoutPreset(mode) {
    const state = getStateObj();
    state.layout = state.layout || {};
    const preset = typeof LAYOUT_PRESETS !== 'undefined' ? LAYOUT_PRESETS?.[mode] : null;
    if (!preset) return;
    const dict = window.I18N || {};
    Object.assign(state.layout, {
      mode,
      density: preset.density,
      accent: preset.accent,
      order: preset.order.slice(),
      manualOverride: true,
      lastReason: `Manual preset: ${dict[state.lang]?.presets?.[mode] || mode}`,
      lastScore: 95,
    });
    const merged = new Set(preset.hiddenWidgets || []);
    merged.add('auto-layout-bar');
    state.layout.hiddenWidgets = Array.from(merged);
    saveState({ skipGasSync: true });
    applyLayoutConfig();
  }

  function setLayoutDensity(d) {
    const state = getStateObj();
    state.layout = state.layout || {};
    state.layout.density = d;
    state.layout.manualOverride = true;
    saveState({ skipGasSync: true });
    applyLayoutConfig();
  }

  function setLayoutAccent(a) {
    const state = getStateObj();
    state.layout = state.layout || {};
    state.layout.accent = a;
    state.layout.manualOverride = true;
    saveState({ skipGasSync: true });
    applyLayoutConfig();
  }

  function toggleWidgetVisibility(id) {
    if (id === 'auto-layout-bar') return;
    const state = getStateObj();
    state.layout = state.layout || {};
    const set = new Set(state.layout.hiddenWidgets || []);
    set.has(id) ? set.delete(id) : set.add(id);
    state.layout.hiddenWidgets = Array.from(set);
    state.layout.manualOverride = true;
    saveState({ skipGasSync: true });
    applyLayoutConfig();
  }

  function resetLayoutConfig() {
    localStorage.removeItem(layoutStorageKey);
    aiDecideLayout(true);
  }

  function toggleLayoutInspector(force) {
    const drawer = document.getElementById('layout-inspector-drawer');
    if (!drawer) return;
    const next = typeof force === 'boolean' ? force : drawer.classList.contains('hidden');
    drawer.classList.toggle('hidden', !next);
    if (next) renderLayoutInspector();
  }

  function renderLayoutPresetsRow() {
    const state = getStateObj();
    const row = document.getElementById('layout-presets-row');
    if (!row || typeof LAYOUT_PRESETS === 'undefined') return;
    const dict = window.I18N || {};
    const presets = dict[state.lang]?.presets || dict.en?.presets || {};
    row.innerHTML = Object.keys(LAYOUT_PRESETS)
      .map(
        (key) =>
          `<button type="button" onclick="selectLayoutPreset('${key}')" class="shrink-0 whitespace-nowrap rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
            state.layout?.mode === key
              ? 'ai-accent-btn text-white shadow'
              : 'border border-slate-800 bg-black/75 text-slate-300 hover:border-cyan-400/40'
          }">${escapeHTMLLocal(presets[key] || key)}</button>`
      )
      .join('');
  }

  function renderLayoutInspector() {
    const state = getStateObj();
    const decision = scoreLayoutsForContext();
    const scoreLine = document.getElementById('inspector-score-line');
    const rationale = document.getElementById('inspector-rationale');
    const densitySel = document.getElementById('layout-density-select');
    const accentSel = document.getElementById('layout-accent-select');
    const toggles = document.getElementById('layout-widget-toggles');
    if (scoreLine) scoreLine.textContent = `Match score: ${state.layout?.lastScore || decision.score}% • ${state.layout?.manualOverride ? 'Manual' : 'AI Auto'}`;
    if (rationale) rationale.textContent = state.layout?.lastReason || decision.reason;
    if (densitySel) densitySel.value = state.layout?.density || 'comfortable';
    if (accentSel) accentSel.value = state.layout?.accent || 'cyan-violet';
    if (toggles) {
      const dict = window.I18N || {};
      const names = dict[state.lang]?.widget_names || dict.en?.widget_names || {};
      const hidden = new Set(state.layout?.hiddenWidgets || []);
      toggles.innerHTML = ['xp-bar', 'ai-dock']
        .map(
          (id) =>
            `<button type="button" onclick="toggleWidgetVisibility('${id}')" class="rounded-lg px-2.5 py-1 text-[11px] font-semibold border ${
              !hidden.has(id)
                ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
                : 'border-slate-800 bg-black/80 text-slate-500'
            }">${!hidden.has(id) ? '✓ ' : ''}${escapeHTMLLocal(names?.[id] || id)}</button>`
        )
        .join('');
    }
  }

  function exportLayoutJSON() {
    const state = getStateObj();
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), layout: state.layout }, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    Object.assign(document.createElement('a'), { href: url, download: 'vong-english-layout.json' }).click();
    URL.revokeObjectURL(url);
    showToast(t('export_layout'));
  }

  function applyI18n() {
    const state = getStateObj();
    document.documentElement.lang = state.lang;
    document.documentElement.dataset.lang = state.lang;
    const sub = document.getElementById('ui-subtitle');
    if (sub) sub.textContent = t('subtitle');
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    const setPh = (id, v) => {
      const el = document.getElementById(id);
      if (el) el.placeholder = v;
    };
    setPh('pb-search', t('search_placeholder'));
    setPh('lesson-search', t('lesson_search_placeholder'));
    setPh('ai-prompt', t('ai_placeholder'));
    setPh('dock-prompt', t('ai_placeholder'));
    document.querySelectorAll('.lang-btn').forEach((btn) => {
      btn.className = `lang-btn shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1 font-medium transition ${
        btn.dataset.lang === state.lang ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
      }`;
    });
    ['ai-output', 'dock-output'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.dataset.lang = state.lang;
    });

    renderXP();
    callRenderFn('renderCategoryPills');
    callRenderFn('renderLessons');
    callRenderFn('renderFlashcard');
    callRenderFn('renderQuiz');
    callRenderFn('renderPhrasebook');
    applyLayoutConfig();
  }

  function openTab(tabName) {
    const state = getStateObj();
    state.tab = tabName;
    state.telemetry = state.telemetry || {};
    state.telemetry.tabSwitches = (state.telemetry.tabSwitches || 0) + 1;
    state.telemetry.lastActiveTab = tabName;
    saveState({ skipGasSync: true });
    ['lessons', 'flashcards', 'quiz', 'phrasebook', 'ai'].forEach((name) =>
      document.getElementById(`section-${name}`)?.classList.toggle('hidden', name !== tabName)
    );
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.className = `tab-btn flex shrink-0 whitespace-nowrap items-center gap-2 rounded-xl px-4 py-2 text-sm font-medium transition ${
        btn.dataset.tab === tabName ? 'ai-accent-btn text-white shadow-md' : 'text-slate-400 hover:bg-slate-900 hover:text-white'
      }`;
    });
    if (tabName === 'flashcards') callRenderFn('renderFlashcard');
    if (tabName === 'quiz') callRenderFn('renderQuiz');
    if (tabName === 'phrasebook') callRenderFn('renderPhrasebook');
    if (typeof hydrateMissingTranslationsFromAI === 'function') {
      hydrateMissingTranslationsFromAI();
    }
    state.layout?.manualOverride ? applyLayoutConfig() : aiDecideLayout(false);
  }

  function unlockAudioOnce() {
    if (audioUnlocked) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        const src = ctx.createBufferSource();
        src.buffer = ctx.createBuffer(1, 1, 22050);
        src.connect(ctx.destination);
        src.start(0);
      }
    } catch {}
    audioUnlocked = true;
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
    ttsPlaySeq += 1;
    clearInterval(ttsKeepAliveTimer);
    ttsKeepAliveTimer = null;
    clearTimeout(ttsFallbackTimer);
    ttsFallbackTimer = null;
    if (ttsAudioEl) {
      try {
        ttsAudioEl.onended = null;
        ttsAudioEl.onerror = null;
        ttsAudioEl.pause();
        ttsAudioEl.currentTime = 0;
      } catch {}
    }
    if (ttsAudioBlobUrl) {
      try {
        URL.revokeObjectURL(ttsAudioBlobUrl);
      } catch {}
      ttsAudioBlobUrl = '';
    }
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {}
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
    if (!aiWorkerUrl) throw new Error('Missing AI_WORKER_URL');
    const slow = rate < 0.85 ? '1' : '0';
    const parts = String(text).match(/[^.!?]+[.!?]?/g)?.map((s) => s.trim()).filter(Boolean) || [String(text)];
    for (const part of parts.slice(0, 3)) {
      if (seq !== ttsPlaySeq) return;
      const res = await fetch(`${aiWorkerUrl}/api/tts?q=${encodeURIComponent(part.slice(0, 180))}&slow=${slow}`, {
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (!/audio|mpeg|ogg|wav|octet-stream/.test(ct)) throw new Error('TTS not audio');
      const blob = await res.blob();
      if (seq !== ttsPlaySeq) return;
      if (ttsAudioBlobUrl) URL.revokeObjectURL(ttsAudioBlobUrl);
      ttsAudioBlobUrl = URL.createObjectURL(blob);
      if (!ttsAudioEl) ttsAudioEl = new Audio();
      ttsAudioEl.pause();
      ttsAudioEl.src = ttsAudioBlobUrl;
      ttsAudioEl.playbackRate = rate >= 0.85 ? 1.0 : 0.85;
      await new Promise((resolve, reject) => {
        ttsAudioEl.onended = resolve;
        ttsAudioEl.onerror = () => reject(new Error('Audio play error'));
        ttsAudioEl.play().catch(reject);
      });
    }
  }

  function speak(text, rate = getStateObj().speed) {
    unlockAudioOnce();
    const clean = cleanSpeechText(text, 360);
    if (!clean) return;
    const targetRate = Number(rate) || Number(getStateObj().speed) || 1.0;
    stopAllAudio();
    const seq = ttsPlaySeq;
    playWorkerTTSAudio(clean, targetRate, seq).catch(() => {
      if (seq !== ttsPlaySeq) return;
      if ('speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined') {
        try {
          window.speechSynthesis.cancel();
          const utter = new SpeechSynthesisUtterance(clean);
          utter.lang = 'en-US';
          utter.rate = targetRate;
          const voice = pickEnglishVoice();
          if (voice) utter.voice = voice;
          utter.onerror = () => showToast('ບໍ່ສາມາດຫຼິ້ນສຽງໄດ້');
          window.speechSynthesis.speak(utter);
        } catch {
          showToast('ບໍ່ສາມາດຫຼິ້ນສຽງໄດ້');
        }
      } else showToast('ບໍ່ສາມາດຫຼິ້ນສຽງໄດ້');
    });
  }

  function speakAttr(text) {
    return `data-speak="${encodeURIComponent(String(text || ''))}"`;
  }

  function bindGlobalSpeakDelegation() {
    if (document.body.dataset.speakBound === '1') return;
    document.body.dataset.speakBound = '1';
    document.addEventListener('click', (e) => {
      const copyBtn = e.target.closest('[data-copy]');
      if (copyBtn) {
        e.preventDefault();
        e.stopPropagation();
        const val = copyBtn.getAttribute('data-copy') || '';
        if (typeof copyText === 'function') {
          copyText(val);
        } else if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(val).then(() => showToast('ຄັດລອກແລ້ວ')).catch(() => {});
        }
        return;
      }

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
    const state = getStateObj();
    state.speed = speed;
    saveState({ skipGasSync: true });
    const n = document.getElementById('speed-normal');
    const s = document.getElementById('speed-slow');
    if (n) n.className = `speed-btn rounded-lg px-3 py-1.5 font-semibold transition ${speed === 1.0 ? 'bg-indigo-600 text-white' : 'text-slate-300 hover:bg-slate-900'}`;
    if (s) s.className = `speed-btn rounded-lg px-3 py-1.5 font-semibold transition ${speed === 0.65 ? 'bg-indigo-600 text-white' : 'text-slate-300 hover:bg-slate-900'}`;
  }

  window.flipFlashcard = window.flipFlashcard || function flipFlashcard() {
    const inner = document.getElementById('flashcard-inner');
    if (inner) {
      inner.classList.toggle('rotate-y-180');
      return;
    }
    const card = document.querySelector('#flashcardContainer .flashcard, #flashcardsList .flashcard');
    if (card) card.classList.toggle('is-flipped');
  };

  window.prevFlashcard = window.prevFlashcard || function prevFlashcard() {
    const btn = document.querySelector('[data-action="prev-flashcard"]');
    if (btn) btn.click();
  };

  window.nextFlashcard = window.nextFlashcard || function nextFlashcard() {
    const btn = document.querySelector('[data-action="next-flashcard"]');
    if (btn) btn.click();
  };

  window.speakCurrentFlashcard = window.speakCurrentFlashcard || function speakCurrentFlashcard() {
    const frontText = document.getElementById('fc-front-text')?.textContent?.trim();
    if (frontText && typeof speak === 'function') speak(frontText);
  };

  window.markFlashcard = window.markFlashcard || function markFlashcard(status) {
    const state = getStateObj();
    state.flashcards = state.flashcards || { index: 0, flipped: false, status: {} };
    const frontText = document.getElementById('fc-front-text')?.textContent?.trim() || `fc-${state.flashcards.index || 0}`;
    state.flashcards.status[frontText] = status;
    saveState();
    renderXP();
    showToast(status === 'known' ? 'ໝາຍວ່າຈື່ແລ້ວ' : 'ໝາຍວ່າທົບທວນ');
  };

  Object.assign(window, {
    loadState,
    saveState,
    awardXP,
    renderXP,
    applyLayoutConfig,
    aiDecideLayout,
    selectLayoutPreset,
    setLayoutDensity,
    setLayoutAccent,
    toggleWidgetVisibility,
    resetLayoutConfig,
    toggleLayoutInspector,
    exportLayoutJSON,
    applyI18n,
    openTab,
    stopAllAudio,
    speak,
    speakAttr,
    bindGlobalSpeakDelegation,
    setSpeed,
    showToast: window.showToast || showToast,
  });
})();
