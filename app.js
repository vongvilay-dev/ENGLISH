(() => {
  const CACHE_KEY = "vong_vocab_9000_cache_v1";
  const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

  const state = {
    items: [],
    source: "none", // "global" | "api" | "cache" | "none"
    query: "",
    level: "",
    page: 1,
    pageSize: 50,
    loading: false,
    warning: "",
  };

  const els = {
    search: document.getElementById("vocab-search"),
    level: document.getElementById("vocab-level"),
    pageSize: document.getElementById("vocab-page-size"),
    info: document.getElementById("vocab-info"),
    list: document.getElementById("vocab-list"),
    prev: document.getElementById("vocab-prev"),
    next: document.getElementById("vocab-next"),
    pageLabel: document.getElementById("vocab-page-label"),
  };

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function normalizeItem(raw, index) {
    if (typeof raw === "string") {
      return { id: index + 1, word: raw, ipa: "", pos: "", level: "", meaning: "", example: "" };
    }
    const word = raw?.word ?? raw?.term ?? raw?.en ?? raw?.vocab ?? "";
    const meaning =
      raw?.meaning ??
      raw?.definition ??
      raw?.lo ??
      raw?.lao ??
      raw?.th ??
      raw?.vi ??
      raw?.translation ??
      "";
    return {
      id: raw?.id ?? index + 1,
      word: String(word),
      ipa: String(raw?.ipa ?? raw?.phonetic ?? raw?.pronunciation ?? ""),
      pos: String(raw?.pos ?? raw?.partOfSpeech ?? ""),
      level: String(raw?.level ?? raw?.cefr ?? raw?.tag ?? ""),
      meaning: Array.isArray(meaning) ? meaning.join(", ") : String(meaning),
      example: String(raw?.example ?? raw?.sentence ?? ""),
    };
  }

  function resolveGlobalVocab() {
    const candidates = [
      window.VOCAB_9000,
      window.vocab_9000,
      typeof VOCAB_9000 !== "undefined" ? VOCAB_9000 : undefined,
      typeof vocab_9000 !== "undefined" ? vocab_9000 : undefined,
      window.APP_DATA?.vocab_9000,
    ];

    for (const c of candidates) {
      if (Array.isArray(c) && c.length) return c;
      if (c && Array.isArray(c.items) && c.items.length) return c.items;
      if (c && Array.isArray(c.words) && c.words.length) return c.words;
    }
    return null;
  }

  function saveCache(items) {
    try {
      localStorage.setItem(
        CACHE_KEY,
        JSON.stringify({ savedAt: Date.now(), items })
      );
    } catch (_) {
      // ຖ້າ localStorage ເຕັມ (ເຊັ່ນ 9,000 ລາຍການຍາວເກີນ) ໃຫ້ຂ້າມແບບບໍ່ພັງ
    }
  }

  function loadCache() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed?.items) || !parsed.items.length) return null;
      if (Date.now() - (parsed.savedAt || 0) > CACHE_MAX_AGE_MS) return null;
      return parsed.items;
    } catch (_) {
      return null;
    }
  }

  async function fetchWithTimeout(url, timeoutMs = 3500) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: controller.signal, cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchVocabFromApiWithFallback() {
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const data = await fetchWithTimeout("/api/vocab?limit=10000", 3500);
        const list = Array.isArray(data) ? data : data?.items;
        if (Array.isArray(list) && list.length) {
          return list;
        }
        throw new Error("Empty API response");
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error("API failed");
  }

  function populateLevels() {
    if (!els.level) return;
    const current = els.level.value;
    const levels = [...new Set(state.items.map((x) => x.level).filter(Boolean))].sort();
    els.level.innerHTML = `<option value="">ທຸກລະດັບ</option>`;
    for (const lvl of levels) {
      const opt = document.createElement("option");
      opt.value = lvl;
      opt.textContent = lvl;
      els.level.appendChild(opt);
    }
    if (levels.includes(current)) {
      els.level.value = current;
      state.level = current;
    } else {
      state.level = "";
    }
  }

  function getFiltered() {
    const q = state.query.trim().toLowerCase();
    return state.items.filter((item) => {
      if (state.level && item.level !== state.level) return false;
      if (!q) return true;
      return (
        item.word.toLowerCase().includes(q) ||
        item.meaning.toLowerCase().includes(q) ||
        item.ipa.toLowerCase().includes(q) ||
        item.pos.toLowerCase().includes(q)
      );
    });
  }

  function speakWord(word) {
    if (!word || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(word);
    utter.lang = "en-US";
    window.speechSynthesis.speak(utter);
  }

  function sourceLabel() {
    if (state.source === "global") return "vocab_9000.js (Local)";
    if (state.source === "api") return "API";
    if (state.source === "cache") return "Cache (Offline fallback)";
    return "ບໍ່ມີຂໍ້ມູນ";
  }

  function render() {
    if (!els.list) return;

    if (state.loading && !state.items.length) {
      els.list.innerHTML = `<div class="vocab-empty">ກຳລັງໂຫຼດຄຳສັບ...</div>`;
      if (els.info) els.info.textContent = "ກຳລັງໂຫຼດ...";
      return;
    }

    const filtered = getFiltered();
    const totalPages = Math.max(1, Math.ceil(filtered.length / state.pageSize));
    state.page = Math.min(Math.max(1, state.page), totalPages);

    const start = (state.page - 1) * state.pageSize;
    const slice = filtered.slice(start, start + state.pageSize);

    if (!state.items.length) {
      els.list.innerHTML = `<div class="vocab-empty">ບໍ່ພົບຂໍ້ມູນ vocab_9000 ແລະ API ບໍ່ສາມາດເຊື່ອມຕໍ່ໄດ້</div>`;
    } else if (!slice.length) {
      els.list.innerHTML = `<div class="vocab-empty">ບໍ່ພົບຄຳສັບທີ່ກົງກັບເງື່ອນໄຂ</div>`;
    } else {
      els.list.innerHTML = slice
        .map(
          (item) => `
          <article class="vocab-card" data-id="${escapeHtml(item.id)}">
            <div class="vocab-head">
              <strong class="vocab-word">${escapeHtml(item.word)}</strong>
              <button type="button" class="vocab-speak" data-word="${escapeHtml(item.word)}" aria-label="ຟັງສຽງ">🔊</button>
              ${item.pos ? `<span class="vocab-pos">${escapeHtml(item.pos)}</span>` : ""}
              ${item.level ? `<span class="vocab-level">${escapeHtml(item.level)}</span>` : ""}
            </div>
            ${item.ipa ? `<div class="vocab-ipa">${escapeHtml(item.ipa)}</div>` : ""}
            <div class="vocab-meaning">${escapeHtml(item.meaning)}</div>
            ${item.example ? `<p class="vocab-example">${escapeHtml(item.example)}</p>` : ""}
          </article>`
        )
        .join("");
    }

    if (els.info) {
      const warn = state.warning ? ` — ⚠️ ${state.warning}` : "";
      els.info.textContent = `ສະແດງ ${slice.length} ຈາກ ${filtered.length} ຄຳ (ທັງໝົດ ${state.items.length} ຄຳ) · แหล่ง: ${sourceLabel()}${warn}`;
    }
    if (els.pageLabel) {
      els.pageLabel.textContent = `${state.page} / ${totalPages}`;
    }
    if (els.prev) els.prev.disabled = state.page <= 1;
    if (els.next) els.next.disabled = state.page >= totalPages;
  }

  async function init() {
    // 1) ໃຊ້ vocab_9000.js ທັນທີຖ້າມີ
    const globalList = resolveGlobalVocab();
    if (globalList) {
      state.items = globalList.map(normalizeItem);
      state.source = "global";
      saveCache(state.items);
      populateLevels();
      render();
      return;
    }

    // 2) ຖ້າບໍ່ມີ global ໃຫ້ລອງ API (ມີ timeout + retry)
    state.loading = true;
    render();

    try {
      const apiList = await fetchVocabFromApiWithFallback();
      state.items = apiList.map(normalizeItem);
      state.source = "api";
      state.warning = "";
      saveCache(state.items);
    } catch (err) {
      // 3) API ມີບັນຫາ -> ຕົກມາໃຊ້ cache 9000 ທີ່ເກັບໄວ້
      const cached = loadCache();
      if (cached) {
        state.items = cached.map(normalizeItem);
        state.source = "cache";
        state.warning = `API ມີບັນຫາ (${err.message}), ກຳລັງໃຊ້ຂໍ້ມູນສຳຮອງ`;
      } else {
        state.source = "none";
        state.warning = `API ມີບັນຫາ (${err.message}) ແລະ ບໍ່ມີ cache ສຳຮອງ`;
      }
    } finally {
      state.loading = false;
      populateLevels();
      render();
    }
  }

  els.list?.addEventListener("click", (e) => {
    const btn = e.target.closest(".vocab-speak");
    if (btn) speakWord(btn.dataset.word || "");
  });

  els.search?.addEventListener("input", (e) => {
    state.query = e.target.value;
    state.page = 1;
    render();
  });

  els.level?.addEventListener("change", (e) => {
    state.level = e.target.value;
    state.page = 1;
    render();
  });

  els.pageSize?.addEventListener("change", (e) => {
    state.pageSize = Number(e.target.value) || 50;
    state.page = 1;
    render();
  });

  els.prev?.addEventListener("click", () => {
    state.page -= 1;
    render();
  });

  els.next?.addEventListener("click", () => {
    state.page += 1;
    render();
  });

  init();
})();
