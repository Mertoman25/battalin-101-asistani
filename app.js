import {
  COLORS,
  COLOR_META,
  tileKey,
  getOkeyDef,
  analyzeHand,
  evaluateSidePickup,
  formatTileLabel,
  runMonteCarlo,
  compareDiscardsMonteCarlo,
} from './solver.js';
import { compressImageToBase64, scanRackWithGemini, testGeminiConnection } from './vision.js';

const STORAGE_KEY = 'okey101_asistan_state_v1';

const defaultState = {
  hand: [], // [{ color: 'R'|'B'|'Y'|'K'|null, number: 1..13|0, isFakeOkey: bool, lowConf?: bool }]
  indicator: { color: 'R', number: 6, isFakeOkey: false },
  seenMap: {}, // key: 'R-7' -> 0|1|2
  opponentMelds: [], // [{ id, label, tiles: [{color, number}] }]
  alreadyOpened: false,
  selectedColor: 'R',
  turnNumber: 1,
  mcTurns: 4,
  settings: {
    apiKey: '',
    model: 'gemini-4-hydrogen',
    cezaliMasa: true,
    allowWrap1231: false,
    openThreshold: 101,
    pairThreshold: 5,
  },
};

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(defaultState);
    const parsed = JSON.parse(raw);
    return {
      ...structuredClone(defaultState),
      ...parsed,
      settings: {
        ...defaultState.settings,
        ...(parsed.settings || {}),
      },
    };
  } catch {
    return structuredClone(defaultState);
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}

const state = loadState();
let activeTab = 'rack';
let editingIndex = -1;
let editDraft = { color: 'R', number: 1, isFakeOkey: false };
let lastSideEval = null;
let undoStack = [];
let quickDrawColor = 'R';
let toastTimer = null;

// Demo hands
const DEMO_HANDS = {
  ready101: {
    indicator: { color: 'R', number: 6, isFakeOkey: false }, // Okey = R7
    hand: [
      { color: 'R', number: 7, isFakeOkey: false }, // Okey!
      { color: 'K', number: 11, isFakeOkey: false },
      { color: 'K', number: 12, isFakeOkey: false },
      { color: 'K', number: 13, isFakeOkey: false },
      { color: 'Y', number: 9, isFakeOkey: false },
      { color: 'Y', number: 10, isFakeOkey: false },
      { color: 'Y', number: 11, isFakeOkey: false },
      { color: 'Y', number: 12, isFakeOkey: false },
      { color: 'R', number: 8, isFakeOkey: false },
      { color: 'B', number: 8, isFakeOkey: false },
      { color: 'K', number: 8, isFakeOkey: false },
      { color: 'B', number: 1, isFakeOkey: false },
      { color: 'B', number: 2, isFakeOkey: false },
      { color: 'R', number: 4, isFakeOkey: false },
      { color: 'R', number: 13, isFakeOkey: false },
      { color: 'Y', number: 3, isFakeOkey: false },
      { color: 'Y', number: 5, isFakeOkey: false },
      { color: 'K', number: 5, isFakeOkey: false },
      { color: 'B', number: 6, isFakeOkey: false },
      { color: 'K', number: 2, isFakeOkey: false },
      { color: 'R', number: 1, isFakeOkey: false },
      { color: null, number: 0, isFakeOkey: true },
    ],
    oppMelds: [
      { id: 'demo1', label: 'Kır 10-11-12', tiles: [{ color: 'R', number: 10 }, { color: 'R', number: 11 }, { color: 'R', number: 12 }] },
    ],
  },
  pairs: {
    indicator: { color: 'B', number: 4, isFakeOkey: false }, // Okey = B5
    hand: [
      { color: 'R', number: 12, isFakeOkey: false }, { color: 'R', number: 12, isFakeOkey: false },
      { color: 'K', number: 9, isFakeOkey: false }, { color: 'K', number: 9, isFakeOkey: false },
      { color: 'Y', number: 6, isFakeOkey: false }, { color: 'Y', number: 6, isFakeOkey: false },
      { color: 'B', number: 2, isFakeOkey: false }, { color: 'B', number: 2, isFakeOkey: false },
      { color: 'R', number: 3, isFakeOkey: false }, { color: 'B', number: 5, isFakeOkey: false }, // Okey pairs R3!
      { color: 'Y', number: 1, isFakeOkey: false }, { color: 'K', number: 4, isFakeOkey: false },
      { color: 'B', number: 8, isFakeOkey: false }, { color: 'R', number: 10, isFakeOkey: false },
      { color: 'K', number: 13, isFakeOkey: false }, { color: 'Y', number: 11, isFakeOkey: false },
      { color: 'B', number: 7, isFakeOkey: false }, { color: 'R', number: 5, isFakeOkey: false },
      { color: 'K', number: 1, isFakeOkey: false }, { color: 'Y', number: 8, isFakeOkey: false },
      { color: 'B', number: 11, isFakeOkey: false },
    ],
    oppMelds: [],
  },
  close: {
    indicator: { color: 'Y', number: 9, isFakeOkey: false }, // Okey = Y10
    hand: [
      { color: 'R', number: 10, isFakeOkey: false }, { color: 'R', number: 11, isFakeOkey: false }, { color: 'R', number: 12, isFakeOkey: false },
      { color: 'B', number: 11, isFakeOkey: false }, { color: 'B', number: 12, isFakeOkey: false }, { color: 'B', number: 13, isFakeOkey: false },
      { color: 'K', number: 9, isFakeOkey: false }, { color: 'Y', number: 9, isFakeOkey: false },
      { color: 'R', number: 8, isFakeOkey: false }, { color: 'R', number: 9, isFakeOkey: false },
      { color: 'K', number: 13, isFakeOkey: false }, { color: 'Y', number: 13, isFakeOkey: false },
      { color: 'K', number: 1, isFakeOkey: false }, { color: 'B', number: 3, isFakeOkey: false },
      { color: 'Y', number: 4, isFakeOkey: false }, { color: 'R', number: 2, isFakeOkey: false },
      { color: 'K', number: 6, isFakeOkey: false }, { color: 'B', number: 7, isFakeOkey: false },
      { color: 'Y', number: 2, isFakeOkey: false }, { color: 'K', number: 4, isFakeOkey: false },
      { color: 'B', number: 5, isFakeOkey: false },
    ],
    oppMelds: [],
  },
};

// DOM Elements
const $ = (id) => document.getElementById(id);

