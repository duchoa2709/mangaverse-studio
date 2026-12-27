import { getFontById } from './fonts.js';

// Cache loaded HTMLImageElement instances by dataUrl
const imageCache = new Map();

function extractDriveId(url = '') {
  const s = String(url || '');
  const m1 = s.match(/lh3\.googleusercontent\.com\/d\/([^/?#]+)/i);
  if (m1) return decodeURIComponent(m1[1]);
  const m2 = s.match(/drive\.google\.com\/(?:thumbnail\?id=|uc\?.*id=|file\/d\/)([^&/?#]+)/i);
  if (m2) return decodeURIComponent(m2[1]);
  return null;
}

export function loadImage(src) {
  if (imageCache.has(src)) {
    return Promise.resolve(imageCache.get(src));
  }
  const attempt = (url, useCors = false) =>
    new Promise((resolve, reject) => {
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      if (useCors) img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = url;
    });

  const isData = String(src || '').startsWith('data:');
  const driveId = extractDriveId(src);
  if (driveId) {
    const driveUrl = `https://drive.google.com/thumbnail?id=${encodeURIComponent(driveId)}&sz=w1600`;
    return attempt(driveUrl, false)
      .catch(() => (driveUrl === src ? Promise.reject(new Error('Image load failed')) : attempt(src, false)))
      .then((img) => {
        imageCache.set(src, img);
        return img;
      });
  }

  return attempt(src, !isData)
    .catch(() => (isData ? Promise.reject(new Error('Image load failed')) : attempt(src, false)))
    .then((img) => {
      imageCache.set(src, img);
      return img;
    });
}

// Wrap text cleanly into lines fitting maxWidth
function wrapText(ctx, text, maxWidth) {
  const paragraphs = String(text || '').split('\n');
  const lines = [];

  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push('');
      continue;
    }
    let current = words[0];
    for (let i = 1; i < words.length; i++) {
      const test = `${current} ${words[i]}`;
      if (ctx.measureText(test).width <= maxWidth) {
        current = test;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
  }
  return lines;
}

/**
 * Smart Interior Text Eraser (No artificial background boxes!)
 * Erases ONLY isolated original Japanese/foreign text strokes inside a speech bubble
 * while preserving 100% of the black bubble outlines, tails, panel borders, and artwork.
 */
function eraseOriginalTextInsideBubble(ctx, bubble, W, H) {
  // If user explicitly turned off text erasing ("transparent"), draw text only with no erasing
  if (bubble.fillMode === 'transparent') return;

  const bx = Math.max(0, Math.floor(bubble.x * W));
  const by = Math.max(0, Math.floor(bubble.y * H));
  const bw = Math.min(W - bx, Math.ceil(bubble.w * W));
  const bh = Math.min(H - by, Math.ceil(bubble.h * H));
  if (bw < 6 || bh < 6) return;

  // Pad slightly so text near the bounding box edge stays separated from the outer frame
  const pad = Math.max(6, Math.round(Math.min(bw, bh) * 0.08));
  const sx = Math.max(0, bx - pad);
  const sy = Math.max(0, by - pad);
  const sw = Math.min(W - sx, bw + pad * 2);
  const sh = Math.min(H - sy, bh + pad * 2);
  if (sw < 8 || sh < 8) return;

  // Detect whether bubble interior is dark (white text on black bubble) or light (black text on white bubble)
  const isDarkBubble =
    bubble.fillMode === 'black' ||
    (bubble.color || '').toLowerCase() === '#ffffff';

  let imgData;
  try {
    imgData = ctx.getImageData(sx, sy, sw, sh);
  } catch {
    // Cross-origin image (e.g. Google Drive) taints canvas so pixel-level getImageData is blocked.
    // Fall back to a clean inset interior pill fill that covers original text while keeping the bubble outline intact.
    const insetX = Math.max(2, bw * 0.05);
    const insetY = Math.max(2, bh * 0.05);
    const rx = bx + insetX;
    const ry = by + insetY;
    const rw = Math.max(4, bw - insetX * 2);
    const rh = Math.max(4, bh - insetY * 2);
    const radius = Math.min(rw, rh) * 0.34;
    ctx.save();
    ctx.fillStyle = isDarkBubble ? '#111111' : '#ffffff';
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(rx, ry, rw, rh, radius);
    } else {
      ctx.rect(rx, ry, rw, rh);
    }
    ctx.fill();
    ctx.restore();
    return;
  }
  const data = imgData.data;
  const total = sw * sh;

  // Classify each pixel as ink (1) or background (0)
  const isInk = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const o = i * 4;
    const lum = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
    if (isDarkBubble) {
      isInk[i] = lum > 95 ? 1 : 0;
    } else {
      isInk[i] = lum < 210 ? 1 : 0;
    }
  }

  // BFS from all 4 outer edges of the padded box:
  // Any ink connected to the outer border (bubble outline, panel border, hair/artwork) is PROTECTED.
  const protectedMask = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const enqueueIfInk = (px, py) => {
    const idx = py * sw + px;
    if (isInk[idx] && !protectedMask[idx]) {
      protectedMask[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < sw; x++) {
    enqueueIfInk(x, 0);
    enqueueIfInk(x, sh - 1);
  }
  for (let y = 0; y < sh; y++) {
    enqueueIfInk(0, y);
    enqueueIfInk(sw - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++];
    const cx = idx % sw;
    const cy = (idx - cx) / sw;
    // 8-neighbor connectivity so diagonal bubble outlines stay 100% protected
    for (let dy = -1; dy <= 1; dy++) {
      const ny = cy + dy;
      if (ny < 0 || ny >= sh) continue;
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = cx + dx;
        if (nx < 0 || nx >= sw) continue;
        const nIdx = ny * sw + nx;
        if (isInk[nIdx] && !protectedMask[nIdx]) {
          protectedMask[nIdx] = 1;
          queue[tail++] = nIdx;
        }
      }
    }
  }

  // Compute exact interior background color from non-ink pixels inside the inner box
  let bgR = isDarkBubble ? 17 : 255;
  let bgG = isDarkBubble ? 17 : 255;
  let bgB = isDarkBubble ? 17 : 255;
  let rSum = 0, gSum = 0, bSum = 0, bgCount = 0;

  const innerX0 = Math.max(0, bx - sx);
  const innerY0 = Math.max(0, by - sy);
  const innerX1 = Math.min(sw, innerX0 + bw);
  const innerY1 = Math.min(sh, innerY0 + bh);

  for (let y = innerY0; y < innerY1; y += 2) {
    for (let x = innerX0; x < innerX1; x += 2) {
      const idx = y * sw + x;
      if (!isInk[idx]) {
        const o = idx * 4;
        rSum += data[o];
        gSum += data[o + 1];
        bSum += data[o + 2];
        bgCount++;
      }
    }
  }
  if (bgCount > 10) {
    bgR = Math.round(rSum / bgCount);
    bgG = Math.round(gSum / bgCount);
    bgB = Math.round(bSum / bgCount);
    if (!isDarkBubble && bgR > 235 && bgG > 235 && bgB > 235) {
      bgR = bgG = bgB = 255;
    }
    if (isDarkBubble && bgR < 32 && bgG < 32 && bgB < 32) {
      bgR = bgG = bgB = 17;
    }
  }

  // Mark isolated interior text pixels (and 1px anti-aliased fringe around them) for clean erasure
  const eraseMask = new Uint8Array(total);
  for (let y = innerY0; y < innerY1; y++) {
    for (let x = innerX0; x < innerX1; x++) {
      const idx = y * sw + x;
      if (isInk[idx] && !protectedMask[idx]) {
        eraseMask[idx] = 1;
        // Dilate 1px to remove gray anti-aliased edge halo of Japanese text
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < innerY0 || ny >= innerY1) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            if (nx < innerX0 || nx >= innerX1) continue;
            const nIdx = ny * sw + nx;
            if (!protectedMask[nIdx]) eraseMask[nIdx] = 1;
          }
        }
      }
    }
  }

  for (let i = 0; i < total; i++) {
    if (eraseMask[i]) {
      const o = i * 4;
      data[o] = bgR;
      data[o + 1] = bgG;
      data[o + 2] = bgB;
      data[o + 3] = 255;
    }
  }

  ctx.putImageData(imgData, sx, sy);
}

// Typeset Vietnamese text directly inside the cleaned bubble (NO background box!)
function drawBubbleText(ctx, bubble, W, H) {
  const text = (bubble.translated || '').trim();
  if (!text) return;

  const bx = bubble.x * W;
  const by = bubble.y * H;
  const bw = bubble.w * W;
  const bh = bubble.h * H;
  const padX = Math.max(6, bw * 0.08);
  const padY = Math.max(6, bh * 0.08);
  const availW = Math.max(20, bw - padX * 2);
  const availH = Math.max(20, bh - padY * 2);

  const fontMeta = getFontById(bubble.fontId);
  const weight = bubble.bold ? '700' : '600';
  const italic = bubble.italic ? 'italic ' : '';

  let fontSize =
    bubble.fontSize > 0
      ? bubble.fontSize * (W / 900)
      : Math.min(44, Math.max(12, Math.round(availH * 0.34)));
  let lines = [];

  if (!bubble.fontSize || bubble.fontSize <= 0) {
    const minSize = Math.max(10, Math.round(W * 0.013));
    for (let s = fontSize; s >= minSize; s -= 1.5) {
      ctx.font = `${italic}${weight} ${s}px ${fontMeta.family}`;
      const candidate = wrapText(ctx, text, availW);
      const lineHeight = s * 1.24;
      const totalH = candidate.length * lineHeight;
      const widest = Math.max(...candidate.map((l) => ctx.measureText(l).width), 0);
      if (totalH <= availH && widest <= availW * 1.03) {
        fontSize = s;
        lines = candidate;
        break;
      }
      if (s - 1.5 < minSize) {
        fontSize = minSize;
        lines = candidate;
      }
    }
  } else {
    ctx.font = `${italic}${weight} ${fontSize}px ${fontMeta.family}`;
    lines = wrapText(ctx, text, availW);
  }

  ctx.save();
  ctx.translate(bx + bw / 2, by + bh / 2);
  if (bubble.rotation) {
    ctx.rotate((bubble.rotation * Math.PI) / 180);
  }

  ctx.font = `${italic}${weight} ${fontSize}px ${fontMeta.family}`;
  ctx.textAlign = bubble.align || 'center';
  ctx.textBaseline = 'middle';

  const lineHeight = fontSize * 1.24;
  const totalH = lines.length * lineHeight;
  const startY = -totalH / 2 + lineHeight / 2;
  const textX = bubble.align === 'left' ? -availW / 2 : bubble.align === 'right' ? availW / 2 : 0;

  lines.forEach((line, i) => {
    const ly = startY + i * lineHeight;
    if (bubble.strokeWidth > 0) {
      ctx.lineWidth = bubble.strokeWidth * (W / 900);
      ctx.strokeStyle = bubble.strokeColor || '#ffffff';
      ctx.lineJoin = 'round';
      ctx.strokeText(line, textX, ly);
    }
    ctx.fillStyle = bubble.color || '#111111';
    ctx.fillText(line, textX, ly);
  });

  ctx.restore();
}

// Main Render Function: Original Manga -> Erase Only Interior Foreign Text -> Crisp Vietnamese Typesetting
export async function renderMangaPageToCanvas(canvas, page, options = {}) {
  const { showOriginal = false } = options;
  if (!page?.imageDataUrl) return;

  const img = await loadImage(page.imageDataUrl);
  const W = img.naturalWidth || 900;
  const H = img.naturalHeight || 1280;

  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, W, H);
  ctx.drawImage(img, 0, 0, W, H);

  if (showOriginal) return;

  // 1. Cleanly erase only the isolated foreign text strokes inside each bubble (no background box!)
  for (const bubble of page.bubbles || []) {
    eraseOriginalTextInsideBubble(ctx, bubble, W, H);
  }

  // 2. Render crisp Vietnamese text directly inside the original manga bubbles
  for (const bubble of page.bubbles || []) {
    drawBubbleText(ctx, bubble, W, H);
  }
}

export async function exportPageAsPng(page, filename = 'manga-translated.png') {
  const offscreen = document.createElement('canvas');
  await renderMangaPageToCanvas(offscreen, page, { showOriginal: false });
  const url = offscreen.toDataURL('image/png');
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
}
