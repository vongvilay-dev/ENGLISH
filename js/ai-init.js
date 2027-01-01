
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
  return [`### ${clean}`, `- **Can you help me practice "${clean}" slowly?** — ຊ່ວຍຝຶກ "${clean}" ແບບຊ້າໆໄດ້ບໍ່?`, `- **Could you give me a natural example for work?** — ຂໍຕົວຢ່າງແບບທຳມະຊາດສຳລັບການເຮັດວຽກໄດ້ບໍ່?`].join('\n');
}

function renderMarkdownLite(md) {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const html = []; let inUl = false; let inOl = false;
  const closeLists = () => { if (inUl) { html.push('</ul>'); inUl = false; } if (inOl) { html.push('</ol>'); inOl = false; } };
  const inlineFmt = (s) => escapeHTML(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) { closeLists(); continue; }
    if (/^---+$/.test(line)) { closeLists(); html.push('<hr />'); continue; }
    const h = line.match(/^(#{1,4})\s+(.+)$/); if (h) { closeLists(); html.push(`<h${Math.min(4, h[1].length)}>${inlineFmt(h[2])}</h${Math.min(4, h[1].length)}>`); continue; }
    const ul = line.match(/^[-*•]\s+(.+)$/); if (ul) { if (inOl) { html.push('</ol>'); inOl = false; } if (!inUl) { html.push('<ul>'); inUl = true; } html.push(`<li>${inlineFmt(ul[1])}</li>`); continue; }
    const ol = line.match(/^\d+[.)]\s+(.+)$/); if (ol) { if (inUl) { html.push('</ul>'); inUl = false; } if (!inOl) { html.push('<ol>'); inOl = true; } html.push(`<li>${inlineFmt(ol[1])}</li>`); continue; }
    closeLists(); html.push(`<p>${inlineFmt(line)}</p>`);
  }
  closeLists(); return html.join('');
}

async function callAIWorker(prompt) {
  const targetLang = ({ lo: 'Lao', th: 'Thai', vi: 'Vietnamese', en: 'English' })[state.lang] || 'Lao';
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(`${AI_WORKER_URL}/api/ai-tutor`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, lang: state.lang, targetLang, model: DEFAULT_AI_MODEL, systemInstruction: `You are Vong English AI Tutor. Respond clearly in ${targetLang} paired with natural English examples and IPA phonetics. Keep formatting concise with short headings and bullet points.` }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const text = data?.text || data?.reply || data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!text) throw new Error('Empty AI response');
    return { text: String(text).trim(), mode: 'Online AI' };
  } catch (err) { clearTimeout(timer); return { text: buildOfflineTutorReply(prompt), mode: `Offline Fallback (${err?.message || 'network'})` }; }
}

async function askAITutor() {
  const promptEl = document.getElementById('ai-prompt'); const outEl = document.getElementById('ai-output');
  const statusEl = document.getElementById('ai-status'); const btn = document.getElementById('ai-send-btn');
  const prompt = (promptEl?.value || '').trim() || 'Travel English';
  state.telemetry.aiPrompts = (state.telemetry.aiPrompts || 0) + 1; saveState({ skipGasSync: true });
  if (btn) btn.disabled = true; if (statusEl) statusEl.textContent = 'Connecting to Auto Online AI...';
  const result = await callAIWorker(prompt); state.lastAIOutput = result.text;
  if (outEl) { outEl.dataset.lang = state.lang; outEl.innerHTML = renderMarkdownLite(result.text); }
  if (statusEl) statusEl.textContent = result.mode; if (btn) btn.disabled = false; awardXP(10);
}

async function askDockTutor() {
  const promptEl = document.getElementById('dock-prompt'); const outEl = document.getElementById('dock-output');
  const prompt = (promptEl?.value || '').trim() || 'Quick English tip';
  if (outEl) outEl.innerHTML = '<p class="text-slate-400">Thinking...</p>';
  const result = await callAIWorker(prompt); state.lastAIOutput = result.text;
  if (outEl) { outEl.dataset.lang = state.lang; outEl.innerHTML = renderMarkdownLite(result.text); }
  const mainOut = document.getElementById('ai-output');
  if (mainOut) { mainOut.dataset.lang = state.lang; mainOut.innerHTML = renderMarkdownLite(result.text); }
  awardXP(5);
}

function speakAIOutput() { if (state.lastAIOutput) { const plain = cleanSpeechText(state.lastAIOutput, 320); if (plain) speak(plain); } }
function copyAIOutput() { if (state.lastAIOutput) copyText(state.lastAIOutput); }

