const state = {
  cols: 30,
  rows: 30,
  imageWidth: 0,
  imageHeight: 0,
  presetLongSide: 30,
  pixels: [],
  tool: "pencil",
  color: "#111827",
  drawing: false,
  zoom: 1,
  imagePalette: [],
  guideAssignments: [],
  guideLegend: [],
  guideEnabled: false,
  lastPaintedIndex: -1,
  renderCellPx: 16,
  adminUnlocked: false,
  undoStack: [],
  redoStack: [],
  currentStrokeChanges: null,
  brushSize: 0,
  colorResolution: "full",
  compareActive: false,
  referenceSampleCache: null,
  guideProgressFrame: 0,
  quantizationPaletteCache: null,
  quantizationPixelsVersion: 0,
  isDirty: false,
};

const $ = (id) => document.getElementById(id);

const grid = $("pixelGrid");
const gridCtx = grid.getContext("2d", { alpha: true });
const gridOverlay = $("gridOverlay");
const gridOverlayCtx = gridOverlay.getContext("2d", { alpha: true });
const referenceImage = $("referenceImage");
const colorPicker = $("colorPicker");
const floatingPalettePicker = $("floatingPalettePicker");
const statusText = $("statusText");
const cursorInfo = $("cursorInfo");

// Static-site convenience lock only; this is not intended as secure authentication.
const ADMIN_ACCESS_CODE = "052502";
const REMINDER_DISMISSED_KEY = "csec303_save_reminder_dismissed";
const MAX_UNDO_STEPS = 20;
const ZOOM_APPLY_INTERVAL_MS = 48;
let zoomApplyTimer = 0;
let zoomSettleTimer = 0;
let pendingZoomRecenter = false;
let lastZoomApplyAt = 0;

function nextPaint() {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

function showProcessingOverlay(title = "Processing…", detail = "Please wait a moment.") {
  const overlay = $("processingOverlay");
  if (!overlay) return;
  $("processingTitle").textContent = title;
  $("processingDetail").textContent = detail;
  overlay.hidden = false;
}

function updateProcessingOverlay(title, detail) {
  if ($("processingTitle") && title) $("processingTitle").textContent = title;
  if ($("processingDetail") && detail) $("processingDetail").textContent = detail;
}

function hideProcessingOverlay() {
  const overlay = $("processingOverlay");
  if (overlay) overlay.hidden = true;
}

function showZoomBusy() {
  const indicator = $("zoomBusyIndicator");
  if (!indicator) return;
  indicator.textContent = state.zoom >= 3
    ? "Updating zoom… high zoom may take a moment"
    : "Updating zoom…";
  indicator.hidden = false;
  clearTimeout(zoomSettleTimer);
  zoomSettleTimer = window.setTimeout(() => {
    indicator.hidden = true;
  }, 260);
}

function scheduleZoomApply(options = {}) {
  pendingZoomRecenter = pendingZoomRecenter || Boolean(options.recenter);
  showZoomBusy();
  if (zoomApplyTimer) return;

  const elapsed = performance.now() - lastZoomApplyAt;
  const delay = Math.max(0, ZOOM_APPLY_INTERVAL_MS - elapsed);
  zoomApplyTimer = window.setTimeout(() => {
    zoomApplyTimer = 0;
    requestAnimationFrame(() => {
      const recenter = pendingZoomRecenter;
      pendingZoomRecenter = false;
      applyZoom({ recenter });
      lastZoomApplyAt = performance.now();
    });
  }, delay);
}
const AUTOSAVE_INTERVAL_MS = 25000;
const MIN_BRUSH_SIZE = 0;
const MAX_BRUSH_SIZE = 3;
const MOBILE_ADVISORY_DISMISSED_KEY = "csec303_mobile_advisory_dismissed";

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function hexToRgb(hex) {
  const clean = hex.replace("#", "");
  const value = parseInt(clean, 16);
  return {
    r: (value >> 16) & 255,
    g: (value >> 8) & 255,
    b: value & 255,
  };
}

function rgbToHex(r, g, b) {
  return "#" + [r, g, b]
    .map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0"))
    .join("");
}

function colorDistance(a, b) {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function isDarkColor(hex) {
  const { r, g, b } = hexToRgb(hex);
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance < 145;
}

function extractImagePalette(image, maxColors = 10) {
  const maxSampleSide = 96;
  const scale = Math.min(1, maxSampleSide / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, width, height);

  const data = ctx.getImageData(0, 0, width, height).data;
  const buckets = new Map();
  const quantize = 24;
  let sampledPixels = 0;

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;

    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const qr = Math.min(255, Math.round(r / quantize) * quantize);
    const qg = Math.min(255, Math.round(g / quantize) * quantize);
    const qb = Math.min(255, Math.round(b / quantize) * quantize);
    const key = `${qr},${qg},${qb}`;

    const bucket = buckets.get(key) || { count: 0, r: 0, g: 0, b: 0 };
    bucket.count += 1;
    bucket.r += r;
    bucket.g += g;
    bucket.b += b;
    buckets.set(key, bucket);
    sampledPixels += 1;
  }

  const candidates = [...buckets.values()]
    .sort((a, b) => b.count - a.count)
    .map((bucket) => ({
      r: Math.round(bucket.r / bucket.count),
      g: Math.round(bucket.g / bucket.count),
      b: Math.round(bucket.b / bucket.count),
      count: bucket.count,
    }));

  const palette = [];
  const minDistance = 34;

  for (const candidate of candidates) {
    if (palette.every((existing) => colorDistance(candidate, existing) >= minDistance)) {
      palette.push(candidate);
    }
    if (palette.length >= maxColors) break;
  }

  for (const candidate of candidates) {
    if (palette.length >= maxColors) break;
    if (!palette.includes(candidate)) palette.push(candidate);
  }

  return palette.slice(0, maxColors).map((color) => ({
    ...color,
    hex: rgbToHex(color.r, color.g, color.b),
    share: sampledPixels ? color.count / sampledPixels : 0,
  }));
}

function renderImagePalette(colors) {
  const wrap = $("imagePaletteWrap");
  const paletteNode = $("imagePalette");
  paletteNode.innerHTML = "";
  state.imagePalette = colors;

  if (!colors.length) {
    wrap.hidden = true;
    return;
  }

  colors.forEach((color, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "image-swatch";
    button.style.setProperty("--swatch", color.hex);
    button.dataset.color = color.hex;
    const percent = Math.max(1, Math.round(color.share * 100));
    button.title = `${color.hex.toUpperCase()} · approximately ${percent}% of sampled pixels`;
    button.setAttribute("aria-label", `Image palette color ${index + 1}: ${color.hex.toUpperCase()}`);
    button.addEventListener("click", () => {
      state.color = color.hex;
      updateColorReadout();
      statusText.textContent = `Selected ${color.hex.toUpperCase()} from the image palette.`;
    });
    paletteNode.appendChild(button);
  });

  wrap.hidden = false;
}

function updateImagePalette() {
  if (!referenceImage.naturalWidth || !referenceImage.naturalHeight) {
    renderImagePalette([]);
    return;
  }

  try {
    renderImagePalette(extractImagePalette(referenceImage, 10));
    refreshFloatingPaletteFromImage();
  } catch (error) {
    console.warn("Could not extract image palette:", error);
    renderImagePalette([]);
    refreshFloatingPaletteFromImage();
  }
}

function nearestPaletteColorIndex(rgb, palette) {
  let bestIndex = 0;
  let bestDistance = Infinity;

  for (let i = 0; i < palette.length; i++) {
    const distance = colorDistance(rgb, palette[i]);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = i;
    }
  }

  return bestIndex;
}

function renderGuideLegend(legend) {
  const wrap = $("guideLegendWrap");
  const legendNode = $("guideLegend");
  const meta = $("guideLegendMeta");
  legendNode.innerHTML = "";
  state.guideLegend = legend;

  if (!legend.length) {
    wrap.hidden = true;
    meta.textContent = "0 colors used";
    updateGuideButtonState();
    updateGuideProgress();
    refreshFloatingPaletteFromImage();
    return;
  }

  meta.textContent = `${legend.length} colors used`;

  legend.forEach((entry) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "guide-chip";
    button.dataset.color = entry.hex;
    button.innerHTML = `
      <span class="guide-chip-number">${entry.number}</span>
      <span class="guide-chip-swatch" style="--swatch:${entry.hex}"></span>
      <span class="guide-chip-label">
        <strong>${entry.hex.toUpperCase()}</strong>
        <span>${entry.count} cell${entry.count === 1 ? "" : "s"}</span>
      </span>
      <kbd class="guide-chip-key">${shortcutDigitForNumber(entry.number)}</kbd>
    `;
    button.title = `${shortcutDigitForNumber(entry.number)} · Guide ${entry.number} · ${entry.hex.toUpperCase()} · ${entry.count} cell${entry.count === 1 ? "" : "s"}`;
    button.addEventListener("click", () => {
      state.color = entry.hex;
      updateColorReadout();
      statusText.textContent = `Guide color ${entry.number} selected: ${entry.hex.toUpperCase()}`;
    });
    legendNode.appendChild(button);
  });

  wrap.hidden = false;
  updateGuideButtonState();
  updateGuideProgress();
  refreshFloatingPaletteFromImage();
}

// Number keys 1–9 and 0 select guide colors when available. By default,
// 1–8 fall back to the visible quick palette colors.
document.addEventListener("keydown", (event) => {
  if (isTypingTarget(event.target) || event.ctrlKey || event.metaKey || event.altKey) return;

  const keyNumber = numberFromShortcutKey(event.key);
  if (!keyNumber) return;

  const guideEntry = state.guideLegend.find((item) => item.number === keyNumber);
  if (guideEntry) {
    event.preventDefault();
    event.stopPropagation();
    state.color = guideEntry.hex;
    updateColorReadout();
    statusText.textContent = `${shortcutDigitForNumber(keyNumber)} · Guide color ${keyNumber} selected: ${guideEntry.hex.toUpperCase()}`;
    return;
  }

  if (keyNumber >= 1 && keyNumber <= floatingPaletteColors.length && floatingPaletteColors[keyNumber - 1]) {
    event.preventDefault();
    event.stopPropagation();
    state.color = floatingPaletteColors[keyNumber - 1];
    updateColorReadout();
    statusText.textContent = `${shortcutDigitForNumber(keyNumber)} · Quick color selected: ${state.color.toUpperCase()}`;
  }
}, true);

function updateGuideButtonState() {
  const hasGuide = state.guideAssignments.length === state.pixels.length && state.pixels.length > 0;
  const toggleBtn = $("toggleGuideBtn");
  toggleBtn.disabled = !hasGuide;
  toggleBtn.textContent = state.guideEnabled ? "Hide Guide" : "Show Guide";
}

function getReferenceSampleData() {
  if (!state.imageWidth || !state.imageHeight) return null;

  const canvas = document.createElement("canvas");
  canvas.width = state.cols;
  canvas.height = state.rows;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;

  // Sample the entire image into the matrix. No cropping is performed.
  ctx.drawImage(
    referenceImage,
    0,
    0,
    state.imageWidth,
    state.imageHeight,
    0,
    0,
    state.cols,
    state.rows
  );

  return ctx.getImageData(0, 0, state.cols, state.rows).data;
}


function autoGeneratePixelArtFromReference() {
  if (!state.adminUnlocked) {
    statusText.textContent = "Admin Mode must be unlocked first.";
    return;
  }

  if (!referenceImage.src || !state.imageWidth || !state.imageHeight) {
    statusText.textContent = "Upload a reference image before using Auto Generate.";
    return;
  }

  if (state.pixels.some(Boolean) && !confirm("Auto Generate will replace the current pixel art. Continue?")) {
    return;
  }

  pushUndoSnapshot();
  const data = getReferenceSampleData();
  if (!data) return;

  const generated = new Array(state.cols * state.rows).fill(null);
  for (let pixelIndex = 0, i = 0; i < data.length; pixelIndex++, i += 4) {
    if (data[i + 3] < 128) {
      generated[pixelIndex] = null;
      continue;
    }
    generated[pixelIndex] = rgbToHex(data[i], data[i + 1], data[i + 2]);
  }

  state.pixels = generated;
  state.quantizationPixelsVersion += 1;
  state.quantizationPaletteCache = null;
  state.guideAssignments = [];
  state.guideLegend = [];
  state.guideEnabled = false;
  renderGuideLegend([]);

  // Hide the reference after generation so the resulting pixel art is immediately visible.
  $("showReference").checked = false;
  referenceImage.style.display = "none";

  renderEditor();
  updatePreviews();
  statusText.textContent = `Admin Auto Generate complete · ${state.cols} × ${state.rows} pixel art created from the full reference image.`;
}