const okeySummaryEl = $('okeySummary');
const indicatorBadgeEl = $('indicatorBadge');
const rackTrayEl = $('rackTray');
const tileCountBadgeEl = $('tileCountBadge');
const numberPadEl = $('numberPad');
const scanStatusEl = $('scanStatus');
const alreadyOpenedToggle = $('alreadyOpenedToggle');

const analyzeEmptyEl = $('analyzeEmpty');
const analyzeContentEl = $('analyzeContent');
const verdictCardEl = $('verdictCard');
const verdictTagEl = $('verdictTag');
const verdictHeadlineEl = $('verdictHeadline');
const verdictSublineEl = $('verdictSubline');
const cmpSeriesPtsEl = $('cmpSeriesPts');
const cmpSeriesSubEl = $('cmpSeriesSub');
const cmpPairCntEl = $('cmpPairCnt');
const cmpPairSubEl = $('cmpPairSub');
const meldTotalBadgeEl = $('meldTotalBadge');
const meldsListEl = $('meldsList');
const pairsBadgeEl = $('pairsBadge');
const pairsListEl = $('pairsList');
const discardListEl = $('discardList');
const unseenDeckBadgeEl = $('unseenDeckBadge');
const outsSectionEl = $('outsSection');

const sideColorSel = $('sideColorSel');
const sideNumSel = $('sideNumSel');
const sideResultEl = $('sideResult');
const clearSideBtn = $('clearSideBtn');

const seenCountBadgeEl = $('seenCountBadge');
const seenMatrixEl = $('seenMatrix');
const oppMeldsListEl = $('oppMeldsList');

const apiKeyInput = $('apiKeyInput');
const modelSelect = $('modelSelect');
const cezaliMasaToggle = $('cezaliMasaToggle');
const wrapRuleToggle = $('wrapRuleToggle');
const openThresholdInput = $('openThresholdInput');
const pairThresholdInput = $('pairThresholdInput');
const settingsSavedMsg = $('settingsSavedMsg');

const turnBadgeEl = $('turnBadge');
const analyzeTileCountEl = $('analyzeTileCount');
const undoBtn = $('undoBtn');
const quickDrawDrawerEl = $('quickDrawDrawer');
const quickDrawPadEl = $('quickDrawPad');
const mcTimeBadgeEl = $('mcTimeBadge');
const mcSummaryEl = $('mcSummary');
const mcBarsEl = $('mcBars');
const mcDiscardWrapEl = $('mcDiscardWrap');
const toastBarEl = $('toastBar');
const toastTextEl = $('toastText');

// Undo & Toast helpers
function pushUndo(label) {
  undoStack.push({
    label,
    hand: structuredClone(state.hand),
    seenMap: structuredClone(state.seenMap),
    opponentMelds: structuredClone(state.opponentMelds),
    alreadyOpened: state.alreadyOpened,
    turnNumber: state.turnNumber || 1,
  });
  if (undoStack.length > 15) undoStack.shift();
  syncUndoUi();
}

function syncUndoUi() {
  if (undoBtn) undoBtn.disabled = undoStack.length === 0;
}

function showToast(msg, allowUndo = false) {
  toastTextEl.textContent = msg;
  $('toastUndoBtn').classList.toggle('hidden', !allowUndo);
  toastBarEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastBarEl.classList.add('hidden');
  }, 3600);
}

function undoLastAction() {
  const snap = undoStack.pop();
  if (!snap) return;
  state.hand = snap.hand;
  state.seenMap = snap.seenMap;
  state.opponentMelds = snap.opponentMelds;
  state.alreadyOpened = snap.alreadyOpened;
  state.turnNumber = snap.turnNumber;
  lastSideEval = null;
  saveState();
  syncUndoUi();
  showToast(`Geri alındı: ${snap.label}`, false);
  renderAll();
}

function discardTileFromHand(tile) {
  const k = tileKey(tile);
  const idx = state.hand.findIndex((t) => tileKey(t) === k);
  if (idx < 0) return;
  const okeyDef = getOkeyDef(state.indicator);
  const label = formatTileLabel(tile, okeyDef);
  pushUndo(`${label} atma`);
  state.hand.splice(idx, 1);
  if (!tile.isFakeOkey && tile.color && tile.number) {
    const sk = `${tile.color}-${tile.number}`;
    state.seenMap[sk] = Math.min(2, (state.seenMap[sk] || 0) + 1);
  }
  state.turnNumber = (state.turnNumber || 1) + 1;
  lastSideEval = null;
  saveState();
  showToast(`${label} atıldı · Masaya işlendi (Tur ${state.turnNumber})`, true);
  renderAll();
}

function drawTileToHand(tile) {
  if (state.hand.length >= 24) {
    showToast('Istakada zaten maksimum taş var (24).', false);
    return;
  }
  const okeyDef = getOkeyDef(state.indicator);
  const label = formatTileLabel(tile, okeyDef);
  pushUndo(`${label} çekme`);
  state.hand.push({ ...tile });
  lastSideEval = null;
  saveState();
  quickDrawDrawerEl.classList.add('hidden');
  showToast(`${label} eline eklendi — analiz güncellendi!`, true);
  renderAll();
}

function renderQuickDrawPad() {
  document.querySelectorAll('.qcolor-tab').forEach((b) => {
    b.classList.toggle('active', b.dataset.qcolor === quickDrawColor);
  });
  quickDrawPadEl.innerHTML = '';
  for (let n = 1; n <= 13; n++) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'num-btn';
    btn.style.color = COLOR_META[quickDrawColor].hex;
    btn.textContent = String(n);
    btn.addEventListener('click', () => {
      drawTileToHand({ color: quickDrawColor, number: n, isFakeOkey: false });
    });
    quickDrawPadEl.appendChild(btn);
  }
  const fakeBtn = document.createElement('button');
  fakeBtn.type = 'button';
  fakeBtn.className = 'num-btn fake-btn';
  fakeBtn.textContent = 'Sahte';
  fakeBtn.addEventListener('click', () => {
    drawTileToHand({ color: null, number: 0, isFakeOkey: true });
  });
  quickDrawPadEl.appendChild(fakeBtn);
}

$('undoBtn').addEventListener('click', undoLastAction);
$('toastUndoBtn').addEventListener('click', undoLastAction);
$('toggleQuickDrawBtn').addEventListener('click', () => {
  quickDrawDrawerEl.classList.toggle('hidden');
  if (!quickDrawDrawerEl.classList.contains('hidden')) renderQuickDrawPad();
});
$('closeQuickDrawBtn').addEventListener('click', () => quickDrawDrawerEl.classList.add('hidden'));
document.querySelectorAll('.qcolor-tab').forEach((b) => {
  b.addEventListener('click', () => {
    quickDrawColor = b.dataset.qcolor;
    renderQuickDrawPad();
  });
});

