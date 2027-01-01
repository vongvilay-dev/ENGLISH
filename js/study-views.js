function renderLessons() {
    const container =
      document.getElementById('lessonsList') ||
      document.getElementById('lessons-grid');
    if (!container) return;

    const query = String(state.searchQuery || '').trim().toLowerCase();
    const activeCat = state.activeCategory || 'ALL';
    const progress = state.progress || {};
    const practicedArr = Array.isArray(state.practicedIds) ? state.practicedIds : [];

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
    if (countEl) countEl.textContent = items.length ? `${items.length}` : '0';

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
        const meaning =
          (item.trans && item.trans[state.lang]) ||
          item[state.lang] ||
          item.meaning ||
          item.lo ||
          item.vi ||
          '';
        const note =
          (item.note && (item.note[state.lang] || item.note.en)) || '';
        const cat = item.category || 'Daily Life';
        const speakAttrStr =
          typeof window.speakAttr === 'function'
            ? window.speakAttr(title)
            : `data-speak="${encodeURIComponent(String(title))}"`;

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
              <button type="button" class="btn-listen" ${speakAttrStr}>
                🔊 ຟັງ
              </button>
              <button type="button" class="btn-practice ${done ? 'done' : ''}" data-action="practice" data-id="${escapeHTML(item.id)}">
                ${done ? 'ຝຶກອີກຄັ້ງ' : 'ບັນທຶກ'}
              </button>
              <button type="button" class="btn-copy" data-copy="${escapeHTML(title)}" title="ຄັດລອກ">
                📋
              </button>
            </div>
          </article>
        `;
      })
      .join('');

    if (typeof window.hydrateTopicImages === 'function') {
      window.hydrateTopicImages(container);
    }
  }