function generateColorByNumberGuide() {
  if (!referenceImage.src || !state.imagePalette.length) {
    statusText.textContent = "Upload an image first so the guide can be generated.";
    return;
  }

  const data = getReferenceSampleData();
  if (!data) return;

  const palette = state.imagePalette;
  const countsByPaletteIndex = new Map();
  const rawAssignments = new Array(state.cols * state.rows);

  for (let pixelIndex = 0, i = 0; i < data.length; pixelIndex++, i += 4) {
    if (data[i + 3] < 128) {
      rawAssignments[pixelIndex] = null;
      continue;
    }

    const rgb = { r: data[i], g: data[i + 1], b: data[i + 2] };
    const paletteIndex = nearestPaletteColorIndex(rgb, palette);
    rawAssignments[pixelIndex] = paletteIndex;
    countsByPaletteIndex.set(paletteIndex, (countsByPaletteIndex.get(paletteIndex) || 0) + 1);
  }

  const used = [...countsByPaletteIndex.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([paletteIndex, count], position) => ({
      paletteIndex,
      count,
      number: position + 1,
      hex: palette[paletteIndex].hex,
    }));

  const numberByPaletteIndex = new Map(used.map((entry) => [entry.paletteIndex, entry.number]));
  state.guideAssignments = rawAssignments.map((paletteIndex) => {
    if (paletteIndex === null || paletteIndex === undefined) return null;
    const hex = palette[paletteIndex].hex;
    return {
      paletteIndex,
      number: numberByPaletteIndex.get(paletteIndex),
      hex,
      dark: isDarkColor(hex),
    };
  });

  state.guideEnabled = true;
  renderGuideLegend(used);
  renderEditor();
  updateGuideProgress();
  setDirty(true);
  statusText.textContent = `Color-by-number guide ready · ${used.length} colors mapped across ${(state.cols * state.rows).toLocaleString()} cells.`;
}


function currentProjectTitle() {
  return `${state.isDirty ? "• " : ""}CSEC.303 | Pixel Art Creator`;
}

function setDirty(value = true) {
  state.isDirty = Boolean(value);
  document.title = currentProjectTitle();
}

function updateUndoButtonState() {
  const undoBtn = $("undoBtn");
  const redoBtn = $("redoBtn");
  if (undoBtn) undoBtn.disabled = state.undoStack.length === 0;
  if (redoBtn) redoBtn.disabled = state.redoStack.length === 0;
}

function snapshotProjectForUndo() {
  return {
    cols: state.cols,
    rows: state.rows,
    presetLongSide: state.presetLongSide,
    pixels: [...state.pixels],
    guideAssignments: clonePlain(state.guideAssignments),
    guideLegend: clonePlain(state.guideLegend),
    guideEnabled: state.guideEnabled,
  };
}

function pushUndoAction(action, clearRedo = true) {
  state.undoStack.push(action);
  if (state.undoStack.length > MAX_UNDO_STEPS) state.undoStack.shift();
  if (clearRedo) state.redoStack = [];
  updateUndoButtonState();
}

function pushUndoSnapshot() {
  pushUndoAction({ type: "snapshot", snapshot: snapshotProjectForUndo() });
}

function updateImageInfoForCurrentState(prefix = "") {
  if (state.imageWidth && state.imageHeight) {
    const orientation = state.imageWidth === state.imageHeight ? "Square" : (state.imageWidth > state.imageHeight ? "Landscape" : "Portrait");
    $("imageInfo").textContent = `${prefix}${orientation} · ${state.imageWidth} × ${state.imageHeight} image → ${state.cols} × ${state.rows} pixels`;
  } else {
    $("imageInfo").textContent = `${prefix}${state.cols} × ${state.rows} pixels`;
  }
}

function restoreUndoSnapshot(snapshot) {
  state.cols = snapshot.cols;
  state.rows = snapshot.rows;
  state.presetLongSide = clamp(Number(snapshot.presetLongSide) || state.presetLongSide || 30, 4, 200);
  state.pixels = snapshot.pixels.map((pixel) => typeof pixel === "string" ? pixel : null);
  state.guideAssignments = Array.isArray(snapshot.guideAssignments) ? clonePlain(snapshot.guideAssignments) : [];
  state.guideLegend = Array.isArray(snapshot.guideLegend) ? clonePlain(snapshot.guideLegend) : [];
  state.guideEnabled = Boolean(snapshot.guideEnabled && state.guideAssignments.length === state.pixels.length);

  $("gridCols").value = state.cols;
  $("gridRows").value = state.rows;
  $("simplePresetBtn").classList.toggle("active", state.presetLongSide === 30);
  $("largePresetBtn").classList.toggle("active", state.presetLongSide === 60);

  if (state.imageWidth && state.imageHeight) {
    $("pixelStage").style.aspectRatio = `${state.imageWidth} / ${state.imageHeight}`;
  } else {
    $("pixelStage").style.aspectRatio = `${state.cols} / ${state.rows}`;
  }

  state.quantizationPixelsVersion += 1;
  state.quantizationPaletteCache = null;
  invalidateReferenceSampleCache();
  configureEditorCanvas();
  updateMatrixInfo();
  updateImageStats();
  updateImageInfoForCurrentState();
  renderGuideLegend(state.guideLegend);
  updateGuideButtonState();
  updateGuideProgress();
  renderEditor();
  updatePreviews();
  applyZoom();
  requestAnimationFrame(() => centerCanvasView(false));
}

function inverseHistoryAction(action) {
  if (action?.type === "cells" && Array.isArray(action.changes)) {
    return {
      type: "cells",
      changes: action.changes.map((change) => ({
        index: change.index,
        previousColor: Number.isInteger(change.index) && change.index >= 0 && change.index < state.pixels.length
          ? (state.pixels[change.index] ?? null)
          : null,
      })),
    };
  }
  return { type: "snapshot", snapshot: snapshotProjectForUndo() };
}

function applyHistoryAction(action) {
  if (action?.type === "cells" && Array.isArray(action.changes)) {
    for (const change of action.changes) {
      if (!Number.isInteger(change.index) || change.index < 0 || change.index >= state.pixels.length) continue;
      state.pixels[change.index] = change.previousColor ?? null;
    }
    state.quantizationPixelsVersion += 1;
    state.quantizationPaletteCache = null;
    renderEditor();
    updatePreviews();
    scheduleGuideProgressUpdate();
    return action.changes.length;
  }

  const snapshot = action?.type === "snapshot" ? action.snapshot : action;
  restoreUndoSnapshot(snapshot);
  scheduleGuideProgressUpdate();
  return 0;
}

function undoLastChange() {
  if (!state.undoStack.length) {
    statusText.textContent = "Nothing to undo yet.";
    return;
  }
  const action = state.undoStack.pop();
  const inverse = inverseHistoryAction(action);
  const count = applyHistoryAction(action);
  state.redoStack.push(inverse);
  if (state.redoStack.length > MAX_UNDO_STEPS) state.redoStack.shift();
  updateUndoButtonState();
  setDirty(true);
  statusText.textContent = count ? `Undid the last action · ${count} cell${count === 1 ? "" : "s"} restored.` : "Undid the last change.";
}

function redoLastChange() {
  if (!state.redoStack.length) {
    statusText.textContent = "Nothing to redo yet.";
    return;
  }
  const action = state.redoStack.pop();
  const inverse = inverseHistoryAction(action);
  const count = applyHistoryAction(action);
  pushUndoAction(inverse, false);
  setDirty(true);
  statusText.textContent = count ? `Redid the last action · ${count} cell${count === 1 ? "" : "s"} restored.` : "Redid the last change.";
}

function showSaveReminder() {
  const reminder = $("saveReminder");
  if (!reminder) return;

  try {
    if (sessionStorage.getItem(REMINDER_DISMISSED_KEY) === "1") {
      reminder.hidden = true;
      return;
    }
  } catch (error) {}

  reminder.hidden = false;
}

function syncTopbarHeightVar() {
  const topbar = document.querySelector(".topbar");
  if (!topbar) return;
  document.documentElement.style.setProperty("--topbar-height-dynamic", `${Math.round(topbar.getBoundingClientRect().height)}px`);
}

function shouldShowMobileAdvisory() {
  const narrowViewport = window.innerWidth <= 1024;
  const touchDevice = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
  return narrowViewport || touchDevice;
}

function updateMobileAdvisory() {
  const advisory = $("mobileAdvisory");
  if (!advisory) return;

  syncTopbarHeightVar();

  let dismissed = false;
  try {
    dismissed = localStorage.getItem(MOBILE_ADVISORY_DISMISSED_KEY) === "1";
  } catch (error) {}

  advisory.hidden = dismissed || !shouldShowMobileAdvisory();
}

function dismissMobileAdvisory() {
  const advisory = $("mobileAdvisory");
  if (advisory) advisory.hidden = true;
  try {
    localStorage.setItem(MOBILE_ADVISORY_DISMISSED_KEY, "1");
  } catch (error) {}
}

function dismissSaveReminder() {
  const reminder = $("saveReminder");
  if (reminder) reminder.hidden = true;
  try {
    sessionStorage.setItem(REMINDER_DISMISSED_KEY, "1");
  } catch (error) {}
}

function updateGuideProgress() {
  const wrap = $("guideProgressWrap");
  if (!wrap) return;
  const assignments = state.guideAssignments;
  const total = assignments.reduce((count, item) => count + (item ? 1 : 0), 0);
  if (!total) {
    wrap.hidden = true;
    return;
  }
  let complete = 0;
  for (let i = 0; i < assignments.length; i++) {
    if (assignments[i] && guideIsComplete(i)) complete += 1;
  }
  const percent = Math.round((complete / total) * 1000) / 10;
  wrap.hidden = false;
  $("guideProgressText").textContent = `${complete.toLocaleString()} / ${total.toLocaleString()} · ${percent}%`;
  $("guideProgressBar").style.width = `${percent}%`;
}

function scheduleGuideProgressUpdate() {
  if (state.guideProgressFrame) return;
  state.guideProgressFrame = requestAnimationFrame(() => {
    state.guideProgressFrame = 0;
    updateGuideProgress();
  });
}

function updateImageStats() {
  const artPixels = state.cols * state.rows;
  $("pixelArtDimensionsInfo").textContent = `${state.cols} × ${state.rows}`;
  $("pixelArtPixelsInfo").textContent = `${artPixels.toLocaleString()} pixels`;

  if (state.imageWidth && state.imageHeight) {
    const originalPixels = state.imageWidth * state.imageHeight;
    $("originalDimensionsInfo").textContent = `${state.imageWidth} × ${state.imageHeight}`;
    $("originalPixelsInfo").textContent = `${originalPixels.toLocaleString()} pixels`;
    const reduction = Math.max(0, (1 - artPixels / originalPixels) * 100);
    $("samplingReductionInfo").textContent = `${reduction.toFixed(2)}% fewer pixels`;
  } else {
    $("originalDimensionsInfo").textContent = "—";
    $("originalPixelsInfo").textContent = "No reference image";
    $("samplingReductionInfo").textContent = "—";
  }
}

function invalidateReferenceSampleCache() {
  state.referenceSampleCache = null;
}

function getCachedReferenceSampleData() {
  if (!state.imageWidth || !state.imageHeight || !referenceImage.src) return null;
  const key = `${state.cols}x${state.rows}:${state.imageWidth}x${state.imageHeight}:${referenceImage.src.length}`;
  if (state.referenceSampleCache?.key === key) return state.referenceSampleCache.data;
  const data = getReferenceSampleData();
  state.referenceSampleCache = { key, data };
  return data;
}

function getReferenceHexAt(index) {
  const data = getCachedReferenceSampleData();
  if (!data) return null;
  const i = index * 4;
  if (data[i + 3] < 128) return null;
  return rgbToHex(data[i], data[i + 1], data[i + 2]);
}