document.querySelectorAll('.mc-turn-btn').forEach((b) => {
  b.addEventListener('click', () => {
    state.mcTurns = Number(b.dataset.turns) || 4;
    saveState();
    renderMonteCarlo();
  });
});
$('rerunMcBtn').addEventListener('click', () => renderMonteCarlo());

// Helpers
function getSeenTilesArray() {
  const arr = [];
  for (const [k, cnt] of Object.entries(state.seenMap)) {
    if (!cnt || cnt <= 0) continue;
    const [color, numStr] = k.split('-');
    const number = Number(numStr);
    for (let i = 0; i < cnt; i++) {
      arr.push({ color, number, isFakeOkey: false });
    }
  }
  return arr;
}

function getOptions() {
  return {
    cezaliMasa: state.settings.cezaliMasa !== false,
    allowWrap1231: !!state.settings.allowWrap1231,
    openThreshold: Math.max(51, Math.min(150, Number(state.settings.openThreshold) || 101)),
    pairThreshold: Math.max(3, Math.min(7, Number(state.settings.pairThreshold) || 5)),
    alreadyOpened: !!state.alreadyOpened,
  };
}

function createTileEl(tile, okeyDef, opts = {}) {
  const div = document.createElement('div');
  const isFake = !!tile.isFakeOkey;
  const isWild = !isFake && okeyDef && tile.color === okeyDef.color && tile.number === okeyDef.number;
  const classes = ['tile'];
  if (opts.sm) classes.push('sm');
  if (isFake) {
    classes.push('is-fake');
  } else if (tile.isWild) {
    classes.push('is-wild', `c-${tile.color || 'K'}`);
  } else {
    classes.push(`c-${tile.color}`);
    if (isWild) classes.push('is-wild');
  }
  if (tile.lowConf) classes.push('low-conf');
  div.className = classes.join(' ');

  const num = document.createElement('div');
  num.className = 'tile-num';
  num.textContent = isFake ? 'S' : String(tile.number || '★');
  div.appendChild(num);

  if (!isFake && tile.color) {
    const dot = document.createElement('div');
    dot.className = 'tile-dot';
    div.appendChild(dot);
  }

  if (isWild || tile.isWild) {
    const b = document.createElement('span');
    b.className = 'tile-badge';
    b.textContent = '★';
    div.appendChild(b);
  } else if (isFake) {
    const b = document.createElement('span');
    b.className = 'tile-badge fake';
    b.textContent = okeyDef ? String(okeyDef.number) : 'F';
    div.appendChild(b);
  }

  if (opts.onClick) {
    div.addEventListener('click', opts.onClick);
  }
  return div;
}

// Navigation
function switchTab(tab) {
  activeTab = tab;
  document.querySelectorAll('.tab-panel').forEach((el) => {
    el.classList.toggle('active', el.id === `tab-${tab}`);
  });
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  if (tab === 'analyze') renderAnalyze();
  if (tab === 'table') renderTable();
}

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});
$('goAnalyzeBtn').addEventListener('click', () => switchTab('analyze'));
$('backToRackBtn').addEventListener('click', () => switchTab('rack'));

// Header & Indicator
function renderHeader() {
  const okeyDef = getOkeyDef(state.indicator);
  if (!state.indicator || !okeyDef) {
    indicatorBadgeEl.textContent = 'Seç';
    okeySummaryEl.textContent = 'Gösterge seçilmedi';
  } else {
    indicatorBadgeEl.textContent = `${COLOR_META[state.indicator.color].short} ${state.indicator.number}`;
    okeySummaryEl.textContent = `Okey: ${COLOR_META[okeyDef.color].name} ${okeyDef.number} ★`;
  }
}

function buildIndicatorGrid() {
  const grid = $('indicatorGrid');
  grid.innerHTML = '';
  for (const c of COLORS) {
    for (let n = 1; n <= 13; n++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ind-btn';
      btn.style.color = COLOR_META[c].hex;
      btn.textContent = String(n);
      btn.addEventListener('click', () => {
        state.indicator = { color: c, number: n, isFakeOkey: false };
        saveState();
        $('indicatorModal').classList.add('hidden');
        renderAll();
      });
      grid.appendChild(btn);
    }
  }
}

$('openIndicatorBtn').addEventListener('click', () => {
  $('indicatorModal').classList.remove('hidden');
});
$('closeIndicatorModal').addEventListener('click', () => {
  $('indicatorModal').classList.add('hidden');
});
$('clearIndicatorBtn').addEventListener('click', () => {
  state.indicator = null;
  saveState();
  $('indicatorModal').classList.add('hidden');
  renderAll();
});

// Rack rendering & editing
function renderRack() {
  const okeyDef = getOkeyDef(state.indicator);
  tileCountBadgeEl.textContent = `${state.hand.length} taş`;
  alreadyOpenedToggle.checked = !!state.alreadyOpened;

  rackTrayEl.innerHTML = '';
  if (state.hand.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-hint';
    empty.innerHTML = 'Kamera ile ıstakanı çek, aşağıdaki tuşlardan taş ekle veya alttaki <strong>Örnek</strong> butonunu dene.';
    rackTrayEl.appendChild(empty);
    return;
  }

  state.hand.forEach((tile, idx) => {
    const el = createTileEl(tile, okeyDef, {
      onClick: () => openTileEdit(idx),
    });
    rackTrayEl.appendChild(el);
  });
}

function renderKeypad() {
  document.querySelectorAll('.color-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.color === state.selectedColor);
  });

  numberPadEl.innerHTML = '';
  for (let n = 1; n <= 13; n++) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'num-btn';
    btn.style.color = COLOR_META[state.selectedColor].hex;
    btn.textContent = String(n);
    btn.addEventListener('click', () => {
      if (state.hand.length >= 24) return;
      state.hand.push({ color: state.selectedColor, number: n, isFakeOkey: false });
      saveState();
      renderRack();
      if (activeTab === 'analyze') renderAnalyze();
    });
    numberPadEl.appendChild(btn);
  }

  const fakeBtn = document.createElement('button');
  fakeBtn.type = 'button';
  fakeBtn.className = 'num-btn fake-btn';
  fakeBtn.textContent = 'Sahte';
  fakeBtn.addEventListener('click', () => {
    if (state.hand.length >= 24) return;
    state.hand.push({ color: null, number: 0, isFakeOkey: true });
    saveState();
    renderRack();
    if (activeTab === 'analyze') renderAnalyze();
  });
  numberPadEl.appendChild(fakeBtn);
}

