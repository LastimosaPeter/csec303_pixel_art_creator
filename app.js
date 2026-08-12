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
};

const $ = (id) => document.getElementById(id);

const grid = $("pixelGrid");
const gridCtx = grid.getContext("2d", { alpha: true });
const referenceImage = $("referenceImage");
const colorPicker = $("colorPicker");
const statusText = $("statusText");
const cursorInfo = $("cursorInfo");

// Static-site convenience lock only; this is not intended as secure authentication.
const ADMIN_ACCESS_CODE = "052502";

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
  } catch (error) {
    console.warn("Could not extract image palette:", error);
    renderImagePalette([]);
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
      <kbd class="guide-chip-key">F${entry.number}</kbd>
    `;
    button.title = `F${entry.number} · Guide ${entry.number} · ${entry.hex.toUpperCase()} · ${entry.count} cell${entry.count === 1 ? "" : "s"}`;
    button.addEventListener("click", () => {
      state.color = entry.hex;
      updateColorReadout();
      statusText.textContent = `Guide color ${entry.number} selected: ${entry.hex.toUpperCase()}`;
    });
    legendNode.appendChild(button);
  });

  wrap.hidden = false;
  updateGuideButtonState();
}

// F1–F10 select the corresponding Color-by-Number guide color.
// Capture the event early so browser defaults such as F1 Help or F5 Refresh
// do not interrupt a student's drawing session while a guide color is available.
document.addEventListener("keydown", (event) => {
  if (isTypingTarget(event.target) || event.ctrlKey || event.metaKey || event.altKey) return;

  const match = /^F([1-9]|10)$/i.exec(event.key);
  if (!match) return;

  const guideNumber = Number(match[1]);
  const entry = state.guideLegend.find((item) => item.number === guideNumber);
  if (!entry) return;

  event.preventDefault();
  event.stopPropagation();

  state.color = entry.hex;
  updateColorReadout();
  statusText.textContent = `F${guideNumber} · Guide color ${guideNumber} selected: ${entry.hex.toUpperCase()}`;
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
  statusText.textContent = `Color-by-number guide ready · ${used.length} colors mapped across ${(state.cols * state.rows).toLocaleString()} cells.`;
}

function updateColorReadout() {
  const { r, g, b } = hexToRgb(state.color);
  $("hexValue").textContent = state.color.toUpperCase();
  $("rgbValue").textContent = `${r}, ${g}, ${b}`;
  colorPicker.value = state.color;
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
  gridCtx.imageSmoothingEnabled = false;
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

  updateMatrixInfo();
  updatePreviews();
  renderEditor();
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

function drawCell(index, includeGrid = true) {
  const rect = cellRect(index);
  gridCtx.clearRect(rect.x, rect.y, rect.w, rect.h);

  const color = state.pixels[index];
  if (color) {
    gridCtx.fillStyle = color;
    gridCtx.fillRect(rect.x, rect.y, rect.w, rect.h);
  }

  drawGuideNumber(index, rect);

  if (includeGrid && $("showGrid").checked) {
    gridCtx.save();
    gridCtx.strokeStyle = "rgba(15, 23, 42, .22)";
    gridCtx.lineWidth = 1;
    gridCtx.strokeRect(rect.x + 0.5, rect.y + 0.5, Math.max(0, rect.w - 1), Math.max(0, rect.h - 1));
    gridCtx.restore();
  }
}

function renderGridLines() {
  if (!$("showGrid").checked) return;

  const size = state.renderCellPx;
  gridCtx.save();
  gridCtx.beginPath();
  gridCtx.strokeStyle = "rgba(15, 23, 42, .22)";
  gridCtx.lineWidth = 1;

  for (let x = 0; x <= state.cols; x++) {
    const px = x * size + 0.5;
    gridCtx.moveTo(px, 0);
    gridCtx.lineTo(px, grid.height);
  }

  for (let y = 0; y <= state.rows; y++) {
    const py = y * size + 0.5;
    gridCtx.moveTo(0, py);
    gridCtx.lineTo(grid.width, py);
  }

  gridCtx.stroke();
  gridCtx.restore();
}

function renderEditor() {
  gridCtx.clearRect(0, 0, grid.width, grid.height);

  const size = state.renderCellPx;
  for (let index = 0; index < state.pixels.length; index++) {
    const color = state.pixels[index];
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

  state.pixels[index] = color;
  drawCell(index, true);
  updatePreviewPixel(index);
}

function actOnIndex(index) {
  if (index < 0 || index >= state.pixels.length) return;

  if (state.tool === "pencil") {
    setPixel(index, state.color);
  } else if (state.tool === "eraser") {
    setPixel(index, null);
  } else if (state.tool === "picker") {
    const color = state.pixels[index];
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

grid.addEventListener("pointerdown", (event) => {
  $("canvasViewport").focus({ preventScroll: true });
  const cell = pointerToCell(event);
  if (!cell) return;

  event.preventDefault();
  state.lastPaintedIndex = -1;

  if (state.tool === "picker") {
    actOnIndex(cell.index);
    return;
  }

  state.drawing = true;
  grid.setPointerCapture?.(event.pointerId);
  state.lastPaintedIndex = cell.index;
  actOnIndex(cell.index);
});

grid.addEventListener("pointermove", (event) => {
  const cell = pointerToCell(event);
  if (!cell) {
    cursorInfo.textContent = "Pixel: —";
    return;
  }

  cursorInfo.textContent = `Pixel: (${cell.x}, ${cell.y})`;

  if (state.drawing && state.tool !== "picker" && cell.index !== state.lastPaintedIndex) {
    state.lastPaintedIndex = cell.index;
    actOnIndex(cell.index);
  }
});

grid.addEventListener("pointerleave", () => {
  cursorInfo.textContent = "Pixel: —";
});

window.addEventListener("pointerup", () => {
  state.drawing = false;
  state.lastPaintedIndex = -1;
});

document.querySelectorAll(".tool").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".tool").forEach((btn) => btn.classList.remove("active"));
    button.classList.add("active");
    state.tool = button.dataset.tool;
    statusText.textContent = `${button.textContent.trim()} tool selected.`;
  });
});

colorPicker.addEventListener("input", (event) => {
  state.color = event.target.value;
  updateColorReadout();
});

document.querySelectorAll(".swatch").forEach((button) => {
  button.addEventListener("click", () => {
    state.color = button.dataset.color;
    updateColorReadout();
  });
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

  if (!movement[key]) return;

  event.preventDefault();
  const step = event.shiftKey ? 72 : 32;
  const [dx, dy] = movement[key];
  $("canvasViewport").scrollBy({ left: dx * step, top: dy * step, behavior: "auto" });
  statusText.textContent = "Canvas panned with WASD · R centers the view.";
});

$("imageUpload").addEventListener("change", (event) => {
  const file = event.target.files?.[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = () => {
    referenceImage.onload = () => {
      state.imageWidth = referenceImage.naturalWidth;
      state.imageHeight = referenceImage.naturalHeight;
      referenceImage.style.display = $("showReference").checked ? "block" : "none";
      updateImagePalette();
      state.guideAssignments = [];
      state.guideEnabled = false;
      renderGuideLegend([]);
      applyAutoPreset(state.presetLongSide, true);
      const auto = calculateAutoGrid(state.presetLongSide);
      statusText.textContent = `${auto.orientation} image detected · grid set to ${auto.cols} × ${auto.rows}.`;
      requestAnimationFrame(() => centerCanvasView(false));
      $("canvasViewport").focus({ preventScroll: true });
    };
    referenceImage.src = reader.result;
  };
  reader.readAsDataURL(file);
});

$("opacitySlider").addEventListener("input", (event) => {
  const value = Number(event.target.value);
  $("opacityValue").textContent = `${value}%`;
  referenceImage.style.opacity = value / 100;
});

$("showReference").addEventListener("change", (event) => {
  referenceImage.style.display = event.target.checked && referenceImage.src ? "block" : "none";
});

$("showGrid").addEventListener("change", renderEditor);

$("simplePresetBtn").addEventListener("click", () => {
  if (state.pixels.some(Boolean) && !confirm("Switch to Simple mode and clear the current pixel art?")) return;
  applyAutoPreset(30, true);
  statusText.textContent = `Simple mode · ${state.cols} × ${state.rows} pixels.`;
});

$("largePresetBtn").addEventListener("click", () => {
  if (state.pixels.some(Boolean) && !confirm("Switch to Large mode and clear the current pixel art?")) return;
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
    createGrid(preserve);
  } else {
    createGrid(false);
  }
});

$("resetBtn").addEventListener("click", () => {
  if (!state.pixels.some(Boolean) || confirm("Clear every painted pixel?")) {
    state.pixels.fill(null);
    renderEditor();
    updatePreviews();
    statusText.textContent = "Canvas cleared.";
  }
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

function exportImage(mode) {
  const canvas = document.createElement("canvas");
  const scale = Math.max(1, Math.floor(1024 / Math.max(state.cols, state.rows)));
  drawRepresentation(canvas, mode, scale);

  const names = {
    color: "pixelart_rgb.png",
    mono: "pixelart_monochrome.png",
    red: "pixelart_red_channel.png",
    green: "pixelart_green_channel.png",
    blue: "pixelart_blue_channel.png",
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

$("downloadAllBtn").addEventListener("click", () => {
  const modes = ["color", "mono", "red", "green", "blue"];
  modes.forEach((mode, index) => {
    setTimeout(() => exportImage(mode), index * 220);
  });
  statusText.textContent = "Downloading all five image representations.";
});

$("generateGuideBtn").addEventListener("click", generateColorByNumberGuide);

$("toggleGuideBtn").addEventListener("click", () => {
  if (!state.guideAssignments.length) return;
  state.guideEnabled = !state.guideEnabled;
  updateGuideButtonState();
  renderEditor();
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
  const gutter = 48;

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
  const spaceHeight = Math.max(viewport.clientHeight, stageHeight + gutter * 2);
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
  const step = event.deltaY < 0 ? 0.1 : -0.1;
  state.zoom = clamp(Math.round((state.zoom + step) * 10) / 10, 0.5, 5);
  applyZoom();
}, { passive: false });

window.addEventListener("resize", () => applyZoom());

$("zoomInBtn").addEventListener("click", () => {
  state.zoom = Math.min(5, state.zoom + 0.1);
  applyZoom();
});

$("zoomOutBtn").addEventListener("click", () => {
  state.zoom = Math.max(0.5, state.zoom - 0.1);
  applyZoom();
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

const controlsPanel = $("controlsPanel");
const exportPanel = $("exportPanel");
const drawerBackdrop = $("drawerBackdrop");

function anyDrawerOpen() {
  return controlsPanel.classList.contains("drawer-open") || exportPanel.classList.contains("drawer-open");
}

function syncDrawerUi() {
  $("toolsToggleBtn").setAttribute("aria-expanded", String(controlsPanel.classList.contains("drawer-open")));
  $("outputsToggleBtn").setAttribute("aria-expanded", String(exportPanel.classList.contains("drawer-open")));
  drawerBackdrop.hidden = !anyDrawerOpen();
}

function closeDrawers() {
  controlsPanel.classList.remove("drawer-open");
  exportPanel.classList.remove("drawer-open");
  syncDrawerUi();
  $("canvasViewport").focus({ preventScroll: true });
}

function toggleDrawer(targetPanel) {
  const shouldOpen = !targetPanel.classList.contains("drawer-open");
  controlsPanel.classList.remove("drawer-open");
  exportPanel.classList.remove("drawer-open");
  if (shouldOpen) targetPanel.classList.add("drawer-open");
  syncDrawerUi();
}

$("toolsToggleBtn").addEventListener("click", () => toggleDrawer(controlsPanel));
$("outputsToggleBtn").addEventListener("click", () => toggleDrawer(exportPanel));
drawerBackdrop.addEventListener("click", closeDrawers);
document.querySelectorAll("[data-close-drawer]").forEach((button) => button.addEventListener("click", closeDrawers));

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && anyDrawerOpen()) {
    event.preventDefault();
    closeDrawers();
  }
});

// =========================================================
// Self-contained project save / continue / open
// =========================================================
const PROJECT_APP_ID = "CSEC.303 | Pixel Art Creator";
const LEGACY_PROJECT_APP_IDS = new Set(["CSEC303 Pixel Art Generator"]);
const PROJECT_VERSION = 1;
const PROJECT_DB_NAME = "csec303-pixel-art-generator";
const PROJECT_STORE_NAME = "projects";
const PROJECT_LAST_KEY = "last-saved-project";

function clonePlain(value) {
  return JSON.parse(JSON.stringify(value));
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

async function storeLastProject(project) {
  const db = await openProjectDatabase();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(PROJECT_STORE_NAME, "readwrite");
      tx.objectStore(PROJECT_STORE_NAME).put(project, PROJECT_LAST_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("Could not save the project locally."));
      tx.onabort = () => reject(tx.error || new Error("Local project save was aborted."));
    });
  } finally {
    db.close();
  }
}

async function readLastProject() {
  const db = await openProjectDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(PROJECT_STORE_NAME, "readonly");
      const request = tx.objectStore(PROJECT_STORE_NAME).get(PROJECT_LAST_KEY);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error("Could not read the saved project."));
    });
  } finally {
    db.close();
  }
}

function projectFilename(project) {
  const stamp = String(project.savedAt || "project")
    .replace(/[:.]/g, "-")
    .replace("T", "_")
    .replace("Z", "");
  return `CSEC303_Pixel_Art_Creator_${stamp}.csec303pixel`;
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
  state.tool = ["pencil", "eraser", "picker"].includes(saved.tool) ? saved.tool : "pencil";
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
  updateMatrixInfo();
  renderImagePalette(state.imagePalette);
  renderGuideLegend(state.guideLegend);
  updateGuideButtonState();
  renderEditor();
  updatePreviews();
  applyZoom();

  requestAnimationFrame(() => centerCanvasView(false));
  closeDrawers();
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
  }
});

refreshContinueAvailability();
syncDrawerUi();
