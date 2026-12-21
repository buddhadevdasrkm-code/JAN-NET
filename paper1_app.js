(() => {
  'use strict';

  const STORAGE_KEY = 'ugc_net_paper1_sadhana_v2';
  const WORKER_PROXY_URL = 'https://workers-playground-blue-brook-e550.buddhadev-das-rkmvu.workers.dev';

  const I18N = {
    bn: {
      prefs: 'পছন্দ',
      syllabus_tree: 'সম্পূর্ণ সিলেবাস (১০ ইউনিট)',
      tabs: { study: 'গভীর পাঠ', mcq: 'অফুরন্ত MCQ', cbt: 'NTA মক টেস্ট', analytics: 'অ্যানালিটিক্স' },
      langBtn: 'English'
    },
    en: {
      prefs: 'Prefs',
      syllabus_tree: 'Full Syllabus (10 Units)',
      tabs: { study: 'Deep Study', mcq: 'Infinite MCQ', cbt: 'NTA Mock', analytics: 'Analytics' },
      langBtn: 'বাংলা'
    }
  };

  let state = {
    lang: 'bn',
    questionLang: 'bilingual', // 'en' | 'bilingual' | 'bn'
    theme: 'light',
    activeTab: 'study',
    activeUnitId: 'p1_u1',
    activeSubunitId: 'p1_u1_1',
    activeMicroTopic: '',
    microProgress: {},
    notesCache: {},
    generatedMcqs: [],
    bookmarks: [],
    recentConcepts: [],
    stats: { totalAttempted: 0, totalCorrect: 0, subunitStats: {} }
  };

  let syllabusData = null;
  let isRequestBusy = false;
  let lastRequestAt = 0;
  const COOLDOWN_MS = 900;

  let cbt = {
    active: false,
    questions: [],
    currentIndex: 0,
    answers: {},
    status: {},
    negativeMarking: false,
    secondsLeft: 0,
    timerId: null
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function hasDevanagari(str) {
    return /[\u0900-\u097F]/.test(String(str || ''));
  }

  function showToast(msg, duration = 3800) {
    const box = $('toastBox');
    if (!box) return;
    box.textContent = msg;
    box.classList.remove('hidden');
    clearTimeout(box._timer);
    box._timer = setTimeout(() => box.classList.add('hidden'), duration);
  }

  function showPrefsModal(open) {
    const modal = $('prefsModal');
    if (!modal) return;
    modal.classList.toggle('hidden', !open);
    modal.classList.toggle('flex', Boolean(open));
  }

  function toggleMobileSidebar() {
    const sidebar = $('sidebar');
    const overlay = $('sidebarOverlay');
    if (!sidebar || !overlay) return;
    const isClosed = sidebar.classList.contains('-translate-x-full');
    sidebar.classList.toggle('-translate-x-full', !isClosed);
    overlay.classList.toggle('hidden', !isClosed);
  }

  function closeMobileSidebar() {
    $('sidebar')?.classList.add('-translate-x-full');
    $('sidebarOverlay')?.classList.add('hidden');
  }

  function isDoubleClickConfirmed(buttonEl, warningMsg) {
    if (!buttonEl) return true;
    const now = Date.now();
    if (Number(buttonEl.dataset.confirmUntil || 0) > now) {
      delete buttonEl.dataset.confirmUntil;
      return true;
    }
    buttonEl.dataset.confirmUntil = String(now + 4500);
    showToast(warningMsg, 4000);
    return false;
  }

  function loadState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (saved) {
        state = {
          ...state,
          ...saved,
          questionLang: ['en', 'bilingual', 'bn'].includes(saved.questionLang) ? saved.questionLang : 'bilingual',
          microProgress: { ...(saved.microProgress || {}) },
          stats: { ...state.stats, ...(saved.stats || {}) }
        };
      }
    } catch (e) {
      console.warn('State restore skipped:', e);
    }
  }

  function saveState() {
    try {
      const bmSet = new Set(state.bookmarks);
      const trimmed = state.generatedMcqs.filter((q, idx) => idx < 100 || bmSet.has(q.id));
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...state, generatedMcqs: trimmed }));
    } catch (e) {
      console.warn('Storage quota warning:', e);
    }
    updateHeaderBadges();
  }

  function applyTheme() {
    document.documentElement.classList.toggle('dark', state.theme === 'dark');
    if ($('themeIcon')) $('themeIcon').textContent = state.theme === 'dark' ? '☀️' : '🌙';
  }

  function applyLanguage() {
    const dict = I18N[state.lang] || I18N.bn;
    if ($('btnLangToggle')) $('btnLangToggle').textContent = dict.langBtn;
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (dict[key]) el.textContent = dict[key];
    });
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      const tab = btn.getAttribute('data-tab');
      if (dict.tabs[tab]) btn.textContent = dict.tabs[tab];
    });
    if ($('mcqQuestionLang')) $('mcqQuestionLang').value = state.questionLang;
  }

  function updateHeaderBadges() {
    if ($('sidebarSolvedBadge')) $('sidebarSolvedBadge').textContent = `${state.stats.totalAttempted} প্রশ্ন`;
    if ($('memoryBufferBadge')) $('memoryBufferBadge').textContent = `মেমোরি বাফার: ${state.recentConcepts.length}টি টপিক সংরক্ষিত`;
  }

  async function checkServiceHealth() {
    const dot = $('serviceStatusDot');
    const txt = $('serviceStatusText');
    const baseUrl = WORKER_PROXY_URL.replace(/\/+$/, '');
    if (!baseUrl) {
      if (dot) dot.className = 'w-2 h-2 rounded-full bg-amber-500';
      if (txt) txt.textContent = 'অফলাইন মোড';
      return;
    }
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(`${baseUrl}/health`, { method: 'GET', signal: controller.signal });
      clearTimeout(timer);
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        if (dot) dot.className = 'w-2 h-2 rounded-full bg-emerald-500';
        if (txt) txt.textContent = 'AI লাইভ';
      } else {
        if (dot) dot.className = 'w-2 h-2 rounded-full bg-amber-500';
        if (txt) txt.textContent = 'প্রস্তুত';
      }
    } catch {
      if (dot) dot.className = 'w-2 h-2 rounded-full bg-emerald-500';
      if (txt) txt.textContent = 'AI প্রস্তুত';
    }
  }

  function bindGlobalDelegation() {
    if (document.body.dataset.p1Delegated === '1') return;
    document.body.dataset.p1Delegated = '1';

    document.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target.closest('button, [data-tab]') : null;
      if (!target) return;

      const tab = target.getAttribute('data-tab');
      if (tab && target.classList.contains('nav-tab')) {
        event.preventDefault();
        switchTab(tab);
        return;
      }

      switch (target.id) {
        case 'btnToggleSidebar':
          event.preventDefault();
          toggleMobileSidebar();
          break;
        case 'btnThemeToggle':
          event.preventDefault();
          state.theme = state.theme === 'dark' ? 'light' : 'dark';
          applyTheme();
          saveState();
          break;
        case 'btnLangToggle':
          event.preventDefault();
          state.lang = state.lang === 'bn' ? 'en' : 'bn';
          applyLanguage();
          saveState();
          break;
        case 'btnOpenPrefs':
          event.preventDefault();
          showPrefsModal(true);
          break;
        case 'btnClosePrefs':
        case 'btnClosePrefsDone':
          event.preventDefault();
          showPrefsModal(false);
          break;
        case 'btnResetProgress':
          event.preventDefault();
          if (!isDoubleClickConfirmed(target, 'সব প্রগতি মুছতে ৪ সেকেন্ডের মধ্যে আবার ক্লিক করুন।')) return;
          localStorage.removeItem(STORAGE_KEY);
          location.reload();
          break;
        case 'btnPrintNotes':
          event.preventDefault();
          printDeepStudyNotes();
          break;
        case 'btnRegenerateNotes':
          event.preventDefault();
          generateDeepNotes(true);
          break;
        case 'btnPrintBookmarks':
          event.preventDefault();
          printBookmarkedMcqs();
          break;
        case 'btnGenerateMcq':
          event.preventDefault();
          handleGenerateMcqs();
          break;
        case 'btnWeakAreaDrill':
        case 'btnWeakDrillFromMcq':
          event.preventDefault();
          runWeakAreaDrill();
          break;
        case 'btnStartCbt':
          event.preventDefault();
          startCbtExam();
          break;
        case 'btnSubmitCbt':
          event.preventDefault();
          if (!isDoubleClickConfirmed(target, 'পরীক্ষা জমা দিতে আবার ক্লিক করুন।')) return;
          submitCbtExam();
          break;
        case 'btnCbtClear':
          event.preventDefault();
          delete cbt.answers[cbt.currentIndex];
          cbt.status[cbt.currentIndex] = 'not_answered';
          renderCbtQuestion();
          renderCbtPalette();
          break;
        case 'btnCbtPrev':
          event.preventDefault();
          if (cbt.currentIndex > 0) {
            cbt.currentIndex -= 1;
            renderCbtQuestion();
            renderCbtPalette();
          }
          break;
        case 'btnCbtSaveNext':
          event.preventDefault();
          cbt.status[cbt.currentIndex] = cbt.answers[cbt.currentIndex] ? 'answered' : 'not_answered';
          if (cbt.currentIndex < cbt.questions.length - 1) cbt.currentIndex += 1;
          renderCbtQuestion();
          renderCbtPalette();
          break;
        case 'btnCbtMarkReview':
          event.preventDefault();
          cbt.status[cbt.currentIndex] = cbt.answers[cbt.currentIndex] ? 'answered_marked' : 'marked';
          if (cbt.currentIndex < cbt.questions.length - 1) cbt.currentIndex += 1;
          renderCbtQuestion();
          renderCbtPalette();
          break;
        default:
          break;
      }
    });
  }

  async function callGeminiAPI(promptText, expectJson = true) {
    const baseUrl = WORKER_PROXY_URL.replace(/\/+$/, '');
    if (!baseUrl) {
      throw new Error('সার্ভার প্রক্সি কনফিগার করা নেই।');
    }
    if (isRequestBusy) {
      throw new Error('আগের রিকোয়েস্টটি চলছে। অনুগ্রহ করে কয়েক সেকেন্ড অপেক্ষা করুন।');
    }
    const elapsed = Date.now() - lastRequestAt;
    if (elapsed < COOLDOWN_MS) {
      throw new Error(`অনুগ্রহ করে ${Math.ceil((COOLDOWN_MS - elapsed) / 1000)} সেকেন্ড অপেক্ষা করুন।`);
    }

    lastRequestAt = Date.now();
    isRequestBusy = true;

    try {
      const res = await fetch(`${baseUrl}/api/gemini`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: promptText, expectJson, temperature: 0.65 })
      });
      const rawBody = await res.text();
      let data = {};
      try { data = JSON.parse(rawBody); } catch { throw new Error(`সার্ভার থেকে অপ্রত্যাশিত উত্তর এসেছে (HTTP ${res.status})।`); }
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `AI সার্ভিস ত্রুটি (HTTP ${res.status})।`);
      }
      return data.data;
    } finally {
      isRequestBusy = false;
    }
  }

  function getActiveUnitAndSubunit() {
    if (!syllabusData) return { unit: null, subunit: null, microTopic: '' };
    const unit = syllabusData.units.find((u) => u.id === state.activeUnitId) || syllabusData.units[0];
    const subunit = unit.subunits.find((s) => s.id === state.activeSubunitId) || unit.subunits[0];
    const topics = syllabusData.micro_topics?.[subunit.id] || [];
    const microTopic = topics.includes(state.activeMicroTopic) ? state.activeMicroTopic : (topics[0] || '');
    return { unit, subunit, microTopic };
  }

  function getNoteCacheKey(subunitId, microTopic) {
    return microTopic ? `${subunitId}__${microTopic}` : subunitId;
  }

  function renderSyllabusTree(filterText = '') {
    const container = $('syllabusTree');
    if (!syllabusData || !container) return;
    const q = filterText.trim().toLowerCase();
    container.innerHTML = '';

    syllabusData.units.forEach((unit) => {
      const matchingSubs = unit.subunits.filter((s) => {
        const topics = syllabusData.micro_topics?.[s.id] || [];
        return !q ||
          s.title_en.toLowerCase().includes(q) ||
          s.title_bn.toLowerCase().includes(q) ||
          unit.title_en.toLowerCase().includes(q) ||
          unit.title_bn.toLowerCase().includes(q) ||
          topics.some((t) => t.toLowerCase().includes(q));
      });
      if (q && matchingSubs.length === 0) return;

      const details = document.createElement('details');
      details.open = q.length > 0 || unit.id === state.activeUnitId;
      details.className = 'group rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 overflow-hidden';

      const summary = document.createElement('summary');
      summary.className = 'cursor-pointer list-none px-3 py-2.5 flex items-start justify-between gap-2 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition';
      summary.innerHTML = `
        <div class="min-w-0">
          <div class="text-[10px] font-bold uppercase text-saffron-600 dark:text-amber-400">Unit ${unit.number}</div>
          <div class="text-xs font-semibold leading-snug text-slate-800 dark:text-slate-100">${escapeHtml(unit.title_bn)}</div>
          <div class="text-[11px] text-slate-500 dark:text-slate-400 truncate">${escapeHtml(unit.title_en)}</div>
        </div>
        <span class="text-slate-400 text-xs mt-1 transition-transform group-open:rotate-90">▸</span>
      `;
      details.appendChild(summary);

      const subWrap = document.createElement('div');
      subWrap.className = 'px-2 pb-2 space-y-1';

      matchingSubs.forEach((sub) => {
        const isActive = sub.id === state.activeSubunitId;
        const st = state.stats.subunitStats[sub.id];
        let dotColor = 'bg-slate-300 dark:bg-slate-700';
        if (st && st.attempted > 0) {
          const pct = (st.correct / st.attempted) * 100;
          dotColor = pct >= 70 ? 'bg-emerald-500' : pct >= 50 ? 'bg-amber-500' : 'bg-rose-500';
        }
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `w-full text-left px-2.5 py-2 rounded-lg text-xs flex items-start gap-2 transition ${
          isActive ? 'bg-saffron-500 text-white font-semibold shadow-sm' : 'hover:bg-slate-200/60 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
        }`;
        btn.innerHTML = `<span class="w-2 h-2 rounded-full mt-1.5 shrink-0 ${isActive ? 'bg-white' : dotColor}"></span><span class="leading-snug">${escapeHtml(sub.title_bn)}</span>`;
        btn.addEventListener('click', () => {
          state.activeUnitId = unit.id;
          state.activeSubunitId = sub.id;
          const topics = syllabusData.micro_topics?.[sub.id] || [];
          state.activeMicroTopic = topics[0] || '';
          saveState();
          updateTopicHeader();
          renderSyllabusTree($('syllabusSearch')?.value || '');
          renderStudyNotes();
          renderMcqFeed();
          closeMobileSidebar();
        });
        subWrap.appendChild(btn);
      });

      details.appendChild(subWrap);
      container.appendChild(details);
    });
  }

  function updateTopicHeader() {
    const { unit, subunit, microTopic } = getActiveUnitAndSubunit();
    if (!unit || !subunit) return;
    if ($('activeUnitBadge')) $('activeUnitBadge').textContent = `Unit ${unit.number} • ${unit.title_bn}`;
    if ($('activeSubunitTitle')) {
      $('activeSubunitTitle').textContent = microTopic ? `${subunit.title_en} — [${microTopic}]` : subunit.title_en;
    }
    if ($('activeSubunitBn')) $('activeSubunitBn').textContent = subunit.title_bn;
  }

  function renderStudySkeleton() {
    $('studyNotesContainer').innerHTML = `
      <div class="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
        <div class="h-6 w-2/3 rounded skeleton"></div>
        <div class="h-4 w-full rounded skeleton"></div>
        <div class="h-28 w-full rounded-xl skeleton"></div>
      </div>`;
  }

  function bindMicroStudyEvents(container, progressKey) {
    container.querySelectorAll('.micro-topic-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeMicroTopic = btn.getAttribute('data-micro') || '';
        saveState();
        updateTopicHeader();
        renderStudyNotes();
        renderMcqFeed();
      });
    });

    container.querySelectorAll('.micro-step-chk').forEach((chk) => {
      chk.addEventListener('change', () => {
        const stepIdx = parseInt(chk.getAttribute('data-step-idx'), 10);
        const current = new Set(state.microProgress[progressKey] || []);
        if (chk.checked) current.add(stepIdx);
        else current.delete(stepIdx);
        state.microProgress[progressKey] = Array.from(current);
        saveState();
        renderStudyNotes();
      });
    });
  }

  function renderStudyNotes() {
    const { subunit, microTopic } = getActiveUnitAndSubunit();
    const container = $('studyNotesContainer');
    if (!container) return;

    if (!subunit) {
      container.innerHTML = `<div class="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-sm text-slate-500">সিলেবাস লোড হচ্ছে।</div>`;
      return;
    }

    const cacheKey = getNoteCacheKey(subunit.id, microTopic);
    const note = state.notesCache[cacheKey] || state.notesCache[subunit.id] || (!microTopic ? syllabusData?.starter_notes?.[subunit.id] : null);
    const topics = syllabusData?.micro_topics?.[subunit.id] || [];
    const steps = syllabusData?.study_plan_template?.steps_per_micro_topic || [];

    const microBarHtml = topics.length ? `
      <div class="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm space-y-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-xs font-bold text-slate-700 dark:text-slate-200">🧩 উপবিষয়সমূহ:</span>
          <span class="text-[11px] text-slate-500">${topics.length}টি বিষয়</span>
        </div>
        <div class="flex flex-wrap gap-1.5">
          ${topics.map((t) => {
            const active = t === microTopic;
            return `<button type="button" data-micro="${escapeHtml(t)}" class="micro-topic-btn px-3 py-1.5 rounded-xl text-xs border transition ${
              active
                ? 'bg-saffron-500 text-white border-saffron-500 font-semibold shadow-sm'
                : 'bg-slate-50 dark:bg-slate-800/70 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-saffron-500'
            }">${escapeHtml(t)}</button>`;
          }).join('')}
        </div>
      </div>` : '';

    const doneSteps = state.microProgress[cacheKey] || [];
    const checklistHtml = steps.length ? `
      <div class="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 space-y-2">
        <h4 class="text-xs font-bold text-slate-700 dark:text-slate-200">✅ অধ্যয়ন ধাপ (${doneSteps.length}/${steps.length})</h4>
        <div class="grid sm:grid-cols-2 gap-2">
          ${steps.map((step, idx) => {
            const checked = doneSteps.includes(idx);
            return `<label class="flex items-center gap-2 p-2.5 rounded-xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs cursor-pointer">
              <input type="checkbox" data-step-idx="${idx}" class="micro-step-chk rounded accent-emerald-600" ${checked ? 'checked' : ''} />
              <span class="${checked ? 'line-through text-slate-400' : ''}">${escapeHtml(step)}</span>
            </label>`;
          }).join('')}
        </div>
      </div>` : '';

    if (!note) {
      container.innerHTML = `
        ${microBarHtml}
        ${checklistHtml}
        <div class="p-8 rounded-2xl bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-3">
          <div class="text-3xl">📘</div>
          <h4 class="font-bold text-base">${escapeHtml(microTopic || subunit.title_bn)} — এর গভীর নোটস এখনো তৈরি হয়নি</h4>
          <button id="btnInlineGenNote" class="px-5 py-2.5 rounded-xl text-xs font-bold bg-saffron-500 hover:bg-saffron-600 text-white shadow">✨ AI দিয়ে এই উপবিষয়ের নোটস তৈরি করুন</button>
        </div>`;
      bindMicroStudyEvents(container, cacheKey);
      $('btnInlineGenNote')?.addEventListener('click', () => generateDeepNotes(false));
      return;
    }

    const quotesHtml = (note.key_quotes || []).map((q) => `
      <div class="p-3.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border-l-4 border-saffron-500 space-y-1">
        <p class="font-semibold text-sm text-slate-900 dark:text-amber-100">${escapeHtml(q.quote)}</p>
        <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span class="text-slate-600 dark:text-slate-300">${escapeHtml(q.meaning)}</span>
          <span class="px-2 py-0.5 rounded bg-white dark:bg-slate-800 text-[11px] font-semibold text-saffron-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800">${escapeHtml(q.source)}</span>
        </div>
      </div>`).join('');

    let tableHtml = '';
    if (note.comparative_table && Array.isArray(note.comparative_table.headers)) {
      const ths = note.comparative_table.headers.map((h) => `<th class="px-3 py-2 text-left text-xs font-bold bg-slate-100 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700">${escapeHtml(h)}</th>`).join('');
      const trs = (note.comparative_table.rows || []).map((row) =>
        `<tr class="border-b border-slate-100 dark:border-slate-800">${row.map((cell) => `<td class="px-3 py-2 text-xs">${escapeHtml(cell)}</td>`).join('')}</tr>`
      ).join('');
      tableHtml = `
        <div class="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm space-y-3">
          <h4 class="font-bold text-sm">📊 তুলনামূলক ছক (Comparative Matrix)</h4>
          <div class="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table class="w-full border-collapse"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>
          </div>
        </div>`;
    }

    const trapsHtml = (note.exam_traps || []).map((t) =>
      `<li class="flex items-start gap-2 text-xs leading-relaxed"><span class="text-rose-500 font-bold mt-0.5">⚠</span><span>${escapeHtml(t)}</span></li>`
    ).join('');

    container.innerHTML = `
      ${microBarHtml}
      ${checklistHtml}
      <div class="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm space-y-3">
        <h3 class="text-lg font-bold text-saffron-700 dark:text-amber-400">${escapeHtml(note.title)}</h3>
        <p class="text-sm leading-relaxed text-slate-700 dark:text-slate-200">${escapeHtml(note.context)}</p>
      </div>
      <div class="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm space-y-3">
        <h4 class="font-bold text-sm">📌 মূল ধারণা, সূত্র ও সংজ্ঞা</h4>
        <div class="space-y-2.5">${quotesHtml}</div>
      </div>
      ${tableHtml}
      <div class="p-5 rounded-2xl bg-rose-50/60 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-900/60 space-y-2.5">
        <h4 class="font-bold text-sm text-rose-700 dark:text-rose-300">🎯 NTA NET-JRF Paper-1 Exam Traps</h4>
        <ul class="space-y-2">${trapsHtml}</ul>
      </div>`;
    bindMicroStudyEvents(container, cacheKey);
  }

  async function generateDeepNotes(forceRefresh = false) {
    const { unit, subunit, microTopic } = getActiveUnitAndSubunit();
    if (!unit || !subunit) return;
    const cacheKey = getNoteCacheKey(subunit.id, microTopic);
    if (!forceRefresh && (state.notesCache[cacheKey] || (!microTopic && syllabusData?.starter_notes?.[subunit.id]))) {
      renderStudyNotes();
      showToast('এই উপবিষয়ের নোটস আগে থেকেই সংরক্ষিত আছে।');
      return;
    }

    renderStudySkeleton();
    const prompt = `