document.querySelectorAll('.color-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.selectedColor = btn.dataset.color;
    saveState();
    renderKeypad();
  });
});

$('sortRackBtn').addEventListener('click', () => {
  const order = { R: 0, B: 1, Y: 2, K: 3 };
  state.hand.sort((a, b) => {
    if (a.isFakeOkey && b.isFakeOkey) return 0;
    if (a.isFakeOkey) return 1;
    if (b.isFakeOkey) return -1;
    if (order[a.color] !== order[b.color]) return order[a.color] - order[b.color];
    return a.number - b.number;
  });
  saveState();
  renderRack();
});

$('clearRackBtn').addEventListener('click', () => {
  state.hand = [];
  lastSideEval = null;
  saveState();
  hideScanStatus();
  renderAll();
});

alreadyOpenedToggle.addEventListener('change', () => {
  state.alreadyOpened = alreadyOpenedToggle.checked;
  saveState();
  if (activeTab === 'analyze') renderAnalyze();
});

document.querySelectorAll('.demo-chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    const demo = DEMO_HANDS[btn.dataset.demo];
    if (!demo) return;
    state.indicator = structuredClone(demo.indicator);
    state.hand = structuredClone(demo.hand);
    state.opponentMelds = structuredClone(demo.oppMelds);
    state.seenMap = {};
    state.turnNumber = 1;
    undoStack = [];
    syncUndoUi();
    lastSideEval = null;
    saveState();
    showScanStatus('ok', 'Örnek el yüklendi — Analiz sekmesinden tam çözümü görebilirsin.');
    renderAll();
    switchTab('analyze');
  });
});

// Edit single tile modal
function openTileEdit(idx) {
  editingIndex = idx;
  const tile = state.hand[idx];
  editDraft = {
    color: tile.isFakeOkey ? 'F' : tile.color,
    number: tile.isFakeOkey ? 0 : tile.number,
    isFakeOkey: !!tile.isFakeOkey,
  };
  renderEditModal();
  $('tileEditModal').classList.remove('hidden');
}

function renderEditModal() {
  const okeyDef = getOkeyDef(state.indicator);
  const preview = $('editPreview');
  preview.innerHTML = '';
  const previewTile = editDraft.color === 'F'
    ? { color: null, number: 0, isFakeOkey: true }
    : { color: editDraft.color, number: Math.max(1, editDraft.number || 1), isFakeOkey: false };
  preview.appendChild(createTileEl(previewTile, okeyDef));

  document.querySelectorAll('.ecolor-tab').forEach((b) => {
    b.classList.toggle('active', b.dataset.ecolor === editDraft.color);
  });

  const grid = $('editNumGrid');
  grid.innerHTML = '';
  if (editDraft.color !== 'F') {
    for (let n = 1; n <= 13; n++) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'num-btn';
      b.style.color = COLOR_META[editDraft.color].hex;
      b.textContent = String(n);
      if (n === editDraft.number) {
        b.style.outline = '2px solid #f59e0b';
      }
      b.addEventListener('click', () => {
        editDraft.number = n;
        renderEditModal();
      });
      grid.appendChild(b);
    }
  }
}

document.querySelectorAll('.ecolor-tab').forEach((b) => {
  b.addEventListener('click', () => {
    editDraft.color = b.dataset.ecolor;
    editDraft.isFakeOkey = editDraft.color === 'F';
    if (!editDraft.isFakeOkey && editDraft.number < 1) editDraft.number = 1;
    renderEditModal();
  });
});

$('closeEditModal').addEventListener('click', () => $('tileEditModal').classList.add('hidden'));
$('deleteTileBtn').addEventListener('click', () => {
  if (editingIndex >= 0) {
    state.hand.splice(editingIndex, 1);
    saveState();
    $('tileEditModal').classList.add('hidden');
    renderAll();
  }
});
$('saveTileEditBtn').addEventListener('click', () => {
  if (editingIndex >= 0) {
    state.hand[editingIndex] = editDraft.color === 'F'
      ? { color: null, number: 0, isFakeOkey: true, lowConf: false }
      : { color: editDraft.color, number: Math.max(1, editDraft.number), isFakeOkey: false, lowConf: false };
    saveState();
    $('tileEditModal').classList.add('hidden');
    renderAll();
  }
});

// Scan status helper
function showScanStatus(kind, msg) {
  scanStatusEl.className = `scan-status ${kind}`;
  scanStatusEl.textContent = msg;
}
function hideScanStatus() {
  scanStatusEl.className = 'scan-status hidden';
  scanStatusEl.textContent = '';
}

async function handleImageFile(file) {
  if (!file) return;
  if (!state.settings.apiKey || !state.settings.apiKey.trim()) {
    showScanStatus('error', 'Kamera tarama için önce Ayarlar sekmesine Gemini API anahtarını gir.');
    switchTab('settings');
    return;
  }

  try {
    showScanStatus('loading', 'Fotoğraf hazırlanıyor ve Gemini ile taşlar okunuyor...');
    const { base64, mimeType, sizeKB } = await compressImageToBase64(file);
    showScanStatus('loading', `Görsel sıkıştırıldı (${sizeKB} KB) — Gemini analiz ediyor...`);
    const result = await scanRackWithGemini(
      base64,
      mimeType,
      state.settings.apiKey,
      state.settings.model,
      (msg) => showScanStatus('loading', msg)
    );

    if (result.tiles.length === 0) {
      showScanStatus('error', 'Fotoğrafta okunabilir taş bulunamadı. Daha yakın ve aydınlık bir kare dene.');
      return;
    }

    state.hand = result.tiles;
    lastSideEval = null;
    saveState();
    const lowCount = result.tiles.filter((t) => t.lowConf).length;
    const lowMsg = lowCount > 0 ? ` (${lowCount} taş kırmızı çerçeveli — dokunup kontrol et!)` : '';
    const extra = result.notes ? ` · ${result.notes}` : '';
    showScanStatus('ok', `${result.tiles.length} taş okundu!${lowMsg}${extra}`);
    renderAll();
  } catch (err) {
    const raw = err?.message || 'Tarama sırasında hata oluştu.';
    const extra = /load failed|failed to fetch/i.test(raw)
      ? ' — Ağ/iPhone bağlantı kopması olabilir. Fotoğrafı Galeriden seçip veya Ayarlar > Bağlantıyı Test Et ile kontrol edebilirsin.'
      : '';
    showScanStatus('error', raw + extra);
  }
}