function initBackgroundCanvas() {
  const canvas = document.getElementById('ai-bg-canvas'); const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx) return;
  const resize = () => { const dpr = Math.min(window.devicePixelRatio || 1, 2); canvas.width = Math.floor(window.innerWidth * dpr); canvas.height = Math.floor(window.innerHeight * dpr); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); };
  resize(); window.addEventListener('resize', resize);
  const pts = Array.from({ length: window.innerWidth < 640 ? 22 : 42 }, () => ({ x: Math.random() * window.innerWidth, y: Math.random() * window.innerHeight, vx: (Math.random() - 0.5) * 0.35, vy: (Math.random() - 0.5) * 0.35, r: Math.random() * 1.8 + 0.8 }));
  const tick = () => {
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]; p.x += p.vx; p.y += p.vy;
      if (p.x < 0 || p.x > window.innerWidth) p.vx *= -1; if (p.y < 0 || p.y > window.innerHeight) p.vy *= -1;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fillStyle = 'rgba(103, 232, 249, 0.45)'; ctx.fill();
      for (let j = i + 1; j < pts.length; j++) {
        const q = pts[j]; const dist = Math.hypot(p.x - q.x, p.y - q.y);
        if (dist < 120) { ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.strokeStyle = `rgba(99, 102, 241, ${(1 - dist / 120) * 0.16})`; ctx.lineWidth = 1; ctx.stroke(); }
      }
    }
    requestAnimationFrame(tick);
  };
  tick();
}

function applyResponsiveViewportGuards() {
  const syncViewportVar = () => {
    document.documentElement.style.setProperty('--vh', `${window.innerHeight * 0.01}px`);
    state.layout.manualOverride ? applyLayoutConfig() : aiDecideLayout(false);
  };
  let resizeTimer = null;
  window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(syncViewportVar, 180); }, { passive: true });
  window.addEventListener('orientationchange', () => setTimeout(syncViewportVar, 250), { passive: true });
  syncViewportVar();
}

document.addEventListener('DOMContentLoaded', async () => {
  loadState(); loadTransCache(); loadTopicImgCache();
  bindGlobalSpeakDelegation(); applyResponsiveViewportGuards();
  if ('speechSynthesis' in window) { try { window.speechSynthesis.getVoices(); window.speechSynthesis.addEventListener('voiceschanged', pickEnglishVoice); } catch {} }
  initBackgroundCanvas();

  document.querySelectorAll('.lang-btn').forEach((btn) => btn.addEventListener('click', async () => {
    state.lang = btn.dataset.lang; saveState({ skipGasSync: true }); applyI18n();
    await syncDailyPackFromWorker(false); await hydrateMissingTranslationsFromAI();
    state.quiz = { index: 0, score: 0, answered: false, questions: buildQuizQuestions() };
    renderLessons(); renderFlashcard(); renderQuiz(); renderPhrasebook();
  }));
  document.querySelectorAll('.tab-btn').forEach((btn) => btn.addEventListener('click', () => openTab(btn.dataset.tab)));
  document.getElementById('speed-normal')?.addEventListener('click', () => setSpeed(1.0));
  document.getElementById('speed-slow')?.addEventListener('click', () => setSpeed(0.65));
  document.getElementById('quiz-card')?.addEventListener('click', (e) => {
    const target = e.target.closest('button'); if (!target) return;
    if (target.dataset.quizSpeak) { const q = state.quiz.questions[state.quiz.index % state.quiz.questions.length]; if (q) speak(q.item.en); }
    else if (target.dataset.quizOption) answerQuiz(target.dataset.quizOption, target);
    else if (target.dataset.quizRestart) restartQuiz();
    else if (target.dataset.quizNext) nextQuizQuestion();
  });
  document.addEventListener('keydown', (e) => {
    if (state.tab !== 'flashcards' || ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if (e.code === 'Space') { e.preventDefault(); flipFlashcard(); }
    if (e.code === 'ArrowRight') nextFlashcard();
    if (e.code === 'ArrowLeft') prevFlashcard();
  });

  setSpeed(state.speed || 1.0); openTab(state.tab || 'lessons'); applyI18n();
  await loadProgressFromAppsScript(); await syncDailyPackFromWorker(false); await hydrateMissingTranslationsFromAI();
  state.quiz.questions = buildQuizQuestions();
  renderXP(); renderLessons(); renderFlashcard(); renderQuiz(); renderPhrasebook();
  setTimeout(() => { if (!state.layout.manualOverride) aiDecideLayout(false); }, 1200);
});