function updatePixelInspector(cell) {
  if (!cell) {
    cursorInfo.textContent = "Pixel: —";
    return;
  }
  const painted = state.pixels[cell.index];
  const hex = painted || getReferenceHexAt(cell.index);
  if (!hex) {
    cursorInfo.textContent = `Pixel (${cell.x}, ${cell.y}) · Blank`;
    return;
  }
  const { r, g, b } = hexToRgb(hex);
  const gray = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
  const source = painted ? "" : "Ref ";
  const displayed = painted ? displayColorForPixel(hex) : hex;
  const quantized = painted && displayed && displayed.toLowerCase() !== hex.toLowerCase() ? ` · Display ${displayed.toUpperCase()}` : "";
  cursorInfo.textContent = `Pixel (${cell.x}, ${cell.y}) · ${source}${hex.toUpperCase()} · RGB ${r}, ${g}, ${b} · Gray ${gray}${quantized}`;
}

function collectQuantizationPalette(maxColors) {
  const counts = new Map();
  for (const hex of state.pixels) {
    if (!hex) continue;
    const { r, g, b } = hexToRgb(hex);
    const step = 24;
    const qr = clamp(Math.round(r / step) * step, 0, 255);
    const qg = clamp(Math.round(g / step) * step, 0, 255);
    const qb = clamp(Math.round(b / step) * step, 0, 255);
    const key = `${qr},${qg},${qb}`;
    const item = counts.get(key) || { count: 0, r: 0, g: 0, b: 0 };
    item.count += 1; item.r += r; item.g += g; item.b += b;
    counts.set(key, item);
  }
  const candidates = [...counts.values()].sort((a,b)=>b.count-a.count).map((item)=>({
    r: Math.round(item.r/item.count), g: Math.round(item.g/item.count), b: Math.round(item.b/item.count), count:item.count,
  }));
  if (!candidates.length) return [];
  const palette=[];
  for (const candidate of candidates) {
    if (palette.length >= maxColors) break;
    if (!palette.length || palette.every((p)=>colorDistance(candidate,p) >= 18)) palette.push(candidate);
  }
  for (const candidate of candidates) {
    if (palette.length >= maxColors) break;
    if (!palette.includes(candidate)) palette.push(candidate);
  }
  return palette.map((p)=>({ ...p, hex: rgbToHex(p.r,p.g,p.b) }));
}

function getQuantizationPalette() {
  const maxColors = Number(state.colorResolution);
  if (!Number.isFinite(maxColors)) return null;
  const key = `${maxColors}:${state.quantizationPixelsVersion}`;
  if (state.quantizationPaletteCache?.key === key) return state.quantizationPaletteCache.palette;
  const palette = collectQuantizationPalette(maxColors);
  state.quantizationPaletteCache = { key, palette };
  return palette;
}

function displayColorForPixel(hex) {
  if (!hex || state.colorResolution === "full") return hex;
  const palette = getQuantizationPalette();
  if (!palette?.length) return hex;
  const rgb = hexToRgb(hex);
  const nearest = nearestPaletteColorIndex(rgb, palette);
  return palette[nearest]?.hex || hex;
}

function startOriginalCompare() {
  if (state.compareActive || !referenceImage.src) return;
  state.compareActive = true;
  $("pixelStage").classList.add("compare-original");
  statusText.textContent = "Original reference preview · release Space to return to pixel art.";
}

function stopOriginalCompare() {
  if (!state.compareActive) return;
  state.compareActive = false;
  $("pixelStage").classList.remove("compare-original");
  statusText.textContent = "Pixel art view restored.";
}

const DEFAULT_FLOATING_PALETTE = ["#000000", "#ffffff", "#ef4444", "#22c55e", "#3b82f6", "#eab308", "#a855f7", "#f97316"];
let floatingPaletteColors = [...DEFAULT_FLOATING_PALETTE];

function shufflePalette(values) {
  const copy = [...values];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function renderFloatingPalette(colors, sourceLabel = "Quick Palette", maxColors = 8) {
  const container = $("floatingPaletteColors");
  const label = $("floatingPaletteLabel");
  if (!container || !label) return;

  const normalized = colors
    .map((item) => typeof item === "string" ? item : item?.hex)
    .filter((hex) => /^#[0-9a-f]{6}$/i.test(hex || ""))
    .slice(0, maxColors);

  floatingPaletteColors = normalized.length ? normalized : [...DEFAULT_FLOATING_PALETTE];
  label.textContent = sourceLabel;
  container.innerHTML = "";

  floatingPaletteColors.forEach((hex, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "floating-palette-swatch";
    button.style.setProperty("--swatch", hex);
    button.dataset.color = hex;
    button.title = `${shortcutDigitForNumber(index + 1)} · ${hex.toUpperCase()}`;
    button.setAttribute("aria-label", `Palette color ${index + 1}: ${hex.toUpperCase()}`);
    button.innerHTML = `<kbd>${shortcutDigitForNumber(index + 1)}</kbd>`;
    button.addEventListener("click", () => {
      state.color = hex;
      updateColorReadout();
      statusText.textContent = `Palette color selected: ${hex.toUpperCase()}`;
    });
    container.appendChild(button);
  });
  syncFloatingPaletteSelection();
}

function syncFloatingPaletteSelection() {
  document.querySelectorAll(".floating-palette-swatch").forEach((button) => {
    button.classList.toggle("active", button.dataset.color?.toLowerCase() === state.color.toLowerCase());
  });
}

function refreshFloatingPaletteFromImage() {
  if (state.guideLegend.length) {
    const orderedGuideColors = [...state.guideLegend]
      .sort((a, b) => a.number - b.number)
      .map((entry) => entry.hex);
    renderFloatingPalette(orderedGuideColors, "Guide Palette", 10);
  } else if (state.imagePalette.length) {
    renderFloatingPalette(shufflePalette(state.imagePalette.map((color) => color.hex)), "Image Palette", 8);
  } else {
    renderFloatingPalette(DEFAULT_FLOATING_PALETTE, "Quick Palette", 8);
  }
}

function updateColorReadout() {
  const { r, g, b } = hexToRgb(state.color);
  const hex = state.color.toUpperCase();
  $("hexValue").textContent = hex;
  $("rgbValue").textContent = `${r}, ${g}, ${b}`;
  colorPicker.value = state.color;
  if (floatingPalettePicker) floatingPalettePicker.value = state.color;
  syncFloatingPaletteSelection();
}

function updateBrushUi() {
  const label = $("brushSizeValue");
  if (label) label.textContent = state.brushSize === 0 ? "1 px" : `R${state.brushSize}`;
  const decreaseBtn = $("brushDecreaseBtn");
  const increaseBtn = $("brushIncreaseBtn");
  if (decreaseBtn) decreaseBtn.disabled = state.brushSize <= MIN_BRUSH_SIZE;
  if (increaseBtn) increaseBtn.disabled = state.brushSize >= MAX_BRUSH_SIZE;
}

function setBrushSize(nextSize, announce = true) {
  const numeric = Number(nextSize);
  const size = clamp(Math.round(Number.isFinite(numeric) ? numeric : 0), MIN_BRUSH_SIZE, MAX_BRUSH_SIZE);
  if (size === state.brushSize) return;
  state.brushSize = size;
  updateBrushUi();
  if (announce) {
    statusText.textContent = state.brushSize === 0 ? "Brush set to a single pixel." : `Circular brush radius set to ${state.brushSize}.`;
  }
}

function setTool(tool, announce = true) {
  const allowed = new Set(["pencil", "eraser", "picker", "bucket"]);
  if (!allowed.has(tool)) return;
  state.tool = tool;
  updateToolSelection();
  if (announce) {
    const labels = {
      pencil: "Pencil",
      eraser: "Eraser",
      picker: "Pick",
      bucket: "Fill",
    };
    statusText.textContent = `${labels[tool]} tool selected.`;
  }
}

function cellsForBrush(centerX, centerY) {
  const radius = clamp(Math.round(state.brushSize || 0), MIN_BRUSH_SIZE, MAX_BRUSH_SIZE);
  if (radius === 0) {
    return [{ x: centerX, y: centerY, index: centerY * state.cols + centerX }];
  }

  const cells = [];
  const radiusSquared = radius * radius;
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (dx * dx + dy * dy > radiusSquared) continue;
      const x = centerX + dx;
      const y = centerY + dy;
      if (x < 0 || x >= state.cols || y < 0 || y >= state.rows) continue;
      cells.push({ x, y, index: y * state.cols + x });
    }
  }
  return cells;
}

function applyBrushAt(cell, color) {
  if (!cell) return;
  for (const target of cellsForBrush(cell.x, cell.y)) {
    setPixel(target.index, color);
  }
}

function floodFillAt(cell, replacementColor) {
  if (!cell) return 0;
  const targetColor = state.pixels[cell.index] ?? null;
  if (targetColor === replacementColor) return 0;

  const queue = [cell.index];
  const visited = new Uint8Array(state.pixels.length);
  const changes = new Map();

  while (queue.length) {
    const index = queue.pop();
    if (index < 0 || index >= state.pixels.length || visited[index]) continue;
    visited[index] = 1;
    if ((state.pixels[index] ?? null) !== targetColor) continue;

    changes.set(index, state.pixels[index] ?? null);
    state.pixels[index] = replacementColor;
    if (state.colorResolution === "full") updatePreviewPixel(index);

    const x = index % state.cols;
    const y = Math.floor(index / state.cols);
    if (x > 0) queue.push(index - 1);
    if (x < state.cols - 1) queue.push(index + 1);
    if (y > 0) queue.push(index - state.cols);
    if (y < state.rows - 1) queue.push(index + state.cols);
  }

  if (!changes.size) return 0;

  pushUndoAction({
    type: "cells",
    changes: [...changes.entries()].map(([index, previousColor]) => ({ index, previousColor })),
  });
  state.quantizationPixelsVersion += 1;
  state.quantizationPaletteCache = null;
  renderEditor();
  if (state.colorResolution !== "full") updatePreviews();
  scheduleGuideProgressUpdate();
  setDirty(true);
  return changes.size;
}

function updateMatrixInfo() {
  $("matrixLabel").textContent = `${state.cols} × ${state.rows} matrix`;
  $("pixelCountLabel").textContent = `${(state.cols * state.rows).toLocaleString()} pixels`;
}

function calculateAutoGrid(longSide = state.presetLongSide) {
  if (!state.imageWidth || !state.imageHeight) {
    return { cols: longSide, rows: longSide, orientation: "Square" };
  }

  const landscape = state.imageWidth >= state.imageHeight;
  const ratio = state.imageWidth / state.imageHeight;
  let cols;
  let rows;

  if (landscape) {
    cols = longSide;
    rows = Math.max(4, Math.round(longSide / ratio));
  } else {
    rows = longSide;
    cols = Math.max(4, Math.round(longSide * ratio));
  }

  return {
    cols: Math.min(200, cols),
    rows: Math.min(200, rows),
    orientation: state.imageWidth === state.imageHeight ? "Square" : (landscape ? "Landscape" : "Portrait"),
  };
}

function applyAutoPreset(longSide, clearDrawing = true) {
  state.presetLongSide = longSide;
  const auto = calculateAutoGrid(longSide);
  $("gridCols").value = auto.cols;
  $("gridRows").value = auto.rows;

  $("simplePresetBtn").classList.toggle("active", longSide === 30);
  $("largePresetBtn").classList.toggle("active", longSide === 60);

  if (state.imageWidth && state.imageHeight) {
    $("imageInfo").textContent = `${auto.orientation} · ${state.imageWidth} × ${state.imageHeight} image → ${auto.cols} × ${auto.rows} pixels`;
  } else {
    $("imageInfo").textContent = `No image yet · ${auto.cols} × ${auto.rows} pixels`;
  }

  createGrid(!clearDrawing);
}

function chooseEditorRenderCellSize() {
  // Keep the editor backing canvas around 1,400–2,000 px on its long side.
  // This is independent of browser zoom, so zooming does not allocate giant canvases.
  const maxDimension = Math.max(state.cols, state.rows);
  return clamp(Math.floor(1800 / maxDimension), 10, 18);
}

function configureEditorCanvas() {
  state.renderCellPx = chooseEditorRenderCellSize();
  grid.width = state.cols * state.renderCellPx;
  grid.height = state.rows * state.renderCellPx;
  gridOverlay.width = grid.width;
  gridOverlay.height = grid.height;
  gridCtx.imageSmoothingEnabled = false;
  gridOverlayCtx.imageSmoothingEnabled = false;
}

