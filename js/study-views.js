
async function shuffleDailyWords() {
  showToast('Fetching from API...');
  const synced = await syncDailyPackFromWorker(true);
  state.quiz = { index: 0, score: 0, answered: false, questions: buildQuizQuestions() };
  saveState(); renderLessons(); renderFlashcard(); renderQuiz(); renderPhrasebook();
  showToast(synced ? `${t('daily_shuffle')} (${state.packSource})` : `Fallback (${state.packSource}): ${state.packError || 'retry'}`);
}

function practiceAllDailyWords() {
  let added = 0;
  (state.dailyWords || []).forEach((w) => {
    const id = `daily-${w.id}`;
    if (!state.practicedIds.includes(id)) { state.practicedIds.push(id); added++; }
  });
  awardXP(added > 0 ? Math.min(100, added * 5) : 10);
  saveState(); renderLessons();
}

function classifyItemWithRules(item) {
  const rules = typeof AI_CATEGORY_RULES !== 'undefined' && Array.isArray(AI_CATEGORY_RULES) ? AI_CATEGORY_RULES : [];
  const text = `${item.en || ''} ${item.trans?.en || ''} ${getItemTrans(item)}`.toLowerCase();
  let bestCat = item.category || 'Daily Life'; let bestScore = 0;
  for (const rule of rules) {
    let score = 0;
    for (const kw of rule.keywords || []) { if (text.includes(String(kw).toLowerCase())) score++; }
    if (score > bestScore) { bestScore = score; bestCat = rule.category; }
  }
  return { category: bestCat, confidence: bestScore > 0 ? Math.min(0.99, 0.65 + bestScore * 0.1) : 0.55 };
}

function runAICategorizer(notify = false) {
  const all = getAllItems();
  const nextMap = {};
  for (const item of all) nextMap[item.id] = classifyItemWithRules(item);
  state.aiCategories = nextMap; state.aiCategorySource = 'ai';
  saveState(); renderCategoryPills(); renderLessons(); renderPhrasebook();
  if (notify) showToast(`${t('ai_cat_title')}: ${all.length}`);
}

function resetAICategories() {
  state.aiCategories = {}; state.aiCategorySource = 'rules';
  if (state.category === 'AI Suggested') state.category = 'All';
  saveState(); renderCategoryPills(); renderLessons(); renderPhrasebook();
  showToast(t('reset_layout'));
}

function getEffectiveCategory(item) { return (state.aiCategorySource === 'ai' && state.aiCategories[item.id]?.category) ? state.aiCategories[item.id].category : item.category; }
function setLessonSearch(value) { state.lessonSearch = String(value || ''); renderLessons(); }
function clearLessonSearch() { state.lessonSearch = ''; const input = document.getElementById('lesson-search'); if (input) input.value = ''; renderLessons(); }

function matchesLessonSearch(item, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const allTrans = ['lo', 'th', 'vi', 'en'].map((l) => getItemTransForLang(item, l)).join(' ');
  return [item.en, item.ipa, item.category, state.aiCategories[item.id]?.category, allTrans, getItemNote(item)].filter(Boolean).join(' ').toLowerCase().includes(q);
}

function renderCategoryPills() {
  const wrap = document.getElementById('category-pills');
  if (!wrap) return;
  const cats = typeof CATEGORIES !== 'undefined' && Array.isArray(CATEGORIES) ? CATEGORIES : ['All', 'Daily Life', 'Travel', 'Work & Tech', 'Phrases'];
  const catLabels = I18N[state.lang]?.cats || I18N.en.cats;
  const pills = cats.map((cat) => `<button type="button" onclick="selectCategory('${cat}')" class="shrink-0 whitespace-nowrap rounded-xl px-3.5 py-1.5 text-xs font-semibold transition ${state.category === cat ? 'ai-accent-btn text-white shadow' : 'border border-slate-800 bg-black/75 text-slate-300 hover:border-cyan-400/40'}">${escapeHTML(catLabels[cat] || cat)}</button>`);
  if (state.aiCategorySource === 'ai' && Object.keys(state.aiCategories || {}).length > 0) {
    pills.push(`<button type="button" onclick="selectCategory('AI Suggested')" class="shrink-0 whitespace-nowrap rounded-xl px-3.5 py-1.5 text-xs font-semibold transition ${state.category === 'AI Suggested' ? 'bg-indigo-600 text-white shadow' : 'border border-indigo-500/40 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25'}">✦ ${escapeHTML(t('ai_suggested_cat'))}</button>`);
  }
  wrap.innerHTML = pills.join('');
}