$('cameraInput').addEventListener('change', (e) => {
  handleImageFile(e.target.files?.[0]);
  e.target.value = '';
});
$('galleryInput').addEventListener('change', (e) => {
  handleImageFile(e.target.files?.[0]);
  e.target.value = '';
});

// Side pickup evaluator
sideColorSel.addEventListener('change', () => {
  sideNumSel.classList.toggle('hidden', sideColorSel.value === 'F');
});

$('evalSideBtn').addEventListener('click', () => {
  if (state.hand.length === 0) return;
  const sideTile = sideColorSel.value === 'F'
    ? { color: null, number: 0, isFakeOkey: true }
    : { color: sideColorSel.value, number: Number(sideNumSel.value), isFakeOkey: false };
  const okeyDef = getOkeyDef(state.indicator);
  lastSideEval = {
    sideTile,
    result: evaluateSidePickup(state.hand, sideTile, okeyDef, getSeenTilesArray(), state.opponentMelds, getOptions()),
  };
  renderSideResult();
  renderMonteCarlo();
});

clearSideBtn.addEventListener('click', () => {
  lastSideEval = null;
  sideResultEl.classList.add('hidden');
  clearSideBtn.classList.add('hidden');
});

function renderSideResult() {
  if (!lastSideEval) {
    sideResultEl.classList.add('hidden');
    clearSideBtn.classList.add('hidden');
    return;
  }
  const { sideTile, result } = lastSideEval;
  const okeyDef = getOkeyDef(state.indicator);
  sideResultEl.className = `side-result ${result.take ? 'take' : 'skip'}`;
  clearSideBtn.classList.remove('hidden');
  const discardHtml = result.bestDiscard
    ? `<div style="margin-top:6px;color:#fde68a;"><strong>Atılacak en iyi taş:</strong> ${result.bestDiscard.label}</div>`
    : '';
  sideResultEl.innerHTML = `
    <div style="font-weight:800;font-size:13.5px;">${formatTileLabel(sideTile, okeyDef)} → ${result.verdict}</div>
    <div style="margin-top:3px;opacity:0.9;">${result.detail}</div>
    ${discardHtml}
  `;
  const takeBtn = document.createElement('button');
  takeBtn.type = 'button';
  takeBtn.className = 'act-btn take-btn';
  takeBtn.textContent = result.take ? '+ Yandan Al & Elime Ekle' : 'Yine de Elime Ekle';
  takeBtn.addEventListener('click', () => {
    drawTileToHand(sideTile);
    lastSideEval = null;
    renderSideResult();
  });
  sideResultEl.appendChild(takeBtn);
}

// Monte Carlo UI Renderer
function renderMonteCarlo() {
  if (state.hand.length === 0) return;
  const turns = Number(state.mcTurns) || 4;
  document.querySelectorAll('.mc-turn-btn').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.turns) === turns);
  });

  const opts = { ...getOptions(), turns, trials: 360 };
  const seenTiles = getSeenTilesArray();
  const t0 = performance.now();
  const mc = runMonteCarlo(state.hand, state.indicator, seenTiles, opts);
  const cmp = compareDiscardsMonteCarlo(state.hand, state.indicator, seenTiles, state.opponentMelds, {
    ...getOptions(),
    turns,
    trialsPerCandidate: 150,
    maxCandidates: 4,
  });
  const elapsedMs = Math.round(performance.now() - t0);
  const okeyDef = getOkeyDef(state.indicator);

  mcTimeBadgeEl.textContent = `${mc.trials} el · ${elapsedMs} ms`;

  let pathMsg = '';
  if (mc.recommendedPath === 'pairs') {
    pathMsg = `<strong>${turns} tur çekişinde Çift daha olası:</strong> Çift <strong>%${mc.finalPairsPct}</strong> vs Seri <strong>%${mc.finalSeriesPct}</strong> (Ort. ${mc.avgEndPairs} çift)`;
  } else if (mc.recommendedPath === 'both') {
    pathMsg = `<strong>İki yol da başa baş!</strong> Seri <strong>%${mc.finalSeriesPct}</strong> · Çift <strong>%${mc.finalPairsPct}</strong> (Ort. ${mc.avgEndPoints} puan)`;
  } else {
    pathMsg = `<strong>${turns} tur çekişinde Seri önde:</strong> Seri <strong>%${mc.finalSeriesPct}</strong> vs Çift <strong>%${mc.finalPairsPct}</strong> (Ort. ${mc.avgEndPoints} puan)`;
  }
  mcSummaryEl.innerHTML = `${pathMsg}<div class="hint-text" style="margin-top:3px;">Kalan bilinmeyen deste: ${mc.poolSize} taş · Toplam açma ihtimali: <strong>%${mc.finalAnyPct}</strong></div>`;

  mcBarsEl.innerHTML = '';
  for (let i = 0; i < mc.turns; i++) {
    const sPct = mc.seriesCurve[i];
    const pPct = mc.pairsCurve[i];

    const sRow = document.createElement('div');
    sRow.className = 'mc-bar-row';
    sRow.innerHTML = `
      <span class="mc-bar-label">Tur ${i + 1}</span>
      <div class="mc-bar-track">
        <div class="mc-bar-fill series" style="width:${sPct}%"></div>
      </div>
      <span class="mc-bar-pct" style="color:#6ee7b7;">%${sPct}</span>
    `;
    mcBarsEl.appendChild(sRow);

    if (mc.finalPairsPct > 0 || pPct > 0) {
      const pRow = document.createElement('div');
      pRow.className = 'mc-bar-row';
      pRow.innerHTML = `
        <span class="mc-bar-label" style="color:#fbbf24;">Çift</span>
        <div class="mc-bar-track">
          <div class="mc-bar-fill pairs" style="width:${pPct}%"></div>
        </div>
        <span class="mc-bar-pct" style="color:#fde68a;">%${pPct}</span>
      `;
      mcBarsEl.appendChild(pRow);
    }
  }
  const legend = document.createElement('div');
  legend.className = 'mc-legend';
  legend.innerHTML = '<span><span class="mc-dot" style="background:#10b981;"></span>101+ Seri</span><span><span class="mc-dot" style="background:#f59e0b;"></span>5+ Çift</span>';
  mcBarsEl.appendChild(legend);

  mcDiscardWrapEl.innerHTML = '';
  if (cmp.results.length > 0) {
    const head = document.createElement('div');
    head.className = 'hint-text';
    head.innerHTML = `<strong>En İyi ${cmp.results.length} Atış — ${turns} Tur Simülasyon Kıyaslaması:</strong>`;
    mcDiscardWrapEl.appendChild(head);

    cmp.results.forEach((r, idx) => {
      const row = document.createElement('div');
      row.className = `mc-discard-row${idx === 0 ? ' best' : ''}`;
      const left = document.createElement('div');
      left.className = 'row-gap';
      left.appendChild(createTileEl(r.tile, okeyDef, { sm: true }));
      const txt = document.createElement('div');
      txt.innerHTML = `
        <div style="font-size:12.5px;font-weight:700;">${r.label} ${idx === 0 ? '<span style="color:#6ee7b7;">(En iyi)</span>' : ''}</div>
        <div class="hint-text">Açma: <strong>%${r.anyPct}</strong> · Seri %${r.seriesPct} · Çift %${r.pairsPct} · Ort ${r.avgEndPoints}p</div>
      `;
      left.appendChild(txt);

      const act = document.createElement('button');
      act.type = 'button';
      act.className = 'act-btn';
      act.textContent = 'Attım →';
      act.addEventListener('click', () => discardTileFromHand(r.tile));

      row.append(left, act);
      mcDiscardWrapEl.appendChild(row);
    });
  }
}