function createGrid(preserve = false) {
  const oldPixels = preserve ? [...state.pixels] : [];
  const oldCols = state.cols;
  const oldRows = state.rows;

  state.cols = clamp(Number($("gridCols").value) || 32, 4, 200);
  state.rows = clamp(Number($("gridRows").value) || 32, 4, 200);
  state.cols = Math.round(state.cols);
  state.rows = Math.round(state.rows);
  $("gridCols").value = state.cols;
  $("gridRows").value = state.rows;

  state.pixels = new Array(state.cols * state.rows).fill(null);

  if (preserve && oldPixels.length) {
    const copyCols = Math.min(oldCols, state.cols);
    const copyRows = Math.min(oldRows, state.rows);
    for (let y = 0; y < copyRows; y++) {
      for (let x = 0; x < copyCols; x++) {
        state.pixels[y * state.cols + x] = oldPixels[y * oldCols + x];
      }
    }
  }

  if (state.imageWidth && state.imageHeight) {
    $("pixelStage").style.aspectRatio = `${state.imageWidth} / ${state.imageHeight}`;
  } else {
    $("pixelStage").style.aspectRatio = `${state.cols} / ${state.rows}`;
  }

  configureEditorCanvas();

  // A guide depends on the matrix resolution. Regenerate it when possible.
  if (state.guideAssignments.length && referenceImage.src && state.imagePalette.length) {
    state.guideAssignments = [];
    state.guideEnabled = false;
    renderGuideLegend([]);
    generateColorByNumberGuide();
  } else {
    state.guideAssignments = [];
    state.guideEnabled = false;
    renderGuideLegend([]);
  }

  invalidateReferenceSampleCache();
  state.quantizationPixelsVersion += 1;
  state.quantizationPaletteCache = null;
  updateMatrixInfo();
  updateImageStats();
  updatePreviews();
  renderEditor();
  updateUndoButtonState();
  setDirty(true);
  statusText.textContent = `Created a ${state.cols} × ${state.rows} pixel matrix.`;
}

function cellRect(index) {
  const x = index % state.cols;
  const y = Math.floor(index / state.cols);
  const size = state.renderCellPx;
  return { x: x * size, y: y * size, w: size, h: size };
}

function guideIsComplete(index) {
  const assignment = state.guideAssignments[index];
  const painted = state.pixels[index];
  return Boolean(assignment && painted && painted.toLowerCase() === assignment.hex.toLowerCase());
}

function drawGuideNumber(index, rect) {
  if (!state.guideEnabled || state.guideAssignments.length !== state.pixels.length) return;
  if (guideIsComplete(index)) return;

  const assignment = state.guideAssignments[index];
  if (!assignment) return;

  const size = state.renderCellPx;
  const fontSize = clamp(Math.floor(size * 0.58), 6, 11);
  gridCtx.save();
  gridCtx.font = `600 ${fontSize}px Montserrat, Arial, sans-serif`;
  gridCtx.textAlign = "center";
  gridCtx.textBaseline = "middle";
  gridCtx.lineWidth = Math.max(1, size * 0.08);
  gridCtx.strokeStyle = assignment.dark ? "rgba(0,0,0,.35)" : "rgba(255,255,255,.65)";
  gridCtx.fillStyle = assignment.dark ? "#ffffff" : "#111827";
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2 + 0.2;
  gridCtx.strokeText(String(assignment.number), cx, cy);
  gridCtx.fillText(String(assignment.number), cx, cy);
  gridCtx.restore();
}

function drawCell(index) {
  const rect = cellRect(index);
  gridCtx.clearRect(rect.x, rect.y, rect.w, rect.h);

  const color = displayColorForPixel(state.pixels[index]);
  if (color) {
    gridCtx.fillStyle = color;
    gridCtx.fillRect(rect.x, rect.y, rect.w, rect.h);
  }

  drawGuideNumber(index, rect);
}

function renderGridLines() {
  gridOverlayCtx.clearRect(0, 0, gridOverlay.width, gridOverlay.height);
  if (!$("showGrid").checked) return;

  const size = state.renderCellPx;
  gridOverlayCtx.save();
  gridOverlayCtx.beginPath();
  gridOverlayCtx.strokeStyle = "rgba(15, 23, 42, .28)";
  gridOverlayCtx.lineWidth = 1;

  for (let x = 0; x <= state.cols; x++) {
    const px = x * size + 0.5;
    gridOverlayCtx.moveTo(px, 0);
    gridOverlayCtx.lineTo(px, gridOverlay.height);
  }

  for (let y = 0; y <= state.rows; y++) {
    const py = y * size + 0.5;
    gridOverlayCtx.moveTo(0, py);
    gridOverlayCtx.lineTo(gridOverlay.width, py);
  }

  gridOverlayCtx.stroke();
  gridOverlayCtx.restore();
}

function renderEditor() {
  gridCtx.clearRect(0, 0, grid.width, grid.height);

  const size = state.renderCellPx;
  for (let index = 0; index < state.pixels.length; index++) {
    const color = displayColorForPixel(state.pixels[index]);
    if (color) {
      const x = (index % state.cols) * size;
      const y = Math.floor(index / state.cols) * size;
      gridCtx.fillStyle = color;
      gridCtx.fillRect(x, y, size, size);
    }
  }

  if (state.guideEnabled && state.guideAssignments.length === state.pixels.length) {
    for (let index = 0; index < state.guideAssignments.length; index++) {
      if (!state.guideAssignments[index] || guideIsComplete(index)) continue;
      drawGuideNumber(index, cellRect(index));
    }
  }

  renderGridLines();
}

function setPixel(index, color) {
  if (index < 0 || index >= state.pixels.length) return;
  if (state.pixels[index] === color) return;

  // During one pointer stroke, remember the color that each cell had before
  // the stroke touched it. Undo then restores every cell from that stroke
  // together, even if the pointer crossed the same cell more than once.
  if (state.drawing && state.currentStrokeChanges instanceof Map && !state.currentStrokeChanges.has(index)) {
    state.currentStrokeChanges.set(index, state.pixels[index]);
  }

  state.pixels[index] = color;
  state.quantizationPixelsVersion += 1;
  state.quantizationPaletteCache = null;
  if (state.colorResolution === "full") {
    drawCell(index);
    updatePreviewPixel(index);
  } else if (state.drawing) {
    // Keep high-resolution drawing responsive while quantization is enabled.
    // During the stroke show the raw edited cell; recompute the reduced palette
    // once on pointer release instead of rebuilding all pixels on every move.
    const rect = cellRect(index);
    gridCtx.clearRect(rect.x, rect.y, rect.w, rect.h);
    if (color) {
      gridCtx.fillStyle = color;
      gridCtx.fillRect(rect.x, rect.y, rect.w, rect.h);
    }
    drawGuideNumber(index, rect);
  } else {
    renderEditor();
    updatePreviews();
  }
  scheduleGuideProgressUpdate();
  setDirty(true);
}

function actOnCell(cell) {
  if (!cell || cell.index < 0 || cell.index >= state.pixels.length) return;

  if (state.tool === "pencil") {
    applyBrushAt(cell, state.color);
  } else if (state.tool === "eraser") {
    applyBrushAt(cell, null);
  } else if (state.tool === "bucket") {
    const changed = floodFillAt(cell, state.color);
    if (changed) {
      statusText.textContent = `Fill bucket applied · ${changed} cell${changed === 1 ? "" : "s"} updated.`;
    }
  } else if (state.tool === "picker") {
    const color = state.pixels[cell.index];
    if (color) {
      state.color = color;
      updateColorReadout();
      statusText.textContent = `Picked ${color.toUpperCase()} from the matrix.`;
    }
  }
}

function pointerToCell(event) {
  const rect = grid.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;

  const x = Math.floor(((event.clientX - rect.left) / rect.width) * state.cols);
  const y = Math.floor(((event.clientY - rect.top) / rect.height) * state.rows);

  if (x < 0 || x >= state.cols || y < 0 || y >= state.rows) return null;
  return { x, y, index: y * state.cols + x };
}

function endHandPan(event = null) {
  if (!state.handPanning) return;

  const activePointerId = state.handPanning.pointerId;
  if (event?.pointerId !== undefined && event.pointerId !== activePointerId) return;

  state.handPanning = null;
  const viewport = $("canvasViewport");
  viewport.classList.remove("hand-pan-active");
  cursorInfo.textContent = "Pixel: —";

  try { grid.releasePointerCapture?.(activePointerId); } catch (error) {}
}

grid.addEventListener("pointerdown", (event) => {
  const viewport = $("canvasViewport");
  viewport.focus({ preventScroll: true });

  if (event.button === 2) {
    event.preventDefault();
    state.handPanning = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startScrollLeft: viewport.scrollLeft,
      startScrollTop: viewport.scrollTop,
    };
    viewport.classList.add("hand-pan-active");
    grid.setPointerCapture?.(event.pointerId);
    statusText.textContent = "Hand pan active · drag with right click to move the canvas.";
    return;
  }

  const cell = pointerToCell(event);
  if (!cell) return;

  event.preventDefault();
  state.lastPaintedIndex = -1;

  if (state.tool === "picker") {
    actOnCell(cell);
    return;
  }

  if (state.tool === "bucket") {
    actOnCell(cell);
    return;
  }

  // One press/drag/release is one undoable painting action.
  state.currentStrokeChanges = new Map();
  state.drawing = true;
  grid.setPointerCapture?.(event.pointerId);
  state.lastPaintedIndex = cell.index;
  actOnCell(cell);
});

grid.addEventListener("pointermove", (event) => {
  if (state.handPanning && event.pointerId === state.handPanning.pointerId) {
    // If the browser reports that the right button is no longer held, stop
    // immediately. This covers releases that happen outside the canvas.
    if ((event.buttons & 2) === 0) {
      endHandPan(event);
      return;
    }

    event.preventDefault();
    const viewport = $("canvasViewport");
    viewport.scrollLeft = state.handPanning.startScrollLeft - (event.clientX - state.handPanning.startX);
    viewport.scrollTop = state.handPanning.startScrollTop - (event.clientY - state.handPanning.startY);
    cursorInfo.textContent = "Hand pan";
    return;
  }

  const cell = pointerToCell(event);
  if (!cell) {
    cursorInfo.textContent = "Pixel: —";
    return;
  }

  updatePixelInspector(cell);

  if (state.drawing && state.tool !== "picker" && state.tool !== "bucket" && cell.index !== state.lastPaintedIndex) {
    state.lastPaintedIndex = cell.index;
    actOnCell(cell);
  }
});

grid.addEventListener("pointerleave", () => {
  cursorInfo.textContent = "Pixel: —";
});
grid.addEventListener("pointercancel", (event) => {
  state.drawing = false;
  state.currentStrokeChanges = null;
  endHandPan(event);
});

$("canvasViewport").addEventListener("contextmenu", (event) => {
  event.preventDefault();
});


window.addEventListener("pointerup", (event) => {
  endHandPan(event);

  if (state.drawing && state.currentStrokeChanges instanceof Map && state.currentStrokeChanges.size) {
    const changes = [...state.currentStrokeChanges.entries()].map(([index, previousColor]) => ({
      index,
      previousColor,
    }));
    pushUndoAction({ type: "cells", changes });
    if (state.colorResolution !== "full") {
      state.drawing = false;
      renderEditor();
      updatePreviews();
    }
  }

  state.drawing = false;
  state.lastPaintedIndex = -1;
  state.currentStrokeChanges = null;
  updateUndoButtonState();
});

// Fallbacks for browsers/platforms that can lose pointerup during native
// right-click handling or when the pointer leaves the window.
window.addEventListener("mouseup", (event) => {
  if (event.button === 2) endHandPan();
});
window.addEventListener("blur", () => endHandPan());

document.querySelectorAll(".tool").forEach((button) => {
  button.addEventListener("click", () => {
    setTool(button.dataset.tool);
  });
});

$("brushDecreaseBtn").addEventListener("click", () => setBrushSize(state.brushSize - 1));
$("brushIncreaseBtn").addEventListener("click", () => setBrushSize(state.brushSize + 1));

colorPicker.addEventListener("input", (event) => {
  state.color = event.target.value;
  updateColorReadout();
});


if (floatingPalettePicker) {
  floatingPalettePicker.addEventListener("input", (event) => {
    state.color = event.target.value;
    updateColorReadout();
    statusText.textContent = `Palette picker selected: ${state.color.toUpperCase()}`;
  });
}

document.querySelectorAll(".swatch").forEach((button) => {
  button.addEventListener("click", () => {
    state.color = button.dataset.color;
    updateColorReadout();
  });
});