function selectCategory(cat) { state.category = cat; saveState({ skipGasSync: true }); renderCategoryPills(); renderLessons(); }

function renderDailyWordsFeed() {
  const wrap = document.getElementById('daily-feed-section');
  if (!wrap) return;
  const words = state.dailyWords || [];
  const dailyDesc = String(t('daily_feed_desc') || '').trim();
  const sourceLabel = state.packSource === 'api' ? 'API Live' : state.packSource === 'gas' ? 'Google Sheets (GAS)' : state.packSource === 'json-import' ? 'JSON Import' : state.packSource === 'ai-api' ? 'AI Generated' : state.packSource === 'cache' ? 'API Cache' : state.packSource === 'vocab-9000' ? 'Vocab 9000 Fallback' : `API Required${state.packError ? ` (${state.packError})` : ''}`;

  wrap.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-3">
      <div class="min-w-0">
        <h3 class="text-base font-bold text-white sm:text-lg">${escapeHTML(t('daily_feed_title'))}</h3>
        <p class="text-xs text-slate-400">${dailyDesc ? `${escapeHTML(dailyDesc)} • ` : ''}<span class="font-mono text-cyan-300">${escapeHTML(state.dailyDateKey || getTodayKey())}</span> • <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-emerald-300">${escapeHTML(sourceLabel)}</span></p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button type="button" onclick="shuffleDailyWords()" class="shrink-0 whitespace-nowrap rounded-xl border border-slate-800 bg-black/80 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:border-cyan-400/50 transition">🔀 ${escapeHTML(t('daily_shuffle'))}</button>
        <button type="button" onclick="practiceAllDailyWords()" class="shrink-0 whitespace-nowrap rounded-xl ai-accent-btn px-3 py-1.5 text-xs font-semibold text-white hover:opacity-95 transition">⚡ ${escapeHTML(t('daily_mark_all'))}</button>
      </div>
    </div>
    ${!words.length
      ? `<div class="rounded-xl border border-slate-800 bg-black/75 p-6 text-center text-sm text-slate-400">Waiting for API words, translations, and images...</div>`
      : `<div class="grid gap-2.5 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">${words.map((w, idx) => {
          const practiced = state.practicedIds.includes(`daily-${w.id}`);
          const imgSrc = getExternalImageURL(w);
          return `<div class="min-w-0 rounded-xl border ${practiced ? 'border-emerald-500/40 bg-emerald-950/20' : 'border-slate-800/90 bg-black/75'} p-3 flex flex-col justify-between gap-2"><div class="min-w-0"><div data-img-wrap class="${imgSrc ? '' : 'hidden '}mb-2 overflow-hidden rounded-lg border border-slate-800/80 bg-black/70"><img src="${escapeHTML(imgSrc)}" ${imgSrc ? '' : `data-topic-en="${escapeHTML(w.en)}"`} alt="${escapeHTML(w.en)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="handleImgFallback(this)" class="${imgSrc ? '' : 'hidden '}h-20 w-full object-cover" /></div><div class="flex items-center justify-between gap-1"><span class="text-[11px] font-mono text-slate-500">#${idx + 1}</span><button type="button" ${speakAttr(w.en)} class="shrink-0 rounded-md bg-indigo-600/80 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-indigo-500">🔊</button></div><div class="mt-1 text-sm font-bold text-white break-words">${escapeHTML(w.en)}</div><div class="ipa text-[11px] text-cyan-300 break-words">${escapeHTML(w.ipa)}</div><div class="mt-1 text-xs text-cyan-200 break-words">${escapeHTML(getItemTrans(w) || w.en)}</div></div><button type="button" onclick="markPracticed('daily-${w.id}')" class="w-full rounded-lg px-2 py-1 text-[11px] font-semibold ${practiced ? 'bg-emerald-500/20 text-emerald-300' : 'border border-slate-800 bg-slate-900/80 text-slate-300 hover:text-white'}">${practiced ? '✓ ' + escapeHTML(t('practiced')) : '+5 XP'}</button></div>`;
        }).join('')}</div>`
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
    return (state.category === 'All' || (state.category === 'AI Suggested' ? Boolean(state.aiCategories[item.id]) : effCat === state.category)) && matchesLessonSearch(item, query);
  });
  if (countEl) countEl.textContent = `${filtered.length} / ${allItems.length}`;
  renderAIStatusBar();
  if (!filtered.length) {
    grid.innerHTML = `<div class="sm:col-span-2 rounded-2xl border border-slate-800 bg-black/75 p-8 text-center text-sm text-slate-400">${escapeHTML(t('no_search_results'))}</div>`;
  } else {
    grid.innerHTML = filtered.slice(0, 120).map((item) => {
      const practiced = state.practicedIds.includes(item.id);
      const aiMeta = state.aiCategories[item.id];
      const effCat = getEffectiveCategory(item);
      return `<article class="min-w-0 flex flex-col justify-between rounded-2xl border glass-panel p-4 sm:p-5 transition hover:border-cyan-400/40"><div class="min-w-0">${renderExternalVisualBanner(item, 'h-28 sm:h-32')}<div class="flex flex-wrap items-center justify-between gap-2"><div class="flex flex-wrap items-center gap-1.5"><span class="rounded-lg bg-cyan-500/15 px-2.5 py-1 text-xs font-semibold text-cyan-300">${escapeHTML(catLabels[effCat] || effCat)}</span>${aiMeta ? `<span class="rounded-lg bg-indigo-500/15 px-2 py-0.5 text-[11px] font-medium text-indigo-200">✦ ${Math.round((aiMeta.confidence || 0.7) * 100)}%</span>` : ''}</div>${practiced ? `<span class="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-semibold text-emerald-300">✓ ${escapeHTML(t('practiced'))}</span>` : ''}</div><h3 class="mt-3 text-base sm:text-lg font-bold text-white break-words">${escapeHTML(item.en)}</h3><p class="ipa mt-1 text-xs text-slate-400 break-words">${escapeHTML(item.ipa)}</p><p class="mt-3 text-sm font-medium text-cyan-200 break-words">${escapeHTML(getItemTrans(item) || item.en)}</p><p class="mt-1.5 text-xs text-slate-400 break-words">${escapeHTML(getItemNote(item))}</p></div><div class="mt-5 flex flex-wrap gap-2"><button type="button" ${speakAttr(item.en)} class="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500 transition">🔊 ${escapeHTML(t('listen'))}</button><button type="button" onclick="markPracticed('${item.id}')" class="rounded-xl border border-slate-800 bg-black/80 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-900 transition">${practiced ? '✓ ' + escapeHTML(t('practiced')) : escapeHTML(t('mark_practiced'))}</button></div></article>`;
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
  } else awardXP(3);
  saveState(); renderLessons();
}

function renderFlashcard() {
  const deck = getAllItems();
  if (!deck.length) return;
  const idx = ((state.flashcards.index || 0) % deck.length + deck.length) % deck.length;
  state.flashcards.index = idx;
  const item = deck[idx];
  document.getElementById('flashcard-inner')?.classList.toggle('rotate-y-180', Boolean(state.flashcards.flipped));
  const setText = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  setText('fc-category-badge', (I18N[state.lang]?.cats || I18N.en.cats)[item.category] || item.category);
  setText('fc-counter', `${idx + 1} / ${deck.length}`);
  setText('fc-front-text', item.en); setText('fc-front-ipa', item.ipa);
  setText('fc-back-trans', getItemTrans(item) || item.en); setText('fc-back-note', getItemNote(item));
  const visual = document.getElementById('fc-visual');
  if (visual) {
    const imgSrc = getExternalImageURL(item);
    const wrap = visual.closest('[data-img-wrap]');
    if (imgSrc) { visual.referrerPolicy = 'no-referrer'; visual.src = imgSrc; visual.alt = item.en; visual.classList.remove('hidden'); wrap?.classList.remove('hidden'); visual.onerror = () => handleImgFallback(visual); }
    else { visual.dataset.topicEn = item.en; visual.dataset.topicHydrated = '0'; hydrateTopicImages(wrap || document); }
  }
  const pill = document.getElementById('fc-status-pill');
  if (pill) {
    const map = { known: ['bg-emerald-500/20 text-emerald-300', t('status_known')], review: ['bg-amber-500/20 text-amber-300', t('status_review')], new: ['bg-slate-800 text-slate-400', t('status_new')] };
    const [cls, label] = map[state.flashcards.status[item.id] || 'new'] || map.new;
    pill.className = `rounded-full px-2.5 py-0.5 text-[11px] font-medium ${cls}`; pill.textContent = label;
  }
  const statuses = Object.values(state.flashcards.status || {});
  setText('fc-known-count', statuses.filter((s) => s === 'known').length);
  setText('fc-review-count', statuses.filter((s) => s === 'review').length);
}

function flipFlashcard() { state.flashcards.flipped = !state.flashcards.flipped; state.telemetry.flashcardFlips = (state.telemetry.flashcardFlips || 0) + 1; saveState({ skipGasSync: true }); renderFlashcard(); }
function nextFlashcard() { const len = getAllItems().length; if (!len) return; state.flashcards.index = (state.flashcards.index + 1) % len; state.flashcards.flipped = false; saveState({ skipGasSync: true }); renderFlashcard(); }
function prevFlashcard() { const len = getAllItems().length; if (!len) return; state.flashcards.index = (state.flashcards.index - 1 + len) % len; state.flashcards.flipped = false; saveState({ skipGasSync: true }); renderFlashcard(); }
function markFlashcard(status) { const item = getAllItems()[state.flashcards.index % getAllItems().length]; if (!item) return; state.flashcards.status[item.id] = status; awardXP(status === 'known' ? 10 : 4); nextFlashcard(); }
function speakCurrentFlashcard() { const item = getAllItems()[state.flashcards.index % getAllItems().length]; if (item) speak(item.en); }

function buildQuizQuestions() {
  const all = getAllItems();
  const pool = all.filter((it) => Boolean(getItemTrans(it)));
  const src = (pool.length >= 4 ? pool : all).slice(0, 50);
  if (!src.length) return [];
  return src.map((item, i) => ({
    type: i % 2 === 1 ? 'listening' : 'meaning',
    item,
    options: [item, ...src.filter((x) => x.id !== item.id).sort(() => Math.random() - 0.5).slice(0, 3)].sort(() => Math.random() - 0.5),
    answerId: item.id,
  }));
}

function renderQuiz() {
  const card = document.getElementById('quiz-card');
  if (!card) return;
  if (!state.quiz.questions.length) state.quiz.questions = buildQuizQuestions();
  if (!state.quiz.questions.length) { card.innerHTML = `<div class="p-6 text-center text-sm text-slate-400">Waiting for API lessons to build quiz...</div>`; return; }
  const q = state.quiz.questions[state.quiz.index % state.quiz.questions.length];
  const scoreEl = document.getElementById('quiz-score'); const totalEl = document.getElementById('quiz-total');
  if (scoreEl) scoreEl.textContent = state.quiz.score;
  if (totalEl) totalEl.textContent = state.quiz.questions.length;
  card.innerHTML = `
    ${q.type === 'listening' ? '' : renderExternalVisualBanner(q.item, 'h-28 sm:h-32')}
    <div class="flex items-center justify-between text-xs text-slate-400"><span>Q${state.quiz.index + 1} / ${state.quiz.questions.length}</span><span class="rounded-lg bg-indigo-500/15 px-2.5 py-1 font-semibold text-indigo-300">${q.type === 'listening' ? '🎧 Listening' : '💡 Meaning'}</span></div>
    ${q.type === 'listening' ? `<div class="mt-5 text-center"><p class="text-sm text-slate-300">${escapeHTML(t('listening_q'))}</p><button type="button" data-quiz-speak="1" class="mt-3 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500">🔊 ${escapeHTML(t('play_audio'))}</button></div>` : `<h3 class="mt-4 text-lg sm:text-xl font-bold text-white break-words">${escapeHTML(q.item.en)}</h3><p class="ipa mt-1 text-xs text-slate-400 break-words">${escapeHTML(q.item.ipa)}</p>`}
    <div class="mt-6 grid gap-3">${q.options.map((opt) => `<button type="button" data-quiz-option="${escapeHTML(opt.id)}" class="quiz-opt w-full rounded-xl border border-slate-800 bg-black/80 px-4 py-3 text-left text-sm font-medium text-slate-200 hover:border-cyan-400/50 transition break-words">${escapeHTML(q.type === 'listening' ? opt.en : (getItemTrans(opt) || opt.en))}</button>`).join('')}</div>
    <div id="quiz-feedback" class="mt-4 text-sm font-semibold"></div>
    <div class="mt-5 flex flex-wrap justify-end gap-2"><button type="button" data-quiz-restart="1" class="rounded-xl border border-slate-800 bg-black/80 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-900">${escapeHTML(t('restart_quiz'))}</button><button type="button" data-quiz-next="1" class="rounded-xl ai-accent-btn px-4 py-2 text-xs font-semibold text-white">${escapeHTML(t('next_q'))} →</button></div>
  `;
  hydrateTopicImages(card);
}

function answerQuiz(chosenId, btnEl) {
  if (state.quiz.answered || !state.quiz.questions.length) return;
  const q = state.quiz.questions[state.quiz.index % state.quiz.questions.length];
  state.quiz.answered = true; state.telemetry.quizAnswers = (state.telemetry.quizAnswers || 0) + 1;
  const fb = document.getElementById('quiz-feedback');
  if (chosenId === q.answerId) {
    state.quiz.score += 1; awardXP(25);
    btnEl?.classList.add('border-emerald-400', 'bg-emerald-500/20', 'text-emerald-200');
    if (fb) { fb.className = 'mt-4 text-sm font-semibold text-emerald-300'; fb.textContent = t('correct_msg'); }
  } else {
    btnEl?.classList.add('border-rose-400', 'bg-rose-500/20', 'text-rose-200');
    if (fb) { fb.className = 'mt-4 text-sm font-semibold text-rose-300'; fb.textContent = `${t('wrong_msg')}: ${q.item.en}`; }
  }
  saveState();
}

function nextQuizQuestion() { state.quiz.index += 1; state.quiz.answered = false; renderQuiz(); }
function restartQuiz() { state.quiz = { index: 0, score: 0, answered: false, questions: buildQuizQuestions() }; renderQuiz(); }

function getPhrasebookDisplayText(item) {
  const en = String(item?.en || '').trim();
  for (const code of [state.lang, 'lo', 'th', 'vi', 'en'].filter((v, i, a) => v && a.indexOf(v) === i)) {
    if (code === 'en' && state.lang !== 'en') continue;
    const val = code === 'en' ? en : String(getItemTransForLang(item, code) || '').trim();
    if (val && val !== '—' && val !== '-') return { code: code.toUpperCase(), text: val };
  }
  return { code: 'EN', text: en };
}

function renderPhrasebook() {
  const list = document.getElementById('phrasebook-list'); const sel = document.getElementById('pb-category');
  if (!list || !sel) return;
  const cats = typeof CATEGORIES !== 'undefined' && Array.isArray(CATEGORIES) ? CATEGORIES : ['All', 'Daily Life', 'Travel', 'Work & Tech', 'Phrases'];
  const catLabels = I18N[state.lang]?.cats || I18N.en.cats;
  const prevVal = sel.value || 'All';
  sel.innerHTML = cats.map((c) => `<option value="${c}">${escapeHTML(c === 'All' ? t('all_categories') : (catLabels[c] || c))}</option>`).join('');
  sel.value = cats.includes(prevVal) ? prevVal : 'All';
  const q = (document.getElementById('pb-search')?.value || '').trim().toLowerCase();
  const rows = getAllItems().filter((item) => {
    const catOk = sel.value === 'All' || getEffectiveCategory(item) === sel.value;
    const allTrans = ['lo', 'th', 'vi', 'en'].map((l) => getItemTransForLang(item, l)).join(' ').toLowerCase();
    return catOk && (!q || item.en.toLowerCase().includes(q) || item.ipa.toLowerCase().includes(q) || allTrans.includes(q));
  }).slice(0, 120);

  list.innerHTML = rows.map((item) => {
    const imgSrc = getExternalImageURL(item);
    const currentTrans = getPhrasebookDisplayText(item);
    return `<div class="min-w-0 flex flex-col gap-3 rounded-2xl border glass-panel p-4"><div class="flex flex-wrap items-start justify-between gap-3"><div class="flex items-center gap-3 min-w-0 flex-1"><div data-img-wrap class="${imgSrc ? '' : 'hidden '}h-14 w-24 sm:h-16 sm:w-28 shrink-0 overflow-hidden rounded-xl border border-slate-800/80 bg-black/70"><img src="${escapeHTML(imgSrc)}" ${imgSrc ? '' : `data-topic-en="${escapeHTML(item.en)}"`} alt="${escapeHTML(item.en)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="handleImgFallback(this)" class="${imgSrc ? '' : 'hidden '}h-full w-full object-cover" /></div><div class="min-w-0"><div class="text-sm sm:text-base font-bold text-white break-words">${escapeHTML(item.en)}</div><div class="ipa text-xs text-slate-400 break-words">${escapeHTML(item.ipa)}</div></div></div><div class="flex items-center gap-2 shrink-0"><button type="button" ${speakAttr(item.en)} class="rounded-xl bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-500">🔊</button><button type="button" onclick="copyText(${JSON.stringify(`${item.en} — ${currentTrans.text}`)})" class="rounded-xl border border-slate-800 bg-black/80 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-900">${escapeHTML(t('copy'))}</button></div></div><div class="rounded-xl border border-slate-800/80 bg-black/65 px-3.5 py-2.5 text-sm text-slate-100"><span class="mr-2 rounded bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-cyan-300">${escapeHTML(currentTrans.code)}</span><span class="break-words">${escapeHTML(currentTrans.text)}</span></div></div>`;
  }).join('');
  hydrateTopicImages(list);
}