// Render Analyze Tab
function renderAnalyze() {
  if (state.hand.length === 0) {
    analyzeEmptyEl.classList.remove('hidden');
    analyzeContentEl.classList.add('hidden');
    return;
  }
  analyzeEmptyEl.classList.add('hidden');
  analyzeContentEl.classList.remove('hidden');

  turnBadgeEl.textContent = `Tur ${state.turnNumber || 1}`;
  analyzeTileCountEl.textContent = `${state.hand.length} taş`;
  syncUndoUi();

  const opts = getOptions();
  const seenTiles = getSeenTilesArray();
  const analysis = analyzeHand(state.hand, state.indicator, seenTiles, state.opponentMelds, opts);
  const { okeyDef, series, pairs, discards, outs, okeyStealRisks } = analysis;

  // Hero verdict
  verdictCardEl.className = 'verdict-card';
  if (analysis.status.startsWith('ready')) {
    verdictCardEl.classList.add('ready');
    verdictTagEl.textContent = 'AÇMAYA HAZIR';
  } else if (analysis.strategy === 'pairs') {
    verdictCardEl.classList.add('pairs');
    verdictTagEl.textContent = 'ÇİFT STRATEJİSİ';
  } else {
    verdictTagEl.textContent = 'SERİ / GRUP STRATEJİSİ';
  }
  verdictHeadlineEl.textContent = analysis.headline;
  verdictSublineEl.textContent = analysis.subline;

  cmpSeriesPtsEl.textContent = `${series.maxPoints} puan`;
  cmpSeriesSubEl.textContent = series.canOpen
    ? `✅ ${opts.openThreshold}+ hazır`
    : `${series.pointsNeeded} puan eksik`;

  cmpPairCntEl.textContent = `${pairs.pairCount} / ${opts.pairThreshold} çift`;
  cmpPairSubEl.textContent = pairs.canOpenPairs
    ? '✅ Çift hazır'
    : `${pairs.liveSingles.length} canlı tekli`;

  // Melds list
  meldTotalBadgeEl.textContent = `${series.maxPoints} puan`;
  meldsListEl.innerHTML = '';
  if (series.melds.length === 0) {
    meldsListEl.innerHTML = '<div class="hint-text">Henüz tamamlanmış 3\'lü per yok.</div>';
  } else {
    for (const m of series.melds) {
      const row = document.createElement('div');
      row.className = 'meld-row';
      const tilesWrap = document.createElement('div');
      tilesWrap.className = 'meld-tiles';
      for (const s of m.displaySlots) {
        tilesWrap.appendChild(createTileEl({ color: s.color, number: s.number, isWild: s.isWild }, okeyDef, { sm: true }));
      }
      const pts = document.createElement('div');
      pts.className = 'meld-pts';
      pts.textContent = `${m.points} p (${m.type === 'run' ? 'Seri' : 'Grup'})`;
      row.append(tilesWrap, pts);
      meldsListEl.appendChild(row);
    }
  }
  if (okeyStealRisks && okeyStealRisks.length > 0) {
    for (const sr of okeyStealRisks) {
      const note = document.createElement('div');
      note.className = 'hint-text';
      note.style.cssText = sr.safe
        ? 'color:#6ee7b7;font-weight:600;padding:4px 2px 0;'
        : 'color:#fcd34d;font-weight:600;padding:4px 2px 0;';
      note.textContent = sr.safe ? `✓ ${sr.message}` : `⚠ ${sr.message}`;
      meldsListEl.appendChild(note);
    }
  }

  // Pairs list
  pairsBadgeEl.textContent = `${pairs.pairCount} çift`;
  pairsListEl.innerHTML = '';
  if (pairs.pairs.length === 0) {
    pairsListEl.innerHTML = '<div class="hint-text">Henüz çift yok.</div>';
  } else {
    for (const p of pairs.pairs) {
      const row = document.createElement('div');
      row.className = 'meld-row';
      const tilesWrap = document.createElement('div');
      tilesWrap.className = 'meld-tiles';
      for (const pt of p.tiles) {
        tilesWrap.appendChild(createTileEl(pt, okeyDef, { sm: true }));
      }
      const pts = document.createElement('div');
      pts.className = 'meld-pts';
      pts.textContent = p.isWildPair ? 'Okey\'li Çift' : 'Tam Çift';
      row.append(tilesWrap, pts);
      pairsListEl.appendChild(row);
    }
  }
  if (pairs.deadSingles.length > 0) {
    const deadNote = document.createElement('div');
    deadNote.className = 'hint-text';
    deadNote.textContent = `Çift olmayan ölü taşlar (eşi dışarıda kalmadı): ${pairs.deadSingles.slice(0, 6).map((s) => `${COLOR_META[s.color].short} ${s.number}`).join(', ')}`;
    pairsListEl.appendChild(deadNote);
  }

  // Discards: En güvenli 6 taşı + tüm riskli (İşlek / Okey) taşları her zaman göster!
  discardListEl.innerHTML = '';
  const safeList = discards.filter((d) => d.islekHits.length === 0);
  const dangerList = discards.filter((d) => d.islekHits.length > 0);
  const showSafe = safeList.slice(0, 6);

  showSafe.forEach((d, idx) => {
    const item = document.createElement('div');
    item.className = `discard-item${idx === 0 ? ' top' : ''}`;

    const rank = document.createElement('div');
    rank.className = 'discard-rank';
    rank.textContent = `#${idx + 1}`;

    const tileEl = createTileEl(d.tile, okeyDef, { sm: true });

    const info = document.createElement('div');
    info.className = 'discard-info';
    const title = document.createElement('div');
    title.className = 'discard-title';
    title.textContent = idx === 0 ? `${d.label} (Önerilen)` : d.label;

    const reason = document.createElement('div');
    reason.className = 'discard-reason';
    reason.textContent = d.reasons.slice(0, 2).join(' · ');

    const tagRow = document.createElement('div');
    tagRow.className = 'tag-row';
    for (const tg of d.tags) {
      const span = document.createElement('span');
      span.className = `tag ${tg.level}`;
      span.textContent = tg.text;
      tagRow.appendChild(span);
    }

    info.append(title, reason, tagRow);
    const actBtn = document.createElement('button');
    actBtn.type = 'button';
    actBtn.className = 'act-btn';
    actBtn.textContent = 'Attım →';
    actBtn.addEventListener('click', () => discardTileFromHand(d.tile));
    item.append(rank, tileEl, info, actBtn);
    discardListEl.appendChild(item);
  });

  if (dangerList.length > 0) {
    const warnTitle = document.createElement('div');
    warnTitle.className = 'hint-text';
    warnTitle.style.cssText = 'color:#fca5a5;font-weight:700;margin-top:6px;';
    warnTitle.textContent = 'Sakın Atma — İşlek / Okey Riski:';
    discardListEl.appendChild(warnTitle);

    dangerList.forEach((d) => {
      const item = document.createElement('div');
      item.className = 'discard-item danger';

      const rank = document.createElement('div');
      rank.className = 'discard-rank';
      rank.style.color = '#fca5a5';
      rank.textContent = '!';

      const tileEl = createTileEl(d.tile, okeyDef, { sm: true });

      const info = document.createElement('div');
      info.className = 'discard-info';
      const title = document.createElement('div');
      title.className = 'discard-title';
      title.textContent = d.label;

      const reason = document.createElement('div');
      reason.className = 'discard-reason';
      reason.textContent = d.reasons.slice(0, 2).join(' · ');

      const tagRow = document.createElement('div');
      tagRow.className = 'tag-row';
      for (const tg of d.tags) {
        const span = document.createElement('span');
        span.className = `tag ${tg.level}`;
        span.textContent = tg.text;
        tagRow.appendChild(span);
      }

      info.append(title, reason, tagRow);
      item.append(rank, tileEl, info);
      discardListEl.appendChild(item);
    });
  }

  // Outs
  unseenDeckBadgeEl.textContent = `Bilinmeyen: ${outs.totalUnseen} taş (${outs.unseenWilds} okey)`;
  outsSectionEl.innerHTML = '';

  if (!series.canOpen && outs.seriesOuts.length > 0) {
    const lbl = document.createElement('div');
    lbl.className = 'hint-text';
    lbl.innerHTML = `Tek çekişte <strong>${opts.openThreshold}+ açtıran taşlar</strong> (Toplam şans: <strong>%${outs.seriesHitPct.toFixed(1)}</strong> · ${outs.totalSeriesOutTiles} taş):`;
    outsSectionEl.appendChild(lbl);

    const chips = document.createElement('div');
    chips.className = 'outs-chips';
    for (const o of outs.seriesOuts) {
      const c = document.createElement('div');
      c.className = 'out-chip';
      c.appendChild(createTileEl(o.tile, okeyDef, { sm: true }));
      const txt = document.createElement('div');
      txt.innerHTML = `<strong>${o.newPoints} p</strong><div class="hint-text">${o.left} kaldı · %${o.probPct.toFixed(1)}</div>`;
      c.appendChild(txt);
      chips.appendChild(c);
    }
    outsSectionEl.appendChild(chips);
  } else if (!series.canOpen && outs.upgradeOuts.length > 0) {
    const lbl = document.createElement('div');
    lbl.className = 'hint-text';
    lbl.innerHTML = 'Tek taşta 101 çıkmıyor ama elini en çok büyüten taşlar:';
    outsSectionEl.appendChild(lbl);
    const chips = document.createElement('div');
    chips.className = 'outs-chips';
    for (const o of outs.upgradeOuts) {
      const c = document.createElement('div');
      c.className = 'out-chip';
      c.appendChild(createTileEl(o.tile, okeyDef, { sm: true }));
      const txt = document.createElement('div');
      txt.innerHTML = `<strong>+${o.gain} p</strong><div class="hint-text">${o.left} kaldı · %${o.probPct.toFixed(1)}</div>`;
      c.appendChild(txt);
      chips.appendChild(c);
    }
    outsSectionEl.appendChild(chips);
  }

  if (!pairs.canOpenPairs && outs.pairOuts.length > 0) {
    const lbl = document.createElement('div');
    lbl.className = 'hint-text';
    lbl.style.marginTop = '4px';
    lbl.innerHTML = `Tek çekişte <strong>${opts.pairThreshold}. çifti tamamlayanlar</strong> (%${outs.pairHitPct.toFixed(1)}):`;
    outsSectionEl.appendChild(lbl);
    const chips = document.createElement('div');
    chips.className = 'outs-chips';
    for (const o of outs.pairOuts) {
      const c = document.createElement('div');
      c.className = 'out-chip';
      c.appendChild(createTileEl(o.tile, okeyDef, { sm: true }));
      const txt = document.createElement('div');
      txt.innerHTML = `<strong>${o.newPairs} çift</strong><div class="hint-text">${o.left} kaldı · %${o.probPct.toFixed(1)}</div>`;
      c.appendChild(txt);
      chips.appendChild(c);
    }
    outsSectionEl.appendChild(chips);
  }

  if (outsSectionEl.children.length === 0) {
    outsSectionEl.innerHTML = '<div class="hint-text">Elin zaten açmaya hazır veya ek iyileştirme kalmadı.</div>';
  }

  renderSideResult();
  renderMonteCarlo();
}

