(() => {
  'use strict';

  const STORAGE_KEY = 'jp_travel_learning_state_v1';

  /* ========================================================================
     1. 全域狀態與 localStorage 持久化
     ======================================================================== */

  const defaultPersistedState = {
    showFurigana: true,
    showRomaji: true,
    speechRate: 1.0,
    autoPlayQuizAudio: false,
    flashcardAutoSpeak: true,
    bestStreak: 0,
    starredDialogues: [],
    wrongQuizzes: [],
    vocabBook: [],
    vocabMastered: [],
  };

  function loadPersistedState() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...defaultPersistedState };
      const parsed = JSON.parse(raw);
      return {
        showFurigana: typeof parsed.showFurigana === 'boolean' ? parsed.showFurigana : true,
        showRomaji: typeof parsed.showRomaji === 'boolean' ? parsed.showRomaji : true,
        speechRate: parsed.speechRate === 0.7 ? 0.7 : 1.0,
        autoPlayQuizAudio: typeof parsed.autoPlayQuizAudio === 'boolean' ? parsed.autoPlayQuizAudio : false,
        flashcardAutoSpeak: typeof parsed.flashcardAutoSpeak === 'boolean' ? parsed.flashcardAutoSpeak : true,
        bestStreak: typeof parsed.bestStreak === 'number' && parsed.bestStreak > 0 ? Math.floor(parsed.bestStreak) : 0,
        starredDialogues: Array.isArray(parsed.starredDialogues)
          ? [...new Set(parsed.starredDialogues.filter((x) => typeof x === 'string'))]
          : [],
        wrongQuizzes: Array.isArray(parsed.wrongQuizzes)
          ? [...new Set(parsed.wrongQuizzes.filter((x) => typeof x === 'string'))]
          : [],
        vocabBook: Array.isArray(parsed.vocabBook)
          ? [...new Set(parsed.vocabBook.filter((x) => typeof x === 'string'))]
          : [],
        vocabMastered: Array.isArray(parsed.vocabMastered)
          ? [...new Set(parsed.vocabMastered.filter((x) => typeof x === 'string'))]
          : [],
      };
    } catch (_err) {
      return { ...defaultPersistedState };
    }
  }

  function savePersistedState() {
    try {
      const payload = {
        showFurigana: state.showFurigana,
        showRomaji: state.showRomaji,
        speechRate: state.speechRate,
        autoPlayQuizAudio: state.autoPlayQuizAudio,
        flashcardAutoSpeak: state.flashcardAutoSpeak,
        bestStreak: state.bestStreak,
        starredDialogues: state.starredDialogues,
        wrongQuizzes: state.wrongQuizzes,
        vocabBook: state.vocabBook,
        vocabMastered: state.vocabMastered,
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (_err) {
      // 私密瀏覽或儲存空間限制時安全略過
    }
  }

  const persisted = loadPersistedState();

  const state = {
    ...persisted,
    scenarios: [],
    vocabCatalog: [],
    vocabById: {},
    allQuizEntriesById: {},
    skippedFiles: [],
    loadError: null,
    currentView: 'learn', // 'home' | 'learn' | 'vocab' | 'quiz'
    activeScenarioId: null, // scenarioId | 'starred'
    quizScenarioId: 'all', // 'all' | scenarioId
    variantSelections: {}, // { [dialogueId]: { staffIdx: 0, phrasingIdx: 0, touristIdx: 0 } }
    quizMode: 'endless', // 'endless' | 'wrong'
    quizSession: null,
    vocabSubMode: 'flashcards', // 'flashcards' | 'vocab-quiz'
    flashcardScope: 'book', // 'book' | 'all'
    flashcardScenarioId: 'all', // 'all' | scenarioId
    flashcardDir: 'listen', // 'listen' | 'meaning'
    flashcardSettingsOpen: false,
    flashcardListOpen: false,
    flashcardSession: null,
    vocabQuizSession: null,
    pendingScrollDialogueId: null,
  };

  /* ========================================================================
     2. 工具函式：安全轉義、Ruby 淨化、重組正規化與洗牌
     ======================================================================== */

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeRubyHtml(rawHtml) {
    const str = String(rawHtml ?? '');
    // 先把允許的 ruby/rt/rp 標籤以佔位符暫存，再轉義其餘字元，最後還原
    const tokens = [];
    const withPlaceholders = str.replace(/<\/?(?:ruby|rt|rp)>/gi, (match) => {
      const idx = tokens.length;
      tokens.push(match.toLowerCase());
      return `\u0000RUBY_TAG_${idx}\u0000`;
    });
    const escaped = escapeHtml(withPlaceholders);
    return escaped.replace(/\u0000RUBY_TAG_(\d+)\u0000/g, (_m, idx) => tokens[Number(idx)] || '');
  }

  function normalizeJapaneseForCompare(text) {
    return String(text ?? '')
      .normalize('NFKC')
      .replace(/[\s\u3000、。，．！？,.!?・～〜「」『』（）()]/g, '')
      .toLowerCase();
  }

  function joinBlocksSmartOverlap(blockTexts) {
    if (!blockTexts.length) return '';
    let result = String(blockTexts[0]);
    for (let i = 1; i < blockTexts.length; i += 1) {
      const next = String(blockTexts[i]);
      if (result.length > 0 && next.length > 0 && result[result.length - 1] === next[0]) {
        result += next.slice(1);
      } else {
        result += next;
      }
    }
    return result;
  }

  function isReorderAnswerCorrect(selectedTexts, targetPlainJa) {
    const normalizedTarget = normalizeJapaneseForCompare(targetPlainJa);
    const directJoined = normalizeJapaneseForCompare(selectedTexts.join(''));
    if (directJoined === normalizedTarget) return true;
    // 若題庫字塊相鄰邊界有重複單一助詞（如「袋を」+「をお願いします。」），檢查合併重疊邊界後是否吻合
    const overlapJoined = normalizeJapaneseForCompare(joinBlocksSmartOverlap(selectedTexts));
    return overlapJoined === normalizedTarget;
  }

  function shuffleArray(items) {
    const arr = items.slice();
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function buildShuffledBlocks(blocks, targetPlainJa, blockDetails = []) {
    const indexed = blocks.map((text, origIdx) => {
      const detail = Array.isArray(blockDetails) ? blockDetails[origIdx] : null;
      return {
        id: origIdx,
        text,
        rubyHtml: detail && detail.rubyHtml ? detail.rubyHtml : '',
        romaji: detail && detail.romaji ? detail.romaji : '',
      };
    });
    if (indexed.length <= 1) return indexed;
    let shuffled = shuffleArray(indexed);
    // 盡量避免洗牌後剛好與正確答案順序完全一致
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (!isReorderAnswerCorrect(shuffled.map((b) => b.text), targetPlainJa)) {
        break;
      }
      shuffled = shuffleArray(indexed);
    }
    return shuffled;
  }

  function cleanKeywordForSpeech(keyword) {
    const raw = String(keyword.kana || keyword.word || '');
    return raw
      .replace(/[～〜]/g, '')
      .replace(/[／/]/g, '、')
      .trim();
  }

  /* ========================================================================
     3. Toast 提示與語音朗讀（Web Speech API，含 iOS/iPadOS 防卡機制）
     ======================================================================== */

  const toastContainer = document.getElementById('toast-container');

  let toastTimer = null;

  function showToast(message) {
    if (!toastContainer) return;
    if (toastTimer) {
      window.clearTimeout(toastTimer);
      toastTimer = null;
    }
    toastContainer.innerHTML = '';
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = message;
    toastContainer.appendChild(toast);
    toastTimer = window.setTimeout(() => {
      toast.remove();
      toastTimer = null;
    }, 2400);
  }

  let cachedJaVoice = null;
  let activeUtterance = null;
  let activeSpeakBtn = null;
  let speakSafetyTimer = null;

  function resolveJapaneseVoice() {
    if (!('speechSynthesis' in window)) return null;
    const voices = window.speechSynthesis.getVoices() || [];
    if (!voices.length) return null;
    const exact = voices.find((v) => /^ja[-_]JP$/i.test(v.lang));
    if (exact) return exact;
    const anyJa = voices.find((v) => /^ja/i.test(v.lang));
    return anyJa || null;
  }

  if ('speechSynthesis' in window) {
    cachedJaVoice = resolveJapaneseVoice();
    if (typeof window.speechSynthesis.addEventListener === 'function') {
      window.speechSynthesis.addEventListener('voiceschanged', () => {
        cachedJaVoice = resolveJapaneseVoice();
      });
    } else {
      window.speechSynthesis.onvoiceschanged = () => {
        cachedJaVoice = resolveJapaneseVoice();
      };
    }
  }

  function resetSpeakingState() {
    if (speakSafetyTimer) {
      window.clearTimeout(speakSafetyTimer);
      speakSafetyTimer = null;
    }
    if (activeSpeakBtn) {
      activeSpeakBtn.classList.remove('is-speaking');
      activeSpeakBtn = null;
    }
    activeUtterance = null;
  }

  function speakJapanese(text, triggerBtn) {
    const cleanText = String(text ?? '').trim();
    if (!cleanText) return;

    if (!('speechSynthesis' in window) || typeof window.SpeechSynthesisUtterance === 'undefined') {
      showToast('此瀏覽器不支援語音朗讀功能，建議改用 Safari、Chrome 或 Edge 開啟。');
      return;
    }

    try {
      resetSpeakingState();
      window.speechSynthesis.cancel();

      const utterance = new window.SpeechSynthesisUtterance(cleanText);
      utterance.lang = 'ja-JP';
      utterance.rate = state.speechRate;

      const voice = cachedJaVoice || resolveJapaneseVoice();
      if (voice) {
        cachedJaVoice = voice;
        utterance.voice = voice;
      }

      activeUtterance = utterance;
      if (triggerBtn) {
        activeSpeakBtn = triggerBtn;
        activeSpeakBtn.classList.add('is-speaking');
      }

      const finish = () => {
        if (activeUtterance === utterance) {
          resetSpeakingState();
        }
      };

      utterance.onend = finish;
      utterance.onerror = () => {
        finish();
      };

      // 安全逾時重置，避免 iOS Safari / iPadOS 偶發未觸發 onend 導致卡住
      const estimatedMs = Math.max(4500, Math.round((cleanText.length * 420) / state.speechRate) + 1800);
      speakSafetyTimer = window.setTimeout(() => {
        try {
          window.speechSynthesis.cancel();
        } catch (_e) {
          // ignore
        }
        resetSpeakingState();
      }, estimatedMs);

      window.speechSynthesis.speak(utterance);
    } catch (_err) {
      resetSpeakingState();
      showToast('語音播放發生問題，請再點擊一次重試。');
    }
  }

  /* ========================================================================
     4. 資料載入與容錯（./data/index.json -> 各情景 JSON）
     ======================================================================== */

  function validateScenarioData(data) {
    if (!data || typeof data !== 'object') return false;
    if (typeof data.scenarioId !== 'string' || !data.scenarioId.trim()) return false;
    if (typeof data.title !== 'string' || !data.title.trim()) return false;
    if (!Array.isArray(data.dialogues) || !Array.isArray(data.quizzes)) return false;
    return true;
  }

  function extractFilenameList(indexJson) {
    if (Array.isArray(indexJson)) return indexJson;
    if (indexJson && Array.isArray(indexJson.files)) return indexJson.files;
    if (indexJson && Array.isArray(indexJson.scenarios)) return indexJson.scenarios;
    return [];
  }

  async function loadAllScenarios() {
    state.scenarios = [];
    state.skippedFiles = [];
    state.loadError = null;

    let indexData;
    try {
      const res = await fetch('./data/index.json', { cache: 'no-cache' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      indexData = await res.json();
    } catch (err) {
      if (window.location.protocol === 'file:') {
        state.loadError = 'FILE_PROTOCOL';
      } else {
        state.loadError = `無法讀取 ./data/index.json（${err.message || '網路或路徑錯誤'}）`;
      }
      return;
    }

    const rawList = extractFilenameList(indexData);
    const filenames = rawList
      .filter((item) => typeof item === 'string' && item.trim())
      .map((item) => item.trim());

    const results = await Promise.all(
      filenames.map(async (rawName) => {
        const cleanName = rawName.replace(/^\.\/data\//, '').replace(/^data\//, '');
        const url = `./data/${cleanName}`;
        try {
          const res = await fetch(url, { cache: 'no-cache' });
          if (!res.ok) {
            return { ok: false, file: cleanName, reason: `找不到檔案或無法讀取（HTTP ${res.status}）` };
          }
          const text = await res.text();
          if (!text.trim()) {
            return { ok: false, file: cleanName, reason: '檔案內容為空' };
          }
          const parsed = JSON.parse(text);
          if (!validateScenarioData(parsed)) {
            return { ok: false, file: cleanName, reason: 'JSON 欄位格式不符規範' };
          }
          return { ok: true, file: cleanName, data: parsed };
        } catch (err) {
          return { ok: false, file: cleanName, reason: `解析失敗（${err.message || '格式錯誤'}）` };
        }
      })
    );

    const seenIds = new Set();
    for (const r of results) {
      if (r.ok) {
        if (!seenIds.has(r.data.scenarioId)) {
          seenIds.add(r.data.scenarioId);
          state.scenarios.push(r.data);
        }
      } else {
        state.skippedFiles.push({ file: r.file, reason: r.reason });
      }
    }

    if (state.scenarios.length > 0 && !state.activeScenarioId) {
      state.activeScenarioId = state.scenarios[0].scenarioId;
    }

    buildVocabCatalog();
    buildAllQuizIndex();
  }

  /* ========================================================================
     5. 進度、錯題與「我的生字本」詞庫系統
     ======================================================================== */

  function getVocabId(dialogueId, word) {
    return `${dialogueId}::${word}`;
  }

  function buildWordRubyHtml(word, kana) {
    const w = String(word || '').trim();
    const k = String(kana || '').trim();
    if (!w) return '';
    if (!k || k === w || !/[\u4e00-\u9faf]/.test(w)) {
      return escapeHtml(w);
    }
    const wParts = w.split('／');
    const kParts = k.split('／');
    if (wParts.length > 1 && wParts.length === kParts.length) {
      return wParts
        .map((wp, i) => {
          const kp = kParts[i];
          if (/[\u4e00-\u9faf]/.test(wp) && kp && kp !== wp) {
            return `<ruby>${wp}<rt>${kp}</rt></ruby>`;
          }
          return wp;
        })
        .join('／');
    }
    return `<ruby>${w}<rt>${k}</rt></ruby>`;
  }

  function findBestExampleForKeyword(dialogue, keyword) {
    const rawParts = String(keyword.word || '')
      .split('／')
      .map((s) => s.replace(/[～〜]/g, '').trim())
      .filter((s) => s.length >= 1);

    const candidates = [];
    for (const tv of dialogue.touristVariations || []) {
      candidates.push({ roleLabel: '🙋 遊客回應例句', ...tv });
    }
    for (const sv of dialogue.staffVariants || []) {
      const phs = Array.isArray(sv.phrasings) && sv.phrasings.length > 0 ? sv.phrasings : [sv];
      for (const ph of phs) {
        candidates.push({ roleLabel: '🗣️ 當地人例句', ...ph });
      }
    }

    for (const part of rawParts) {
      const match = candidates.find((c) => c.plainJa && c.plainJa.includes(part));
      if (match) return match;
    }
    return candidates[0] || null;
  }

  function buildVocabCatalog() {
    const catalog = [];
    const byId = {};
    for (const sc of state.scenarios) {
      for (const dlg of sc.dialogues) {
        for (const kw of dlg.keywords || []) {
          const id = getVocabId(dlg.id, kw.word);
          const item = {
            id,
            word: kw.word,
            kana: kw.kana,
            romaji: kw.romaji,
            meaning: kw.meaning,
            speechText: cleanKeywordForSpeech(kw),
            rubyHtml: buildWordRubyHtml(kw.word, kw.kana),
            scenario: sc,
            dialogueId: dlg.id,
            situation: dlg.situation,
            example: findBestExampleForKeyword(dlg, kw),
          };
          catalog.push(item);
          byId[id] = item;
        }
      }
    }
    state.vocabCatalog = catalog;
    state.vocabById = byId;
  }

  function isInVocabBook(vocabId) {
    return state.vocabBook.includes(vocabId);
  }

  function isVocabMastered(vocabId) {
    return state.vocabMastered.includes(vocabId);
  }

  function addToVocabBook(vocabId) {
    if (!vocabId || !state.vocabById[vocabId]) return false;
    let changed = false;
    if (!isInVocabBook(vocabId)) {
      state.vocabBook = [...state.vocabBook, vocabId];
      changed = true;
    }
    if (isVocabMastered(vocabId)) {
      state.vocabMastered = state.vocabMastered.filter((id) => id !== vocabId);
      changed = true;
    }
    if (changed) {
      savePersistedState();
      updateNavBadge();
    }
    return changed;
  }

  function removeFromVocabBook(vocabId, markMastered = false) {
    let changed = false;
    if (isInVocabBook(vocabId)) {
      state.vocabBook = state.vocabBook.filter((id) => id !== vocabId);
      changed = true;
    }
    if (markMastered && !isVocabMastered(vocabId)) {
      state.vocabMastered = [...state.vocabMastered, vocabId];
      changed = true;
    }
    if (changed) {
      savePersistedState();
      updateNavBadge();
    }
    return changed;
  }

  function toggleVocabBook(vocabId) {
    if (isInVocabBook(vocabId)) {
      removeFromVocabBook(vocabId, false);
      return false;
    }
    addToVocabBook(vocabId);
    return true;
  }

  function getValidVocabBookItems() {
    return state.vocabBook.map((id) => state.vocabById[id]).filter(Boolean);
  }

  function findRelatedVocabForQuiz(quiz, scenario) {
    if (quiz.vocabId && state.vocabById[quiz.vocabId]) {
      return [state.vocabById[quiz.vocabId]];
    }
    const haystack = [
      quiz.audioText || '',
      quiz.targetPlainJa || '',
      quiz.explanation || '',
      ...(Array.isArray(quiz.options) ? quiz.options : []),
    ].join(' ');

    const scVocab = state.vocabCatalog.filter((v) => v.scenario.scenarioId === scenario.scenarioId);
    const matched = [];
    for (const v of scVocab) {
      const parts = v.word
        .split('／')
        .map((s) => s.replace(/[～〜]/g, '').trim())
        .filter((s) => s.length >= 2 || /[\u4e00-\u9faf]/.test(s));
      if (parts.some((p) => haystack.includes(p))) {
        matched.push(v);
      }
      if (matched.length >= 3) break;
    }
    return matched;
  }

  function isDialogueStarred(dialogueId) {
    return state.starredDialogues.includes(dialogueId);
  }

  function toggleDialogueStarred(dialogueId) {
    if (isDialogueStarred(dialogueId)) {
      state.starredDialogues = state.starredDialogues.filter((id) => id !== dialogueId);
      savePersistedState();
      return false;
    }
    state.starredDialogues = [...state.starredDialogues, dialogueId];
    savePersistedState();
    return true;
  }

  function getStarredDialogueEntries() {
    const list = [];
    for (const sc of state.scenarios) {
      sc.dialogues.forEach((dialogue, idx) => {
        if (isDialogueStarred(dialogue.id)) {
          list.push({ scenario: sc, dialogue, indexInScenario: idx });
        }
      });
    }
    return list;
  }

  function buildAllQuizIndex() {
    const map = {};
    for (const sc of state.scenarios) {
      for (const quiz of sc.quizzes) {
        map[quiz.id] = { quiz, scenario: sc };
      }
    }
    const dynPool = buildDynamicQuestionPool(state.scenarios);
    for (const entry of dynPool) {
      if (entry && entry.quiz && entry.quiz.id) {
        map[entry.quiz.id] = entry;
      }
    }
    state.allQuizEntriesById = map;
  }

  function isQuizWrong(quizId) {
    return state.wrongQuizzes.includes(quizId);
  }

  function addWrongQuiz(quizId) {
    if (!quizId) return false;
    if (!isQuizWrong(quizId)) {
      state.wrongQuizzes = [...state.wrongQuizzes, quizId];
      savePersistedState();
      updateNavBadge();
      return true;
    }
    return false;
  }

  function removeWrongQuiz(quizId) {
    if (isQuizWrong(quizId)) {
      state.wrongQuizzes = state.wrongQuizzes.filter((id) => id !== quizId);
      savePersistedState();
      updateNavBadge();
      return true;
    }
    return false;
  }

  function getValidWrongQuizEntries(targetScenarios = state.scenarios) {
    const allowedIds = new Set(targetScenarios.map((sc) => sc.scenarioId));
    const entries = [];
    for (const qid of state.wrongQuizzes) {
      const found = state.allQuizEntriesById[qid];
      if (found && allowedIds.has(found.scenario.scenarioId)) {
        entries.push(found);
      }
    }
    return entries;
  }

  function getScenarioById(scenarioId) {
    return state.scenarios.find((s) => s.scenarioId === scenarioId) || state.scenarios[0] || null;
  }

  function getOverallStats() {
    return {
      starredCount: getStarredDialogueEntries().length,
      pendingWrongQuizzes: getValidWrongQuizEntries(state.scenarios).length,
      totalVocab: state.vocabCatalog.length,
      vocabBookCount: getValidVocabBookItems().length,
      vocabMasteredCount: state.vocabMastered.filter((id) => Boolean(state.vocabById[id])).length,
    };
  }

  function getVariantSelection(dialogueId) {
    if (!state.variantSelections[dialogueId]) {
      state.variantSelections[dialogueId] = { staffIdx: 0, phrasingIdx: 0, touristIdx: 0 };
    }
    return state.variantSelections[dialogueId];
  }

  /* ========================================================================
     6. 測驗 Session 與無限刷題動態題庫引擎
     ======================================================================== */

  function prepareQuizItem(entry, extra = {}) {
    const quiz = entry.quiz;
    const item = {
      quiz,
      scenario: entry.scenario,
      answered: false,
      isCorrect: null,
      chosenIndex: null,
      wrongBookNotice: '',
      showHint: false,
      displayOptions: [],
      correctDisplayIndex: 0,
      shuffledBlocks: [],
      selectedBlockIds: [],
      isRetry: Boolean(extra.isRetry),
      isWrongPriority: Boolean(extra.isWrongPriority),
    };

    if ((quiz.type === 'listening' || quiz.type === 'response' || quiz.type === 'vocab') && Array.isArray(quiz.options)) {
      const details = Array.isArray(quiz.optionDetails) ? quiz.optionDetails : [];
      const indexed = quiz.options.map((text, origIdx) => {
        const d = details[origIdx] || null;
        return {
          text,
          rubyHtml: d && d.rubyHtml ? d.rubyHtml : '',
          romaji: d && d.romaji ? d.romaji : '',
          origIdx,
        };
      });
      const shuffled = shuffleArray(indexed);
      item.displayOptions = shuffled.map(({ text, rubyHtml, romaji }) => ({ text, rubyHtml, romaji }));
      item.correctDisplayIndex = shuffled.findIndex((o) => o.origIdx === quiz.answerIndex);
    } else if (quiz.type === 'reorder' && Array.isArray(quiz.blocks)) {
      item.shuffledBlocks = buildShuffledBlocks(quiz.blocks, quiz.targetPlainJa, quiz.blockDetails || []);
    }

    return item;
  }

  function createQuizSession(entries, title, options = {}) {
    const orderedEntries = options.shuffleOrder ? shuffleArray(entries) : entries;
    return {
      title,
      isEndless: false,
      entries: orderedEntries.map((entry) => prepareQuizItem(entry)),
      currentIndex: 0,
      completed: false,
    };
  }

  function pickDistinctDistractors(candidates, excludeValues, count) {
    const seen = new Set(excludeValues.map((v) => String(v || '').trim()));
    const picked = [];
    for (const cand of shuffleArray(candidates)) {
      const text = String(cand || '').trim();
      if (!text || seen.has(text)) continue;
      seen.add(text);
      picked.push(text);
      if (picked.length >= count) break;
    }
    return picked;
  }

  function pickDistinctDistractorObjects(candidates, excludeKeyValues, count) {
    const seen = new Set(excludeKeyValues.map((v) => String(v || '').trim()));
    const picked = [];
    for (const cand of shuffleArray(candidates)) {
      const key = String(cand.text || '').trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      picked.push(cand);
      if (picked.length >= count) break;
    }
    return picked;
  }

  function buildDynamicQuestionPool(targetScenarios) {
    const allScenarios = state.scenarios;
    const allStaffCantonese = [];
    const allTouristItems = [];
    const allKeywordMeanings = [];

    for (const sc of allScenarios) {
      for (const dlg of sc.dialogues) {
        for (const sv of dlg.staffVariants || []) {
          const phs = Array.isArray(sv.phrasings) && sv.phrasings.length > 0 ? sv.phrasings : [sv];
          for (const p of phs) {
            if (p.cantonese) allStaffCantonese.push({ text: p.cantonese, scenarioId: sc.scenarioId, dialogueId: dlg.id, style: sv.style });
          }
        }
        for (const tv of dlg.touristVariations || []) {
          if (tv.plainJa) {
            allTouristItems.push({
              text: tv.plainJa,
              rubyHtml: tv.rubyHtml || tv.plainJa,
              romaji: tv.romaji || '',
              scenarioId: sc.scenarioId,
              dialogueId: dlg.id,
            });
          }
        }
        for (const kw of dlg.keywords || []) {
          if (kw.meaning) allKeywordMeanings.push({ text: kw.meaning, scenarioId: sc.scenarioId, word: kw.word });
        }
      }
    }

    const dynamicEntries = [];

    for (const sc of targetScenarios) {
      // 1) 當地人多種講法聽力題（包含常見敬語／口語親切／簡短講法）
      for (const dlg of sc.dialogues) {
        const variants = dlg.staffVariants || [];
        variants.forEach((sv, svIdx) => {
          const phrasings = Array.isArray(sv.phrasings) && sv.phrasings.length > 0
            ? sv.phrasings
            : [{ label: sv.style || '常見說法', ...sv }];

          phrasings.forEach((ph, phIdx) => {
            if (!ph.plainJa || !ph.cantonese) return;
            const sameScCands = allStaffCantonese
              .filter((c) => c.scenarioId === sc.scenarioId && !(c.dialogueId === dlg.id && c.style === sv.style))
              .map((c) => c.text);
            const otherScCands = allStaffCantonese
              .filter((c) => c.scenarioId !== sc.scenarioId)
              .map((c) => c.text);

            const distractors = pickDistinctDistractors([...sameScCands, ...otherScCands], [ph.cantonese], 2);
            if (distractors.length < 2) return;

            dynamicEntries.push({
              scenario: sc,
              quiz: {
                id: `dyn_listen_${dlg.id}_${svIdx}_${phIdx}`,
                type: 'listening',
                isDynamic: true,
                promptCantonese: `聽當地人呢句「${ph.label || sv.style}」，佢意思係咩？`,
                audioText: ph.plainJa,
                audioRubyHtml: ph.rubyHtml || ph.plainJa,
                audioRomaji: ph.romaji || '',
                options: [ph.cantonese, ...distractors],
                answerIndex: 0,
                explanation: ph.listeningTip || `原文「${ph.plainJa}」解「${ph.cantonese}」。`,
              },
            });
          });
        });

        // 2) 情景回應題（由對話變化生成，附完整假名與羅馬拼音）
        const touristVars = dlg.touristVariations || [];
        const firstStaff = variants[0];
        touristVars.forEach((tv, tvIdx) => {
          if (!tv.plainJa || !tv.cantonese) return;
          const sameScResp = allTouristItems.filter((c) => c.scenarioId === sc.scenarioId && c.dialogueId !== dlg.id);
          const otherScResp = allTouristItems.filter((c) => c.scenarioId !== sc.scenarioId);

          const distractors = pickDistinctDistractorObjects([...sameScResp, ...otherScResp], [tv.plainJa], 2);
          if (distractors.length < 2) return;

          const staffPool = firstStaff && Array.isArray(firstStaff.phrasings) && firstStaff.phrasings.length > 0
            ? firstStaff.phrasings
            : firstStaff
            ? [firstStaff]
            : [];
          const pickedStaff = staffPool.length > 0 ? staffPool[tvIdx % staffPool.length] : null;

          const optionObjs = [
            { text: tv.plainJa, rubyHtml: tv.rubyHtml || tv.plainJa, romaji: tv.romaji || '' },
            ...distractors,
          ];

          dynamicEntries.push({
            scenario: sc,
            quiz: {
              id: `dyn_resp_${dlg.id}_${tvIdx}`,
              type: 'response',
              isDynamic: true,
              promptCantonese: `情境「${dlg.situation}」：想禮貌表達「${tv.cantonese}」，應該講邊句？`,
              audioText: pickedStaff ? pickedStaff.plainJa : dlg.situation,
              audioRubyHtml: pickedStaff ? (pickedStaff.rubyHtml || pickedStaff.plainJa) : '',
              audioRomaji: pickedStaff ? (pickedStaff.romaji || '') : '',
              options: optionObjs.map((o) => o.text),
              optionDetails: optionObjs.map((o) => ({ rubyHtml: o.rubyHtml, romaji: o.romaji })),
              answerIndex: 0,
              explanation: tv.politeNote || `「${tv.plainJa}（${tv.romaji}）」解「${tv.cantonese}」。`,
            },
          });
        });

        // 3) 重點單字聽力速記題
        (dlg.keywords || []).forEach((kw, kwIdx) => {
          if (!kw.word || !kw.meaning) return;
          const speechText = cleanKeywordForSpeech(kw);
          if (!speechText) return;
          const sameScKw = allKeywordMeanings
            .filter((c) => c.scenarioId === sc.scenarioId && c.word !== kw.word)
            .map((c) => c.text);
          const otherScKw = allKeywordMeanings
            .filter((c) => c.scenarioId !== sc.scenarioId)
            .map((c) => c.text);

          const distractors = pickDistinctDistractors([...sameScKw, ...otherScKw], [kw.meaning], 2);
          if (distractors.length < 2) return;

          dynamicEntries.push({
            scenario: sc,
            quiz: {
              id: `dyn_vocab_${dlg.id}_${kwIdx}`,
              vocabId: getVocabId(dlg.id, kw.word),
              type: 'vocab',
              isDynamic: true,
              promptCantonese: '聽呢個旅遊高頻關鍵詞，佢解咩意思？',
              audioText: speechText,
              audioRubyHtml: buildWordRubyHtml(kw.word, kw.kana),
              audioRomaji: kw.romaji || '',
              vocabWord: kw.word,
              vocabKana: kw.kana,
              options: [kw.meaning, ...distractors],
              answerIndex: 0,
              explanation: `「${kw.word}（${kw.kana} / ${kw.romaji}）」意思係「${kw.meaning}」。`,
            },
          });
        });
      }
    }

    return dynamicEntries;
  }

  function pullNextEndlessItem(session) {
    if (!session || !session.isEndless || !session.pool.length) return null;
    const lastEntry = session.entries[session.entries.length - 1];
    const lastId = lastEntry ? lastEntry.quiz.id : null;

    // 優先檢查是否有錯題本插隊或答錯過到期重考的題目
    const dueIdx = session.retryQueue.findIndex(
      (r) => r.dueAtStep <= session.entries.length && r.entry.quiz.id !== lastId
    );
    if (dueIdx !== -1) {
      const [due] = session.retryQueue.splice(dueIdx, 1);
      const item = prepareQuizItem(due.entry, {
        isRetry: !due.isWrongPriority,
        isWrongPriority: Boolean(due.isWrongPriority),
      });
      session.entries.push(item);
      session.currentIndex = session.entries.length - 1;
      return item;
    }

    // 從洗牌袋抽下一題，袋空就自動重新洗牌（真正無限刷題）
    if (session.bag.length === 0) {
      session.bag = shuffleArray(session.pool.map((_, i) => i));
    }

    let pickedPoolIdx = session.bag.pop();
    if (session.pool.length > 1 && session.pool[pickedPoolIdx].quiz.id === lastId) {
      if (session.bag.length === 0) {
        session.bag = shuffleArray(session.pool.map((_, i) => i));
      }
      const altIdx = session.bag.pop();
      session.bag.unshift(pickedPoolIdx);
      pickedPoolIdx = altIdx;
    }

    const item = prepareQuizItem(session.pool[pickedPoolIdx]);
    session.entries.push(item);
    session.currentIndex = session.entries.length - 1;
    return item;
  }

  function createEndlessSession(targetScenarios, title) {
    const handcrafted = [];
    for (const sc of targetScenarios) {
      for (const quiz of sc.quizzes) {
        handcrafted.push({ quiz, scenario: sc });
      }
    }
    const dynamic = buildDynamicQuestionPool(targetScenarios);
    const pool = [...handcrafted, ...dynamic];

    // 每次新開「無限刷題」，自動將錯題本內該範圍嘅題目優先插隊考返你
    const wrongPriority = shuffleArray(getValidWrongQuizEntries(targetScenarios));

    const session = {
      title,
      isEndless: true,
      pool,
      poolBreakdown: {
        handcrafted: handcrafted.length,
        dynamic: dynamic.length,
      },
      bag: shuffleArray(pool.map((_, i) => i)),
      retryQueue: wrongPriority.map((entry, idx) => ({
        entry,
        isWrongPriority: true,
        dueAtStep: idx === 0 ? 0 : idx * 2,
      })),
      entries: [],
      currentIndex: 0,
      answeredCount: 0,
      correctCount: 0,
      streak: 0,
      maxSessionStreak: 0,
      completed: false,
    };

    pullNextEndlessItem(session);
    return session;
  }

  function getQuizTargetScenarios() {
    if (state.quizScenarioId === 'all') {
      return state.scenarios;
    }
    const sc = getScenarioById(state.quizScenarioId);
    return sc ? [sc] : state.scenarios;
  }

  function ensureScenarioQuizSession(forceReset = false) {
    const targetScenarios = getQuizTargetScenarios();
    if (!targetScenarios.length) {
      state.quizSession = null;
      return;
    }
    const scopeLabel = state.quizScenarioId === 'all' ? '全情景綜合' : targetScenarios[0].title;
    const mode = state.quizMode === 'wrong' ? 'wrong' : 'endless';
    const key = `${state.quizScenarioId}::${mode}`;
    if (!forceReset && state.quizSession && state.quizSession.key === key) {
      return;
    }

    if (mode === 'endless') {
      const session = createEndlessSession(targetScenarios, `${scopeLabel}無限刷題`);
      session.key = key;
      state.quizSession = session;
      return;
    }

    const entries = getValidWrongQuizEntries(targetScenarios);
    const session = createQuizSession(entries, `${scopeLabel}錯題本`, { shuffleOrder: true });
    session.isWrongMode = true;
    session.key = key;
    state.quizSession = session;
  }

  /* ========================================================================
     6B. 翻轉記憶字卡（三級間隔重複）與生字專攻小測（連對 2 次畢業）
     ======================================================================== */

  function getFlashcardSourceItems() {
    let items =
      state.flashcardScope === 'book' ? getValidVocabBookItems() : state.vocabCatalog.slice();
    if (state.flashcardScenarioId !== 'all') {
      items = items.filter((v) => v.scenario.scenarioId === state.flashcardScenarioId);
    }
    return items;
  }

  function ensureFlashcardSession(forceReset = false) {
    const key = `${state.flashcardScope}::${state.flashcardScenarioId}`;
    if (!forceReset && state.flashcardSession && state.flashcardSession.key === key) {
      return;
    }
    const items = shuffleArray(getFlashcardSourceItems());
    state.flashcardSession = {
      key,
      cards: items.map((v) => v.id),
      currentIndex: 0,
      flipped: false,
      ratedCount: 0,
      againCount: 0,
      hardCount: 0,
      goodCount: 0,
      completed: items.length === 0,
    };
  }

  function maybeAutoSpeakFlashcard(session) {
    if (!session || session.completed || !state.flashcardAutoSpeak || state.flashcardDir !== 'listen') return;
    const vid = session.cards[session.currentIndex];
    const item = vid ? state.vocabById[vid] : null;
    if (item && item.speechText) {
      speakJapanese(item.speechText, null);
    }
  }

  function stepFlashcard(delta) {
    const session = state.flashcardSession;
    if (!session || session.cards.length === 0) return;

    if (session.completed) {
      if (delta < 0) {
        session.completed = false;
        session.currentIndex = session.cards.length - 1;
        session.flipped = false;
        render();
        maybeAutoSpeakFlashcard(session);
      }
      return;
    }

    const nextIdx = session.currentIndex + delta;
    if (nextIdx < 0) return;
    if (nextIdx >= session.cards.length) {
      // 最後一張按「下一張」可循環回到第 1 張繼續溫
      session.currentIndex = 0;
    } else {
      session.currentIndex = nextIdx;
    }
    session.flipped = false;
    render();
    maybeAutoSpeakFlashcard(session);
  }

  function jumpFlashcard(targetIdx) {
    const session = state.flashcardSession;
    if (!session || targetIdx < 0 || targetIdx >= session.cards.length) return;
    session.completed = false;
    session.currentIndex = targetIdx;
    session.flipped = false;
    state.flashcardListOpen = false;
    render();
    maybeAutoSpeakFlashcard(session);
  }

  function rateCurrentFlashcard(rating) {
    const session = state.flashcardSession;
    if (!session || session.completed || session.currentIndex >= session.cards.length) return;
    const currentId = session.cards[session.currentIndex];
    session.flipped = false;
    session.ratedCount += 1;

    if (rating === 'again') {
      session.againCount += 1;
      addToVocabBook(currentId);
      // 唔識：喺 2–3 張之後插入多一次重溫，同時保留歷史紀錄可按「上一張」回看
      const insertPos = Math.min(session.cards.length, session.currentIndex + 3 + Math.floor(Math.random() * 2));
      session.cards.splice(insertPos, 0, currentId);
      showToast('🔴 已加入生字本，隔幾張會再考你！');
    } else if (rating === 'hard') {
      session.hardCount += 1;
      addToVocabBook(currentId);
      // 少少印象：排到本輪尾段再重溫
      session.cards.push(currentId);
      showToast('🟡 已保留喺生字本，本輪尾段會再重溫');
    } else if (rating === 'good') {
      session.goodCount += 1;
      removeFromVocabBook(currentId, true);
      showToast('🟢 記實咗！已標記熟記');
    }

    session.currentIndex += 1;
    if (session.currentIndex >= session.cards.length) {
      session.completed = true;
    }
    render();
    maybeAutoSpeakFlashcard(session);
  }

  function buildSingleVocabQuestion(vocabItem, mode) {
    const allItems = state.vocabCatalog;
    const sameSc = allItems.filter(
      (v) => v.scenario.scenarioId === vocabItem.scenario.scenarioId && v.id !== vocabItem.id
    );
    const otherSc = allItems.filter(
      (v) => v.scenario.scenarioId !== vocabItem.scenario.scenarioId && v.id !== vocabItem.id
    );

    if (mode === 'recall') {
      // 睇廣東話揀日文（附假名與羅馬拼音）
      const distractors = pickDistinctDistractorObjects(
        [...sameSc, ...otherSc].map((v) => ({
          text: v.word,
          rubyHtml: v.rubyHtml,
          romaji: v.romaji,
        })),
        [vocabItem.word],
        2
      );
      const rawOpts = [
        { text: vocabItem.word, rubyHtml: vocabItem.rubyHtml, romaji: vocabItem.romaji, isAnswer: true },
        ...distractors.map((d) => ({ ...d, isAnswer: false })),
      ];
      const shuffled = shuffleArray(rawOpts);
      return {
        vocabId: vocabItem.id,
        vocabItem,
        mode: 'recall',
        answered: false,
        isCorrect: null,
        chosenIndex: null,
        showHint: false,
        statusNotice: '',
        displayOptions: shuffled.map(({ text, rubyHtml, romaji }) => ({ text, rubyHtml, romaji })),
        correctDisplayIndex: shuffled.findIndex((o) => o.isAnswer),
      };
    }

    // 聽音揀廣東話意思
    const distractors = pickDistinctDistractors(
      [...sameSc, ...otherSc].map((v) => v.meaning),
      [vocabItem.meaning],
      2
    );
    const rawOpts = [
      { text: vocabItem.meaning, rubyHtml: '', romaji: '', isAnswer: true },
      ...distractors.map((m) => ({ text: m, rubyHtml: '', romaji: '', isAnswer: false })),
    ];
    const shuffled = shuffleArray(rawOpts);
    return {
      vocabId: vocabItem.id,
      vocabItem,
      mode: 'listen',
      answered: false,
      isCorrect: null,
      chosenIndex: null,
      showHint: false,
      statusNotice: '',
      displayOptions: shuffled.map(({ text, rubyHtml, romaji }) => ({ text, rubyHtml, romaji })),
      correctDisplayIndex: shuffled.findIndex((o) => o.isAnswer),
    };
  }

  function pullNextVocabQuizQuestion(session) {
    if (!session) return null;
    session.queue = session.queue.filter((id) => isInVocabBook(id) && Boolean(state.vocabById[id]));
    if (session.queue.length === 0) {
      const remaining = getValidVocabBookItems().map((v) => v.id);
      if (remaining.length === 0) {
        session.currentQuestion = null;
        session.completed = true;
        return null;
      }
      session.queue = shuffleArray(remaining);
    }

    const lastId = session.currentQuestion ? session.currentQuestion.vocabId : null;
    if (session.queue.length > 1 && session.queue[0] === lastId) {
      const first = session.queue.shift();
      session.queue.push(first);
    }

    const nextId = session.queue.shift();
    const vocabItem = state.vocabById[nextId];
    if (!vocabItem) return null;

    // 交替練習「聽音估意思」同「睇中文揀日文」
    const qMode = session.questionCount % 2 === 0 ? 'listen' : 'recall';
    session.questionCount += 1;
    session.currentQuestion = buildSingleVocabQuestion(vocabItem, qMode);
    return session.currentQuestion;
  }

  function ensureVocabQuizSession(forceReset = false) {
    const bookItems = getValidVocabBookItems();
    if (!forceReset && state.vocabQuizSession && !state.vocabQuizSession.completed && state.vocabQuizSession.currentQuestion) {
      return;
    }
    const session = {
      queue: shuffleArray(bookItems.map((v) => v.id)),
      currentQuestion: null,
      questionCount: 0,
      answeredCount: 0,
      correctCount: 0,
      completed: bookItems.length === 0,
    };
    if (bookItems.length > 0) {
      pullNextVocabQuizQuestion(session);
    }
    state.vocabQuizSession = session;
  }

  function handleVocabQuizAnswer(optIdx) {
    const session = state.vocabQuizSession;
    if (!session || !session.currentQuestion || session.currentQuestion.answered) return;
    const q = session.currentQuestion;
    q.answered = true;
    q.chosenIndex = optIdx;
    q.isCorrect = optIdx === q.correctDisplayIndex;
    session.answeredCount += 1;

    const id = q.vocabId;
    if (q.isCorrect) {
      session.correctCount += 1;
      q.statusNotice = '答對了！可繼續練或手動標記熟記';
    } else {
      addToVocabBook(id);
      const insertPos = Math.min(session.queue.length, 2);
      session.queue.splice(insertPos, 0, id);
      q.statusNotice = '隔幾題會再考一次加強記憶';
    }

    render();
  }

  /* ========================================================================
     7. 全域控制列與底部導覽列同步
     ======================================================================== */

  const toggleFuriganaBtn = document.getElementById('toggle-furigana');
  const furiganaStateEl = document.getElementById('furigana-state');
  const toggleRomajiBtn = document.getElementById('toggle-romaji');
  const romajiStateEl = document.getElementById('romaji-state');
  const toggleSpeedBtn = document.getElementById('toggle-speed');
  const speedStateEl = document.getElementById('speed-state');
  const navVocabBadge = document.getElementById('nav-vocab-badge');
  const navWrongBadge = document.getElementById('nav-wrong-badge');
  const viewRoot = document.getElementById('view-root');

  function syncGlobalControls() {
    document.body.classList.toggle('hide-furigana', !state.showFurigana);
    document.body.classList.toggle('hide-romaji', !state.showRomaji);

    if (toggleFuriganaBtn) {
      toggleFuriganaBtn.setAttribute('aria-pressed', String(state.showFurigana));
    }
    if (furiganaStateEl) {
      furiganaStateEl.textContent = state.showFurigana ? '開' : '關';
    }

    if (toggleRomajiBtn) {
      toggleRomajiBtn.setAttribute('aria-pressed', String(state.showRomaji));
    }
    if (romajiStateEl) {
      romajiStateEl.textContent = state.showRomaji ? '開' : '關';
    }

    const isSlow = state.speechRate === 0.7;
    if (toggleSpeedBtn) {
      toggleSpeedBtn.setAttribute('aria-pressed', String(isSlow));
      toggleSpeedBtn.classList.toggle('is-slow', isSlow);
    }
    if (speedStateEl) {
      speedStateEl.textContent = isSlow ? '0.7x 慢速' : '1.0x 正常';
    }
  }

  function updateNavBadge() {
    const { pendingWrongQuizzes, vocabBookCount } = getOverallStats();
    if (navVocabBadge) {
      if (vocabBookCount > 0) {
        navVocabBadge.hidden = false;
        navVocabBadge.textContent = String(vocabBookCount);
      } else {
        navVocabBadge.hidden = true;
        navVocabBadge.textContent = '';
      }
    }
    if (navWrongBadge) {
      if (pendingWrongQuizzes > 0) {
        navWrongBadge.hidden = false;
        navWrongBadge.textContent = String(pendingWrongQuizzes);
      } else {
        navWrongBadge.hidden = true;
        navWrongBadge.textContent = '';
      }
    }
  }

  function syncBottomNav() {
    document.querySelectorAll('.bottom-nav .nav-item').forEach((btn) => {
      const target = btn.getAttribute('data-nav');
      btn.classList.toggle('is-active', target === state.currentView);
    });
  }

  /* ========================================================================
     8. 畫面渲染：錯誤頁 / 首頁 / 情景對答學習 / 互動練習測驗 / 弱項重溫專區
     ======================================================================== */

  function renderLoadError() {
    if (state.loadError === 'FILE_PROTOCOL') {
      return `
        <section class="notice-card notice-card--error">
          <h2>請以本機靜態伺服器開啟本學習網</h2>
          <p>偵測到您目前直接以本機檔案路徑（<code>file://</code>）開啟 <code>index.html</code>。基於瀏覽器安全限制，直接開啟本機檔案時無法透過 <code>fetch</code> 讀取 <code>./data/index.json</code> 與各情景 JSON 檔。</p>
          <p><strong>建議開啟方式：</strong>請在終端機切換至本專案資料夾，執行以下任一指令啟動本機伺服器，再於瀏覽器開啟對應網址：</p>
          <code class="code-snippet">cd ~/Desktop/Antigravity/日本旅遊日文對答學習網 && python3 -m http.server 8000</code>
          <p>啟動後於瀏覽器開啟 <strong>http://localhost:8000</strong>（部署於 GitHub Pages 時亦可直接使用，無需任何設定）。</p>
        </section>
      `;
    }

    return `
      <section class="notice-card notice-card--error">
        <h2>載入情景資料時發生問題</h2>
        <p>${escapeHtml(state.loadError)}</p>
        <p>請確認 <code>./data/index.json</code> 存在且格式正確，然後點擊下方按鈕重新嘗試。</p>
        <button type="button" class="btn btn--primary" data-action="reload-data">重新載入資料</button>
      </section>
    `;
  }

  function renderHomeView() {
    const skippedNoticeHtml =
      state.skippedFiles.length > 0
        ? `
          <div class="status-banner status-banner--warn" role="status">
            <div class="status-banner__top">
              <strong>已載入 ${state.scenarios.length} 個旅遊情景（略過 ${state.skippedFiles.length} 個檔案）</strong>
            </div>
            <div>已安全略過：${state.skippedFiles
              .map((s) => `<code>${escapeHtml(s.file)}</code>（${escapeHtml(s.reason)}）`)
              .join('、')}</div>
          </div>
        `
        : '';

    if (state.scenarios.length === 0) {
      return `
        ${skippedNoticeHtml}
        <section class="empty-state">
          <div class="empty-state__icon">🗂️</div>
          <h3>目前尚未載入任何有效情景</h3>
          <p>請在 <code>./data/</code> 放入情景 JSON 檔並於 <code>./data/index.json</code> 列出檔名。</p>
        </section>
      `;
    }

    const scenarioCardsHtml = state.scenarios
      .map(
        (sc) => `
          <article class="scenario-card">
            <div class="scenario-card__top">
              <div class="scenario-card__icon" aria-hidden="true">${escapeHtml(sc.icon || '🗾')}</div>
              <div class="scenario-card__info">
                <h3 class="scenario-card__title">${escapeHtml(sc.title)}</h3>
                <p class="scenario-card__sub">${escapeHtml(sc.subtitle || '')}</p>
              </div>
            </div>

            <div class="scenario-card__actions">
              <button type="button" class="btn btn--primary" data-action="open-learn" data-scenario-id="${escapeHtml(sc.scenarioId)}">
                對答學習
              </button>
              <button type="button" class="btn btn--soft-blue" data-action="open-quiz" data-scenario-id="${escapeHtml(sc.scenarioId)}">
                開始測驗
              </button>
            </div>
          </article>
        `
      )
      .join('');

    return `
      ${skippedNoticeHtml}
      <section class="scenario-grid">
        ${scenarioCardsHtml}
      </section>
    `;
  }

  function renderScenarioSwitcher(viewAction, options = {}) {
    const includeAll = Boolean(options.includeAll);
    const includeStarred = Boolean(options.includeStarred);
    const starredCount = options.starredCount || 0;
    const activeId = options.activeId !== undefined ? options.activeId : state.activeScenarioId;
    return `
      <div class="scenario-tabs" role="tablist" aria-label="切換情景">
        ${
          includeStarred
            ? `
          <button
            type="button"
            role="tab"
            aria-selected="${activeId === 'starred'}"
            class="scenario-tab scenario-tab--starred ${activeId === 'starred' ? 'is-active' : ''}"
            data-action="${viewAction}"
            data-scenario-id="starred"
          >
            <span aria-hidden="true">⭐</span>
            <span>精選${starredCount > 0 ? `（${starredCount}）` : ''}</span>
          </button>
        `
            : ''
        }
        ${
          includeAll
            ? `
          <button
            type="button"
            role="tab"
            aria-selected="${activeId === 'all'}"
            class="scenario-tab ${activeId === 'all' ? 'is-active' : ''}"
            data-action="${viewAction}"
            data-scenario-id="all"
          >
            <span aria-hidden="true">🌏</span>
            <span>全情景綜合</span>
          </button>
        `
            : ''
        }
        ${state.scenarios
          .map((sc) => {
            const active = sc.scenarioId === activeId;
            return `
              <button
                type="button"
                role="tab"
                aria-selected="${active}"
                class="scenario-tab ${active ? 'is-active' : ''}"
                data-action="${viewAction}"
                data-scenario-id="${escapeHtml(sc.scenarioId)}"
              >
                <span aria-hidden="true">${escapeHtml(sc.icon || '🗾')}</span>
                <span>${escapeHtml(sc.title)}</span>
              </button>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function renderDialogueCard(dialogue, indexInScenario, scenarioForBadge = null) {
    const sel = getVariantSelection(dialogue.id);
    const staffVariants = Array.isArray(dialogue.staffVariants) ? dialogue.staffVariants : [];
    const touristVariations = Array.isArray(dialogue.touristVariations) ? dialogue.touristVariations : [];
    const keywords = Array.isArray(dialogue.keywords) ? dialogue.keywords : [];

    const staffIdx = Math.min(sel.staffIdx, Math.max(0, staffVariants.length - 1));
    const touristIdx = Math.min(sel.touristIdx, Math.max(0, touristVariations.length - 1));

    const currentStaff = staffVariants[staffIdx];
    const staffPhrasings =
      currentStaff && Array.isArray(currentStaff.phrasings) && currentStaff.phrasings.length > 1
        ? currentStaff.phrasings
        : null;
    const phrasingIdx = staffPhrasings
      ? Math.min(sel.phrasingIdx || 0, staffPhrasings.length - 1)
      : 0;
    const activeStaffPhrase = staffPhrasings ? staffPhrasings[phrasingIdx] : currentStaff;

    const currentTourist = touristVariations[touristIdx];
    const starred = isDialogueStarred(dialogue.id);
    const numStr = String(indexInScenario + 1).padStart(2, '0');

    return `
      <article class="dialogue-card ${starred ? 'is-starred' : ''}" id="dialogue-${escapeHtml(dialogue.id)}">
        <div class="dialogue-card__header">
          <div class="dialogue-card__sit-wrap">
            <span class="dialogue-num">${numStr}</span>
            <div class="dialogue-card__title-col">
              ${
                scenarioForBadge
                  ? `<span class="badge badge--wood" style="align-self:flex-start;">${escapeHtml(scenarioForBadge.icon || '🗾')} ${escapeHtml(scenarioForBadge.title)}</span>`
                  : ''
              }
              <h2 class="dialogue-situation">${escapeHtml(dialogue.situation)}</h2>
            </div>
          </div>
          <button
            type="button"
            class="star-dialogue-btn ${starred ? 'is-starred' : ''}"
            data-action="toggle-star-dialogue"
            data-dialogue-id="${escapeHtml(dialogue.id)}"
            aria-pressed="${starred}"
            aria-label="${starred ? '取消精選此組對答' : '加入精選對答'}"
            title="${starred ? '已加入精選' : '加入精選'}"
          >
            ${starred ? '★' : '☆'}
          </button>
        </div>

        ${
          currentStaff && activeStaffPhrase
            ? `
          <div class="role-panel role-panel--staff">
            <div class="role-panel__label">🗣️ 當地人說法（店員／職員）</div>
            <div class="variant-tabs" role="tablist" aria-label="當地人情境說法">
              ${staffVariants
                .map(
                  (v, idx) => `
                <button
                  type="button"
                  role="tab"
                  aria-selected="${idx === staffIdx}"
                  class="variant-tab ${idx === staffIdx ? 'is-active' : ''}"
                  data-action="select-staff-variant"
                  data-dialogue-id="${escapeHtml(dialogue.id)}"
                  data-idx="${idx}"
                >
                  ${escapeHtml(v.style)}
                </button>
              `
                )
                .join('')}
            </div>

            ${
              staffPhrasings
                ? `
              <div class="phrasing-switcher">
                <div class="phrasing-switcher__label">🔄 同一意思不同講法版本</div>
                <div class="phrasing-tabs" role="tablist" aria-label="當地人同意思不同講法">
                  ${staffPhrasings
                    .map(
                      (p, pIdx) => `
                    <button
                      type="button"
                      role="tab"
                      aria-selected="${pIdx === phrasingIdx}"
                      class="phrasing-tab ${pIdx === phrasingIdx ? 'is-active' : ''}"
                      data-action="select-staff-phrasing"
                      data-dialogue-id="${escapeHtml(dialogue.id)}"
                      data-idx="${pIdx}"
                    >
                      ${escapeHtml(p.label)}
                    </button>
                  `
                    )
                    .join('')}
                </div>
              </div>
            `
                : ''
            }

            <div class="phrase-box">
              <div class="phrase-box__text">
                <div class="ja-line">${sanitizeRubyHtml(activeStaffPhrase.rubyHtml)}</div>
                <div class="romaji-text">${escapeHtml(activeStaffPhrase.romaji)}</div>
                <div class="cantonese-line">${escapeHtml(activeStaffPhrase.cantonese)}</div>
              </div>
              <button
                type="button"
                class="btn btn--speak"
                data-action="speak"
                data-text="${escapeHtml(activeStaffPhrase.plainJa)}"
                aria-label="播放當地人日文語音"
              >
                🔊 朗讀
              </button>
            </div>

            ${
              activeStaffPhrase.listeningTip
                ? `
              <div class="tip-box tip-box--listen">
                <span aria-hidden="true">👂</span>
                <div><strong>聽耳仔捉字重點：</strong>${escapeHtml(activeStaffPhrase.listeningTip)}</div>
              </div>
            `
                : ''
            }
          </div>
        `
            : ''
        }

        ${
          currentTourist
            ? `
          <div class="role-panel role-panel--tourist">
            <div class="role-panel__label">🙋 遊客回應（簡短禮貌 N5）</div>
            <div class="variant-tabs" role="tablist" aria-label="遊客回應變化">
              ${touristVariations
                .map(
                  (v, idx) => `
                <button
                  type="button"
                  role="tab"
                  aria-selected="${idx === touristIdx}"
                  class="variant-tab ${idx === touristIdx ? 'is-active' : ''}"
                  data-action="select-tourist-variant"
                  data-dialogue-id="${escapeHtml(dialogue.id)}"
                  data-idx="${idx}"
                >
                  ${escapeHtml(v.variationTag)}
                </button>
              `
                )
                .join('')}
            </div>

            <div class="phrase-box">
              <div class="phrase-box__text">
                <div class="ja-line">${sanitizeRubyHtml(currentTourist.rubyHtml)}</div>
                <div class="romaji-text">${escapeHtml(currentTourist.romaji)}</div>
                <div class="cantonese-line">${escapeHtml(currentTourist.cantonese)}</div>
              </div>
              <button
                type="button"
                class="btn btn--speak"
                data-action="speak"
                data-text="${escapeHtml(currentTourist.plainJa)}"
                aria-label="播放遊客回應日文語音"
              >
                🔊 朗讀
              </button>
            </div>

            ${
              currentTourist.politeNote
                ? `
              <div class="tip-box tip-box--polite">
                <span aria-hidden="true">💡</span>
                <div><strong>禮貌小貼士：</strong>${escapeHtml(currentTourist.politeNote)}</div>
              </div>
            `
                : ''
            }
          </div>
        `
            : ''
        }

        ${
          keywords.length > 0
            ? `
          <div class="keywords-block">
            <div class="keywords-block__title">📝 重點單字卡（點詞語朗讀 · 點 ☆ 收錄唔識嘅詞入生字本）</div>
            <div class="keyword-grid">
              ${keywords
                .map((kw) => {
                  const vid = getVocabId(dialogue.id, kw.word);
                  const inBook = isInVocabBook(vid);
                  const masteredKw = isVocabMastered(vid);
                  return `
                    <div class="keyword-card ${inBook ? 'is-in-book' : ''} ${masteredKw ? 'is-mastered-kw' : ''}">
                      <button
                        type="button"
                        class="keyword-card__main"
                        data-action="speak"
                        data-text="${escapeHtml(cleanKeywordForSpeech(kw))}"
                        aria-label="朗讀單字 ${escapeHtml(kw.word)}"
                      >
                        <span class="keyword-chip__top">
                          <span class="keyword-chip__word">${escapeHtml(kw.word)}</span>
                          <span aria-hidden="true">🔊</span>
                        </span>
                        <span class="keyword-chip__kana">${escapeHtml(kw.kana)}</span>
                        <span class="keyword-chip__romaji romaji-text">${escapeHtml(kw.romaji)}</span>
                        <span class="keyword-chip__meaning">${escapeHtml(kw.meaning)}</span>
                      </button>
                      <button
                        type="button"
                        class="keyword-card__star ${inBook ? 'is-active' : ''}"
                        data-action="toggle-vocab-book"
                        data-vocab-id="${escapeHtml(vid)}"
                        aria-pressed="${inBook}"
                        aria-label="${inBook ? '從生字本移除' : '加入生字本'} ${escapeHtml(kw.word)}"
                      >
                        ${inBook ? '★ 已入生字本' : masteredKw ? '✓ 已熟記 · 再溫' : '☆ 加入生字本'}
                      </button>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </div>
        `
            : ''
        }

      </article>
    `;
  }

  function renderLearnView() {
    if (state.scenarios.length === 0) {
      return renderHomeView();
    }

    const starredEntries = getStarredDialogueEntries();
    const isStarredTab = state.activeScenarioId === 'starred';

    if (isStarredTab) {
      const jumpChipsHtml = starredEntries
        .map(
          ({ dialogue }, idx) => `
          <button
            type="button"
            class="jump-chip is-starred"
            data-action="scroll-dialogue"
            data-dialogue-id="${escapeHtml(dialogue.id)}"
          >
            ${String(idx + 1).padStart(2, '0')} ★
          </button>
        `
        )
        .join('');

      return `
        ${renderScenarioSwitcher('switch-learn-scenario', {
          includeStarred: true,
          starredCount: starredEntries.length,
          activeId: 'starred',
        })}

        <div class="subbar">
          <div class="subbar__title">
            <h1>⭐ 我的精選對答</h1>
            <span class="badge badge--wood">共 ${starredEntries.length} 組</span>
          </div>
        </div>

        ${starredEntries.length > 0 ? `<div class="dialogue-jump-bar" aria-label="快速跳至精選對答">${jumpChipsHtml}</div>` : ''}

        ${
          starredEntries.length > 0
            ? `<section class="dialogue-list">${starredEntries
                .map(({ scenario, dialogue }, idx) => renderDialogueCard(dialogue, idx, scenario))
                .join('')}</section>`
            : `
              <section class="empty-state">
                <div class="empty-state__icon">⭐</div>
                <h3>仲未收藏精選對答</h3>
                <p>睇對答時點任何卡片右上角粒「☆」，就會自動收錄喺呢度，方便快速重溫重點句！</p>
                <button type="button" class="btn btn--primary" data-action="switch-learn-scenario" data-scenario-id="${escapeHtml(state.scenarios[0].scenarioId)}">
                  開始瀏覽對答
                </button>
              </section>
            `
        }
      `;
    }

    const scenario = getScenarioById(state.activeScenarioId);
    if (!scenario) {
      return renderHomeView();
    }

    const jumpChipsHtml = scenario.dialogues
      .map((d, idx) => {
        const s = isDialogueStarred(d.id);
        return `
          <button
            type="button"
            class="jump-chip ${s ? 'is-starred' : ''}"
            data-action="scroll-dialogue"
            data-dialogue-id="${escapeHtml(d.id)}"
          >
            ${String(idx + 1).padStart(2, '0')}${s ? ' ★' : ''}
          </button>
        `;
      })
      .join('');

    return `
      ${renderScenarioSwitcher('switch-learn-scenario', {
        includeStarred: true,
        starredCount: starredEntries.length,
        activeId: scenario.scenarioId,
      })}

      <div class="subbar">
        <div class="subbar__title">
          <h1>${escapeHtml(scenario.icon || '')} ${escapeHtml(scenario.title)}</h1>
          <span class="badge badge--blue">共 ${scenario.dialogues.length} 組</span>
        </div>
      </div>

      ${scenario.dialogues.length > 0 ? `<div class="dialogue-jump-bar" aria-label="快速跳至對答">${jumpChipsHtml}</div>` : ''}

      <section class="dialogue-list">
        ${scenario.dialogues.map((d, idx) => renderDialogueCard(d, idx)).join('')}
      </section>
    `;
  }

  function renderQuizEngine(session, scope) {
    if (!session || session.entries.length === 0) {
      return `
        <section class="empty-state">
          <div class="empty-state__icon">✨</div>
          <h3>錯題本目前空空如也！</h3>
          <p>喺「無限刷題」答錯嘅題目會自動收入呢度；唔會自動刪除，等你真正記熟先手動移除。</p>
          <div class="quiz-summary__actions">
            <button type="button" class="btn btn--primary" data-action="set-quiz-mode" data-mode="endless">🔄 開始無限刷題</button>
          </div>
        </section>
      `;
    }

    if (session.completed) {
      const answeredEntries = session.entries.filter((e) => e.answered);
      const total = session.isEndless ? answeredEntries.length : session.entries.length;
      const correctCount = answeredEntries.filter((e) => e.isCorrect).length;
      const wrongCount = Math.max(0, total - correctCount);
      const pct = total > 0 ? Math.round((correctCount / total) * 100) : 0;

      return `
        <section class="quiz-summary">
          <div class="empty-state__icon">${pct === 100 && total > 0 ? '🏆' : pct >= 70 ? '👏' : '💪'}</div>
          <h2>${escapeHtml(session.title)}${session.isEndless ? '戰績結算' : '完成！'}</h2>
          <div class="quiz-summary__score">${correctCount} / ${total} 題答對（${pct}%）</div>
          ${
            session.isEndless
              ? `<div class="scenario-card__badges" style="justify-content:center;">
                  <span class="badge badge--wood">本次最高連對：🔥 ${session.maxSessionStreak}</span>
                  <span class="badge badge--blue">歷史最高連對：🏆 ${state.bestStreak}</span>
                </div>`
              : ''
          }
          <p>${
            wrongCount > 0
              ? `本次共有 ${wrongCount} 題答錯，已全部收錄錯題本，下次開「無限刷題」會優先插隊考返你！`
              : total > 0
              ? '全數答對！手感非常穩陣，繼續保持！'
              : '未有作答紀錄，隨時可以再開始練習。'
          }</p>
          <div class="quiz-summary__actions">
            <button type="button" class="btn btn--primary" data-action="restart-quiz" data-scope="${scope}">
              ${session.isEndless ? '🔄 繼續無限刷題' : '🔀 再刷一次錯題本'}
            </button>
            ${
              session.isEndless && getValidWrongQuizEntries(getQuizTargetScenarios()).length > 0
                ? `<button type="button" class="btn btn--soft-sakura" data-action="set-quiz-mode" data-mode="wrong">📌 專攻錯題本</button>`
                : ''
            }
          </div>
        </section>
      `;
    }

    const idx = session.currentIndex;
    const item = session.entries[idx];
    const quiz = item.quiz;
    const total = session.entries.length;
    const inWrongBook = isQuizWrong(quiz.id);

    const typeMeta = {
      listening: { label: '🎧 聽力理解', badgeClass: 'badge--blue' },
      response: { label: '💬 情景回應', badgeClass: 'badge--wood' },
      reorder: { label: '🧩 句子重組', badgeClass: 'badge--sakura' },
      vocab: { label: '📖 單字聽力', badgeClass: 'badge--matcha' },
    }[quiz.type] || { label: '練習題', badgeClass: 'badge--blue' };

    const endlessHudHtml = session.isEndless
      ? `
          <div class="endless-hud" aria-label="無限刷題進度">
            <div class="endless-hud__stats">
              <span class="endless-stat">已刷 <strong>${session.answeredCount}</strong> 題</span>
              <span class="endless-stat endless-stat--streak">連對 <strong>🔥 ${session.streak}</strong></span>
            </div>
            <button
              type="button"
              class="btn ${state.autoPlayQuizAudio ? 'btn--soft-blue' : ''}"
              data-action="toggle-autoplay-audio"
              aria-pressed="${state.autoPlayQuizAudio}"
            >
              🔊 自動播音：${state.autoPlayQuizAudio ? '開' : '關'}
            </button>
          </div>
        `
      : '';

    let bodyHtml = '';

    if (quiz.type === 'listening' || quiz.type === 'response' || quiz.type === 'vocab') {
      const options = item.displayOptions.length
        ? item.displayOptions
        : (quiz.options || []).map((text) => ({ text, rubyHtml: '', romaji: '' }));

      const audioRuby = quiz.audioRubyHtml || quiz.rubyHtml || '';
      const audioRomaji = quiz.audioRomaji || quiz.romaji || '';
      const showAudioTextNow = quiz.type === 'response' || item.answered || item.showHint;

      const audioSection =
        quiz.type === 'listening' || quiz.type === 'vocab'
          ? `
            <div class="quiz-audio-box">
              <div class="quiz-audio-box__content">
                ${
                  showAudioTextNow
                    ? `
                      <div class="quiz-audio-box__text quiz-ja-ruby">${
                        audioRuby ? sanitizeRubyHtml(audioRuby) : escapeHtml(quiz.vocabWord || quiz.audioText)
                      }</div>
                      ${audioRomaji ? `<div class="romaji-text">${escapeHtml(audioRomaji)}</div>` : ''}
                    `
                    : `
                      <div class="quiz-audio-box__placeholder">${
                        quiz.type === 'vocab' ? '點擊播放聆聽單字讀音（或點「睇提示」顯示假名與拼音）' : '點擊播放聆聽當地人語音（或點「睇提示」顯示假名與拼音）'
                      }</div>
                    `
                }
              </div>
              <div class="quiz-audio-box__actions">
                <button
                  type="button"
                  class="btn btn--speak"
                  data-action="speak"
                  data-text="${escapeHtml(quiz.audioText)}"
                >
                  🔊 播放（${state.speechRate === 0.7 ? '0.7x' : '1.0x'}）
                </button>
                ${
                  !item.answered
                    ? `
                      <button
                        type="button"
                        class="btn ${item.showHint ? 'btn--soft-wood' : ''}"
                        data-action="toggle-quiz-hint"
                        data-scope="${scope}"
                        aria-pressed="${item.showHint}"
                      >
                        ${item.showHint ? '🙈 隱藏日文' : '👀 睇假名／拼音'}
                      </button>
                    `
                    : ''
                }
              </div>
            </div>
          `
          : `
            <div class="quiz-audio-box">
              <div class="quiz-audio-box__content">
                <div style="font-size:0.78rem;color:var(--fuji-blue-dark);font-weight:600;margin-bottom:2px;">情境語音</div>
                <div class="quiz-audio-box__text quiz-ja-ruby">${
                  audioRuby ? sanitizeRubyHtml(audioRuby) : escapeHtml(quiz.audioText)
                }</div>
                ${audioRomaji ? `<div class="romaji-text">${escapeHtml(audioRomaji)}</div>` : ''}
              </div>
              <button
                type="button"
                class="btn btn--speak"
                data-action="speak"
                data-text="${escapeHtml(quiz.audioText)}"
              >
                🔊 播放語音
              </button>
            </div>
          `;

      const optionLetters = ['A', 'B', 'C', 'D', 'E'];
      const optionsHtml = options
        .map((opt, optIdx) => {
          let cls = 'quiz-option';
          if (item.answered) {
            if (optIdx === item.correctDisplayIndex) cls += ' is-correct';
            else if (optIdx === item.chosenIndex) cls += ' is-wrong';
          }
          const optionInner = opt.rubyHtml
            ? `
              <span class="quiz-option__body">
                <span class="quiz-option__ja quiz-ja-ruby">${sanitizeRubyHtml(opt.rubyHtml)}</span>
                ${opt.romaji ? `<span class="quiz-option__romaji romaji-text">${escapeHtml(opt.romaji)}</span>` : ''}
              </span>
            `
            : `<span>${escapeHtml(opt.text)}</span>`;

          return `
            <button
              type="button"
              class="${cls}"
              data-action="answer-choice"
              data-scope="${scope}"
              data-opt-idx="${optIdx}"
              ${item.answered ? 'disabled' : ''}
            >
              <span class="quiz-option__idx">${optionLetters[optIdx] || optIdx + 1}</span>
              ${optionInner}
            </button>
          `;
        })
        .join('');

      bodyHtml = `
        ${audioSection}
        <div class="quiz-options">${optionsHtml}</div>
      `;
    } else if (quiz.type === 'reorder') {
      const selectedBlocks = item.selectedBlockIds
        .map((bid) => item.shuffledBlocks.find((b) => b.id === bid))
        .filter(Boolean);

      const renderBlockInner = (b) => `
        <span class="reorder-chip__ja quiz-ja-ruby">${b.rubyHtml ? sanitizeRubyHtml(b.rubyHtml) : escapeHtml(b.text)}</span>
        ${b.romaji ? `<span class="reorder-chip__romaji romaji-text">${escapeHtml(b.romaji)}</span>` : ''}
      `;

      const dropzoneHtml =
        selectedBlocks.length === 0
          ? `<div class="reorder-dropzone is-empty">請點擊下方字塊組成完整日文句子</div>`
          : `
            <div class="reorder-dropzone">
              ${selectedBlocks
                .map(
                  (b) => `
                <button
                  type="button"
                  class="reorder-chip reorder-chip--selected"
                  data-action="reorder-remove"
                  data-scope="${scope}"
                  data-block-id="${b.id}"
                  ${item.answered ? 'disabled' : ''}
                  aria-label="退回字塊 ${escapeHtml(b.text)}"
                >
                  ${renderBlockInner(b)}
                </button>
              `
                )
                .join('')}
            </div>
          `;

      const bankHtml = item.shuffledBlocks
        .map((b) => {
          const used = item.selectedBlockIds.includes(b.id);
          return `
            <button
              type="button"
              class="reorder-chip ${used ? 'is-used' : ''}"
              data-action="reorder-add"
              data-scope="${scope}"
              data-block-id="${b.id}"
              ${used || item.answered ? 'disabled' : ''}
            >
              ${renderBlockInner(b)}
            </button>
          `;
        })
        .join('');

      bodyHtml = `
        <div class="reorder-area">
          <div class="reorder-label">作答區（點擊已選字塊可退回）</div>
          ${dropzoneHtml}

          <div class="reorder-label">可選字塊</div>
          <div class="reorder-bank">${bankHtml}</div>

          <div class="reorder-actions">
            <button
              type="button"
              class="btn"
              data-action="reorder-reset"
              data-scope="${scope}"
              ${item.selectedBlockIds.length === 0 && !item.answered ? 'disabled' : ''}
            >
              ↺ 重設
            </button>
            <button
              type="button"
              class="btn btn--primary"
              data-action="reorder-check"
              data-scope="${scope}"
              ${item.selectedBlockIds.length === 0 || item.answered ? 'disabled' : ''}
            >
              檢查答案
            </button>
          </div>
        </div>
      `;
    }

    let feedbackHtml = '';
    if (item.answered) {
      const fbClass = item.isCorrect ? 'quiz-feedback--correct' : 'quiz-feedback--wrong';
      const headText = item.isCorrect ? '✓ 答對了！' : '✕ 再試試看，留意正確講法：';

      const correctOpt = item.displayOptions[item.correctDisplayIndex] || null;
      const correctOptionText = correctOpt ? correctOpt.text : (quiz.options ? quiz.options[quiz.answerIndex] : '');
      const correctOptionRuby = correctOpt && correctOpt.rubyHtml ? correctOpt.rubyHtml : '';
      const correctOptionRomaji = correctOpt && correctOpt.romaji ? correctOpt.romaji : '';
      const audioRubyFb = quiz.audioRubyHtml || quiz.rubyHtml || '';
      const audioRomajiFb = quiz.audioRomaji || quiz.romaji || '';

      const targetBlock =
        quiz.type === 'reorder'
          ? `
            <div class="quiz-feedback__target">
              <div>
                <div class="quiz-feedback__ja quiz-ja-ruby">${
                  quiz.targetRubyHtml ? sanitizeRubyHtml(quiz.targetRubyHtml) : escapeHtml(quiz.targetPlainJa)
                }</div>
                <div class="romaji-text ${item.isCorrect ? '' : 'romaji-text--always'}">${escapeHtml(quiz.targetRomaji || '')}</div>
              </div>
              <button type="button" class="btn btn--speak" data-action="speak" data-text="${escapeHtml(quiz.targetPlainJa)}">🔊 朗讀</button>
            </div>
          `
          : quiz.type === 'response'
          ? `
            <div class="quiz-feedback__target">
              <div>
                <div style="font-size:0.78rem;color:var(--ink-secondary);">正確回應</div>
                <div class="quiz-feedback__ja quiz-ja-ruby">${
                  correctOptionRuby ? sanitizeRubyHtml(correctOptionRuby) : escapeHtml(correctOptionText)
                }</div>
                ${correctOptionRomaji ? `<div class="romaji-text">${escapeHtml(correctOptionRomaji)}</div>` : ''}
              </div>
              <button type="button" class="btn btn--speak" data-action="speak" data-text="${escapeHtml(correctOptionText)}">🔊 朗讀</button>
            </div>
          `
          : `
            <div class="quiz-feedback__target">
              <div>
                <div style="font-size:0.78rem;color:var(--ink-secondary);">原文與讀音</div>
                <div class="quiz-feedback__ja quiz-ja-ruby">${
                  audioRubyFb ? sanitizeRubyHtml(audioRubyFb) : escapeHtml(quiz.vocabWord || quiz.audioText)
                }</div>
                ${audioRomajiFb ? `<div class="romaji-text">${escapeHtml(audioRomajiFb)}</div>` : ''}
              </div>
              <button type="button" class="btn btn--speak" data-action="speak" data-text="${escapeHtml(quiz.audioText)}">🔊 再聽一次</button>
            </div>
          `;

      const relatedVocab = findRelatedVocabForQuiz(quiz, item.scenario);
      const relatedVocabHtml =
        relatedVocab.length > 0
          ? `
            <div class="feedback-vocab">
              <div class="feedback-vocab__label">📖 相關重點詞語（唔熟可即刻收錄入生字本）：</div>
              <div class="feedback-vocab__list">
                ${relatedVocab
                  .map((v) => {
                    const inBook = isInVocabBook(v.id);
                    return `
                      <button
                        type="button"
                        class="btn feedback-vocab__btn ${inBook ? 'btn--soft-sakura' : ''}"
                        data-action="toggle-vocab-book"
                        data-vocab-id="${escapeHtml(v.id)}"
                        aria-pressed="${inBook}"
                      >
                        <span>${inBook ? '★' : '☆'}</span>
                        <span>${escapeHtml(v.word)}（${escapeHtml(v.meaning)}）</span>
                      </button>
                    `;
                  })
                  .join('')}
              </div>
            </div>
          `
          : '';

      const manualRemoveHtml = inWrongBook
        ? `
          <div class="wrong-remove-row">
            <span style="font-size:0.82rem;color:var(--ink-secondary);">📌 此題保留在錯題本，確定熟練可手動移出：</span>
            <button
              type="button"
              class="btn btn--mastered"
              data-action="remove-wrong-quiz"
              data-quiz-id="${escapeHtml(quiz.id)}"
            >
              ✓ 已熟練，移出錯題本
            </button>
          </div>
        `
        : '';

      feedbackHtml = `
        <div class="quiz-feedback ${fbClass}" role="status">
          <div class="quiz-feedback__head">
            <span>${headText}</span>
            ${item.wrongBookNotice ? `<span class="badge ${item.isCorrect ? 'badge--matcha' : 'badge--sakura'}">${escapeHtml(item.wrongBookNotice)}</span>` : ''}
          </div>
          ${targetBlock}
          ${quiz.explanation ? `<div><strong>解說：</strong>${escapeHtml(quiz.explanation)}</div>` : ''}
          ${manualRemoveHtml}
          ${relatedVocabHtml}
        </div>
      `;
    }

    const isLast = idx === total - 1;
    const allAnswered = !session.isEndless && session.entries.every((e) => e.answered);

    const footerHtml = session.isEndless
      ? `
        <div class="quiz-nav-footer quiz-nav-footer--endless">
          <button
            type="button"
            class="btn"
            data-action="prev-quiz"
            data-scope="${scope}"
            ${idx === 0 ? 'disabled' : ''}
          >
            ← 上一題
          </button>

          <button
            type="button"
            class="btn btn--soft-wood"
            data-action="finish-quiz"
            data-scope="${scope}"
            ${session.answeredCount === 0 ? 'disabled' : ''}
          >
            結算成績
          </button>

          <button
            type="button"
            class="btn btn--primary"
            data-action="next-quiz"
            data-scope="${scope}"
          >
            ${item.answered ? '下一題 →' : '跳過下一題 →'}
          </button>
        </div>
      `
      : `
        <div class="quiz-nav-footer">
          <button
            type="button"
            class="btn"
            data-action="prev-quiz"
            data-scope="${scope}"
            ${idx === 0 ? 'disabled' : ''}
          >
            ← 上一題
          </button>

          ${
            allAnswered || isLast
              ? `<button type="button" class="btn btn--primary" data-action="finish-quiz" data-scope="${scope}" ${!item.answered && !allAnswered ? 'disabled' : ''}>
                  查看總結
                </button>`
              : `<button type="button" class="btn btn--primary" data-action="next-quiz" data-scope="${scope}">
                  下一題 →
                </button>`
          }
        </div>
      `;

    return `
      ${endlessHudHtml}
      <section class="quiz-card">
        <div class="quiz-meta">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="badge ${typeMeta.badgeClass}">${typeMeta.label}</span>
            ${
              state.quizScenarioId === 'all'
                ? `<span class="badge badge--wood">${escapeHtml(item.scenario.icon || '')} ${escapeHtml(item.scenario.title)}</span>`
                : ''
            }
            ${item.isWrongPriority ? '<span class="badge badge--sakura">📌 錯題優先</span>' : item.isRetry ? '<span class="badge badge--sakura">🔁 錯題再挑戰</span>' : ''}
            ${
              session.isEndless
                ? `<span style="font-size:0.86rem;color:var(--ink-secondary);font-weight:600;">第 ${idx + 1} 題</span>`
                : `<span style="font-size:0.86rem;color:var(--ink-secondary);font-weight:600;">第 ${idx + 1} / ${total} 題</span>`
            }
          </div>
          ${
            inWrongBook
              ? session.isWrongMode && !item.answered
                ? `<button type="button" class="btn btn--mastered" style="min-height:36px;padding:0 10px;font-size:0.78rem;" data-action="remove-wrong-quiz" data-quiz-id="${escapeHtml(quiz.id)}">✓ 移出錯題本</button>`
                : '<span class="badge badge--sakura">📌 錯題本</span>'
              : session.isWrongMode
              ? '<span class="badge badge--matcha">✓ 已移出</span>'
              : ''
          }
        </div>

        <h2 class="quiz-prompt">${quiz.promptRubyHtml ? sanitizeRubyHtml(quiz.promptRubyHtml) : escapeHtml(quiz.promptCantonese)}</h2>

        ${bodyHtml}
        ${feedbackHtml}
        ${footerHtml}
      </section>
    `;
  }

  function renderQuizView() {
    const targetScenarios = getQuizTargetScenarios();
    if (!targetScenarios.length) {
      return renderHomeView();
    }
    ensureScenarioQuizSession(false);

    const isAllScenarios = state.quizScenarioId === 'all';
    const headingIcon = isAllScenarios ? '🌏' : targetScenarios[0].icon || '';
    const headingTitle = isAllScenarios ? '全情景綜合測驗' : `${targetScenarios[0].title}測驗`;
    const wrongCount = getValidWrongQuizEntries(targetScenarios).length;

    return `
      ${renderScenarioSwitcher('switch-quiz-scenario', { includeAll: true, activeId: state.quizScenarioId })}

      <div class="subbar">
        <div class="subbar__title">
          <h1>${escapeHtml(headingIcon)} ${escapeHtml(headingTitle)}</h1>
        </div>
        <div class="segmented" role="group" aria-label="測驗模式">
          <button
            type="button"
            class="segmented__btn ${state.quizMode !== 'wrong' ? 'is-active' : ''}"
            data-action="set-quiz-mode"
            data-mode="endless"
          >
            🔄 無限刷題
          </button>
          <button
            type="button"
            class="segmented__btn ${state.quizMode === 'wrong' ? 'is-active' : ''}"
            data-action="set-quiz-mode"
            data-mode="wrong"
          >
            📌 錯題本（${wrongCount}）
          </button>
        </div>
      </div>

      ${renderQuizEngine(state.quizSession, 'quiz')}
    `;
  }

  function renderFlashcardsPanel() {
    const bookItems = getValidVocabBookItems();
    const totalAll = state.vocabCatalog.length;
    ensureFlashcardSession(false);
    const session = state.flashcardSession;

    const currentScObj =
      state.flashcardScenarioId === 'all'
        ? null
        : state.scenarios.find((s) => s.scenarioId === state.flashcardScenarioId);
    const scopeLabel = state.flashcardScope === 'book' ? `⭐ 生字本(${bookItems.length})` : `📚 全部(${totalAll})`;
    const dirLabel = state.flashcardDir === 'listen' ? '👂 聽音' : '🗣️ 睇中文';
    const scLabel = currentScObj ? `${currentScObj.icon || ''} ${currentScObj.title}` : '🌏 全部';
    const totalCards = session ? session.cards.length : 0;

    const drawerHtml = state.flashcardSettingsOpen
      ? `
        <div class="flashcard-drawer">
          <div class="flashcard-drawer__row">
            <span class="flashcard-drawer__label">練習範圍</span>
            <div class="segmented" role="group" aria-label="字卡範圍">
              <button
                type="button"
                class="segmented__btn ${state.flashcardScope === 'book' ? 'is-active' : ''}"
                data-action="set-flashcard-scope"
                data-scope-val="book"
              >
                ⭐ 生字本（${bookItems.length}）
              </button>
              <button
                type="button"
                class="segmented__btn ${state.flashcardScope === 'all' ? 'is-active' : ''}"
                data-action="set-flashcard-scope"
                data-scope-val="all"
              >
                全部詞庫（${totalAll}）
              </button>
            </div>
          </div>

          <div class="flashcard-drawer__row">
            <span class="flashcard-drawer__label">記憶方向</span>
            <div class="segmented" role="group" aria-label="記憶方向">
              <button
                type="button"
                class="segmented__btn ${state.flashcardDir === 'listen' ? 'is-active' : ''}"
                data-action="set-flashcard-dir"
                data-dir="listen"
              >
                👂 聽音估意思
              </button>
              <button
                type="button"
                class="segmented__btn ${state.flashcardDir === 'meaning' ? 'is-active' : ''}"
                data-action="set-flashcard-dir"
                data-dir="meaning"
              >
                🗣️ 睇中文講日文
              </button>
            </div>
          </div>

          <div class="flashcard-drawer__row">
            <span class="flashcard-drawer__label">聽音設定</span>
            <button
              type="button"
              class="btn ${state.flashcardAutoSpeak ? 'btn--soft-blue' : ''}"
              data-action="toggle-flashcard-autospeak"
              aria-pressed="${state.flashcardAutoSpeak}"
            >
              🔊 切卡自動播音：${state.flashcardAutoSpeak ? '開' : '關'}
            </button>
          </div>

          <div class="flashcard-drawer__row flashcard-drawer__row--col">
            <span class="flashcard-drawer__label">篩選情景</span>
            <div class="scenario-tabs" role="tablist" aria-label="篩選字卡情景">
              <button
                type="button"
                role="tab"
                aria-selected="${state.flashcardScenarioId === 'all'}"
                class="scenario-tab ${state.flashcardScenarioId === 'all' ? 'is-active' : ''}"
                data-action="set-flashcard-scenario"
                data-scenario-id="all"
              >
                🌏 全部情景
              </button>
              ${state.scenarios
                .map(
                  (sc) => `
                <button
                  type="button"
                  role="tab"
                  aria-selected="${state.flashcardScenarioId === sc.scenarioId}"
                  class="scenario-tab ${state.flashcardScenarioId === sc.scenarioId ? 'is-active' : ''}"
                  data-action="set-flashcard-scenario"
                  data-scenario-id="${escapeHtml(sc.scenarioId)}"
                >
                  ${escapeHtml(sc.icon || '🗾')} ${escapeHtml(sc.title)}
                </button>
              `
                )
                .join('')}
            </div>
          </div>
        </div>
      `
      : '';

    const deckListHtml =
      state.flashcardListOpen
        ? `
          <div class="flashcard-deck-panel" aria-label="字卡清單">
            <div class="flashcard-deck-panel__head">
              <strong>📋 字卡清單（共 ${totalCards} 張，點選跳轉）</strong>
              <button type="button" class="btn flashcard-deck-panel__close" data-action="toggle-flashcard-list">收起 ▲</button>
            </div>
            <div class="flashcard-deck-panel__scope">
              <div class="segmented" role="group" aria-label="切換清單範圍">
                <button
                  type="button"
                  class="segmented__btn ${state.flashcardScope === 'book' ? 'is-active' : ''}"
                  data-action="set-flashcard-scope"
                  data-scope-val="book"
                >
                  ⭐ 生字本（${bookItems.length}）
                </button>
                <button
                  type="button"
                  class="segmented__btn ${state.flashcardScope === 'all' ? 'is-active' : ''}"
                  data-action="set-flashcard-scope"
                  data-scope-val="all"
                >
                  📚 全部詞庫（${totalAll}）
                </button>
              </div>
            </div>
            ${
              session && totalCards > 0
                ? `
                  <div class="flashcard-deck-list">
                    ${session.cards
                      .map((vid, cIdx) => {
                        const v = state.vocabById[vid];
                        if (!v) return '';
                        const isCurrent = !session.completed && cIdx === session.currentIndex;
                        const rowInBook = isInVocabBook(v.id);
                        return `
                          <div class="flashcard-deck-row ${isCurrent ? 'is-current' : ''}">
                            <button
                              type="button"
                              class="flashcard-deck-row__jump"
                              data-action="jump-flashcard"
                              data-idx="${cIdx}"
                            >
                              <span class="flashcard-deck-row__num">${String(cIdx + 1).padStart(2, '0')}</span>
                              <span class="flashcard-deck-row__body">
                                <span class="flashcard-deck-row__word quiz-ja-ruby">${sanitizeRubyHtml(v.rubyHtml)}</span>
                                <span class="flashcard-deck-row__sub">
                                  <span class="romaji-text vocab-compact-row__romaji">${escapeHtml(v.romaji)}</span>
                                  <span>${escapeHtml(v.meaning)}</span>
                                </span>
                              </span>
                            </button>
                            <div class="flashcard-deck-row__btns">
                              <button
                                type="button"
                                class="btn btn--speak vocab-icon-btn"
                                data-action="speak"
                                data-text="${escapeHtml(v.speechText)}"
                                aria-label="朗讀 ${escapeHtml(v.word)}"
                              >
                                🔊
                              </button>
                              <button
                                type="button"
                                class="btn vocab-icon-btn ${rowInBook ? 'btn--soft-sakura' : ''}"
                                data-action="toggle-vocab-book"
                                data-vocab-id="${escapeHtml(v.id)}"
                                aria-pressed="${rowInBook}"
                                aria-label="${rowInBook ? '移出生字本' : '加入生字本'} ${escapeHtml(v.word)}"
                              >
                                ${rowInBook ? '★' : '☆'}
                              </button>
                            </div>
                          </div>
                        `;
                      })
                      .join('')}
                  </div>
                `
                : `<div style="font-size:0.86rem;color:var(--ink-secondary);padding:6px 2px;">此範圍暫時未有生字，可切換去「📚 全部詞庫」勾選收錄。</div>`
            }
          </div>
        `
        : '';

    // 精簡 1 行設定摘要條 ＋ 📋 睇清單 ＋ 🔀 洗牌
    const compactToolbar = `
      <div class="flashcard-toolbar">
        <button
          type="button"
          class="flashcard-toolbar__summary"
          data-action="toggle-flashcard-settings"
          aria-expanded="${state.flashcardSettingsOpen}"
        >
          <span class="flashcard-toolbar__text">${escapeHtml(scopeLabel)} · ${escapeHtml(dirLabel)} · ${escapeHtml(scLabel)}</span>
          <span class="flashcard-toolbar__toggle">${state.flashcardSettingsOpen ? '收起 ▲' : '⚙️ 設定'}</span>
        </button>
        <button
          type="button"
          class="btn flashcard-toolbar__btn ${state.flashcardListOpen ? 'btn--soft-blue' : ''}"
          data-action="toggle-flashcard-list"
          aria-expanded="${state.flashcardListOpen}"
        >
          📋 清單
        </button>
        <button
          type="button"
          class="btn flashcard-toolbar__shuffle"
          data-action="restart-flashcards"
          aria-label="重新洗牌"
          title="重新洗牌"
        >
          🔀
        </button>
      </div>
      ${drawerHtml}
      ${deckListHtml}
    `;

    if (!session || session.completed || totalCards === 0) {
      if (state.flashcardScope === 'book' && bookItems.length === 0) {
        return `
          ${compactToolbar}
          <section class="empty-state">
            <div class="empty-state__icon">📚</div>
            <h3>生字本目前未有生字</h3>
            <p>你可以直接瀏覽全部詞庫翻卡（遇到唔識點 🔴 自動收錄），或者一鍵抽 10 個未熟高頻詞即刻開練！</p>
            <div class="quiz-summary__actions">
              <button type="button" class="btn btn--primary" data-action="seed-random-vocab" data-count="10">
                ⚡ 一鍵抽 10 個未熟詞開練
              </button>
              <button type="button" class="btn" data-action="set-flashcard-scope" data-scope-val="all">
                🃏 瀏覽全部詞庫（${totalAll} 詞）
              </button>
            </div>
          </section>
        `;
      }

      return `
        ${compactToolbar}
        <section class="quiz-summary">
          <div class="empty-state__icon">🎉</div>
          <h2>本輪翻轉記憶字卡完成！</h2>
          <div class="scenario-card__badges" style="justify-content:center;">
            <span class="badge badge--matcha">🟢 記實：${session ? session.goodCount : 0}</span>
            <span class="badge badge--wood">🟡 少少印象：${session ? session.hardCount : 0}</span>
            <span class="badge badge--sakura">🔴 唔識重排：${session ? session.againCount : 0}</span>
          </div>
          <p>所有本輪卡片都已經溫完！想加深印象可以再洗牌溫多一輪，或按「上一張」回看最後一詞。</p>
          <div class="quiz-summary__actions">
            ${totalCards > 0 ? '<button type="button" class="btn" data-action="prev-flashcard">← 睇返上一張</button>' : ''}
            <button type="button" class="btn btn--primary" data-action="restart-flashcards">🔀 再洗牌重溫</button>
            <button type="button" class="btn btn--soft-sakura" data-action="set-vocab-submode" data-submode="vocab-quiz">
              🎯 做生字專攻小測（${bookItems.length}）
            </button>
          </div>
        </section>
      `;
    }

    const currentIdx = Math.min(session.currentIndex, totalCards - 1);
    session.currentIndex = currentIdx;
    const currentId = session.cards[currentIdx];
    const item = state.vocabById[currentId];
    if (!item) {
      session.cards.splice(currentIdx, 1);
      return renderFlashcardsPanel();
    }

    const inBook = isInVocabBook(item.id);
    const mastered = isVocabMastered(item.id);
    const isLastCard = currentIdx === totalCards - 1;

    // 點整張卡片任意位置即可翻面；獨立 🔊 掣阻止翻面直接播音
    const frontHtml =
      state.flashcardDir === 'listen'
        ? `
          <div class="flashcard-front flashcard-tap-surface" data-action="flip-flashcard" role="button" tabindex="0" aria-label="點卡片翻開睇答案">
            <div class="flashcard-prompt-hint">👂 先聽讀音，喺心入面諗意思</div>
            <button
              type="button"
              class="btn btn--speak flashcard-big-speak"
              data-action="speak"
              data-text="${escapeHtml(item.speechText)}"
            >
              🔊 播放讀音（${state.speechRate === 0.7 ? '0.7x' : '1.0x'}）
            </button>
            <div class="flashcard-sit-hint">場景：${escapeHtml(item.situation)}</div>
            <div class="flashcard-tap-cue">👆 點卡片任意位置翻開睇答案</div>
          </div>
        `
        : `
          <div class="flashcard-front flashcard-tap-surface" data-action="flip-flashcard" role="button" tabindex="0" aria-label="點卡片翻開核對日文">
            <div class="flashcard-prompt-hint">🗣️ 試下用日文講出呢個意思</div>
            <div class="flashcard-meaning-big">${escapeHtml(item.meaning)}</div>
            <div class="flashcard-sit-hint">場景：${escapeHtml(item.situation)}</div>
            <div class="flashcard-tap-cue">👆 點卡片任意位置翻開核對發音</div>
          </div>
        `;

    const exampleHtml = item.example
      ? `
        <div class="flashcard-example">
          <div class="flashcard-example__head">
            <span class="flashcard-example__label">🔗 實戰例句</span>
            <button
              type="button"
              class="btn btn--speak flashcard-example__speak"
              data-action="speak"
              data-text="${escapeHtml(item.example.plainJa)}"
            >
              🔊 聽例句
            </button>
          </div>
          <div class="flashcard-example__ja quiz-ja-ruby">${sanitizeRubyHtml(item.example.rubyHtml || item.example.plainJa)}</div>
          <div class="romaji-text">${escapeHtml(item.example.romaji || '')}</div>
          <div class="flashcard-example__cantonese">${escapeHtml(item.example.cantonese || '')}</div>
        </div>
      `
      : '';

    const backHtml = `
      <div class="flashcard-back">
        <div class="flashcard-answer-head">
          <div class="flashcard-word-wrap">
            <div class="flashcard-word-ja quiz-ja-ruby">${sanitizeRubyHtml(item.rubyHtml)}</div>
            <div class="flashcard-word-kana">${escapeHtml(item.kana)}</div>
            <div class="romaji-text">${escapeHtml(item.romaji)}</div>
            <div class="flashcard-word-meaning">${escapeHtml(item.meaning)}</div>
          </div>
          <button
            type="button"
            class="btn btn--speak"
            data-action="speak"
            data-text="${escapeHtml(item.speechText)}"
          >
            🔊 朗讀
          </button>
        </div>

        ${exampleHtml}

        <div class="flashcard-srs-actions" role="group" aria-label="自評記憶程度">
          <button type="button" class="btn srs-btn srs-btn--again" data-action="rate-flashcard" data-rating="again">
            🔴 唔識
            <span class="srs-btn__sub">2–3 張後再考</span>
          </button>
          <button type="button" class="btn srs-btn srs-btn--hard" data-action="rate-flashcard" data-rating="hard">
            🟡 少少印象
            <span class="srs-btn__sub">尾段重溫</span>
          </button>
          <button type="button" class="btn srs-btn srs-btn--good" data-action="rate-flashcard" data-rating="good">
            🟢 記實咗
            <span class="srs-btn__sub">移出生字本</span>
          </button>
        </div>
      </div>
    `;

    return `
      ${compactToolbar}

      <section class="flashcard-card ${session.flipped ? 'is-flipped' : ''}">
        <div class="flashcard-card__meta">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="badge badge--wood">${escapeHtml(item.scenario.icon || '🗾')} ${escapeHtml(item.scenario.title)}</span>
            <span class="flashcard-counter">第 ${currentIdx + 1} / ${totalCards} 張</span>
          </div>
          ${
            inBook
              ? '<span class="badge badge--sakura">★ 生字本</span>'
              : mastered
              ? '<span class="badge badge--matcha">✓ 已熟記</span>'
              : '<span class="badge badge--blue">詞庫</span>'
          }
        </div>
        ${session.flipped ? backHtml : frontHtml}

        <div class="flashcard-nav-footer">
          <button
            type="button"
            class="btn"
            data-action="prev-flashcard"
            ${currentIdx === 0 ? 'disabled' : ''}
          >
            ← 上一張
          </button>
          <button
            type="button"
            class="btn btn--soft-blue"
            data-action="flip-flashcard"
          >
            ${session.flipped ? '↩ 蓋返卡面' : '🔄 翻開'}
          </button>
          <button
            type="button"
            class="btn btn--primary"
            data-action="next-flashcard"
          >
            ${isLastCard ? '第 1 張 ↻' : '下一張 →'}
          </button>
        </div>
      </section>
    `;
  }

  function renderVocabQuizPanel() {
    const bookItems = getValidVocabBookItems();
    ensureVocabQuizSession(false);
    const session = state.vocabQuizSession;

    if (!session || session.completed || !session.currentQuestion || bookItems.length === 0) {
      return `
        <section class="empty-state">
          <div class="empty-state__icon">🎯</div>
          <h3>生字本目前未有待考生字</h3>
          <p>一鍵抽取 10 個未熟旅遊高頻詞加入生字本立即反覆練習，或先到字卡收錄你想背嘅詞。</p>
          <div class="quiz-summary__actions">
            <button type="button" class="btn btn--primary" data-action="seed-random-vocab" data-count="10">⚡ 一鍵抽 10 個未熟詞開考</button>
            <button type="button" class="btn" data-action="set-vocab-submode" data-submode="flashcards">🃏 瀏覽全部詞庫字卡</button>
          </div>
        </section>
      `;
    }

    const q = session.currentQuestion;
    const item = q.vocabItem;
    const inBook = isInVocabBook(item.id);
    const optionLetters = ['A', 'B', 'C'];
    const accPct = session.answeredCount > 0 ? Math.round((session.correctCount / session.answeredCount) * 100) : null;

    const promptHtml =
      q.mode === 'listen'
        ? `
          <h2 class="quiz-prompt">聽呢個生字讀音，佢解咩意思？</h2>
          <div class="quiz-audio-box">
            <div class="quiz-audio-box__content">
              ${
                q.answered || q.showHint
                  ? `
                    <div class="quiz-audio-box__text quiz-ja-ruby">${sanitizeRubyHtml(item.rubyHtml)}</div>
                    <div class="romaji-text">${escapeHtml(item.romaji)}</div>
                  `
                  : `<div class="quiz-audio-box__placeholder">點擊播放聆聽讀音（或點「睇假名／拼音」提示）</div>`
              }
            </div>
            <div class="quiz-audio-box__actions">
              <button type="button" class="btn btn--speak" data-action="speak" data-text="${escapeHtml(item.speechText)}">
                🔊 播放（${state.speechRate === 0.7 ? '0.7x' : '1.0x'}）
              </button>
              ${
                !q.answered
                  ? `<button type="button" class="btn ${q.showHint ? 'btn--soft-wood' : ''}" data-action="toggle-vocab-quiz-hint">
                      ${q.showHint ? '🙈 隱藏日文' : '👀 睇假名／拼音'}
                    </button>`
                  : ''
              }
            </div>
          </div>
        `
        : `
          <h2 class="quiz-prompt">邊個日文詞語解「${escapeHtml(item.meaning)}」？</h2>
          <div class="flashcard-sit-hint" style="margin-top:-6px;">提示場景：${escapeHtml(item.scenario.icon || '')} ${escapeHtml(item.scenario.title)} · ${escapeHtml(item.situation)}</div>
        `;

    const optionsHtml = q.displayOptions
      .map((opt, optIdx) => {
        let cls = 'quiz-option';
        if (q.answered) {
          if (optIdx === q.correctDisplayIndex) cls += ' is-correct';
          else if (optIdx === q.chosenIndex) cls += ' is-wrong';
        }
        const inner = opt.rubyHtml
          ? `
            <span class="quiz-option__body">
              <span class="quiz-option__ja quiz-ja-ruby">${sanitizeRubyHtml(opt.rubyHtml)}</span>
              ${opt.romaji ? `<span class="quiz-option__romaji romaji-text">${escapeHtml(opt.romaji)}</span>` : ''}
            </span>
          `
          : `<span>${escapeHtml(opt.text)}</span>`;
        return `
          <button
            type="button"
            class="${cls}"
            data-action="answer-vocab-quiz"
            data-opt-idx="${optIdx}"
            ${q.answered ? 'disabled' : ''}
          >
            <span class="quiz-option__idx">${optionLetters[optIdx] || optIdx + 1}</span>
            ${inner}
          </button>
        `;
      })
      .join('');

    let feedbackHtml = '';
    if (q.answered) {
      const fbClass = q.isCorrect ? 'quiz-feedback--correct' : 'quiz-feedback--wrong';
      feedbackHtml = `
        <div class="quiz-feedback ${fbClass}" role="status">
          <div class="quiz-feedback__head">
            <span>${q.isCorrect ? '✓ 答對了！' : '✕ 未記穩，睇多次例句加深印象：'}</span>
            ${q.statusNotice ? `<span class="badge ${q.isCorrect ? 'badge--matcha' : 'badge--sakura'}">${escapeHtml(q.statusNotice)}</span>` : ''}
          </div>
          <div class="quiz-feedback__target">
            <div>
              <div class="quiz-feedback__ja quiz-ja-ruby">${sanitizeRubyHtml(item.rubyHtml)}（${escapeHtml(item.meaning)}）</div>
              <div class="romaji-text">${escapeHtml(item.romaji)}</div>
            </div>
            <button type="button" class="btn btn--speak" data-action="speak" data-text="${escapeHtml(item.speechText)}">🔊 朗讀</button>
          </div>
          ${
            item.example
              ? `
                <div class="quiz-feedback__target">
                  <div>
                    <div style="font-size:0.78rem;color:var(--ink-secondary);">🔗 實戰例句</div>
                    <div class="quiz-feedback__ja quiz-ja-ruby">${sanitizeRubyHtml(item.example.rubyHtml || item.example.plainJa)}</div>
                    <div class="romaji-text">${escapeHtml(item.example.romaji || '')}</div>
                    <div style="font-size:0.86rem;color:var(--ink-secondary);margin-top:2px;">${escapeHtml(item.example.cantonese || '')}</div>
                  </div>
                  <button type="button" class="btn btn--speak" data-action="speak" data-text="${escapeHtml(item.example.plainJa)}">🔊 例句</button>
                </div>
              `
              : ''
          }
          ${
            inBook
              ? `
                <div class="vocab-compact-detail__actions">
                  <button type="button" class="btn btn--mastered" data-action="mark-vocab-mastered" data-vocab-id="${escapeHtml(item.id)}">
                    🟢 記實咗（移出生字本）
                  </button>
                </div>
              `
              : ''
          }
        </div>
      `;
    }

    return `
      <div class="endless-hud">
        <div class="endless-hud__stats">
          <span class="endless-stat">生字本 <strong>${bookItems.length}</strong> 詞</span>
          <span class="endless-stat">已練 <strong>${session.answeredCount}</strong> 題</span>
          <span class="endless-stat">準確率 <strong>${accPct !== null ? `${accPct}%` : '—'}</strong></span>
        </div>
        <span class="badge badge--blue">循環練習</span>
      </div>

      <section class="quiz-card">
        <div class="quiz-meta">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="badge ${q.mode === 'listen' ? 'badge--blue' : 'badge--wood'}">${
              q.mode === 'listen' ? '🎧 聽音估意思' : '🗣️ 睇中文揀日文'
            }</span>
            <span class="badge badge--wood">${escapeHtml(item.scenario.icon || '')} ${escapeHtml(item.scenario.title)}</span>
          </div>
          ${inBook ? '<span class="badge badge--sakura">★ 生字本</span>' : '<span class="badge badge--matcha">✓ 已熟記</span>'}
        </div>

        ${promptHtml}
        <div class="quiz-options">${optionsHtml}</div>
        ${feedbackHtml}

        <div class="quiz-nav-footer">
          <button type="button" class="btn" data-action="restart-vocab-quiz">🔀 重新洗牌</button>
          <button type="button" class="btn btn--primary" data-action="next-vocab-quiz">
            ${q.answered ? '下一題 →' : '跳過下一題 →'}
          </button>
        </div>
      </section>
    `;
  }

  function renderVocabSection() {
    const bookCount = getValidVocabBookItems().length;
    const isQuiz = state.vocabSubMode === 'vocab-quiz';
    const panelHtml = isQuiz ? renderVocabQuizPanel() : renderFlashcardsPanel();

    return `
      <div class="vocab-subnav" role="tablist" aria-label="生字記憶模式">
        <button
          type="button"
          role="tab"
          aria-selected="${!isQuiz}"
          class="btn ${!isQuiz ? 'btn--primary' : ''}"
          data-action="set-vocab-submode"
          data-submode="flashcards"
        >
          🃏 翻轉記憶字卡
        </button>
        <button
          type="button"
          role="tab"
          aria-selected="${isQuiz}"
          class="btn ${isQuiz ? 'btn--primary' : ''}"
          data-action="set-vocab-submode"
          data-submode="vocab-quiz"
        >
          🎯 生字專攻小測（${bookCount}）
        </button>
      </div>
      ${panelHtml}
    `;
  }

  function renderVocabView() {
    const overall = getOverallStats();
    return `
      <div class="subbar">
        <div class="subbar__title">
          <h1>📖 旅遊詞庫</h1>
          <span class="badge ${overall.vocabBookCount > 0 ? 'badge--sakura' : 'badge--blue'}">生字本 ${overall.vocabBookCount} 詞</span>
          <span class="badge badge--matcha">已熟記 ${overall.vocabMasteredCount} / ${overall.totalVocab}</span>
        </div>
      </div>

      ${renderVocabSection()}
    `;
  }

  function render() {
    syncGlobalControls();
    syncBottomNav();
    updateNavBadge();

    if (state.loadError) {
      viewRoot.innerHTML = renderLoadError();
      return;
    }

    if (state.currentView === 'home') {
      viewRoot.innerHTML = renderHomeView();
    } else if (state.currentView === 'vocab') {
      viewRoot.innerHTML = renderVocabView();
    } else if (state.currentView === 'quiz') {
      viewRoot.innerHTML = renderQuizView();
    } else {
      viewRoot.innerHTML = renderLearnView();
    }

    if (state.pendingScrollDialogueId) {
      const targetEl = document.getElementById(`dialogue-${state.pendingScrollDialogueId}`);
      state.pendingScrollDialogueId = null;
      if (targetEl) {
        window.requestAnimationFrame(() => {
          targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      }
    }
  }

  /* ========================================================================
     9. 事件代理與互動處理
     ======================================================================== */

  function getSessionByScope(_scope) {
    return state.quizSession;
  }

  function recordQuizOutcome(session, item) {
    if (session.isEndless) {
      session.answeredCount += 1;
      if (item.isCorrect) {
        session.correctCount += 1;
        session.streak += 1;
        if (session.streak > session.maxSessionStreak) {
          session.maxSessionStreak = session.streak;
        }
        if (session.streak > state.bestStreak) {
          state.bestStreak = session.streak;
          savePersistedState();
        }
      } else {
        session.streak = 0;
        // 答錯的題目在當輪 2–4 題後再考一次加強記憶
        const delay = 2 + Math.floor(Math.random() * 3);
        session.retryQueue.push({
          entry: { quiz: item.quiz, scenario: item.scenario },
          isWrongPriority: false,
          dueAtStep: session.entries.length + delay,
        });
      }
    }

    if (item.isCorrect) {
      // 錯題本唔自動移出，由使用者手動按移出
      if (isQuizWrong(item.quiz.id)) {
        item.wrongBookNotice = '答對了！確認熟練可手動移出錯題本';
      } else if (item.isRetry) {
        item.wrongBookNotice = '重考答對！';
      }
    } else {
      // 所有答錯題目（包括無限刷題動態題）一律收入錯題本
      addWrongQuiz(item.quiz.id);
      if (item.quiz.vocabId) {
        addToVocabBook(item.quiz.vocabId);
        item.wrongBookNotice = session.isEndless ? '已加入錯題本與生字本 · 稍後再考' : '已留在錯題本與生字本';
      } else {
        item.wrongBookNotice = session.isEndless ? '已加入錯題本 · 稍後再考' : '已留在錯題本';
      }
    }
  }

  function handleQuizChoiceAnswer(scope, optIdx) {
    const session = getSessionByScope(scope);
    if (!session) return;
    const item = session.entries[session.currentIndex];
    if (!item || item.answered) return;

    item.answered = true;
    item.chosenIndex = optIdx;
    item.isCorrect = optIdx === item.correctDisplayIndex;

    recordQuizOutcome(session, item);
    render();
  }

  function handleReorderCheck(scope) {
    const session = getSessionByScope(scope);
    if (!session) return;
    const item = session.entries[session.currentIndex];
    if (!item || item.answered || item.selectedBlockIds.length === 0) return;

    const selectedTexts = item.selectedBlockIds
      .map((bid) => item.shuffledBlocks.find((b) => b.id === bid)?.text || '')
      .filter(Boolean);

    item.answered = true;
    item.isCorrect = isReorderAnswerCorrect(selectedTexts, item.quiz.targetPlainJa);

    recordQuizOutcome(session, item);
    render();
  }

  function maybeAutoSpeakCurrentQuiz(session) {
    if (!state.autoPlayQuizAudio || !session || session.completed) return;
    const item = session.entries[session.currentIndex];
    if (item && item.quiz && item.quiz.audioText) {
      speakJapanese(item.quiz.audioText, null);
    }
  }

  viewRoot.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.getAttribute('data-action');

    switch (action) {
      case 'reload-data': {
        viewRoot.innerHTML = `
          <div class="loading-card">
            <div class="loading-spinner" aria-hidden="true"></div>
            <p>正在重新載入情景資料…</p>
          </div>
        `;
        await loadAllScenarios();
        render();
        break;
      }

      case 'speak': {
        const text = btn.getAttribute('data-text');
        speakJapanese(text, btn);
        break;
      }

      case 'open-learn': {
        state.activeScenarioId = btn.getAttribute('data-scenario-id');
        state.currentView = 'learn';
        window.scrollTo({ top: 0, behavior: 'instant' });
        render();
        break;
      }

      case 'open-quiz': {
        state.activeScenarioId = btn.getAttribute('data-scenario-id');
        state.quizScenarioId = btn.getAttribute('data-scenario-id') || 'all';
        state.quizMode = 'endless';
        state.currentView = 'quiz';
        ensureScenarioQuizSession(true);
        window.scrollTo({ top: 0, behavior: 'instant' });
        render();
        break;
      }

      case 'toggle-autoplay-audio': {
        state.autoPlayQuizAudio = !state.autoPlayQuizAudio;
        savePersistedState();
        render();
        break;
      }

      case 'toggle-star-dialogue': {
        const did = btn.getAttribute('data-dialogue-id');
        if (!did) break;
        const starred = toggleDialogueStarred(did);
        showToast(starred ? '⭐ 已加入精選對答' : '已取消精選');
        render();
        break;
      }

      case 'remove-wrong-quiz': {
        const qid = btn.getAttribute('data-quiz-id');
        if (!qid) break;
        if (removeWrongQuiz(qid)) {
          showToast('✓ 已移出錯題本');
        }
        render();
        break;
      }

      case 'toggle-vocab-book': {
        const vid = btn.getAttribute('data-vocab-id');
        if (!vid) break;
        const added = toggleVocabBook(vid);
        showToast(added ? '⭐ 已加入我的生字本' : '已從生字本移除');
        render();
        break;
      }

      case 'mark-vocab-mastered': {
        const vid = btn.getAttribute('data-vocab-id');
        if (!vid) break;
        removeFromVocabBook(vid, true);
        showToast('✓ 已標記為熟記並移出生字本');
        render();
        break;
      }

      case 'set-vocab-submode': {
        state.vocabSubMode = btn.getAttribute('data-submode') || 'flashcards';
        if (state.vocabSubMode === 'flashcards') {
          ensureFlashcardSession(true);
        } else if (state.vocabSubMode === 'vocab-quiz') {
          ensureVocabQuizSession(true);
        }
        render();
        break;
      }

      case 'toggle-flashcard-settings': {
        state.flashcardSettingsOpen = !state.flashcardSettingsOpen;
        if (state.flashcardSettingsOpen) {
          state.flashcardListOpen = false;
        }
        render();
        break;
      }

      case 'toggle-flashcard-list': {
        state.flashcardListOpen = !state.flashcardListOpen;
        if (state.flashcardListOpen) {
          state.flashcardSettingsOpen = false;
        }
        render();
        break;
      }

      case 'prev-flashcard': {
        stepFlashcard(-1);
        break;
      }

      case 'next-flashcard': {
        stepFlashcard(1);
        break;
      }

      case 'jump-flashcard': {
        const idx = Number(btn.getAttribute('data-idx'));
        if (!Number.isNaN(idx)) {
          jumpFlashcard(idx);
        }
        break;
      }

      case 'toggle-flashcard-autospeak': {
        state.flashcardAutoSpeak = !state.flashcardAutoSpeak;
        savePersistedState();
        render();
        break;
      }

      case 'set-flashcard-scope': {
        state.flashcardScope = btn.getAttribute('data-scope-val') || 'book';
        ensureFlashcardSession(true);
        render();
        break;
      }

      case 'set-flashcard-scenario': {
        state.flashcardScenarioId = btn.getAttribute('data-scenario-id') || 'all';
        ensureFlashcardSession(true);
        render();
        break;
      }

      case 'set-flashcard-dir': {
        state.flashcardDir = btn.getAttribute('data-dir') || 'listen';
        if (state.flashcardSession) {
          state.flashcardSession.flipped = false;
        }
        render();
        break;
      }

      case 'flip-flashcard': {
        if (state.flashcardSession) {
          state.flashcardSession.flipped = !state.flashcardSession.flipped;
          render();
        }
        break;
      }

      case 'rate-flashcard': {
        const rating = btn.getAttribute('data-rating');
        if (rating) {
          rateCurrentFlashcard(rating);
        }
        break;
      }

      case 'restart-flashcards': {
        ensureFlashcardSession(true);
        render();
        break;
      }

      case 'seed-random-vocab': {
        const count = Number(btn.getAttribute('data-count')) || 10;
        // 優先挑選未熟記且未在生字本中的詞語
        const unmasteredPool = state.vocabCatalog.filter((v) => !isInVocabBook(v.id) && !isVocabMastered(v.id));
        const fallbackPool = state.vocabCatalog.filter((v) => !isInVocabBook(v.id) && isVocabMastered(v.id));
        const candidates = [...shuffleArray(unmasteredPool), ...shuffleArray(fallbackPool)].slice(0, count);
        for (const c of candidates) {
          addToVocabBook(c.id);
        }
        state.flashcardScope = 'book';
        ensureFlashcardSession(true);
        ensureVocabQuizSession(true);
        showToast(`⚡ 已抽取 ${candidates.length} 個高頻詞加入生字本！`);
        render();
        break;
      }

      case 'answer-vocab-quiz': {
        const optIdx = Number(btn.getAttribute('data-opt-idx'));
        handleVocabQuizAnswer(optIdx);
        break;
      }

      case 'toggle-vocab-quiz-hint': {
        if (state.vocabQuizSession && state.vocabQuizSession.currentQuestion) {
          state.vocabQuizSession.currentQuestion.showHint = !state.vocabQuizSession.currentQuestion.showHint;
          render();
        }
        break;
      }

      case 'next-vocab-quiz': {
        if (state.vocabQuizSession) {
          const nextQ = pullNextVocabQuizQuestion(state.vocabQuizSession);
          render();
          if (state.autoPlayQuizAudio && nextQ && nextQ.mode === 'listen') {
            speakJapanese(nextQ.vocabItem.speechText, null);
          }
        }
        break;
      }

      case 'restart-vocab-quiz': {
        ensureVocabQuizSession(true);
        render();
        break;
      }

      case 'go-nav': {
        const nav = btn.getAttribute('data-nav');
        if (nav) {
          navigateTo(nav);
        }
        break;
      }

      case 'switch-learn-scenario': {
        state.activeScenarioId = btn.getAttribute('data-scenario-id');
        render();
        break;
      }

      case 'scroll-dialogue': {
        const did = btn.getAttribute('data-dialogue-id');
        const target = document.getElementById(`dialogue-${did}`);
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        break;
      }

      case 'select-staff-variant': {
        const did = btn.getAttribute('data-dialogue-id');
        const idx = Number(btn.getAttribute('data-idx')) || 0;
        const sel = getVariantSelection(did);
        sel.staffIdx = idx;
        sel.phrasingIdx = 0;
        render();
        break;
      }

      case 'select-staff-phrasing': {
        const did = btn.getAttribute('data-dialogue-id');
        const idx = Number(btn.getAttribute('data-idx')) || 0;
        const sel = getVariantSelection(did);
        sel.phrasingIdx = idx;
        render();
        break;
      }

      case 'select-tourist-variant': {
        const did = btn.getAttribute('data-dialogue-id');
        const idx = Number(btn.getAttribute('data-idx')) || 0;
        const sel = getVariantSelection(did);
        sel.touristIdx = idx;
        render();
        break;
      }

      case 'switch-quiz-scenario': {
        state.quizScenarioId = btn.getAttribute('data-scenario-id') || 'all';
        if (state.quizScenarioId !== 'all') {
          state.activeScenarioId = state.quizScenarioId;
        }
        ensureScenarioQuizSession(true);
        render();
        break;
      }

      case 'set-quiz-mode': {
        state.quizMode = btn.getAttribute('data-mode') === 'wrong' ? 'wrong' : 'endless';
        ensureScenarioQuizSession(true);
        render();
        break;
      }

      case 'toggle-quiz-hint': {
        const scope = btn.getAttribute('data-scope');
        const session = getSessionByScope(scope);
        if (!session) break;
        const item = session.entries[session.currentIndex];
        if (!item) break;
        item.showHint = !item.showHint;
        render();
        break;
      }

      case 'answer-choice': {
        const scope = btn.getAttribute('data-scope');
        const optIdx = Number(btn.getAttribute('data-opt-idx'));
        handleQuizChoiceAnswer(scope, optIdx);
        break;
      }

      case 'reorder-add': {
        const scope = btn.getAttribute('data-scope');
        const blockId = Number(btn.getAttribute('data-block-id'));
        const session = getSessionByScope(scope);
        if (!session) break;
        const item = session.entries[session.currentIndex];
        if (!item || item.answered) break;
        if (!item.selectedBlockIds.includes(blockId)) {
          item.selectedBlockIds.push(blockId);
          render();
        }
        break;
      }

      case 'reorder-remove': {
        const scope = btn.getAttribute('data-scope');
        const blockId = Number(btn.getAttribute('data-block-id'));
        const session = getSessionByScope(scope);
        if (!session) break;
        const item = session.entries[session.currentIndex];
        if (!item || item.answered) break;
        item.selectedBlockIds = item.selectedBlockIds.filter((id) => id !== blockId);
        render();
        break;
      }

      case 'reorder-reset': {
        const scope = btn.getAttribute('data-scope');
        const session = getSessionByScope(scope);
        if (!session) break;
        const item = session.entries[session.currentIndex];
        if (!item) break;
        item.selectedBlockIds = [];
        item.answered = false;
        item.isCorrect = null;
        item.wrongBookNotice = '';
        render();
        break;
      }

      case 'reorder-check': {
        const scope = btn.getAttribute('data-scope');
        handleReorderCheck(scope);
        break;
      }

      case 'prev-quiz': {
        const scope = btn.getAttribute('data-scope');
        const session = getSessionByScope(scope);
        if (session && session.currentIndex > 0) {
          session.currentIndex -= 1;
          render();
        }
        break;
      }

      case 'next-quiz': {
        const scope = btn.getAttribute('data-scope');
        const session = getSessionByScope(scope);
        if (!session) break;
        if (session.currentIndex < session.entries.length - 1) {
          session.currentIndex += 1;
          render();
          maybeAutoSpeakCurrentQuiz(session);
        } else if (session.isEndless) {
          pullNextEndlessItem(session);
          render();
          maybeAutoSpeakCurrentQuiz(session);
        }
        break;
      }

      case 'jump-quiz': {
        const scope = btn.getAttribute('data-scope');
        const idx = Number(btn.getAttribute('data-idx'));
        const session = getSessionByScope(scope);
        if (session && idx >= 0 && idx < session.entries.length) {
          session.currentIndex = idx;
          render();
        }
        break;
      }

      case 'finish-quiz': {
        const scope = btn.getAttribute('data-scope');
        const session = getSessionByScope(scope);
        if (!session) break;
        if (session.isEndless) {
          session.completed = true;
        } else if (session.currentIndex < session.entries.length - 1 && !session.entries.every((e) => e.answered)) {
          session.currentIndex += 1;
        } else {
          session.completed = true;
        }
        render();
        break;
      }

      case 'restart-quiz': {
        ensureScenarioQuizSession(true);
        render();
        break;
      }

      default:
        break;
    }
  });

  viewRoot.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const surface = event.target.closest('.flashcard-tap-surface[data-action="flip-flashcard"]');
    if (!surface || event.target !== surface) return;
    event.preventDefault();
    if (state.flashcardSession) {
      state.flashcardSession.flipped = !state.flashcardSession.flipped;
      render();
    }
  });

  function navigateTo(view) {
    state.currentView = view;
    if (view === 'quiz') {
      // 每次切入測驗頁若尚未開始或重開，確保無限刷題會優先帶入錯題本
      ensureScenarioQuizSession(false);
    } else if (view === 'vocab') {
      if (getValidVocabBookItems().length === 0 && !state.flashcardSession) {
        state.flashcardScope = 'all';
      }
      if (state.vocabSubMode === 'vocab-quiz') {
        ensureVocabQuizSession(false);
      } else {
        ensureFlashcardSession(false);
      }
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
    render();
  }

  /* 全域控制列事件 */
  if (toggleFuriganaBtn) {
    toggleFuriganaBtn.addEventListener('click', () => {
      state.showFurigana = !state.showFurigana;
      savePersistedState();
      syncGlobalControls();
    });
  }

  if (toggleRomajiBtn) {
    toggleRomajiBtn.addEventListener('click', () => {
      state.showRomaji = !state.showRomaji;
      savePersistedState();
      syncGlobalControls();
    });
  }

  if (toggleSpeedBtn) {
    toggleSpeedBtn.addEventListener('click', () => {
      state.speechRate = state.speechRate === 1.0 ? 0.7 : 1.0;
      savePersistedState();
      syncGlobalControls();
      // 若在測驗頁或詞庫頁，同步按鈕上顯示的語速文字
      if (state.currentView === 'quiz' || state.currentView === 'vocab') {
        render();
      }
    });
  }

  const brandHomeBtn = document.getElementById('brand-home-btn');
  if (brandHomeBtn) {
    brandHomeBtn.addEventListener('click', () => navigateTo('home'));
  }

  document.querySelectorAll('.bottom-nav .nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-nav');
      if (target) navigateTo(target);
    });
  });

  /* ========================================================================
     10. 啟動初始化
     ======================================================================== */

  async function init() {
    syncGlobalControls();
    syncBottomNav();
    await loadAllScenarios();
    render();
  }

  init();
})();