["studentNameInput", "studentSectionInput", "activityNameInput"].forEach((id) => {
  $(id)?.addEventListener("input", () => setDirty(true));
});

$("colorResolutionSelect").addEventListener("change", (event) => {
  state.colorResolution = event.target.value;
  state.quantizationPaletteCache = null;
  renderEditor();
  updatePreviews();
  setDirty(true);
  const label = state.colorResolution === "full" ? "Full RGB" : `${state.colorResolution} colors`;
  statusText.textContent = `Color resolution preview: ${label}.`;
});

function centerCanvasView(showMessage = false) {
  const viewport = $("canvasViewport");
  const maxX = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
  const maxY = Math.max(0, viewport.scrollHeight - viewport.clientHeight);

  viewport.scrollTo({
    left: maxX / 2,
    top: maxY / 2,
    behavior: "auto",
  });

  if (showMessage) {
    statusText.textContent = "Canvas view centered.";
  }
}

function isTypingTarget(target) {
  if (!target) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

document.addEventListener("keydown", (event) => {
  if (isTypingTarget(event.target) || event.ctrlKey || event.metaKey || event.altKey) return;

  const key = event.key.toLowerCase();

  if (event.key === " " && referenceImage.src) {
    event.preventDefault();
    startOriginalCompare();
    return;
  }

  if (event.key === "?" || (event.key === "/" && event.shiftKey)) {
    event.preventDefault();
    toggleShortcutHelp();
    return;
  }

  const movement = {
    w: [0, -1],
    a: [-1, 0],
    s: [0, 1],
    d: [1, 0],
  };

  if (key === "r") {
    event.preventDefault();
    centerCanvasView(true);
    return;
  }

  const toolShortcuts = {
    p: "pencil",
    e: "eraser",
    i: "picker",
    b: "bucket",
  };
  if (toolShortcuts[key]) {
    event.preventDefault();
    setTool(toolShortcuts[key]);
    return;
  }

  if (key === "[") {
    event.preventDefault();
    setBrushSize(state.brushSize - 1);
    return;
  }

  if (key === "]") {
    event.preventDefault();
    setBrushSize(state.brushSize + 1);
    return;
  }

  if (!movement[key]) return;

  event.preventDefault();
  const step = event.shiftKey ? 72 : 32;
  const [dx, dy] = movement[key];
  $("canvasViewport").scrollBy({ left: dx * step, top: dy * step, behavior: "auto" });
  statusText.textContent = "Canvas panned with WASD · R centers the view.";
});

$("imageUpload").addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;

  showProcessingOverlay(
    "Loading reference image…",
    file.size > 5 * 1024 * 1024
      ? "This is a larger image. Reading and preparing it may take a few seconds."
      : "Reading the image and preparing the editor."
  );
  statusText.textContent = "Loading reference image…";
  await nextPaint();

  const reader = new FileReader();
  reader.onerror = () => {
    hideProcessingOverlay();
    statusText.textContent = "The image could not be read. Please try another PNG, JPG, or WEBP file.";
    event.target.value = "";
  };

  reader.onload = () => {
    referenceImage.onerror = () => {
      hideProcessingOverlay();
      statusText.textContent = "The image could not be decoded. Please try another image.";
      event.target.value = "";
      referenceImage.onerror = null;
    };

    referenceImage.onload = async () => {
      try {
        updateProcessingOverlay("Analyzing image…", "Detecting dimensions and extracting dominant colors.");
        await nextPaint();

        state.imageWidth = referenceImage.naturalWidth;
        state.imageHeight = referenceImage.naturalHeight;
        invalidateReferenceSampleCache();
        referenceImage.style.display = $("showReference").checked ? "block" : "none";
        updateImagePalette();

        updateProcessingOverlay("Building pixel workspace…", "Preparing the matrix, guide data, and previews.");
        await nextPaint();

        state.guideAssignments = [];
        state.guideEnabled = false;
        renderGuideLegend([]);
        applyAutoPreset(state.presetLongSide, true);
        state.undoStack = [];
        state.redoStack = [];
        updateUndoButtonState();
        const auto = calculateAutoGrid(state.presetLongSide);
        updateImageStats();
        setDirty(true);

        updateProcessingOverlay("Almost ready…", "Centering the canvas and finishing the preview.");
        await nextPaint();
        centerCanvasView(false);
        $("canvasViewport").focus({ preventScroll: true });
        statusText.textContent = `${auto.orientation} image detected · grid set to ${auto.cols} × ${auto.rows}.`;
      } catch (error) {
        console.error(error);
        statusText.textContent = "The image loaded, but the editor could not finish processing it.";
      } finally {
        referenceImage.onload = null;
        referenceImage.onerror = null;
        hideProcessingOverlay();
      }
    };
    referenceImage.src = reader.result;
  };
  reader.readAsDataURL(file);
});

$("opacitySlider").addEventListener("input", (event) => {
  const value = Number(event.target.value);
  $("opacityValue").textContent = `${value}%`;
  referenceImage.style.opacity = value / 100;
  setDirty(true);
});

$("showReference").addEventListener("change", (event) => {
  referenceImage.style.display = event.target.checked && referenceImage.src ? "block" : "none";
  setDirty(true);
});

$("showGrid").addEventListener("change", () => {
  renderGridLines();
  setDirty(true);
});

$("simplePresetBtn").addEventListener("click", () => {
  if (state.pixels.some(Boolean) && !confirm("Switch to Simple mode and clear the current pixel art?")) return;
  if (state.pixels.some(Boolean)) pushUndoSnapshot();
  applyAutoPreset(30, true);
  statusText.textContent = `Simple mode · ${state.cols} × ${state.rows} pixels.`;
});

$("largePresetBtn").addEventListener("click", () => {
  if (state.pixels.some(Boolean) && !confirm("Switch to Large mode and clear the current pixel art?")) return;
  if (state.pixels.some(Boolean)) pushUndoSnapshot();
  applyAutoPreset(60, true);
  statusText.textContent = `Large mode · ${state.cols} × ${state.rows} pixels.`;
});

$("applyGridBtn").addEventListener("click", () => {
  $("simplePresetBtn").classList.remove("active");
  $("largePresetBtn").classList.remove("active");
  $("imageInfo").textContent = "Custom pixel matrix · canvas rendering enabled";

  const hasDrawing = state.pixels.some(Boolean);
  if (hasDrawing) {
    const preserve = confirm("Keep pixels that still fit inside the new matrix?");
    pushUndoSnapshot();
    createGrid(preserve);
  } else {
    createGrid(false);
  }
});

$("resetBtn").addEventListener("click", async () => {
  const hasSessionContent = Boolean(
    state.pixels.some(Boolean) ||
    referenceImage.src ||
    state.guideAssignments.length ||
    $("studentNameInput").value.trim() ||
    $("studentSectionInput").value.trim() ||
    $("activityNameInput").value.trim() !== "Pixel Art"
  );

  if (hasSessionContent && !confirm(
    "Reset the entire workspace and start fresh? This clears the current reference image, pixel art, guides, submission details, and recovery copy. Your manually saved project is not deleted."
  )) return;

  // Reset should behave like a fresh page load, not like a canvas-only clear.
  hideProcessingOverlay();
  clearTimeout(zoomApplyTimer);
  clearTimeout(zoomSettleTimer);
  zoomApplyTimer = 0;
  pendingZoomRecenter = false;
  if ($("zoomBusyIndicator")) $("zoomBusyIndicator").hidden = true;
  endHandPan();
  stopOriginalCompare();
  if (state.guideProgressFrame) {
    cancelAnimationFrame(state.guideProgressFrame);
    state.guideProgressFrame = 0;
  }

  state.cols = 30;
  state.rows = 30;
  state.imageWidth = 0;
  state.imageHeight = 0;
  state.presetLongSide = 30;
  state.pixels = new Array(30 * 30).fill(null);
  state.tool = "pencil";
  state.color = "#111827";
  state.drawing = false;
  state.zoom = 1;
  state.imagePalette = [];
  state.guideAssignments = [];
  state.guideLegend = [];
  state.guideEnabled = false;
  state.lastPaintedIndex = -1;
  state.adminUnlocked = false;
  state.undoStack = [];
  state.redoStack = [];
  state.currentStrokeChanges = null;
  state.brushSize = 0;
  state.colorResolution = "full";
  state.compareActive = false;
  state.referenceSampleCache = null;
  state.quantizationPixelsVersion += 1;
  state.quantizationPaletteCache = null;

  // Remove all reference-image state, including the file input itself.
  referenceImage.onload = null;
  referenceImage.removeAttribute("src");
  referenceImage.style.display = "none";
  referenceImage.style.opacity = "0.45";
  $("imageUpload").value = "";

  // Restore the same control values shown on first load.
  $("gridCols").value = 30;
  $("gridRows").value = 30;
  $("simplePresetBtn").classList.add("active");
  $("largePresetBtn").classList.remove("active");
  $("imageInfo").textContent = "No image yet · defaults to 30 × 30";
  $("opacitySlider").value = 45;
  $("opacityValue").textContent = "45%";
  $("showReference").checked = true;
  $("showGrid").checked = true;
  $("studentNameInput").value = "";
  $("studentSectionInput").value = "";
  $("activityNameInput").value = "Pixel Art";
  $("colorResolutionSelect").value = "full";
  $("pixelStage").style.aspectRatio = "1 / 1";

  renderImagePalette([]);
  renderFloatingPalette(DEFAULT_FLOATING_PALETTE, "Quick Palette");
  renderGuideLegend([]);
  updateGuideButtonState();
  updateGuideProgress();
  updateColorReadout();
  updateToolSelection();
  updateBrushUi();
  updateUndoButtonState();
  updateMatrixInfo();
  updateImageStats();
  syncAdminUi();

  configureEditorCanvas();
  renderEditor();
  updatePreviews();
  applyZoom();

  // Close transient UI just as a newly loaded editor starts closed.
  closeDrawers();
  toggleShortcutHelp(false);
  $("recoveryModal").hidden = true;
  $("exportValidationModal").hidden = true;
  adminModal.hidden = true;
  window.__csecRecoveryProject = null;

  // A reset intentionally discards the unsaved recovery copy, but it leaves
  // the explicit Save/Continue project untouched so students cannot erase a
  // manual save by clicking Reset.
  await deleteProjectByKey(PROJECT_RECOVERY_KEY).catch(() => {});

  $("autosaveStatus").textContent = "Recovery autosave ready";
  cursorInfo.textContent = "Pixel: —";
  statusText.textContent = "Upload a reference image or start drawing.";
  setDirty(false);
  requestAnimationFrame(() => centerCanvasView(false));
});

function splitRgbChannels(hex) {
  const { r, g, b } = hexToRgb(hex);
  return {
    red: { r, g: 0, b: 0 },
    green: { r: 0, g, b: 0 },
    blue: { r: 0, g: 0, b },
  };
}

function addRgbChannels(red, green, blue) {
  return {
    r: Math.min(255, red.r + green.r + blue.r),
    g: Math.min(255, red.g + green.g + blue.g),
    b: Math.min(255, red.b + green.b + blue.b),
  };
}

function representationColor(hex, mode) {
  if (!hex) return null;
  hex = displayColorForPixel(hex);
  const { r, g, b } = hexToRgb(hex);
  const channels = splitRgbChannels(hex);

  if (mode === "color") {
    const combined = addRgbChannels(channels.red, channels.green, channels.blue);
    return rgbToHex(combined.r, combined.g, combined.b);
  }

  if (mode === "mono") {
    const yLum = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
    return rgbToHex(yLum, yLum, yLum);
  }

  if (mode === "red") return rgbToHex(channels.red.r, 0, 0);
  if (mode === "green") return rgbToHex(0, channels.green.g, 0);
  if (mode === "blue") return rgbToHex(0, 0, channels.blue.b);
  return hex;
}

function drawRepresentation(canvas, mode, scale = 5) {
  canvas.width = state.cols * scale;
  canvas.height = state.rows * scale;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = false;

  for (let index = 0; index < state.pixels.length; index++) {
    const fill = representationColor(state.pixels[index], mode);
    if (!fill) continue;
    const x = (index % state.cols) * scale;
    const y = Math.floor(index / state.cols) * scale;
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, scale, scale);
  }
}