// Render Table Tab (Opponent Melds + Seen Matrix)
$('oppMeldType').addEventListener('change', (e) => {
  const isRun = e.target.value === 'run';
  $('oppRunInputs').classList.toggle('hidden', !isRun);
  $('oppSetInputs').classList.toggle('hidden', isRun);
  $('oppColor').classList.toggle('hidden', !isRun);
});

$('addOppMeldBtn').addEventListener('click', () => {
  const color = $('oppColor').value;
  const s = Math.max(1, Math.min(13, Number($('oppStart').value) || 1));
  const e = Math.max(1, Math.min(13, Number($('oppEnd').value) || 3));
  const lo = Math.min(s, e);
  const hi = Math.max(s, e);
  if (hi - lo + 1 < 3) return;
  const tiles = [];
  for (let n = lo; n <= hi; n++) tiles.push({ color, number: n });
  state.opponentMelds.push({
    id: String(Date.now()),
    label: `${COLOR_META[color].short} ${lo}-${hi}`,
    tiles,
  });
  saveState();
  renderTable();
});

$('addOppSetBtn').addEventListener('click', () => {
  const num = Math.max(1, Math.min(13, Number($('oppSetNum').value) || 1));
  const missing = $('oppMissingColor').value;
  const tiles = COLORS.filter((c) => c !== missing).map((c) => ({ color: c, number: num }));
  state.opponentMelds.push({
    id: String(Date.now()),
    label: `${num}'li grup (${COLOR_META[missing].short} yok)`,
    tiles,
  });
  saveState();
  renderTable();
});