function copyText(text) { navigator.clipboard?.writeText(text).catch(() => {}); showToast(t('copied')); }

function exportBackupJSON() {
  const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), state, items: getBaseLessons() }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: 'vong-english-backup.json' }).click();
  URL.revokeObjectURL(url); showToast(t('export_json'));
}

function triggerImportJSON() { const input = document.getElementById('import-json-file'); if (!input) return; input.value = ''; input.click(); }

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
      const normalized = Array.isArray(parsed) ? normalizeRemotePack({ items: parsed }) : normalizeRemotePack(parsed);
      if (normalized.words.length) state.dailyWords = normalized.words;
      if (normalized.items.length) state.remoteItems = normalized.items;
      if (normalized.words.length || normalized.items.length) {
        state.packSource = 'json-import'; state.dailyDateKey = parsed.date || getTodayKey();
        localStorage.setItem(DAILY_PACK_CACHE_KEY, JSON.stringify({ dateKey: state.dailyDateKey, words: (state.dailyWords || []).slice(0, 50), items: (state.remoteItems || []).slice(0, 200) }));
      }
      saveState({ skipGasSync: true });
      await hydrateMissingTranslationsFromAI();
      state.quiz = { index: 0, score: 0, answered: false, questions: buildQuizQuestions() };
      applyI18n(); showToast('ອິນຟອດ JSON ສຳເລັດ');
    } catch { showToast('ໄຟລ໌ JSON ບໍ່ຖືກຕ້ອງ'); }
  };
  reader.readAsText(file);
}