function updateSinglePreview(canvas, mode, index, scale = 5) {
  const ctx = canvas.getContext("2d");
  const x = (index % state.cols) * scale;
  const y = Math.floor(index / state.cols) * scale;
  ctx.clearRect(x, y, scale, scale);
  const fill = representationColor(state.pixels[index], mode);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, scale, scale);
  }
}

function updatePreviewPixel(index) {
  if (state.colorResolution !== "full") {
    updatePreviews();
    return;
  }
  updateSinglePreview($("previewColor"), "color", index);
  updateSinglePreview($("previewMono"), "mono", index);
  updateSinglePreview($("previewRed"), "red", index);
  updateSinglePreview($("previewGreen"), "green", index);
  updateSinglePreview($("previewBlue"), "blue", index);
}

function updatePreviews() {
  const previewIds = ["previewColor", "previewMono", "previewRed", "previewGreen", "previewBlue"];
  previewIds.forEach((id) => {
    $(id).style.aspectRatio = `${state.cols} / ${state.rows}`;
  });

  drawRepresentation($("previewColor"), "color");
  drawRepresentation($("previewMono"), "mono");
  drawRepresentation($("previewRed"), "red");
  drawRepresentation($("previewGreen"), "green");
  drawRepresentation($("previewBlue"), "blue");
}

function sanitizeFilePart(value) {
  return String(value || "")
    .trim()
    .replace(/[^a-z0-9._-]+/gi, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);
}

function submissionPrefix() {
  const student = sanitizeFilePart($("studentNameInput")?.value);
  const section = sanitizeFilePart($("studentSectionInput")?.value);
  const activity = sanitizeFilePart($("activityNameInput")?.value);
  if (!student && !section) return "CSEC303_PixelArt";
  return [student, section, activity].filter(Boolean).join("_");
}

function exportImage(mode) {
  const canvas = document.createElement("canvas");
  const scale = Math.max(1, Math.floor(1024 / Math.max(state.cols, state.rows)));
  drawRepresentation(canvas, mode, scale);

  const prefix = submissionPrefix();
  const names = {
    color: `${prefix}_RGB.png`,
    mono: `${prefix}_Monochrome.png`,
    red: `${prefix}_Red_Channel.png`,
    green: `${prefix}_Green_Channel.png`,
    blue: `${prefix}_Blue_Channel.png`,
  };

  canvas.toBlob((blob) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = names[mode];
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, "image/png");
}

document.querySelectorAll("[data-export]").forEach((button) => {
  button.addEventListener("click", () => exportImage(button.dataset.export));
});

function performDownloadAll() {
  const modes = ["color", "mono", "red", "green", "blue"];
  modes.forEach((mode, index) => setTimeout(() => exportImage(mode), index * 220));
  statusText.textContent = "Downloading all five image representations.";
}

function exportValidationWarnings() {
  const warnings = [];
  const blank = state.pixels.reduce((count, pixel) => count + (!pixel ? 1 : 0), 0);
  if (blank) warnings.push(`${blank.toLocaleString()} of ${state.pixels.length.toLocaleString()} cells are still blank.`);
  if (state.guideAssignments.some(Boolean)) {
    const total = state.guideAssignments.reduce((n,a)=>n+(a?1:0),0);
    let complete=0;
    for (let i=0;i<state.guideAssignments.length;i++) if (state.guideAssignments[i] && guideIsComplete(i)) complete++;
    if (complete < total) warnings.push(`Color-by-Number is ${Math.round(complete/total*1000)/10}% complete (${complete.toLocaleString()} / ${total.toLocaleString()}).`);
  }
  if (!$("studentNameInput").value.trim()) warnings.push("Student name is blank, so the exported filenames will not identify the student.");
  return warnings;
}

function openExportValidation() {
  const warnings = exportValidationWarnings();
  if (!warnings.length) {
    performDownloadAll();
    return;
  }
  $("exportValidationMessages").innerHTML = warnings.map((message)=>`<div class="validation-message">${message}</div>`).join("");
  $("exportValidationModal").hidden = false;
}

function closeExportValidation() { $("exportValidationModal").hidden = true; }

$("downloadAllBtn").addEventListener("click", openExportValidation);
$("continueEditingBtn").addEventListener("click", closeExportValidation);
$("closeExportValidationBtn").addEventListener("click", closeExportValidation);
$("exportAnywayBtn").addEventListener("click", () => { closeExportValidation(); performDownloadAll(); });

$("generateGuideBtn").addEventListener("click", generateColorByNumberGuide);

$("toggleGuideBtn").addEventListener("click", () => {
  if (!state.guideAssignments.length) return;
  state.guideEnabled = !state.guideEnabled;
  updateGuideButtonState();
  renderEditor();
  updateGuideProgress();
  setDirty(true);
  statusText.textContent = state.guideEnabled ? "Color-by-number guide shown." : "Color-by-number guide hidden.";
});

$("eyedropperBtn").addEventListener("click", async () => {
  if (!window.EyeDropper) {
    statusText.textContent = "EyeDropper API is not supported in this browser. Use the color input instead.";
    return;
  }

  try {
    const eyeDropper = new EyeDropper();
    const result = await eyeDropper.open();
    state.color = result.sRGBHex;
    updateColorReadout();
    statusText.textContent = `Picked ${state.color.toUpperCase()} from the screen.`;
  } catch {
    statusText.textContent = "Screen color picking was cancelled.";
  }
});

function applyZoom(options = {}) {
  const { recenter = false } = options;
  const viewport = $("canvasViewport");
  const space = $("canvasScrollSpace");
  const stage = $("pixelStage");
  const gutter = window.innerWidth <= 820 ? 12 : 48;

  // Remember the point currently under the middle of the viewport.
  // This prevents zooming from drifting to the right or bottom.
  const oldSpaceWidth = Math.max(1, space.offsetWidth || viewport.clientWidth);
  const oldSpaceHeight = Math.max(1, space.offsetHeight || viewport.clientHeight);
  const centerRatioX = clamp(
    (viewport.scrollLeft + viewport.clientWidth / 2) / oldSpaceWidth,
    0,
    1
  );
  const centerRatioY = clamp(
    (viewport.scrollTop + viewport.clientHeight / 2) / oldSpaceHeight,
    0,
    1
  );

  const availableWidth = Math.max(160, viewport.clientWidth - gutter * 2);
  const availableHeight = Math.max(160, viewport.clientHeight - gutter * 2);
  const ratio = state.imageWidth && state.imageHeight
    ? state.imageWidth / state.imageHeight
    : state.cols / state.rows;

  // 100% means "fit the complete uncropped image". Higher zoom grows
  // equally in every direction because the stage is centered in scrollSpace.
  const fitWidth = Math.min(availableWidth, availableHeight * ratio);
  const stageWidth = Math.max(120, fitWidth * state.zoom);
  const stageHeight = stageWidth / Math.max(0.0001, ratio);

  stage.style.width = `${stageWidth}px`;
  stage.style.height = `${stageHeight}px`;

  const spaceWidth = Math.max(viewport.clientWidth, stageWidth + gutter * 2);
  const mobileTopAligned = window.innerWidth <= 820;
  const spaceHeight = mobileTopAligned
    ? Math.max(viewport.clientHeight, stageHeight + gutter * 2 + 14)
    : Math.max(viewport.clientHeight, stageHeight + gutter * 2);
  space.style.width = `${spaceWidth}px`;
  space.style.height = `${spaceHeight}px`;

  $("zoomLabel").textContent = `${Math.round(state.zoom * 100)}%`;

  requestAnimationFrame(() => {
    if (recenter) {
      centerCanvasView(false);
      return;
    }

    const maxX = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
    const maxY = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    const desiredX = centerRatioX * spaceWidth - viewport.clientWidth / 2;
    const desiredY = centerRatioY * spaceHeight - viewport.clientHeight / 2;

    viewport.scrollLeft = clamp(desiredX, 0, maxX);
    viewport.scrollTop = clamp(desiredY, 0, maxY);

    // When an axis has no overflow, force it back to the true center origin.
    if (maxX === 0) viewport.scrollLeft = 0;
    if (maxY === 0) viewport.scrollTop = 0;
  });
}

$("canvasViewport").addEventListener("wheel", (event) => {
  event.preventDefault();
  if (!$("processingOverlay")?.hidden) return;

  // Wheel/trackpad events can fire far faster than layout can update. Change
  // the requested zoom immediately, but apply the expensive layout at a
  // controlled cadence so rapid scrolling does not queue dozens of redraws.
  const step = event.deltaY < 0 ? 0.1 : -0.1;
  const nextZoom = clamp(Math.round((state.zoom + step) * 10) / 10, 0.5, 5);
  if (nextZoom === state.zoom) return;
  state.zoom = nextZoom;
  $("zoomLabel").textContent = `${Math.round(state.zoom * 100)}%`;
  scheduleZoomApply();
}, { passive: false });

window.addEventListener("resize", () => scheduleZoomApply());

$("zoomInBtn").addEventListener("click", () => {
  const nextZoom = Math.min(5, Math.round((state.zoom + 0.1) * 10) / 10);
  if (nextZoom === state.zoom) return;
  state.zoom = nextZoom;
  $("zoomLabel").textContent = `${Math.round(state.zoom * 100)}%`;
  scheduleZoomApply();
});

$("zoomOutBtn").addEventListener("click", () => {
  const nextZoom = Math.max(0.5, Math.round((state.zoom - 0.1) * 10) / 10);
  if (nextZoom === state.zoom) return;
  state.zoom = nextZoom;
  $("zoomLabel").textContent = `${Math.round(state.zoom * 100)}%`;
  scheduleZoomApply();
});

if (!window.EyeDropper) {
  $("eyedropperBtn").disabled = true;
  $("eyedropperNote").textContent = "Screen EyeDropper is unavailable here; the standard color picker still works.";
}

updateColorReadout();
applyAutoPreset(30, true);
applyZoom({ recenter: true });


// =========================================================
// Full-screen drawers
// =========================================================

// =========================================================
// Admin mode
// =========================================================
const adminModal = $("adminModal");
const adminCodeInput = $("adminCodeInput");
const adminLoginMessage = $("adminLoginMessage");

function syncAdminUi() {
  $("adminToolsSection").hidden = !state.adminUnlocked;
  $("adminModeBtn").classList.toggle("admin-unlocked", state.adminUnlocked);
  $("adminModeBtn").textContent = state.adminUnlocked ? "Admin ✓" : "Admin";
  $("adminModeBtn").setAttribute("aria-pressed", String(state.adminUnlocked));
}

function openAdminModal() {
  if (state.adminUnlocked) {
    toggleDrawer($("controlsPanel"));
    requestAnimationFrame(() => $("autoGeneratePixelArtBtn").focus());
    return;
  }

  adminCodeInput.value = "";
  adminLoginMessage.textContent = "";
  adminModal.hidden = false;
  requestAnimationFrame(() => adminCodeInput.focus());
}

function closeAdminModal() {
  adminModal.hidden = true;
  adminCodeInput.value = "";
  adminLoginMessage.textContent = "";
  $("adminModeBtn").focus();
}

function unlockAdminMode() {
  if (adminCodeInput.value !== ADMIN_ACCESS_CODE) {
    adminLoginMessage.textContent = "Incorrect access code.";
    adminCodeInput.select();
    return;
  }

  state.adminUnlocked = true;
  syncAdminUi();
  closeAdminModal();
  toggleDrawer($("controlsPanel"));
  statusText.textContent = "Admin Mode unlocked · Auto Generate Pixel Art is available in Tools.";
  requestAnimationFrame(() => $("autoGeneratePixelArtBtn").focus());
}

$("adminModeBtn").addEventListener("click", openAdminModal);
$("closeAdminModalBtn").addEventListener("click", closeAdminModal);
$("cancelAdminLoginBtn").addEventListener("click", closeAdminModal);
adminModal.addEventListener("click", (event) => {
  if (event.target === adminModal) closeAdminModal();
});
$("adminLoginForm").addEventListener("submit", (event) => {
  event.preventDefault();
  unlockAdminMode();
});
$("autoGeneratePixelArtBtn").addEventListener("click", autoGeneratePixelArtFromReference);
$("lockAdminBtn").addEventListener("click", () => {
  state.adminUnlocked = false;
  syncAdminUi();
  statusText.textContent = "Admin Mode locked.";
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !adminModal.hidden) {
    event.preventDefault();
    event.stopPropagation();
    closeAdminModal();
  }
}, true);

syncAdminUi();