You are an expert faculty for NTA UGC NET Paper-1 (General Paper on Teaching & Research Aptitude).
Create concise, high-yield study notes for:
Unit ${unit.number}: ${unit.title_en} (${unit.title_bn})
Sub-unit: ${subunit.title_en} (${subunit.title_bn})
Micro-topic: ${microTopic || subunit.title_en}

Return ONLY valid JSON:
{
  "title": "...",
  "context": "Clear academic explanation in Bengali with standard English terms (120-180 words).",
  "key_quotes": [{ "quote": "...", "source": "...", "meaning": "..." }],
  "comparative_table": { "headers": ["...", "...", "...", "..."], "rows": [["...", "...", "...", "..."]] },
  "exam_traps": ["..."]
}`;

    try {
      const result = await callGeminiAPI(prompt, true);
      state.notesCache[cacheKey] = result;
      saveState();
      renderStudyNotes();
      showToast('Paper-1 গভীর পাঠ তৈরি হয়েছে!');
    } catch (err) {
      showToast(err.message, 5500);
      renderStudyNotes();
    }
  }

  function normalizeMcqItem(item, { unit, subunit, microTopic, difficulty, fallbackIndex = 0 }) {
    const rawOptions = item?.options && typeof item.options === 'object' ? item.options : {};
    const rawOptionsBn = item?.options_bn && typeof item.options_bn === 'object' ? item.options_bn : {};

    const options = {
      A: String(rawOptions.A || rawOptions.a || '').trim() || 'Option A',
      B: String(rawOptions.B || rawOptions.b || '').trim() || 'Option B',
      C: String(rawOptions.C || rawOptions.c || '').trim() || 'Option C',
      D: String(rawOptions.D || rawOptions.d || '').trim() || 'Option D'
    };

    const options_bn = {
      A: String(rawOptionsBn.A || rawOptionsBn.a || '').trim(),
      B: String(rawOptionsBn.B || rawOptionsBn.b || '').trim(),
      C: String(rawOptionsBn.C || rawOptionsBn.c || '').trim(),
      D: String(rawOptionsBn.D || rawOptionsBn.d || '').trim()
    };

    const rawLines = Array.isArray(item?.list_or_statements)
      ? item.list_or_statements
      : Array.isArray(item?.statements)
        ? item.statements
        : Array.isArray(item?.match_list)
          ? item.match_list
          : [];
    const listOrStatements = rawLines.map((x) => String(x || '').trim()).filter(Boolean);

    const topicContext = microTopic || subunit?.title_en || unit?.title_en || 'UGC NET Paper-1';
    const candidateEn = String(item?.question_en || item?.question || '').trim();
    const candidateLegacy = String(item?.question_sanskrit || '').trim();
    const questionEn = (!hasDevanagari(candidateEn) && candidateEn)
      ? candidateEn
      : (!hasDevanagari(candidateLegacy) && candidateLegacy)
        ? candidateLegacy
        : `${topicContext} — Choose the most appropriate option (Q#${fallbackIndex + 1}).`;

    const questionBn = String(item?.question_bn || '').trim();
    const rawCorrect = String(item?.correct_option || 'A').trim().toUpperCase().charAt(0);
    const correctOption = ['A', 'B', 'C', 'D'].includes(rawCorrect) ? rawCorrect : 'A';
    const explanation = String(item?.explanation_bengali || item?.explanation || `${topicContext} বিষয়ের সঠিক উত্তর (${correctOption})।`).trim();

    let patternType = String(item?.type || 'NTA Paper-1 MCQ').trim();
    const finalStatements = [...listOrStatements];

    const assertionText = String(item?.assertion || item?.assertion_a || '').trim();
    const reasonText = String(item?.reason || item?.reason_r || '').trim();
    if (assertionText && !finalStatements.some((l) => /assertion/i.test(l))) {
      finalStatements.unshift(`Assertion (A): ${assertionText}`);
    }
    if (reasonText && !finalStatements.some((l) => /reason/i.test(l))) {
      finalStatements.push(`Reason (R): ${reasonText}`);
    }

    const st1Text = String(item?.statement_1 || item?.statementI || item?.statement_i || '').trim();
    const st2Text = String(item?.statement_2 || item?.statementII || item?.statement_ii || '').trim();
    if (st1Text && !finalStatements.some((l) => /statement\s*(i|1)\b/i.test(l))) {
      finalStatements.unshift(`Statement I: ${st1Text}`);
    }
    if (st2Text && !finalStatements.some((l) => /statement\s*(ii|2)\b/i.test(l))) {
      finalStatements.push(`Statement II: ${st2Text}`);
    }

    if (Array.isArray(item?.list_1) && item.list_1.length && !finalStatements.some((l) => /list-?i\b/i.test(l))) {
      finalStatements.push(`List-I: ${item.list_1.map(String).join(' | ')}`);
    }
    if (Array.isArray(item?.list_2) && item.list_2.length && !finalStatements.some((l) => /list-?ii\b/i.test(l))) {
      finalStatements.push(`List-II: ${item.list_2.map(String).join(' | ')}`);
    }

    // Strict completeness guard: never show a Statement/Assertion/Match-List badge without actual statements
    const isStatementPattern = /statement/i.test(patternType);
    const isAssertionPattern = /assertion|reason/i.test(patternType);
    const isMatchPattern = /match|matching|list/i.test(patternType);

    if (isStatementPattern) {
      const hasS1 = finalStatements.some((l) => /statement\s*(i|1)\b/i.test(l));
      const hasS2 = finalStatements.some((l) => /statement\s*(ii|2)\b/i.test(l));
      if (!hasS1 || !hasS2) {
        finalStatements.length = 0;
        finalStatements.push(`Statement I: ${explanation}`);
        finalStatements.push(`Statement II: In ${topicContext}, verify whether the condition holds universally under NTA UGC NET rules.`);
      }
    } else if (isAssertionPattern) {
      const hasA = finalStatements.some((l) => /assertion/i.test(l));
      const hasR = finalStatements.some((l) => /reason/i.test(l));
      if (!hasA || !hasR) {
        finalStatements.length = 0;
        finalStatements.push(`Assertion (A): ${questionEn}`);
        finalStatements.push(`Reason (R): ${explanation}`);
      }
    } else if (isMatchPattern && finalStatements.length < 2) {
      patternType = 'NTA Paper-1 MCQ';
    }

    return {
      type: patternType,
      difficulty: String(item?.difficulty || difficulty || 'JRF').trim(),
      question_en: questionEn,
      question_bn: questionBn,
      list_or_statements: finalStatements,
      options,
      options_bn,
      correct_option: correctOption,
      source_reference: String(item?.source_reference || 'UGC NET Paper-1').trim(),
      explanation_bengali: explanation,
      concept_tag: String(item?.concept_tag || `p1_${Date.now()}_${fallbackIndex}`).trim()
    };
  }

  function formatQuestionDisplay(q, mode = state.questionLang) {
    const en = String(q.question_en || q.question_sanskrit || '').trim();
    const bn = String(q.question_bn || '').trim();
    if (mode === 'en') return { primary: en, secondary: '' };
    if (mode === 'bn') return { primary: bn || en, secondary: bn ? '' : '' };
    return { primary: en, secondary: bn && bn !== en ? bn : '' };
  }

  function formatOptionDisplay(q, key, mode = state.questionLang) {
    const en = String(q.options?.[key] || '').trim();
    const bn = String(q.options_bn?.[key] || '').trim();
    if (mode === 'en') return { primary: en, secondary: '' };
    if (mode === 'bn') return { primary: bn || en, secondary: '' };
    return { primary: en, secondary: bn && bn !== en ? bn : '' };
  }

  async function fetchFreshMcqs({ unit, subunit, microTopic = '', count = 5, difficulty = 'JRF', pattern = 'MIXED', customFocus = '' }) {
    const avoidList = state.recentConcepts.slice(-20).join(', ') || 'None';
    const scopeText = customFocus || `Unit ${unit.number}: ${unit.title_en} | Sub-unit: ${subunit.title_en}${microTopic ? ` | Topic: ${microTopic}` : ''}`;

    const patternInstruction = pattern === 'Assertion-Reason'
      ? 'EVERY question MUST be Assertion-Reason. Put full "Assertion (A): ..." and "Reason (R): ..." inside list_or_statements.'
      : pattern === 'Statement I & II'
        ? 'EVERY question MUST be Statement I & II. Put full "Statement I: ..." and "Statement II: ..." inside list_or_statements.'
        : pattern === 'Match List'
          ? 'EVERY question MUST be Match List. Put complete List-I items (A, B, C, D) and List-II items (I, II, III, IV) inside list_or_statements.'
          : pattern === 'Chronological'
            ? 'EVERY question MUST be Chronological ordering. Put numbered/lettered items inside list_or_statements.'
            : 'Include complete statements/lists inside list_or_statements whenever using Statement, Assertion-Reason, or Match List.';

    const prompt = `
You are an NTA UGC NET Paper-1 Examiner.
CRITICAL LANGUAGE RULE:
- UGC NET Paper-1 is NEVER in Sanskrit. Do NOT write Sanskrit/Devanagari questions or Sanskrit options.
- Write ALL questions, statements, lists, and options in clear, authentic NTA UGC NET English.
- ALSO provide concise, natural Bengali translations in "question_bn" and "options_bn" for student convenience.
- NEVER leave a question incomplete: if type is Assertion-Reason, Statement I & II, or Match List, list_or_statements MUST contain the full text of every statement/list item.

Generate ${count} brand-new, accurate, challenging MCQs strictly from: ${scopeText}
Difficulty: ${difficulty} | Pattern: ${pattern}
${patternInstruction}
Avoid repeating: [${avoidList}]

Return ONLY a valid JSON array of ${count} objects with keys:
type, difficulty, question_en, question_bn, list_or_statements, options ({A,B,C,D}), options_bn ({A,B,C,D}), correct_option, source_reference, explanation_bengali, concept_tag.
`;
    const arr = await callGeminiAPI(prompt, true);
    if (!Array.isArray(arr)) throw new Error('অপ্রত্যাশিত JSON ফরম্যাট।');

    const ts = Date.now();
    return arr.map((item, idx) => {
      const clean = normalizeMcqItem(item, { unit, subunit, microTopic, difficulty, fallbackIndex: idx });
      if (!state.recentConcepts.includes(clean.concept_tag)) {
        state.recentConcepts.push(clean.concept_tag);
        if (state.recentConcepts.length > 40) state.recentConcepts.shift();
      }
      return {
        id: `p1_ai_${ts}_${idx}`,
        unit_id: unit ? unit.id : 'mixed',
        subunit_id: subunit ? subunit.id : 'mixed',
        micro_topic: microTopic || '',
        ...clean,
        userSelected: null
      };
    });
  }

  function renderMcqSkeleton() {
    $('mcqFeedContainer').innerHTML = [1, 2].map(() => `
      <div class="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
        <div class="h-4 w-1/3 rounded skeleton"></div>
        <div class="h-5 w-full rounded skeleton"></div>
        <div class="h-20 w-full rounded-xl skeleton"></div>
      </div>`).join('');
  }

  function recordAnswerStat(q, isCorrect) {
    state.stats.totalAttempted += 1;
    if (isCorrect) state.stats.totalCorrect += 1;
    const subId = q.subunit_id;
    if (subId && subId !== 'mixed') {
      if (!state.stats.subunitStats[subId]) state.stats.subunitStats[subId] = { attempted: 0, correct: 0 };
      state.stats.subunitStats[subId].attempted += 1;
      if (isCorrect) state.stats.subunitStats[subId].correct += 1;
    }
    saveState();
    renderSyllabusTree($('syllabusSearch')?.value || '');
  }

  function renderMcqFeed() {
    const container = $('mcqFeedContainer');
    if (!container) return;
    const bookmarkedOnly = $('chkBookmarkedOnly')?.checked;
    const { subunit, microTopic } = getActiveUnitAndSubunit();

    let list = state.generatedMcqs;
    if (bookmarkedOnly) {
      const bmSet = new Set(state.bookmarks);
      list = list.filter((q) => bmSet.has(q.id));
    } else if (subunit) {
      const microSpecific = microTopic ? list.filter((q) => q.subunit_id === subunit.id && q.micro_topic === microTopic) : [];
      const subSpecific = list.filter((q) => q.subunit_id === subunit.id);
      if (microSpecific.length > 0) list = microSpecific;
      else if (subSpecific.length > 0) list = subSpecific;
    }

    if (list.length === 0) {
      container.innerHTML = `<div class="p-8 rounded-2xl bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 text-center"><p class="font-bold text-sm">কোনো প্রশ্ন পাওয়া যায়নি</p></div>`;
      return;
    }

    const qMode = state.questionLang || 'bilingual';
    container.innerHTML = '';

    list.forEach((q, idx) => {
      const isBookmarked = state.bookmarks.includes(q.id);
      const answered = q.userSelected !== null && q.userSelected !== undefined;
      const qDisp = formatQuestionDisplay(q, qMode);
      const card = document.createElement('article');
      card.className = 'p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm space-y-3.5';

      const statementsHtml = (q.list_or_statements && q.list_or_statements.length)
        ? `<div class="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800 space-y-1.5 text-sm">${q.list_or_statements.map((l) => `<p class="leading-relaxed">${escapeHtml(l)}</p>`).join('')}</div>`
        : '';

      card.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-xs font-bold text-slate-400">#${idx + 1}</span>
            <span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300">${escapeHtml(q.type)}</span>
            <span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300">${escapeHtml(q.difficulty)}</span>
          </div>
          <button class="btn-bookmark text-xs px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700">${isBookmarked ? '★ বুকমার্কড' : '☆ বুকমার্ক'}</button>
        </div>
        <div class="space-y-1">
          <h4 class="font-semibold text-[15px] leading-snug text-slate-900 dark:text-white">${escapeHtml(qDisp.primary)}</h4>
          ${qDisp.secondary ? `<p class="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">${escapeHtml(qDisp.secondary)}</p>` : ''}
        </div>
        ${statementsHtml}
        <div class="grid sm:grid-cols-2 gap-2.5 options-grid"></div>
        <div class="explanation-box ${answered ? '' : 'hidden'} p-4 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 space-y-1.5 text-xs">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="font-bold text-emerald-800 dark:text-emerald-300">সঠিক উত্তর: (${escapeHtml(q.correct_option)})</span>
            <span class="px-2 py-0.5 rounded bg-white dark:bg-slate-900 font-semibold text-saffron-700 dark:text-amber-300 border border-emerald-200 dark:border-emerald-800">📚 ${escapeHtml(q.source_reference)}</span>
          </div>
          <p class="leading-relaxed text-slate-700 dark:text-slate-200">${escapeHtml(q.explanation_bengali)}</p>
        </div>`;

      const optionsGrid = card.querySelector('.options-grid');
      ['A', 'B', 'C', 'D'].forEach((key) => {
        const optBtn = document.createElement('button');
        const optDisp = formatOptionDisplay(q, key, qMode);
        let style = 'border-slate-200 dark:border-slate-700 hover:border-saffron-500 bg-white dark:bg-slate-900';
        if (answered) {
          if (key === q.correct_option) style = 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-900 dark:text-emerald-200 font-semibold';
          else if (key === q.userSelected) style = 'border-rose-500 bg-rose-50 dark:bg-rose-950/50 text-rose-900 dark:text-rose-200';
          else style = 'border-slate-200 dark:border-slate-800 opacity-60';
        }
        optBtn.className = `text-left p-3 rounded-xl border text-xs sm:text-sm flex items-start gap-2 transition ${style}`;
        optBtn.disabled = answered;
        optBtn.innerHTML = `
          <span class="font-bold shrink-0">(${key})</span>
          <span class="min-w-0">
            <span class="block leading-snug">${escapeHtml(optDisp.primary)}</span>
            ${optDisp.secondary ? `<span class="block text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">${escapeHtml(optDisp.secondary)}</span>` : ''}
          </span>`;
        optBtn.addEventListener('click', () => {
          q.userSelected = key;
          recordAnswerStat(q, key === q.correct_option);
          renderMcqFeed();
        });
        optionsGrid.appendChild(optBtn);
      });

      card.querySelector('.btn-bookmark').addEventListener('click', () => {
        const pos = state.bookmarks.indexOf(q.id);
        if (pos === -1) state.bookmarks.push(q.id);
        else state.bookmarks.splice(pos, 1);
        saveState();
        renderMcqFeed();
      });

      container.appendChild(card);
    });
  }

  async function handleGenerateMcqs() {
    const { unit, subunit, microTopic } = getActiveUnitAndSubunit();
    const count = parseInt($('mcqCount')?.value, 10) || 5;
    const difficulty = $('mcqDifficulty')?.value || 'JRF';
    const pattern = $('mcqPattern')?.value || 'MIXED';

    renderMcqSkeleton();
    try {
      const fresh = await fetchFreshMcqs({ unit, subunit, microTopic, count, difficulty, pattern });
      state.generatedMcqs = [...fresh, ...state.generatedMcqs];
      saveState();
      if ($('chkBookmarkedOnly')) $('chkBookmarkedOnly').checked = false;
      renderMcqFeed();
      showToast(`${fresh.length}টি নতুন Paper-1 প্রশ্ন তৈরি হয়েছে!`);
    } catch (err) {
      showToast(err.message, 5500);
      renderMcqFeed();
    }
  }

  async function runWeakAreaDrill() {
    if (!syllabusData) return;
    const weakSubunits = [];
    syllabusData.units.forEach((u) => {
      u.subunits.forEach((s) => {
        const st = state.stats.subunitStats[s.id];
        if (st && st.attempted > 0 && (st.correct / st.attempted) * 100 < 60) {
          weakSubunits.push({ unit: u, subunit: s, pct: Math.round((st.correct / st.attempted) * 100) });
        }
      });
    });
    switchTab('mcq');
    if (weakSubunits.length > 0) {
      const weakest = weakSubunits.sort((a, b) => a.pct - b.pct)[0];
      state.activeUnitId = weakest.unit.id;
      state.activeSubunitId = weakest.subunit.id;
      const topics = syllabusData.micro_topics?.[weakest.subunit.id] || [];
      state.activeMicroTopic = topics[0] || '';
      updateTopicHeader();
      renderSyllabusTree($('syllabusSearch')?.value || '');
    }
    if ($('mcqDifficulty')) $('mcqDifficulty').value = 'Extreme';
    await handleGenerateMcqs();
  }

  function buildOfflineCbtPool(scope, unit, count) {
    const seen = new Set();
    const combined = [...state.generatedMcqs, ...(syllabusData?.starter_mcqs || [])].filter((q) => {
      if (!q || !q.id || seen.has(q.id)) return false;
      seen.add(q.id);
      return true;
    });
    const scoped = (scope === 'current_unit' && unit) ? combined.filter((q) => q.unit_id === unit.id) : combined;
    return (scoped.length > 0 ? scoped : combined).slice(0, count).map((q) => ({ ...q, userSelected: null }));
  }

  async function startCbtExam() {
    const scope = $('cbtScope')?.value || 'current_unit';
    const count = parseInt($('cbtLength')?.value, 10) || 10;
    const negative = Boolean($('cbtNegativeMarking')?.checked);
    const { unit, microTopic } = getActiveUnitAndSubunit();
    const btn = $('btnStartCbt');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ প্রশ্নপত্র তৈরি হচ্ছে...';
    }

    let examQuestions = [];
    try {
      const customFocus = scope === 'full_syllabus'
        ? 'Full NTA UGC NET Paper-1 Syllabus across Units 1-10'
        : `Unit ${unit.number}: ${unit.title_en}${microTopic ? ` (${microTopic})` : ''}`;
      examQuestions = await fetchFreshMcqs({ unit: scope === 'full_syllabus' ? null : unit, subunit: null, count, difficulty: 'JRF', pattern: 'MIXED', customFocus });
    } catch {
      examQuestions = buildOfflineCbtPool(scope, unit, count);
      showToast('অফলাইন প্রশ্নপত্র দিয়ে মক টেস্ট চালু হয়েছে।', 4000);
    }

    if (btn) {
      btn.disabled = false;
      btn.textContent = '🚀 NTA মক টেস্ট শুরু করুন';
    }
    if (!examQuestions.length) return;

    cbt = {
      active: true,
      questions: examQuestions,
      currentIndex: 0,
      answers: {},
      status: {},
      negativeMarking: negative,
      secondsLeft: Math.max(examQuestions.length * 120, 300),
      timerId: null
    };
    examQuestions.forEach((_, i) => { cbt.status[i] = i === 0 ? 'not_answered' : 'not_visited'; });
    $('cbtSetupPanel')?.classList.add('hidden');
    $('cbtResultPanel')?.classList.add('hidden');
    $('cbtActivePanel')?.classList.remove('hidden');
    renderCbtQuestion();
    renderCbtPalette();
    startCbtTimer();
  }

  function startCbtTimer() {
    clearInterval(cbt.timerId);
    const updateClock = () => {
      const m = String(Math.floor(cbt.secondsLeft / 60)).padStart(2, '0');
      const s = String(cbt.secondsLeft % 60).padStart(2, '0');
      if ($('cbtTimerDisplay')) $('cbtTimerDisplay').textContent = `${m}:${s}`;
    };
    updateClock();
    cbt.timerId = setInterval(() => {
      cbt.secondsLeft -= 1;
      updateClock();
      if (cbt.secondsLeft <= 0) {
        clearInterval(cbt.timerId);
        submitCbtExam();
      }
    }, 1000);
  }

  function renderCbtQuestion() {
    const i = cbt.currentIndex;
    const q = cbt.questions[i];
    if (!q) return;
    if (cbt.status[i] === 'not_visited') cbt.status[i] = 'not_answered';
    if ($('cbtProgressText')) $('cbtProgressText').textContent = `Q ${i + 1} / ${cbt.questions.length}`;
    const qMode = state.questionLang || 'bilingual';
    const qDisp = formatQuestionDisplay(q, qMode);
    const stHtml = (q.list_or_statements && q.list_or_statements.length)
      ? `<div class="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1.5 text-sm">${q.list_or_statements.map((l) => `<p class="leading-relaxed">${escapeHtml(l)}</p>`).join('')}</div>`
      : '';
    const selected = cbt.answers[i];
    const optsHtml = ['A', 'B', 'C', 'D'].map((key) => {
      const optDisp = formatOptionDisplay(q, key, qMode);
      return `
        <label class="flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer text-sm ${selected === key ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40 font-semibold' : 'border-slate-200 dark:border-slate-700'}">
          <input type="radio" name="cbt_opt" value="${key}" ${selected === key ? 'checked' : ''} class="mt-1 accent-indigo-600" />
          <span class="min-w-0">
            <strong>(${key})</strong> ${escapeHtml(optDisp.primary)}
            ${optDisp.secondary ? `<span class="block text-xs text-slate-500 dark:text-slate-400 mt-0.5">${escapeHtml(optDisp.secondary)}</span>` : ''}
          </span>
        </label>`;
    }).join('');
    $('cbtQuestionBody').innerHTML = `
      <div class="flex items-center justify-between text-xs"><span class="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 font-semibold">${escapeHtml(q.type)}</span><span class="text-slate-400 font-semibold">Marks: +2</span></div>
      <div class="space-y-1">
        <h4 class="font-semibold text-base leading-snug">${escapeHtml(qDisp.primary)}</h4>
        ${qDisp.secondary ? `<p class="text-xs text-slate-500 dark:text-slate-400">${escapeHtml(qDisp.secondary)}</p>` : ''}
      </div>
      ${stHtml}<div class="space-y-2.5">${optsHtml}</div>`;
    $('cbtQuestionBody').querySelectorAll('input[name="cbt_opt"]').forEach((r) => {
      r.addEventListener('change', (e) => { cbt.answers[i] = e.target.value; renderCbtQuestion(); });
    });
  }

  function renderCbtPalette() {
    const grid = $('cbtPaletteGrid');
    if (!grid) return;
    grid.innerHTML = '';
    cbt.questions.forEach((_, idx) => {
      const st = cbt.status[idx];
      let cls = 'bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-100';
      if (st === 'answered') cls = 'bg-emerald-500 text-white';
      else if (st === 'not_answered') cls = 'bg-rose-500 text-white';
      else if (st === 'marked' || st === 'answered_marked') cls = 'bg-purple-600 text-white';
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `h-9 rounded-lg text-xs font-bold ${cls}`;
      b.textContent = idx + 1;
      b.addEventListener('click', () => { cbt.currentIndex = idx; renderCbtQuestion(); renderCbtPalette(); });
      grid.appendChild(b);
    });
  }

  function submitCbtExam() {
    clearInterval(cbt.timerId);
    cbt.active = false;
    $('cbtActivePanel')?.classList.add('hidden');
    const panel = $('cbtResultPanel');
    if (!panel) return;
    panel.classList.remove('hidden');
    let correct = 0;
    let wrong = 0;
    cbt.questions.forEach((q, idx) => {
      const ans = cbt.answers[idx];
      if (!ans) return;
      if (ans === q.correct_option) { correct += 1; recordAnswerStat(q, true); }
      else { wrong += 1; recordAnswerStat(q, false); }
    });
    const score = (correct * 2) - (cbt.negativeMarking ? wrong * 0.5 : 0);
    panel.innerHTML = `
      <div class="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center space-y-3">
        <h3 class="text-xl font-bold">📊 মক টেস্ট ফলাফল: ${score} / ${cbt.questions.length * 2}</h3>
        <p class="text-xs text-slate-500">সঠিক: ${correct} | ভুল: ${wrong}</p>
        <button id="btnNewCbt" type="button" class="px-5 py-2.5 rounded-xl text-xs font-bold bg-indigo-600 text-white">নতুন মক টেস্ট দিন</button>
      </div>`;
    $('btnNewCbt')?.addEventListener('click', () => {
      panel.classList.add('hidden');
      $('cbtSetupPanel')?.classList.remove('hidden');
    });
  }

  function renderAnalytics() {
    const acc = state.stats.totalAttempted > 0 ? Math.round((state.stats.totalCorrect / state.stats.totalAttempted) * 100) : 0;
    if ($('analyticsSummaryCards')) {
      $('analyticsSummaryCards').innerHTML = `
        <div class="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"><div class="text-2xl font-bold text-saffron-600">${state.stats.totalAttempted}</div><div class="text-xs text-slate-500">মোট অভ্যাসকৃত প্রশ্ন</div></div>
        <div class="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"><div class="text-2xl font-bold text-emerald-600">${acc}%</div><div class="text-xs text-slate-500">সামগ্রিক নির্ভুলতা</div></div>
        <div class="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"><div class="text-2xl font-bold text-indigo-600">${Object.keys(state.notesCache).length}</div><div class="text-xs text-slate-500">সংরক্ষিত গভীর নোটস</div></div>
        <div class="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"><div class="text-2xl font-bold text-amber-500">${state.bookmarks.length}</div><div class="text-xs text-slate-500">বুকমার্ককৃত প্রশ্ন</div></div>`;
    }
    const bars = $('unitMasteryBars');
    if (!bars || !syllabusData) return;
    bars.innerHTML = '';
    syllabusData.units.forEach((unit) => {
      let att = 0;
      let cor = 0;
      unit.subunits.forEach((s) => {
        const st = state.stats.subunitStats[s.id];
        if (st) { att += st.attempted; cor += st.correct; }
      });
      const pct = att > 0 ? Math.round((cor / att) * 100) : 0;
      bars.innerHTML += `<div class="space-y-1"><div class="flex justify-between text-xs"><span class="font-semibold">Unit ${unit.number}: ${escapeHtml(unit.title_bn)}</span><span class="text-slate-500">${att > 0 ? `${pct}% (${cor}/${att})` : 'অভ্যাস হয়নি'}</span></div><div class="w-full h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden"><div class="h-full rounded-full bg-emerald-500" style="width:${att > 0 ? Math.max(pct, 6) : 0}%"></div></div></div>`;
    });
  }

  function triggerCleanPrint(title, html) {
    const printArea = $('printArea');
    if (!printArea) return;
    const orig = document.title;
    document.title = title;
    printArea.classList.remove('hidden');
    printArea.innerHTML = html;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      document.title = orig;
      printArea.innerHTML = '';
      printArea.classList.add('hidden');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        window.print();
        setTimeout(cleanup, 1500);
      });
    });
  }

  function printDeepStudyNotes() {
    const { unit, subunit, microTopic } = getActiveUnitAndSubunit();
    const cacheKey = getNoteCacheKey(subunit?.id || '', microTopic);
    const note = subunit && (state.notesCache[cacheKey] || state.notesCache[subunit.id] || syllabusData?.starter_notes?.[subunit.id]);
    if (!note) return showToast('প্রিন্ট করার আগে নোটস তৈরি করুন।');

    const quotesHtml = (note.key_quotes || []).map((q) => `
      <div class="print-avoid-break" style="border-left:3px solid #e06d1b;padding:8px 10px;margin:8px 0;background:#fff8ed;">
        <div style="font-weight:700;">${escapeHtml(q.quote)}</div>
        <div style="font-size:11px;color:#334155;margin-top:2px;">${escapeHtml(q.meaning)} <span style="float:right;font-weight:600;">[${escapeHtml(q.source)}]</span></div>
      </div>`).join('');

    let tableHtml = '';
    if (note.comparative_table && Array.isArray(note.comparative_table.headers)) {
      const ths = note.comparative_table.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('');
      const trs = (note.comparative_table.rows || []).map((row) =>
        `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`
      ).join('');
      tableHtml = `
        <h3 style="margin-top:14px;font-size:14px;">তুলনামূলক ছক (Comparative Matrix)</h3>
        <table class="print-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`;
    }

    const trapsHtml = (note.exam_traps || []).map((t) =>
      `<li style="margin-bottom:5px;">${escapeHtml(t)}</li>`
    ).join('');

    const html = `
      <div style="font-size:11px;color:#64748b;margin-bottom:6px;">
        UGC NET Paper-1 • Unit ${unit.number}: ${escapeHtml(unit.title_bn)} • ${escapeHtml(subunit.title_bn)}${microTopic ? ` (${escapeHtml(microTopic)})` : ''}
      </div>
      <h1 style="font-size:18px;margin:0 0 8px 0;color:#a33f0d;">${escapeHtml(note.title)}</h1>
      <p style="font-size:12px;line-height:1.65;margin:0 0 12px 0;">${escapeHtml(note.context)}</p>
      ${quotesHtml ? `<h3 style="font-size:14px;margin:12px 0 6px 0;">মূল ধারণা, সূত্র ও সংজ্ঞা</h3>${quotesHtml}` : ''}
      ${tableHtml}
      ${trapsHtml ? `<div class="print-avoid-break" style="margin-top:14px;"><h3 style="font-size:14px;margin:0 0 6px 0;color:#be123c;">Exam Traps</h3><ul style="padding-left:18px;font-size:12px;margin:0;">${trapsHtml}</ul></div>` : ''}
    `;

    triggerCleanPrint(`Paper1_Unit${unit.number}_Notes`, html);
  }

  function printBookmarkedMcqs() {
    const bmSet = new Set(state.bookmarks);
    const list = state.generatedMcqs.filter((q) => bmSet.has(q.id));
    if (!list.length) return showToast('কোনো প্রশ্ন বুকমার্ক করা নেই।');

    const qMode = state.questionLang || 'bilingual';
    const html = `
      <h1 style="font-size:18px;margin:0 0 12px 0;color:#a33f0d;">Paper-1 Bookmarked MCQs (${list.length})</h1>
      ${list.map((q, i) => {
        const qDisp = formatQuestionDisplay(q, qMode);
        const stHtml = (q.list_or_statements && q.list_or_statements.length)
          ? `<div style="background:#f8fafc;border:1px solid #e2e8f0;padding:6px 8px;margin:6px 0;font-size:11px;">${q.list_or_statements.map((l) => `<div>${escapeHtml(l)}</div>`).join('')}</div>`
          : '';
        return `
          <div class="print-avoid-break" style="border:1px solid #cbd5e1;border-radius:6px;padding:10px;margin-bottom:12px;font-size:12px;">
            <div style="font-weight:700;margin-bottom:4px;">Q${i + 1}. ${escapeHtml(qDisp.primary)} <span style="font-size:10px;color:#64748b;">[${escapeHtml(q.type)} • ${escapeHtml(q.difficulty)}]</span></div>
            ${qDisp.secondary ? `<div style="font-size:11px;color:#475569;margin-bottom:4px;">${escapeHtml(qDisp.secondary)}</div>` : ''}
            ${stHtml}
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin:6px 0;font-size:11px;">
              ${['A', 'B', 'C', 'D'].map((k) => {
                const od = formatOptionDisplay(q, k, qMode);
                return `<div>(${k}) ${escapeHtml(od.primary)}${od.secondary ? ` <em>(${escapeHtml(od.secondary)})</em>` : ''}</div>`;
              }).join('')}
            </div>
            <div style="font-size:11px;background:#f0fdf4;border-left:3px solid #16a34a;padding:6px 8px;margin-top:6px;">
              <strong>সঠিক উত্তর: (${escapeHtml(q.correct_option)})</strong> • <em>${escapeHtml(q.source_reference)}</em><br/>
              ${escapeHtml(q.explanation_bengali)}
            </div>
          </div>`;
      }).join('')}
    `;

    triggerCleanPrint('Paper1_Bookmarked_MCQs', html);
  }

  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll('.tab-panel').forEach((sec) => sec.classList.add('hidden'));
    $(`tab-${tabName}`)?.classList.remove('hidden');
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      const active = btn.getAttribute('data-tab') === tabName;
      btn.classList.toggle('bg-white', active);
      btn.classList.toggle('dark:bg-slate-900', active);
      btn.classList.toggle('text-saffron-600', active);
      btn.classList.toggle('dark:text-amber-400', active);
      btn.classList.toggle('shadow-sm', active);
    });
    if (tabName === 'analytics') renderAnalytics();
    if (tabName === 'mcq') renderMcqFeed();
    if (tabName === 'study') renderStudyNotes();
  }

  if (typeof window !== 'undefined') {
    window.switchTab = switchTab;
  }

  async function loadSyllabusWithFallback() {
    const candidates = ['./paper1_syllabus.json', '/paper1_syllabus.json'];
    for (const url of candidates) {
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) continue;
        const json = await res.json();
        if (json && Array.isArray(json.units)) return json;
      } catch {
        // Try next candidate
      }
    }
    return null;
  }

  async function init() {
    bindGlobalDelegation();
    loadState();
    applyTheme();
    applyLanguage();
    updateHeaderBadges();
    checkServiceHealth();

    syllabusData = await loadSyllabusWithFallback();
    if (syllabusData) {
      $('corsWarning')?.classList.add('hidden');
      if (state.generatedMcqs.length === 0 && Array.isArray(syllabusData.starter_mcqs)) {
        state.generatedMcqs = syllabusData.starter_mcqs.map((q) => ({ ...q, userSelected: null }));
      }
      renderSyllabusTree();
      updateTopicHeader();
      switchTab(state.activeTab || 'study');
    } else {
      $('corsWarning')?.classList.remove('hidden');
      switchTab(state.activeTab || 'study');
    }

    $('syllabusSearch')?.addEventListener('input', (e) => renderSyllabusTree(e.target.value));
    $('sidebarOverlay')?.addEventListener('click', closeMobileSidebar);
    $('chkBookmarkedOnly')?.addEventListener('change', renderMcqFeed);
    $('mcqQuestionLang')?.addEventListener('change', (e) => {
      state.questionLang = e.target.value || 'bilingual';
      saveState();
      renderMcqFeed();
      if (cbt.active) renderCbtQuestion();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      init().catch((err) => {
        console.error('Init failed:', err);
        showToast('অ্যাপ চালু করতে সমস্যা হয়েছে। পেজ রিফ্রেশ করুন।', 5000);
      });
    });
  } else {
    init().catch((err) => {
      console.error('Init failed:', err);
      showToast('অ্যাপ চালু করতে সমস্যা হয়েছে। পেজ রিফ্রেশ করুন।', 5000);
    });
  }
})();