$('clearOppMeldsBtn').addEventListener('click', () => {
  state.opponentMelds = [];
  saveState();
  renderTable();
});

$('clearSeenBtn').addEventListener('click', () => {
  state.seenMap = {};
  saveState();
  renderTable();
});

function renderTable() {
  const okeyDef = getOkeyDef(state.indicator);

  // Opponent melds
  oppMeldsListEl.innerHTML = '';
  if (state.opponentMelds.length === 0) {
    oppMeldsListEl.innerHTML = '<div class="hint-text">Henüz eklenmiş rakip per yok.</div>';
  } else {
    state.opponentMelds.forEach((m, idx) => {
      const row = document.createElement('div');
      row.className = 'meld-row';
      const tilesWrap = document.createElement('div');
      tilesWrap.className = 'meld-tiles';
      for (const t of m.tiles) tilesWrap.appendChild(createTileEl(t, okeyDef, { sm: true }));
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'chip-btn danger-ghost';
      rm.textContent = 'Sil';
      rm.addEventListener('click', () => {
        state.opponentMelds.splice(idx, 1);
        saveState();
        renderTable();
      });
      row.append(tilesWrap, rm);
      oppMeldsListEl.appendChild(row);
    });
  }

  // Seen matrix
  let totalSeen = 0;
  Object.values(state.seenMap).forEach((v) => { totalSeen += v; });
  seenCountBadgeEl.textContent = `${totalSeen}`;

  seenMatrixEl.innerHTML = '';
  for (const c of COLORS) {
    const row = document.createElement('div');
    row.className = 'seen-row';
    for (let n = 1; n <= 13; n++) {
      const k = `${c}-${n}`;
      const val = state.seenMap[k] || 0;
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = `seen-cell${val === 1 ? ' s1' : val === 2 ? ' s2' : ''}`;
      cell.style.borderTopColor = COLOR_META[c].hex;
      cell.style.borderTopWidth = '2px';
      cell.innerHTML = `<span>${n}</span>${val > 0 ? `<span class="seen-dot">${val}×</span>` : ''}`;
      cell.addEventListener('click', () => {
        const next = (val + 1) % 3;
        if (next === 0) delete state.seenMap[k];
        else state.seenMap[k] = next;
        saveState();
        renderTable();
      });
      row.appendChild(cell);
    }
    seenMatrixEl.appendChild(row);
  }
}

// Settings
function renderSettings() {
  apiKeyInput.value = state.settings.apiKey || '';
  modelSelect.value = state.settings.model || 'gemini-4-hydrogen';
  cezaliMasaToggle.checked = state.settings.cezaliMasa !== false;
  wrapRuleToggle.checked = !!state.settings.allowWrap1231;
  openThresholdInput.value = state.settings.openThreshold ?? 101;
  pairThresholdInput.value = state.settings.pairThreshold ?? 5;
}

$('saveSettingsBtn').addEventListener('click', () => {
  state.settings.apiKey = apiKeyInput.value.replace(/[\s\u200B-\u200D\uFEFF]/g, '');
  state.settings.model = modelSelect.value;
  apiKeyInput.value = state.settings.apiKey;
  saveState();
  settingsSavedMsg.style.color = '#34d399';
  settingsSavedMsg.textContent = 'Kaydedildi!';
  settingsSavedMsg.classList.remove('hidden');
  setTimeout(() => settingsSavedMsg.classList.add('hidden'), 2000);
});

$('testApiBtn').addEventListener('click', async () => {
  const key = apiKeyInput.value.replace(/[\s\u200B-\u200D\uFEFF]/g, '');
  const model = modelSelect.value;
  state.settings.apiKey = key;
  state.settings.model = model;
  saveState();
  settingsSavedMsg.style.color = '#fde68a';
  settingsSavedMsg.textContent = `Test ediliyor (${model})...`;
  settingsSavedMsg.classList.remove('hidden');
  try {
    const r = await testGeminiConnection(key, model, (msg) => {
      settingsSavedMsg.textContent = msg;
    });
    settingsSavedMsg.style.color = '#34d399';
    const note = r.fellBack ? ` (yedek: ${r.usedModel})` : ` (${r.usedModel})`;
    settingsSavedMsg.textContent = `Bağlantı başarılı!${note}: "${r.reply}"`;
  } catch (err) {
    settingsSavedMsg.style.color = '#fca5a5';
    settingsSavedMsg.textContent = `Hata: ${err?.message || 'Bilinmeyen hata'}`;
  }
});

cezaliMasaToggle.addEventListener('change', () => {
  state.settings.cezaliMasa = cezaliMasaToggle.checked;
  saveState();
});

wrapRuleToggle.addEventListener('change', () => {
  state.settings.allowWrap1231 = wrapRuleToggle.checked;
  saveState();
});
openThresholdInput.addEventListener('change', () => {
  state.settings.openThreshold = Math.max(51, Math.min(150, Number(openThresholdInput.value) || 101));
  saveState();
});
pairThresholdInput.addEventListener('change', () => {
  state.settings.pairThreshold = Math.max(3, Math.min(7, Number(pairThresholdInput.value) || 5));
  saveState();
});

$('resetAllBtn').addEventListener('click', () => {
  state.hand = [];
  state.seenMap = {};
  state.opponentMelds = [];
  state.alreadyOpened = false;
  state.turnNumber = 1;
  undoStack = [];
  syncUndoUi();
  lastSideEval = null;
  saveState();
  hideScanStatus();
  renderAll();
  switchTab('rack');
});

function renderAll() {
  renderHeader();
  renderRack();
  renderKeypad();
  renderSettings();
  if (activeTab === 'analyze') renderAnalyze();
  if (activeTab === 'table') renderTable();
}

// Init
buildIndicatorGrid();
renderAll();

// Register Service Worker for offline PWA install
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