const mobileMenuBtn = $("mobileMenuBtn");
const topActions = $("topActions");

function setMobileMenuOpen(open) {
  if (!mobileMenuBtn || !topActions) return;
  const shouldOpen = Boolean(open && window.innerWidth <= 820);
  topActions.classList.toggle("mobile-menu-open", shouldOpen);
  mobileMenuBtn.setAttribute("aria-expanded", String(shouldOpen));
  mobileMenuBtn.setAttribute("aria-label", shouldOpen ? "Close menu" : "Open menu");
}

mobileMenuBtn?.addEventListener("click", (event) => {
  event.stopPropagation();
  setMobileMenuOpen(!topActions.classList.contains("mobile-menu-open"));
});

topActions?.addEventListener("click", (event) => {
  if (window.innerWidth <= 820 && event.target.closest("button")) {
    setMobileMenuOpen(false);
  }
});

document.addEventListener("pointerdown", (event) => {
  if (window.innerWidth > 820 || !topActions?.classList.contains("mobile-menu-open")) return;
  if (event.target.closest("#topActions, #mobileMenuBtn")) return;
  setMobileMenuOpen(false);
});

const controlsPanel = $("controlsPanel");
const exportPanel = $("exportPanel");
const learnPanel = $("learnPanel");
const drawerBackdrop = $("drawerBackdrop");
const appShell = document.querySelector(".app-shell");

function anyDrawerOpen() {
  return controlsPanel.classList.contains("drawer-open") || exportPanel.classList.contains("drawer-open") || learnPanel.classList.contains("drawer-open");
}

function syncDrawerUi() {
  $("toolsToggleBtn").setAttribute("aria-expanded", String(controlsPanel.classList.contains("drawer-open")));
  $("outputsToggleBtn").setAttribute("aria-expanded", String(exportPanel.classList.contains("drawer-open")));
  $("learnDipBtn").setAttribute("aria-expanded", String(learnPanel.classList.contains("drawer-open")));

  // The editor windows are intentionally non-modal. Keep the canvas usable
  // everywhere outside the floating panel, Canva-style.
  drawerBackdrop.hidden = true;
}

function closePanel(panel, focusCanvas = true) {
  panel.classList.remove("drawer-open");
  syncDrawerUi();
  if (focusCanvas) $("canvasViewport").focus({ preventScroll: true });
}

function closeDrawers() {
  controlsPanel.classList.remove("drawer-open");
  exportPanel.classList.remove("drawer-open");
  learnPanel.classList.remove("drawer-open");
  syncDrawerUi();
  $("canvasViewport").focus({ preventScroll: true });
}

function getPanelSafeBounds(panel) {
  const shellRect = appShell.getBoundingClientRect();
  const toolbar = document.querySelector(".workspace-toolbar");
  const statusbar = document.querySelector(".statusbar");
  const toolbarRect = toolbar?.getBoundingClientRect();
  const statusRect = statusbar?.getBoundingClientRect();

  const sideMargin = window.innerWidth <= 780 ? 7 : 10;
  const topGap = 8;
  const bottomGap = 8;
  const horizontalScrollbarReserve = 18;

  // The panel starts below the matrix/zoom toolbar. At the bottom, leave
  // enough space for both the horizontal canvas scrollbar and status bar.
  const minTop = toolbarRect
    ? Math.max(sideMargin, toolbarRect.bottom - shellRect.top + topGap)
    : sideMargin;
  const maxBottom = statusRect
    ? Math.min(shellRect.height - sideMargin, statusRect.top - shellRect.top - horizontalScrollbarReserve - bottomGap)
    : shellRect.height - sideMargin;

  const rect = panel.getBoundingClientRect();
  const maxLeft = Math.max(sideMargin, shellRect.width - rect.width - sideMargin);
  const maxTop = Math.max(minTop, maxBottom - rect.height);

  return { shellRect, sideMargin, minTop, maxTop, maxLeft };
}

function clampPanelToWorkspace(panel) {
  if (window.innerWidth <= 780 || !panel.classList.contains("drawer-open")) return;

  const { sideMargin, minTop, maxTop, maxLeft } = getPanelSafeBounds(panel);
  const currentLeft = Number.parseFloat(panel.style.left);
  const currentTop = Number.parseFloat(panel.style.top);

  if (Number.isFinite(currentLeft)) {
    panel.style.left = `${clamp(currentLeft, sideMargin, maxLeft)}px`;
  }

  if (Number.isFinite(currentTop)) {
    panel.style.top = `${clamp(currentTop, minTop, maxTop)}px`;
  }
}

function toggleDrawer(targetPanel) {
  const shouldOpen = !targetPanel.classList.contains("drawer-open");

  // Tools and Outputs are independent floating windows. Opening one no longer
  // closes the other or blocks editing on the canvas.
  if (shouldOpen) {
    targetPanel.classList.add("drawer-open");
    requestAnimationFrame(() => clampPanelToWorkspace(targetPanel));
  } else {
    targetPanel.classList.remove("drawer-open");
  }

  syncDrawerUi();
}

function makePanelDraggable(panel) {
  const head = panel.querySelector(".drawer-head");
  if (!head) return;

  let dragging = false;
  let pointerId = null;
  let grabX = 0;
  let grabY = 0;

  head.addEventListener("pointerdown", (event) => {
    if (window.innerWidth <= 780 || event.button !== 0) return;
    if (event.target.closest("button, input, select, textarea, a")) return;

    const panelRect = panel.getBoundingClientRect();
    const { shellRect, sideMargin, minTop, maxTop, maxLeft } = getPanelSafeBounds(panel);

    // Convert the current visual position to explicit workspace coordinates,
    // clamped inside the safe region between the editor toolbar and footer.
    panel.style.left = `${clamp(panelRect.left - shellRect.left, sideMargin, maxLeft)}px`;
    panel.style.top = `${clamp(panelRect.top - shellRect.top, minTop, maxTop)}px`;
    panel.style.right = "auto";
    panel.style.bottom = "auto";

    grabX = event.clientX - panelRect.left;
    grabY = event.clientY - panelRect.top;
    dragging = true;
    pointerId = event.pointerId;
    panel.classList.add("window-dragging");
    head.setPointerCapture?.(pointerId);
    event.preventDefault();
  });

  head.addEventListener("pointermove", (event) => {
    if (!dragging || event.pointerId !== pointerId) return;

    const { shellRect, sideMargin, minTop, maxTop, maxLeft } = getPanelSafeBounds(panel);

    const left = clamp(event.clientX - shellRect.left - grabX, sideMargin, maxLeft);
    const top = clamp(event.clientY - shellRect.top - grabY, minTop, maxTop);
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
  });

  const endDrag = (event) => {
    if (!dragging || event.pointerId !== pointerId) return;
    dragging = false;
    panel.classList.remove("window-dragging");
    try { head.releasePointerCapture?.(pointerId); } catch (error) {}
    pointerId = null;
  };

  head.addEventListener("pointerup", endDrag);
  head.addEventListener("pointercancel", endDrag);
}

$("toolsToggleBtn").addEventListener("click", () => toggleDrawer(controlsPanel));
$("outputsToggleBtn").addEventListener("click", () => {
  if (!exportPanel.classList.contains("drawer-open")) learnPanel.classList.remove("drawer-open");
  toggleDrawer(exportPanel);
});
$("learnDipBtn").addEventListener("click", () => {
  if (!learnPanel.classList.contains("drawer-open")) exportPanel.classList.remove("drawer-open");
  toggleDrawer(learnPanel);
});

document.querySelectorAll("[data-close-drawer]").forEach((button) => {
  button.addEventListener("click", () => {
    const panel = button.closest(".drawer");
    if (panel) closePanel(panel);
  });
});

makePanelDraggable(controlsPanel);
makePanelDraggable(exportPanel);
makePanelDraggable(learnPanel);

window.addEventListener("resize", () => {
  clampPanelToWorkspace(controlsPanel);
  clampPanelToWorkspace(exportPanel);
  clampPanelToWorkspace(learnPanel);
  if (window.innerWidth > 820) setMobileMenuOpen(false);
  applyZoom();
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (topActions?.classList.contains("mobile-menu-open")) {
    event.preventDefault();
    setMobileMenuOpen(false);
    return;
  }
  if (anyDrawerOpen()) {
    event.preventDefault();
    closeDrawers();
  }
});


function setDipTab(tabName) {
  const valid = new Set(["overview", "chapter1", "visuals", "review"]);
  const selected = valid.has(tabName) ? tabName : "overview";

  document.querySelectorAll("[data-dip-tab]").forEach((button) => {
    button.classList.toggle("active", button.dataset.dipTab === selected);
  });
  document.querySelectorAll("[data-dip-panel]").forEach((panel) => {
    const active = panel.dataset.dipPanel === selected;
    panel.classList.toggle("active", active);
    panel.hidden = !active;
  });

  const scroll = learnPanel?.querySelector(".drawer-scroll");
  if (scroll) scroll.scrollTop = 0;
}

document.querySelectorAll("[data-dip-tab]").forEach((button) => {
  button.addEventListener("click", () => setDipTab(button.dataset.dipTab));
});

document.querySelectorAll("[data-open-dip-tab]").forEach((button) => {
  button.addEventListener("click", () => setDipTab(button.dataset.openDipTab));
});

window.addEventListener("keyup", (event) => {
  if (event.key === " ") stopOriginalCompare();
});
window.addEventListener("blur", stopOriginalCompare);

function toggleShortcutHelp(force) {
  const panel = $("shortcutHelp");
  const show = typeof force === "boolean" ? force : panel.hidden;
  panel.hidden = !show;
}

$("helpBtn").addEventListener("click", () => toggleShortcutHelp());
$("closeShortcutHelpBtn").addEventListener("click", () => toggleShortcutHelp(false));

// =========================================================
// Self-contained project save / continue / open
// =========================================================
const PROJECT_APP_ID = "CSEC.303 | Pixel Art Creator";
const LEGACY_PROJECT_APP_IDS = new Set(["CSEC303 Pixel Art Generator"]);
const PROJECT_VERSION = 1;
const PROJECT_DB_NAME = "csec303-pixel-art-generator";
const PROJECT_STORE_NAME = "projects";
const PROJECT_LAST_KEY = "last-saved-project";
const PROJECT_RECOVERY_KEY = "autosave-recovery";

function clonePlain(value) {
  return JSON.parse(JSON.stringify(value));
}

function shortcutDigitForNumber(number) {
  return number === 10 ? "0" : String(number);
}

function numberFromShortcutKey(key) {
  if (!/^[0-9]$/.test(key)) return null;
  return key === "0" ? 10 : Number(key);
}

function buildProjectSnapshot() {
  return {
    app: PROJECT_APP_ID,
    version: PROJECT_VERSION,
    savedAt: new Date().toISOString(),
    referenceImageDataUrl: referenceImage.src && referenceImage.src.startsWith("data:") ? referenceImage.src : "",
    state: {
      cols: state.cols,
      rows: state.rows,
      imageWidth: state.imageWidth,
      imageHeight: state.imageHeight,
      presetLongSide: state.presetLongSide,
      pixels: [...state.pixels],
      tool: state.tool,
      color: state.color,
      zoom: state.zoom,
      imagePalette: clonePlain(state.imagePalette),
      guideAssignments: clonePlain(state.guideAssignments),
      guideLegend: clonePlain(state.guideLegend),
      guideEnabled: state.guideEnabled,
      brushSize: state.brushSize,
      colorResolution: state.colorResolution,
    },
    student: {
      name: $("studentNameInput")?.value || "",
      section: $("studentSectionInput")?.value || "",
      activity: $("activityNameInput")?.value || "Pixel Art",
    },
    settings: {
      opacity: Number($("opacitySlider").value),
      showReference: $("showReference").checked,
      showGrid: $("showGrid").checked,
    },
  };
}

function validateProjectSnapshot(project) {
  if (!project || (!LEGACY_PROJECT_APP_IDS.has(project.app) && project.app !== PROJECT_APP_ID) || !project.state) {
    throw new Error("This is not a CSEC.303 | Pixel Art Creator project file.");
  }

  const cols = Math.round(Number(project.state.cols));
  const rows = Math.round(Number(project.state.rows));
  if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols < 4 || cols > 200 || rows < 4 || rows > 200) {
    throw new Error("The saved project has an invalid matrix size.");
  }

  if (!Array.isArray(project.state.pixels) || project.state.pixels.length !== cols * rows) {
    throw new Error("The saved pixel data does not match the saved matrix.");
  }

  return { cols, rows };
}

function openProjectDatabase() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error("Local project storage is not supported by this browser."));
      return;
    }

    const request = indexedDB.open(PROJECT_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(PROJECT_STORE_NAME)) {
        db.createObjectStore(PROJECT_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not open local project storage."));
  });
}

async function storeProjectByKey(project, key) {
  const db = await openProjectDatabase();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(PROJECT_STORE_NAME, "readwrite");
      tx.objectStore(PROJECT_STORE_NAME).put(project, key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error("Could not save the project locally."));
      tx.onabort = () => reject(tx.error || new Error("Local project save was aborted."));
    });
  } finally { db.close(); }
}

async function readProjectByKey(key) {
  const db = await openProjectDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(PROJECT_STORE_NAME, "readonly");
      const request = tx.objectStore(PROJECT_STORE_NAME).get(key);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error("Could not read the saved project."));
    });
  } finally { db.close(); }
}

async function deleteProjectByKey(key) {
  const db = await openProjectDatabase();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(PROJECT_STORE_NAME, "readwrite");
      tx.objectStore(PROJECT_STORE_NAME).delete(key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error("Could not clear recovery data."));
    });
  } finally { db.close(); }
}

const storeLastProject = (project) => storeProjectByKey(project, PROJECT_LAST_KEY);
const readLastProject = () => readProjectByKey(PROJECT_LAST_KEY);

function projectFilename(project) {
  const stamp = String(project.savedAt || "project").replace(/[:.]/g, "-").replace("T", "_").replace("Z", "");
  return `${submissionPrefix()}_${stamp}.csec303pixel`;
}

function downloadProjectSnapshot(project) {
  const blob = new Blob([JSON.stringify(project)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = projectFilename(project);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function setReferenceForRestoredProject(dataUrl) {
  referenceImage.onload = null;

  if (!dataUrl) {
    referenceImage.removeAttribute("src");
    referenceImage.style.display = "none";
    state.imageWidth = 0;
    state.imageHeight = 0;
    return;
  }

  await new Promise((resolve, reject) => {
    const onLoad = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error("The saved reference image could not be restored."));
    };
    const cleanup = () => {
      referenceImage.removeEventListener("load", onLoad);
      referenceImage.removeEventListener("error", onError);
    };
    referenceImage.addEventListener("load", onLoad);
    referenceImage.addEventListener("error", onError);
    referenceImage.src = dataUrl;
  });
}

function updateToolSelection() {
  document.querySelectorAll(".tool").forEach((button) => {
    button.classList.toggle("active", button.dataset.tool === state.tool);
  });
}

async function restoreProjectSnapshot(project) {
  const { cols, rows } = validateProjectSnapshot(project);
  const saved = project.state;
  const settings = project.settings || {};

  await setReferenceForRestoredProject(project.referenceImageDataUrl || "");

  state.cols = cols;
  state.rows = rows;
  state.imageWidth = referenceImage.naturalWidth || Math.max(0, Math.round(Number(saved.imageWidth) || 0));
  state.imageHeight = referenceImage.naturalHeight || Math.max(0, Math.round(Number(saved.imageHeight) || 0));
  state.presetLongSide = clamp(Math.round(Number(saved.presetLongSide) || 30), 4, 200);
  state.pixels = saved.pixels.map((pixel) => typeof pixel === "string" ? pixel : null);
  state.tool = ["pencil", "eraser", "picker", "bucket"].includes(saved.tool) ? saved.tool : "pencil";
  state.brushSize = clamp(Math.round(Number.isFinite(Number(saved.brushSize)) ? Number(saved.brushSize) : 0), MIN_BRUSH_SIZE, MAX_BRUSH_SIZE);
  state.colorResolution = ["full", "16", "8", "4", "2"].includes(String(saved.colorResolution || "full")) ? String(saved.colorResolution || "full") : "full";
  state.color = /^#[0-9a-f]{6}$/i.test(saved.color || "") ? saved.color : "#111827";
  state.zoom = clamp(Number(saved.zoom) || 1, 0.5, 5);
  state.imagePalette = Array.isArray(saved.imagePalette) ? clonePlain(saved.imagePalette) : [];
  state.guideAssignments = Array.isArray(saved.guideAssignments) && saved.guideAssignments.length === cols * rows
    ? clonePlain(saved.guideAssignments)
    : [];
  state.guideLegend = Array.isArray(saved.guideLegend) ? clonePlain(saved.guideLegend) : [];
  state.guideEnabled = Boolean(saved.guideEnabled && state.guideAssignments.length === cols * rows);
  state.drawing = false;
  state.lastPaintedIndex = -1;
  state.undoStack = [];
  state.redoStack = [];
  state.currentStrokeChanges = null;
  state.quantizationPixelsVersion += 1;
  state.quantizationPaletteCache = null;
  invalidateReferenceSampleCache();
  updateUndoButtonState();

  $("gridCols").value = cols;
  $("gridRows").value = rows;
  $("simplePresetBtn").classList.toggle("active", state.presetLongSide === 30);
  $("largePresetBtn").classList.toggle("active", state.presetLongSide === 60);

  const opacity = clamp(Number(settings.opacity ?? 45), 0, 100);
  $("opacitySlider").value = opacity;
  $("opacityValue").textContent = `${opacity}%`;
  referenceImage.style.opacity = opacity / 100;

  $("showReference").checked = settings.showReference !== false;
  $("showGrid").checked = settings.showGrid !== false;
  $("studentNameInput").value = project.student?.name || "";
  $("studentSectionInput").value = project.student?.section || "";
  $("activityNameInput").value = project.student?.activity || "Pixel Art";
  $("colorResolutionSelect").value = state.colorResolution;
  referenceImage.style.display = referenceImage.src && $("showReference").checked ? "block" : "none";

  if (state.imageWidth && state.imageHeight) {
    $("pixelStage").style.aspectRatio = `${state.imageWidth} / ${state.imageHeight}`;
    const orientation = state.imageWidth === state.imageHeight ? "Square" : (state.imageWidth > state.imageHeight ? "Landscape" : "Portrait");
    $("imageInfo").textContent = `${orientation} · ${state.imageWidth} × ${state.imageHeight} image → ${cols} × ${rows} pixels`;
  } else {
    $("pixelStage").style.aspectRatio = `${cols} / ${rows}`;
    $("imageInfo").textContent = `Saved project · ${cols} × ${rows} pixels`;
  }

  configureEditorCanvas();
  updateColorReadout();
  updateToolSelection();
  updateBrushUi();
  updateMatrixInfo();
  updateImageStats();
  renderImagePalette(state.imagePalette);
  refreshFloatingPaletteFromImage();
  renderGuideLegend(state.guideLegend);
  updateGuideButtonState();
  renderEditor();
  updatePreviews();
  applyZoom();

  requestAnimationFrame(() => centerCanvasView(false));
  closeDrawers();
  setDirty(false);
  statusText.textContent = `Project restored · ${cols} × ${rows} matrix.`;
}

async function refreshContinueAvailability() {
  try {
    const project = await readLastProject();
    $("continueProjectBtn").disabled = !project;
  } catch (error) {
    console.warn("Local continue unavailable:", error);
    $("continueProjectBtn").disabled = true;
  }
}

async function saveCurrentProject() {
  const project = buildProjectSnapshot();
  let localSaved = false;

  try {
    await storeLastProject(project);
    localSaved = true;
    $("continueProjectBtn").disabled = false;
  } catch (error) {
    console.warn("Could not save project locally:", error);
  }

  downloadProjectSnapshot(project);
  await deleteProjectByKey(PROJECT_RECOVERY_KEY).catch(() => {});
  setDirty(false);
  statusText.textContent = localSaved
    ? "Project saved locally and downloaded as a portable project file."
    : "Project downloaded. Local browser save was unavailable.";
}

$("saveProjectBtn").addEventListener("click", () => {
  saveCurrentProject().catch((error) => {
    console.error(error);
    statusText.textContent = `Could not save project: ${error.message}`;
  });
});

$("continueProjectBtn").addEventListener("click", async () => {
  try {
    const project = await readLastProject();
    if (!project) {
      $("continueProjectBtn").disabled = true;
      statusText.textContent = "No locally saved project was found.";
      return;
    }
    await restoreProjectSnapshot(project);
  } catch (error) {
    console.error(error);
    statusText.textContent = `Could not continue project: ${error.message}`;
  }
});

$("openProjectBtn").addEventListener("click", () => $("projectFileInput").click());

$("projectFileInput").addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;

  try {
    const project = JSON.parse(await file.text());
    await restoreProjectSnapshot(project);
    await storeLastProject(project).catch(() => {});
    $("continueProjectBtn").disabled = false;
    statusText.textContent = `Opened ${file.name}`;
  } catch (error) {
    console.error(error);
    statusText.textContent = `Could not open project: ${error.message}`;
  } finally {
    event.target.value = "";
  }
});

document.addEventListener("keydown", (event) => {
  const shortcut = event.ctrlKey || event.metaKey;
  if (!shortcut || event.altKey) return;

  const key = event.key.toLowerCase();
  if (key === "s") {
    event.preventDefault();
    saveCurrentProject().catch((error) => {
      statusText.textContent = `Could not save project: ${error.message}`;
    });
  } else if (key === "o") {
    event.preventDefault();
    $("projectFileInput").click();
  } else if (key === "z" && !isTypingTarget(event.target) && !event.shiftKey) {
    event.preventDefault();
    undoLastChange();
  } else if ((key === "y" || (key === "z" && event.shiftKey)) && !isTypingTarget(event.target)) {
    event.preventDefault();
    redoLastChange();
  }
});

$("undoBtn").addEventListener("click", undoLastChange);
$("redoBtn").addEventListener("click", redoLastChange);
$("dismissReminderBtn").addEventListener("click", dismissSaveReminder);
$("dismissMobileAdvisoryBtn").addEventListener("click", dismissMobileAdvisory);

window.addEventListener("resize", updateMobileAdvisory);
window.addEventListener("orientationchange", updateMobileAdvisory);

window.addEventListener("beforeunload", (event) => {
  if (!state.isDirty) return;
  event.preventDefault();
  event.returnValue = "";
});

async function autosaveRecovery() {
  if (!state.isDirty) return;
  try {
    const recovery = buildProjectSnapshot();
    recovery.recovery = true;
    recovery.autoSavedAt = new Date().toISOString();
    await storeProjectByKey(recovery, PROJECT_RECOVERY_KEY);
    $("autosaveStatus").textContent = `Recovery saved ${new Date().toLocaleTimeString([], {hour:"2-digit", minute:"2-digit"})}`;
  } catch (error) {
    console.warn("Recovery autosave failed:", error);
    $("autosaveStatus").textContent = "Recovery autosave unavailable";
  }
}

async function checkRecoveryOnStartup() {
  try {
    const recovery = await readProjectByKey(PROJECT_RECOVERY_KEY);
    if (!recovery) return;
    window.__csecRecoveryProject = recovery;
    $("recoveryModal").hidden = false;
  } catch (error) {
    console.warn("Could not check recovery:", error);
  }
}

$("recoverProjectBtn").addEventListener("click", async () => {
  const recovery = window.__csecRecoveryProject;
  $("recoveryModal").hidden = true;
  if (!recovery) return;
  try {
    await restoreProjectSnapshot(recovery);
    setDirty(true);
    statusText.textContent = "Recovered the latest unsaved project copy. Save when ready.";
  } catch (error) {
    statusText.textContent = `Could not recover project: ${error.message}`;
  }
});

$("discardRecoveryBtn").addEventListener("click", async () => {
  $("recoveryModal").hidden = true;
  window.__csecRecoveryProject = null;
  await deleteProjectByKey(PROJECT_RECOVERY_KEY).catch(() => {});
  statusText.textContent = "Recovery copy discarded.";
});

setInterval(autosaveRecovery, AUTOSAVE_INTERVAL_MS);
checkRecoveryOnStartup();

syncTopbarHeightVar();
updateMobileAdvisory();

refreshContinueAvailability();
syncDrawerUi();
updateUndoButtonState();
showSaveReminder();
updateBrushUi();
updateToolSelection();
renderFloatingPalette(DEFAULT_FLOATING_PALETTE, "Quick Palette");
$("colorResolutionSelect").value = state.colorResolution;
updateImageStats();
updateGuideProgress();
setDirty(false);
