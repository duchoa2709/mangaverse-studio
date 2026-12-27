import {
  uid,
  getStory,
  saveStory,
  getSettings,
  getCurrentUser,
  canEditAndTranslate,
  isStoryPublished,
  getUserStoryProgress,
  setUserStoryProgress,
} from '../db.js';
import { MANGA_FONTS, DEFAULT_GENRE_TAGS } from '../fonts.js';
import { renderMangaPageToCanvas, exportPageAsPng } from '../redraw.js';
import { runMangaTranslationJob, showToast } from '../jobs.js';
import { renderStoryMemoryPanel } from './story-memory.js';
import { fileToDataUrl } from './library.js';
import { openRelinkModal } from './relink-modal.js';
import { renderReaderSidebar } from './reader-sidebar.js';
import {
  syncStoryToLocalFolder,
  syncStoryToGoogleDrive,
  saveDatabaseToGoogleDrive,
  pickLocalFolder,
  getLocalFolderHandle,
  getDriveSessionStatus,
  checkImageLoadable,
} from '../storage-sync.js';
import { getActiveSupabaseConfig, pushAllToSupabase } from '../supabase-sync.js';

function esc(s = '') {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export async function renderMangaStudio(container, storyId, { initialChapterIndex = null, editMode = false, onBack }) {
  let [story, currentUser] = await Promise.all([getStory(storyId), getCurrentUser()]);
  if (!story) {
    onBack();
    return;
  }
  const canEdit = Boolean(editMode && canEditAndTranslate(currentUser));

  // Backward-compatible Manga Chapters support
  if (!Array.isArray(story.chapters) || story.chapters.length === 0) {
    story.chapters = [
      {
        id: uid('mch'),
        title: 'Chương 1',
        pages: story.pages || [],
      },
    ];
  }

  const userProg = getUserStoryProgress(story, currentUser);
  const startChIdx =
    typeof initialChapterIndex === 'number'
      ? initialChapterIndex
      : userProg?.currentChapterIndex || 0;

  const state = {
    chapterIndex: Math.min(Math.max(0, startChIdx), Math.max(0, story.chapters.length - 1)),
    pageIndex: typeof initialChapterIndex === 'number' ? 0 : userProg?.currentPageIndex || 0,
    selectedBubbleId: null,
    inspectorTab: 'bubbles', // 'bubbles' | 'memory' | 'info'
    tool: 'select', // 'select' | 'add-bubble'
    showOriginal: false,
    showBoxes: canEdit,
    zoom: 'fit',
    readMode: canEdit ? 'single' : 'scroll', // 'scroll' (cuộn dọc) | 'single' (từng trang)
    rightCollapsed: false,
    undoStack: [],
    redoStack: [],
    lastTextSnapAt: 0,
  };

  function clearHistory() {
    state.undoStack = [];
    state.redoStack = [];
    updateHistoryButtons();
  }

  function updateHistoryButtons() {
    const uBtn = container.querySelector('#undoPageBtn');
    const rBtn = container.querySelector('#redoPageBtn');
    if (uBtn) uBtn.disabled = state.undoStack.length === 0;
    if (rBtn) rBtn.disabled = state.redoStack.length === 0;
  }

  function pushUndoSnapshot(coalesceText = false) {
    const page = currentPage();
    if (!page) return;
    const now = Date.now();
    if (coalesceText && now - state.lastTextSnapAt < 700 && state.undoStack.length > 0) {
      state.lastTextSnapAt = now;
      return;
    }
    state.lastTextSnapAt = now;
    const snap = JSON.stringify(page.bubbles || []);
    if (state.undoStack[state.undoStack.length - 1] === snap) return;
    state.undoStack.push(snap);
    if (state.undoStack.length > 50) state.undoStack.shift();
    state.redoStack = [];
    updateHistoryButtons();
  }

  async function performUndo() {
    const page = currentPage();
    if (!canEdit || !page || state.undoStack.length === 0) return;
    state.redoStack.push(JSON.stringify(page.bubbles || []));
    const prevSnap = state.undoStack.pop();
    page.bubbles = JSON.parse(prevSnap);
    if (state.selectedBubbleId && !page.bubbles.some((b) => b.id === state.selectedBubbleId)) {
      state.selectedBubbleId = null;
    }
    await saveStory(story);
    updateHistoryButtons();
    renderInspector();
    await renderCanvasAndOverlays();
    showToast('Đã hoàn tác (Ctrl+Z)', 'info', 1600);
  }

  async function performRedo() {
    const page = currentPage();
    if (!canEdit || !page || state.redoStack.length === 0) return;
    state.undoStack.push(JSON.stringify(page.bubbles || []));
    const nextSnap = state.redoStack.pop();
    page.bubbles = JSON.parse(nextSnap);
    await saveStory(story);
    updateHistoryButtons();
    renderInspector();
    await renderCanvasAndOverlays();
    showToast('Đã làm lại (Ctrl+Y)', 'info', 1600);
  }

  function currentChapter() {
    return story.chapters[state.chapterIndex] || story.chapters[0];
  }

  function chapterPages() {
    const ch = currentChapter();
    if (!ch.pages) ch.pages = [];
    // Keep story.pages pointing to active chapter pages for translation/sync compatibility
    story.pages = ch.pages;
    return ch.pages;
  }

  // Clamp pageIndex within active chapter
  state.pageIndex = Math.min(state.pageIndex, Math.max(0, chapterPages().length - 1));

  async function persistReadingProgress() {
    if (canEdit) return; // Don't pollute reading history when Admin/Editor is just editing in Studio
    const pages = chapterPages();
    const total = pages.length || 0;
    const percent = total > 0 ? Math.min(100, Math.round(((state.pageIndex + 1) / total) * 100)) : 0;
    setUserStoryProgress(story, currentUser, {
      currentChapterIndex: state.chapterIndex,
      currentPageIndex: state.pageIndex,
      percent,
    });
    await saveStory(story);
  }

  function currentPage() {
    return chapterPages()[state.pageIndex] || null;
  }

  let scrollObserver = null;

  const switchMangaChapter = async (nextChIdx) => {
    if (nextChIdx < 0 || nextChIdx >= story.chapters.length) return;
    state.chapterIndex = nextChIdx;
    state.pageIndex = 0;
    state.selectedBubbleId = null;
    clearHistory();
    await persistReadingProgress();
    syncSidebarChapterSelect();
    renderPageList();
    updatePageCounter();
    if (canEdit) renderInspector();
    renderFloatingHud();
    await renderCanvasAndOverlays();
    const stage = container.querySelector('#canvasStage');
    if (stage) stage.scrollTop = 0;
  };

  const jumpToMangaPage = async (idx) => {
    const totalPg = chapterPages().length;
    if (!totalPg) return;
    const clamped = Math.max(0, Math.min(totalPg - 1, idx));
    state.pageIndex = clamped;
    state.selectedBubbleId = null;
    clearHistory();
    await persistReadingProgress();
    renderPageList();
    updatePageCounter();
    renderFloatingHud();
    if (state.readMode === 'scroll') {
      const el = container.querySelector(`[data-scroll-pidx="${clamped}"]`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      if (canEdit) renderInspector();
      await renderCanvasAndOverlays();
    }
  };

  function renderFloatingHud() {
    const dock = canEdit
      ? state.inspectorTab === 'reader'
        ? container.querySelector('#inspectorBody')
        : null
      : container.querySelector('#mangaRightDock');

    const expandFab = container.querySelector('#mangaExpandDockFab');
    if (expandFab) {
      expandFab.classList.toggle('hidden', canEdit || !state.rightCollapsed);
    }
    if (!dock) return;

    renderReaderSidebar(dock, {
      story,
      type: 'manga',
      chapterIndex: state.chapterIndex,
      pageIndex: state.pageIndex,
      totalPages: chapterPages().length,
      readMode: state.readMode,
      onHome: onBack,
      onCollapse: () => {
        if (canEdit) return;
        state.rightCollapsed = !state.rightCollapsed;
        container.querySelector('.studio-layout')?.classList.toggle('right-collapsed', state.rightCollapsed);
        if (expandFab) expandFab.classList.toggle('hidden', !state.rightCollapsed);
        setTimeout(() => renderCanvasAndOverlays(), 60);
      },
      onSwitchChapter: switchMangaChapter,
      onSwitchPage: jumpToMangaPage,
      onToggleReadMode: async () => {
        state.readMode = state.readMode === 'scroll' ? 'single' : 'scroll';
        showToast(
          state.readMode === 'scroll' ? 'Đã bật chế độ Cuộn dọc đọc truyện!' : 'Đã chuyển sang chế độ Đọc từng trang.',
          'info',
          2200
        );
        renderFloatingHud();
        await renderCanvasAndOverlays();
      },
      onAuthRefresh: () => {
        // Reload view to reflect auth changes if needed
      },
    });
  }

  async function renderVerticalScrollStack() {
    const scrollContainer = container.querySelector('#mangaScrollStack');
    const wrapper = container.querySelector('#canvasWrapper');
    const missingBanner = container.querySelector('#missingImageBanner');
    const stage = container.querySelector('#canvasStage');
    if (!scrollContainer || !wrapper) return;

    if (scrollObserver) {
      scrollObserver.disconnect();
      scrollObserver = null;
    }

    wrapper.classList.add('hidden');
    if (missingBanner) missingBanner.classList.add('hidden');
    scrollContainer.classList.remove('hidden');

    const pages = chapterPages();
    if (!pages.length) {
      scrollContainer.innerHTML = `<div class="panel" style="margin:auto;text-align:center"><p class="muted">Chương này chưa có trang ảnh nào.</p></div>`;
      return;
    }

    const availW = Math.max(320, (stage?.clientWidth || 760) - 64);
    const hasNextCh = state.chapterIndex < story.chapters.length - 1;

    scrollContainer.innerHTML = `
      ${pages
        .map(
          (p, idx) => `
        <div class="manga-scroll-page" data-scroll-pidx="${idx}">
          <canvas id="scrollCanvas_${idx}"></canvas>
        </div>
      `
        )
        .join('')}
      ${
        hasNextCh
          ? `<div style="margin-top:18px">
              <button id="scrollNextChBtn" class="btn btn-primary">Đọc tiếp ${esc(story.chapters[state.chapterIndex + 1].title)} →</button>
            </div>`
          : `<div class="muted-xs" style="margin-top:16px">— Hết ${esc(currentChapter().title)} —</div>`
      }
    `;

    scrollContainer.querySelector('#scrollNextChBtn')?.addEventListener('click', async () => {
      state.chapterIndex++;
      state.pageIndex = 0;
      await persistReadingProgress();
      renderPageList();
      updatePageCounter();
      renderFloatingHud();
      await renderCanvasAndOverlays();
      if (stage) stage.scrollTop = 0;
    });

    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      const c = scrollContainer.querySelector(`#scrollCanvas_${i}`);
      if (!c) continue;
      const ok = await checkImageLoadable(p.imageDataUrl);
      if (!ok) {
        c.parentElement.innerHTML = `<div class="panel" style="padding:36px;text-align:center">⚠️ Trang ${i + 1} không tải được ảnh</div>`;
        continue;
      }
      await renderMangaPageToCanvas(c, p, { showOriginal: state.showOriginal });
      const scale = state.zoom === 'fit' ? Math.min(1, availW / c.width) : Number(state.zoom) || 0.78;
      c.style.width = `${Math.round(c.width * scale)}px`;
      c.style.height = `${Math.round(c.height * scale)}px`;
    }

    // Track current visible page on scroll & update top-right HUD live
    scrollObserver = new IntersectionObserver(
      (entries) => {
        let best = null;
        for (const entry of entries) {
          if (entry.isIntersecting && (!best || entry.intersectionRatio > best.intersectionRatio)) {
            best = entry;
          }
        }
        if (best) {
          const idx = Number(best.target.getAttribute('data-scroll-pidx'));
          if (!Number.isNaN(idx) && idx !== state.pageIndex) {
            state.pageIndex = idx;
            persistReadingProgress();
            updatePageCounter();
            renderPageList();
            renderFloatingHud();
          }
        }
      },
      { root: stage, threshold: [0.25, 0.5, 0.75] }
    );

    scrollContainer.querySelectorAll('[data-scroll-pidx]').forEach((el) => scrollObserver.observe(el));
  }

  async function renderCanvasAndOverlays() {
    const scrollContainer = container.querySelector('#mangaScrollStack');
    if (state.readMode === 'scroll') {
      await renderVerticalScrollStack();
      return;
    }
    if (scrollObserver) {
      scrollObserver.disconnect();
      scrollObserver = null;
    }
    if (scrollContainer) scrollContainer.classList.add('hidden');

    const canvas = container.querySelector('#mangaCanvas');
    const overlay = container.querySelector('#bubbleOverlay');
    const wrapper = container.querySelector('#canvasWrapper');
    const missingBanner = container.querySelector('#missingImageBanner');
    const page = currentPage();
    if (!canvas || !overlay || !wrapper) return;
    if (!page) {
      wrapper.classList.add('hidden');
      if (missingBanner) missingBanner.classList.add('hidden');
      return;
    }

    const loadable = await checkImageLoadable(page.imageDataUrl);
    if (!loadable) {
      if (page.mediaStatus !== 'missing') {
        page.mediaStatus = 'missing';
        await saveStory(story);
        renderPageList();
      }
      wrapper.classList.add('hidden');
      if (missingBanner) missingBanner.classList.remove('hidden');
      return;
    }

    if (page.mediaStatus === 'missing') {
      page.mediaStatus = 'ok';
      await saveStory(story);
      renderPageList();
    }
    wrapper.classList.remove('hidden');
    if (missingBanner) missingBanner.classList.add('hidden');

    await renderMangaPageToCanvas(canvas, page, { showOriginal: state.showOriginal });

    const stage = container.querySelector('#canvasStage');
    let scale = Number(state.zoom);
    if (state.zoom === 'fit' || !scale) {
      const availW = Math.max(320, (stage?.clientWidth || 720) - 56);
      scale = Math.min(1, availW / canvas.width);
    }

    const displayW = Math.round(canvas.width * scale);
    const displayH = Math.round(canvas.height * scale);
    canvas.style.width = `${displayW}px`;
    canvas.style.height = `${displayH}px`;
    wrapper.style.width = `${displayW}px`;
    wrapper.style.height = `${displayH}px`;

    wrapper.className = `canvas-wrapper ${state.tool === 'add-bubble' ? 'mode-add-bubble' : ''}`;

    // Render interactive boxes only for authorized editors in select mode
    if (canEdit && state.showBoxes && !state.showOriginal && state.tool === 'select') {
      overlay.innerHTML = (page.bubbles || [])
        .map(
          (b, idx) => `
          <div class="bubble-box ${b.id === state.selectedBubbleId ? 'selected' : ''}"
               data-bid="${b.id}"
               style="left:${b.x * 100}%;top:${b.y * 100}%;width:${b.w * 100}%;height:${b.h * 100}%">
            <span class="bubble-index">${idx + 1}</span>
            <span class="bubble-resize-handle" data-resize="${b.id}"></span>
          </div>
        `
        )
        .join('');
      bindOverlayDrag(overlay, wrapper, page);
    } else {
      overlay.innerHTML = '';
    }
  }

  function bindOverlayDrag(overlay, wrapper, page) {
    overlay.querySelectorAll('.bubble-box').forEach((boxEl) => {
      const bid = boxEl.dataset.bid;
      const bubble = page.bubbles.find((b) => b.id === bid);
      if (!bubble) return;

      boxEl.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        const isResize = e.target.classList.contains('bubble-resize-handle');
        state.selectedBubbleId = bid;
        overlay.querySelectorAll('.bubble-box').forEach((el) => el.classList.toggle('selected', el.dataset.bid === bid));
        renderInspector();

        const rect = wrapper.getBoundingClientRect();
        const startX = e.clientX;
        const startY = e.clientY;
        const origX = bubble.x;
        const origY = bubble.y;
        const origW = bubble.w;
        const origH = bubble.h;
        let moved = false;

        const onMove = (me) => {
          if (!moved) {
            pushUndoSnapshot(false);
            moved = true;
          }
          const dx = (me.clientX - startX) / rect.width;
          const dy = (me.clientY - startY) / rect.height;
          if (isResize) {
            bubble.w = Math.max(0.05, Math.min(1 - bubble.x, origW + dx));
            bubble.h = Math.max(0.04, Math.min(1 - bubble.y, origH + dy));
          } else {
            bubble.x = Math.max(0, Math.min(1 - bubble.w, origX + dx));
            bubble.y = Math.max(0, Math.min(1 - bubble.h, origY + dy));
          }
          boxEl.style.left = `${bubble.x * 100}%`;
          boxEl.style.top = `${bubble.y * 100}%`;
          boxEl.style.width = `${bubble.w * 100}%`;
          boxEl.style.height = `${bubble.h * 100}%`;
          renderMangaPageToCanvas(container.querySelector('#mangaCanvas'), page, { showOriginal: false });
        };

        const onUp = async () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          await saveStory(story);
        };

        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });
    });
  }

  function renderInspector() {
    const body = container.querySelector('#inspectorBody');
    if (!body) return;
    container.querySelectorAll('.inspector-tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.itab === state.inspectorTab);
    });

    if (state.inspectorTab === 'reader') {
      body.style.padding = '0';
      renderFloatingHud();
      return;
    }
    body.style.padding = '';

    if (state.inspectorTab === 'memory') {
      renderStoryMemoryPanel(body, story, {
        onStoryUpdated: (updated) => {
          story = updated;
        },
      });
      return;
    }

    if (state.inspectorTab === 'info') {
      const tagsSet = new Set(story.tags || []);
      const allTags = Array.from(new Set([...DEFAULT_GENRE_TAGS, ...(story.tags || [])]));
      body.innerHTML = `
        <div class="col-gap">
          <div class="field">
            <label>Tên truyện</label>
            <input id="infoTitle" class="input" value="${esc(story.title)}" />
          </div>
          <div class="field">
            <label>Ngôn ngữ gốc</label>
            <input id="infoLang" class="input" value="${esc(story.sourceLang || '')}" />
          </div>
          <div class="field">
            <label>Tag thể loại</label>
            <div class="tag-bar">
              ${allTags
                .map((t) => `<button type="button" class="tag-chip ${tagsSet.has(t) ? 'active' : ''}" data-it="${esc(t)}">${esc(t)}</button>`)
                .join('')}
            </div>
          </div>
          <button id="saveInfoBtn" class="btn btn-primary btn-sm">Lưu thông tin</button>
        </div>
      `;
      body.querySelectorAll('[data-it]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const t = btn.dataset.it;
          if (tagsSet.has(t)) tagsSet.delete(t);
          else tagsSet.add(t);
          btn.classList.toggle('active');
        });
      });
      body.querySelector('#saveInfoBtn')?.addEventListener('click', async () => {
        story.title = body.querySelector('#infoTitle').value.trim() || story.title;
        story.sourceLang = body.querySelector('#infoLang').value.trim();
        story.tags = Array.from(tagsSet);
        await saveStory(story);
        showToast('Đã cập nhật thông tin & tag truyện!', 'success');
        const titleEl = container.querySelector('#studioStoryTitle');
        if (titleEl) titleEl.textContent = story.title;
      });
      return;
    }

    // Bubbles & Font Inspector
    const page = currentPage();
    if (!page) {
      body.innerHTML = `<p class="muted-xs">Hãy tải thêm ảnh trang manga ở cột bên trái.</p>`;
      return;
    }

    const bubbles = page.bubbles || [];
    const selected = bubbles.find((b) => b.id === state.selectedBubbleId) || null;

    body.innerHTML = `
      ${
        selected
          ? `
        <div class="col-gap" style="padding-bottom:12px;border-bottom:1px solid var(--border)">
          <div class="row-between">
            <strong style="font-size:13.5px">Chỉnh sửa khung thoại</strong>
            <button id="delBubbleBtn" class="btn btn-danger btn-xs">Xóa khung</button>
          </div>

          ${selected.original ? `<div class="muted-xs">Gốc: ${esc(selected.original)}</div>` : ''}

          <div class="field">
            <label>Lời dịch tiếng Việt</label>
            <textarea id="bubTextInput" class="textarea" rows="3">${esc(selected.translated)}</textarea>
          </div>

          <div class="field">
            <label>Chọn Font chữ khớp phong cách Manga</label>
            <div class="font-grid">
              ${MANGA_FONTS.map(
                (f) => `
                <button type="button" class="font-option ${selected.fontId === f.id ? 'active' : ''}" data-pick-font="${f.id}">
                  <span class="sample" style="font-family:${f.family}">Tiếng Việt</span>
                  <span class="meta">${f.name} • ${f.label}</span>
                </button>
              `
              ).join('')}
            </div>
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
            <div class="field">
              <label>Cỡ chữ (0 = tự vừa)</label>
              <input id="bubSizeInput" type="number" min="0" max="96" class="input" value="${selected.fontSize || 0}" />
            </div>
            <div class="field">
              <label>Xoay (độ)</label>
              <input id="bubRotInput" type="number" min="-45" max="45" class="input" value="${selected.rotation || 0}" />
            </div>
          </div>

          <div class="field">
            <label>Chế độ xử lý chữ gốc (không vẽ nền đè)</label>
            <select id="bubFillMode" class="select">
              <option value="clean-text" ${selected.fillMode !== 'transparent' ? 'selected' : ''}>Tự xóa nét chữ gốc trong bong bóng</option>
              <option value="transparent" ${selected.fillMode === 'transparent' ? 'selected' : ''}>Chỉ chèn chữ (không xóa)</option>
            </select>
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px">
            <div class="field">
              <label>Màu chữ</label>
              <input id="bubColor" type="color" class="input" style="height:36px;padding:3px" value="${selected.color || '#111827'}" />
            </div>
            <div class="field">
              <label>Màu viền</label>
              <input id="bubStrokeColor" type="color" class="input" style="height:36px;padding:3px" value="${selected.strokeColor || '#ffffff'}" />
            </div>
            <div class="field">
              <label>Độ dày viền</label>
              <input id="bubStrokeW" type="number" min="0" max="12" class="input" value="${selected.strokeWidth || 0}" />
            </div>
          </div>

          <div class="row-gap">
            <label class="row-gap-sm" style="cursor:pointer"><input id="bubBold" type="checkbox" ${selected.bold ? 'checked' : ''} /> <strong>Đậm</strong></label>
            <label class="row-gap-sm" style="cursor:pointer"><input id="bubItalic" type="checkbox" ${selected.italic ? 'checked' : ''} /> <em>Nghiêng</em></label>
          </div>
        </div>
      `
          : `<div class="muted-xs">Nhấn vào một bong bóng thoại trên ảnh hoặc chọn trong danh sách bên dưới để chỉnh sửa lời dịch, font chữ và kiểu Redraw.</div>`
      }

      <div class="col-gap" style="gap:7px">
        <strong style="font-size:12.5px">Danh sách khung thoại (${bubbles.length})</strong>
        ${
          bubbles.length === 0
            ? `<div class="muted-xs">Trang này chưa có khung thoại. Bấm <strong>"Dịch & Redraw trang này"</strong> ở thanh công cụ phía trên!</div>`
            : bubbles
                .map(
                  (b, i) => `
                <div class="bubble-list-item ${b.id === state.selectedBubbleId ? 'active' : ''}" data-sel-bub="${b.id}">
                  <div class="orig">#${i + 1} ${b.speaker ? `• ${esc(b.speaker)}` : ''} ${esc(b.original)}</div>
                  <div class="trans">${esc(b.translated)}</div>
                </div>
              `
                )
                .join('')
        }
      </div>
    `;

    // Bind list selection
    body.querySelectorAll('[data-sel-bub]').forEach((el) => {
      el.addEventListener('click', () => {
        state.selectedBubbleId = el.dataset.selBub;
        renderInspector();
        renderCanvasAndOverlays();
      });
    });

    if (selected) {
      const applyUpdate = async (mutator, coalesce = false) => {
        pushUndoSnapshot(coalesce);
        mutator(selected);
        await saveStory(story);
        await renderCanvasAndOverlays();
      };

      body.querySelector('#bubTextInput')?.addEventListener('input', (e) => {
        applyUpdate((b) => (b.translated = e.target.value), true);
        const listEl = body.querySelector(`[data-sel-bub="${selected.id}"] .trans`);
        if (listEl) listEl.textContent = e.target.value;
      });
      body.querySelectorAll('[data-pick-font]').forEach((btn) => {
        btn.addEventListener('click', () => {
          applyUpdate((b) => (b.fontId = btn.dataset.pickFont));
          body.querySelectorAll('[data-pick-font]').forEach((x) => x.classList.toggle('active', x === btn));
        });
      });
      body.querySelector('#bubSizeInput')?.addEventListener('input', (e) => applyUpdate((b) => (b.fontSize = Number(e.target.value) || 0), true));
      body.querySelector('#bubRotInput')?.addEventListener('input', (e) => applyUpdate((b) => (b.rotation = Number(e.target.value) || 0), true));
      body.querySelector('#bubFillMode')?.addEventListener('change', (e) => applyUpdate((b) => (b.fillMode = e.target.value)));
      body.querySelector('#bubColor')?.addEventListener('input', (e) => applyUpdate((b) => (b.color = e.target.value), true));
      body.querySelector('#bubStrokeColor')?.addEventListener('input', (e) => applyUpdate((b) => (b.strokeColor = e.target.value), true));
      body.querySelector('#bubStrokeW')?.addEventListener('input', (e) => applyUpdate((b) => (b.strokeWidth = Number(e.target.value) || 0), true));
      body.querySelector('#bubBold')?.addEventListener('change', (e) => applyUpdate((b) => (b.bold = e.target.checked)));
      body.querySelector('#bubItalic')?.addEventListener('change', (e) => applyUpdate((b) => (b.italic = e.target.checked)));

      body.querySelector('#delBubbleBtn')?.addEventListener('click', async () => {
        pushUndoSnapshot(false);
        page.bubbles = page.bubbles.filter((b) => b.id !== selected.id);
        state.selectedBubbleId = null;
        await saveStory(story);
        renderInspector();
        renderCanvasAndOverlays();
      });
    }
  }

  function renderPageList() {
    const listEl = container.querySelector('#studioPageList');
    if (!listEl) return;
    const pages = chapterPages();
    listEl.innerHTML = pages.length
      ? pages
          .map((p, idx) => {
            const isMissing = p.mediaStatus === 'missing' || !p.imageDataUrl;
            return `
          <div class="page-thumb-item ${idx === state.pageIndex ? 'active' : ''}" data-pidx="${idx}">
            ${
              isMissing
                ? `<div class="page-thumb-img" style="display:grid;place-items:center;background:rgba(239,68,68,0.16);color:#fca5a5;font-size:18px">⚠️</div>`
                : `<img class="page-thumb-img" src="${p.imageDataUrl}" referrerpolicy="no-referrer" alt="" />`
            }
            <div class="page-thumb-meta">
              <strong>Trang ${idx + 1}</strong>
              ${
                isMissing
                  ? `<span class="status-pill" style="background:rgba(239,68,68,0.2);color:#fca5a5">⚠️ Mất ảnh</span>`
                  : `<span class="status-pill ${p.status || 'pending'}">
                      ${p.status === 'done' ? 'Đã dịch' : p.status === 'translating' ? 'Đang dịch...' : 'Chưa dịch'}
                    </span>`
              }
            </div>
          </div>
        `;
          })
          .join('')
      : `<div class="muted-xs" style="padding:12px">Chưa có trang ảnh nào. Hãy nhấn "+ Thêm ảnh trang".</div>`;

    listEl.querySelectorAll('[data-pidx]').forEach((el) => {
      el.addEventListener('click', async () => {
        state.pageIndex = Number(el.dataset.pidx);
        state.selectedBubbleId = null;
        await persistReadingProgress();
        renderPageList();
        updatePageCounter();
        renderFloatingHud();
        if (state.readMode === 'scroll') {
          const target = container.querySelector(`[data-scroll-pidx="${state.pageIndex}"]`);
          if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else {
          renderInspector();
          renderCanvasAndOverlays();
        }
      });
    });
  }

  function updatePageCounter() {
    const el = container.querySelector('#pageCounterText');
    if (el) {
      const total = chapterPages().length;
      el.textContent = total ? `Trang ${state.pageIndex + 1} / ${total}` : '0 trang';
    }
  }

  // Initial Shell Render (Full Studio for Editors/Admin; Fullscreen Docked Reader + Comments for Readers/Guests)
  const isPub = isStoryPublished(story);
  container.innerHTML = `
    <button id="mangaExpandDockFab" class="reader-expand-fab hidden" title="Mở bảng chuyển chương & bình luận">☰ Chuyển chương & Bình luận</button>
    <div class="studio-layout ${canEdit ? '' : 'reader-only'}">
      ${
        canEdit
          ? `
        <!-- Left: Page List & Upload (Editors/Admin only) -->
        <aside class="studio-sidebar">
          <div class="studio-sidebar-header">
            <div class="row-between">
              <button id="backToLibBtn" class="btn btn-ghost btn-xs">← Thư viện</button>
              <span class="mini-tag">${esc(story.sourceLang || 'Auto')}</span>
            </div>
            <strong id="studioStoryTitle" style="font-size:14px;line-height:1.3">${esc(story.title)}</strong>
            <div class="field" style="gap:4px">
              <label style="font-size:11px">Chọn chương đọc (${story.chapters.length})</label>
              <select id="sidebarChapterSel" class="select" style="padding:6px 8px;font-size:12.5px">
                ${story.chapters
                  .map(
                    (c, idx) => `<option value="${idx}" ${idx === state.chapterIndex ? 'selected' : ''}>${esc(c.title)} (${(c.pages || []).length} trang)</option>`
                  )
                  .join('')}
              </select>
            </div>
            <div class="col-gap" style="gap:6px">
              <button id="togglePublishStoryBtn" class="btn btn-sm ${isPub ? 'btn-secondary' : 'btn-primary'}" style="width:100%">
                ${isPub ? '✅ Đã xuất bản (Ẩn về nháp)' : '📢 Xuất bản truyện'}
              </button>
              <button id="addMangaChapterBtn" class="btn btn-xs" style="width:100%">+ Thêm chương Manga mới</button>
              <label class="btn btn-secondary btn-sm" style="cursor:pointer;width:100%">
                + Thêm ảnh trang
                <input id="addMorePagesInput" type="file" accept="image/*" multiple class="hidden" />
              </label>
              <button id="translateAllPagesBtn" class="btn btn-primary btn-sm" style="width:100%">✨ Dịch toàn bộ chương</button>
              <button id="saveFinishSyncBtn" class="btn btn-secondary btn-sm" style="width:100%" title="Lưu toàn bộ chỉnh sửa và tự động đồng bộ theo chế độ đã chọn (Local hoặc Google Drive)">💾 Lưu hoàn thành & Đồng bộ</button>
              <button id="openRelinkBtn" class="btn btn-ghost btn-xs" style="width:100%;border:1px dashed var(--border-strong)" title="Kiểm tra & liên kết lại ảnh bị mất">🔗 Kiểm tra & Relink ảnh</button>
            </div>
          </div>
          <div id="studioPageList" class="page-list"></div>
        </aside>
      `
          : ''
      }

      <!-- Center: Manga Canvas / Vertical Scroll Reader -->
      <section class="studio-center">
        ${
          canEdit
            ? `
          <div class="studio-toolbar">
            <div class="row-gap-sm">
              <button id="prevPageBtn" class="btn btn-sm">◀</button>
              <span id="pageCounterText" style="font-weight:600;font-size:13px;min-width:86px;text-align:center"></span>
              <button id="nextPageBtn" class="btn btn-sm">▶</button>
              <button id="translateCurrentBtn" class="btn btn-primary btn-sm" style="margin-left:6px">✨ Dịch trang này</button>
            </div>

            <div class="row-gap-sm">
              <div class="seg-tabs">
                <button class="seg-tab active" data-tool="select" title="Chọn & kéo khung thoại">Chọn khung</button>
                <button class="seg-tab" data-tool="add-bubble" title="Nhấn lên ảnh để thêm khung thoại mới">+ Thêm thoại</button>
              </div>
              <button id="undoPageBtn" class="btn btn-sm" disabled title="Hoàn tác thao tác vừa làm (Ctrl + Z)">↶</button>
              <button id="redoPageBtn" class="btn btn-sm" disabled title="Làm lại thao tác vừa hoàn tác (Ctrl + Y)">↷</button>
            </div>

            <div class="row-gap-sm">
              <button id="toggleCompareBtn" class="btn btn-sm" title="So sánh ảnh gốc và bản đã dịch">Ảnh gốc</button>
              <button id="toggleBoxesBtn" class="btn btn-sm" title="Ẩn/hiện đường viền khung chỉnh sửa">Ẩn khung</button>
              <select id="zoomSelect" class="select" style="width:auto;padding:5px 8px;font-size:12px">
                <option value="fit" selected>Vừa khung</option>
                <option value="0.55">55%</option>
                <option value="0.78">78%</option>
                <option value="1">100%</option>
                <option value="1.25">125%</option>
              </select>
              <button id="exportPngBtn" class="btn btn-secondary btn-sm">Tải PNG</button>
            </div>
          </div>
        `
            : ''
        }

        <div class="canvas-stage" id="canvasStage" style="${canEdit ? '' : 'padding:12px 16px'}">
          <div id="missingImageBanner" class="panel hidden" style="max-width:440px;margin:auto;text-align:center">
            <div style="font-size:36px;margin-bottom:8px">⚠️</div>
            <h3 style="margin:0 0 6px">Không tìm thấy ảnh trang này</h3>
            <p class="muted-xs" style="margin-bottom:14px">${
              canEdit
                ? 'Ảnh có thể đã bị xóa, di chuyển hoặc lỗi đường dẫn. Bạn có thể Relink lại từ thư mục máy tính, chọn ảnh thay thế hoặc khôi phục từ Google Drive.'
                : 'Trang ảnh hiện tạm thời không tải được.'
            }</p>
            ${canEdit ? `<button id="bannerRelinkBtn" class="btn btn-primary btn-sm">🔗 Relink lại ảnh ngay</button>` : ''}
          </div>
          <div id="canvasWrapper" class="canvas-wrapper">
            <canvas id="mangaCanvas"></canvas>
            <div id="bubbleOverlay" class="bubble-overlay-layer"></div>
          </div>
          <div id="mangaScrollStack" class="manga-scroll-stack hidden"></div>
        </div>
      </section>

      ${
        canEdit
          ? `
        <!-- Right: Inspector + Reader/Comments Tab (Editors & Admin) -->
        <aside class="studio-inspector">
          <div class="inspector-tabs" style="grid-template-columns:repeat(4,1fr)">
            <button class="inspector-tab active" data-itab="bubbles">Thoại</button>
            <button class="inspector-tab" data-itab="memory">Mạch</button>
            <button class="inspector-tab" data-itab="info">Tag</button>
            <button class="inspector-tab" data-itab="reader">Bình luận</button>
          </div>
          <div id="inspectorBody" class="inspector-body"></div>
        </aside>
      `
          : `
        <!-- Right: Full-Height Docked Reader & Comments Sidebar (Matches user reference 1:1) -->
        <aside id="mangaRightDock" class="reader-right-dock"></aside>
      `
      }
    </div>
  `;

  container.querySelector('#mangaExpandDockFab')?.addEventListener('click', () => {
    state.rightCollapsed = false;
    container.querySelector('.studio-layout')?.classList.remove('right-collapsed');
    container.querySelector('#mangaExpandDockFab')?.classList.add('hidden');
    setTimeout(() => renderCanvasAndOverlays(), 60);
  });

  // Bindings
  container.querySelector('#backToLibBtn')?.addEventListener('click', onBack);

  container.querySelector('#togglePublishStoryBtn')?.addEventListener('click', async (e) => {
    story.published = !isStoryPublished(story);
    await saveStory(story);
    e.target.className = `btn btn-sm ${story.published ? 'btn-secondary' : 'btn-primary'}`;
    e.target.textContent = story.published ? '✅ Đã xuất bản (Ẩn về nháp)' : '📢 Xuất bản truyện';
    showToast(
      story.published ? `Đã xuất bản "${story.title}" cho độc giả!` : `Đã chuyển "${story.title}" về Bản nháp.`,
      story.published ? 'success' : 'info'
    );
  });

  function syncSidebarChapterSelect() {
    const sel = container.querySelector('#sidebarChapterSel');
    if (!sel) return;
    sel.innerHTML = story.chapters
      .map(
        (c, idx) => `<option value="${idx}" ${idx === state.chapterIndex ? 'selected' : ''}>${esc(c.title)} (${(c.pages || []).length} trang)</option>`
      )
      .join('');
  }

  container.querySelector('#sidebarChapterSel')?.addEventListener('change', async (e) => {
    const idx = Number(e.target.value);
    if (idx < 0 || idx >= story.chapters.length) return;
    state.chapterIndex = idx;
    state.pageIndex = 0;
    state.selectedBubbleId = null;
    await persistReadingProgress();
    renderPageList();
    updatePageCounter();
    renderFloatingHud();
    if (canEdit) renderInspector();
    await renderCanvasAndOverlays();
    const stage = container.querySelector('#canvasStage');
    if (stage) stage.scrollTop = 0;
  });

  container.querySelector('#addMangaChapterBtn')?.addEventListener('click', async () => {
    const nextNum = story.chapters.length + 1;
    story.chapters.push({
      id: uid('mch'),
      title: `Chương ${nextNum}`,
      pages: [],
    });
    state.chapterIndex = story.chapters.length - 1;
    state.pageIndex = 0;
    state.selectedBubbleId = null;
    chapterPages();
    await saveStory(story);
    showToast(`Đã tạo Chương ${nextNum}! Hãy thêm ảnh trang cho chương này.`, 'success');
    syncSidebarChapterSelect();
    renderPageList();
    updatePageCounter();
    renderInspector();
    renderFloatingHud();
    await renderCanvasAndOverlays();
  });

  container.querySelectorAll('.inspector-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.inspectorTab = tab.dataset.itab;
      renderInspector();
    });
  });

  container.querySelectorAll('[data-tool]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tool = btn.dataset.tool;
      container.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b === btn));
      renderCanvasAndOverlays();
    });
  });

  container.querySelector('#toggleCompareBtn')?.addEventListener('click', (e) => {
    state.showOriginal = !state.showOriginal;
    e.target.classList.toggle('btn-primary', state.showOriginal);
    e.target.textContent = state.showOriginal ? 'Đang xem gốc' : 'Ảnh gốc';
    renderCanvasAndOverlays();
  });

  container.querySelector('#toggleBoxesBtn')?.addEventListener('click', (e) => {
    state.showBoxes = !state.showBoxes;
    e.target.textContent = state.showBoxes ? 'Ẩn khung' : 'Hiện khung';
    renderCanvasAndOverlays();
  });

  container.querySelector('#zoomSelect')?.addEventListener('change', (e) => {
    state.zoom = e.target.value === 'fit' ? 'fit' : Number(e.target.value);
    renderCanvasAndOverlays();
  });

  container.querySelector('#undoPageBtn')?.addEventListener('click', performUndo);
  container.querySelector('#redoPageBtn')?.addEventListener('click', performRedo);

  // Global Ctrl+Z / Ctrl+Y keyboard shortcut (auto-cleans up when leaving Manga Studio)
  if (canEdit) {
    if (window.__mangaUndoHandler) {
      window.removeEventListener('keydown', window.__mangaUndoHandler);
    }
    window.__mangaUndoHandler = (e) => {
      if (!document.body.contains(container)) {
        window.removeEventListener('keydown', window.__mangaUndoHandler);
        return;
      }
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || document.activeElement?.isContentEditable) return;

      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        performUndo();
      } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
        e.preventDefault();
        performRedo();
      }
    };
    window.addEventListener('keydown', window.__mangaUndoHandler);
  }

  container.querySelector('#prevPageBtn')?.addEventListener('click', async () => {
    if (state.pageIndex > 0) {
      state.pageIndex--;
      state.selectedBubbleId = null;
      clearHistory();
      await persistReadingProgress();
      renderPageList();
      updatePageCounter();
      renderInspector();
      renderCanvasAndOverlays();
    }
  });

  container.querySelector('#nextPageBtn')?.addEventListener('click', async () => {
    if (state.pageIndex < (chapterPages().length || 1) - 1) {
      state.pageIndex++;
      state.selectedBubbleId = null;
      clearHistory();
      await persistReadingProgress();
      renderPageList();
      updatePageCounter();
      renderInspector();
      renderCanvasAndOverlays();
    }
  });

  // Upload additional manga pages into active chapter
  container.querySelector('#addMorePagesInput')?.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []).filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const pages = chapterPages();
    for (const file of files) {
      const dataUrl = await fileToDataUrl(file);
      pages.push({
        id: uid('pg'),
        name: file.name,
        imageDataUrl: dataUrl,
        status: 'pending',
        mediaStatus: 'ok',
        storage: { originalFileName: file.name },
        bubbles: [],
        brushStrokes: [],
      });
    }
    if (!story.coverUrl && pages[0]) story.coverUrl = pages[0].imageDataUrl;
    await saveStory(story);
    showToast(`Đã thêm ${files.length} trang ảnh vào "${currentChapter().title}"!`, 'success');
    renderPageList();
    updatePageCounter();
    renderFloatingHud();
    renderCanvasAndOverlays();
  });

  // Translate current page
  container.querySelector('#translateCurrentBtn')?.addEventListener('click', () => {
    const page = currentPage();
    if (!page) return;
    runMangaTranslationJob({
      storyId: story.id,
      chapterIndex: state.chapterIndex,
      pageIds: [page.id],
      onPageUpdated: (updatedStory) => {
        story = updatedStory;
        chapterPages();
        if (!document.body.contains(container)) return;
        renderPageList();
        renderInspector();
        renderCanvasAndOverlays();
      },
    });
  });

  // Translate all untranslated (or all) pages in the CURRENT chapter
  container.querySelector('#translateAllPagesBtn')?.addEventListener('click', () => {
    const pages = chapterPages();
    if (!pages.length) {
      showToast('Chương này chưa có trang ảnh nào để dịch.', 'warning');
      return;
    }
    const pending = pages.filter((p) => p.status !== 'done');
    const targets = pending.length ? pending : pages;
    runMangaTranslationJob({
      storyId: story.id,
      chapterIndex: state.chapterIndex,
      pageIds: targets.map((p) => p.id),
      onPageUpdated: (updatedStory) => {
        story = updatedStory;
        chapterPages();
        if (!document.body.contains(container)) return;
        renderPageList();
        renderInspector();
        renderCanvasAndOverlays();
      },
    });
  });

  container.querySelector('#exportPngBtn')?.addEventListener('click', async () => {
    const page = currentPage();
    if (!page) return;
    await exportPageAsPng(page, `${story.title}-trang-${state.pageIndex + 1}.png`);
    showToast('Đã xuất ảnh PNG đã Redraw & Dịch!', 'success');
  });

  const launchRelink = () => {
    openRelinkModal(story, {
      onUpdated: (updatedStory) => {
        story = updatedStory;
        renderPageList();
        renderCanvasAndOverlays();
      },
    });
  };
  container.querySelector('#openRelinkBtn')?.addEventListener('click', launchRelink);
  container.querySelector('#bannerRelinkBtn')?.addEventListener('click', launchRelink);

  container.querySelector('#saveFinishSyncBtn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Đang lưu & đồng bộ...';
    try {
      await saveStory(story);
      const settings = await getSettings();
      const mode = settings.storageMode || 'local';

      const sbCfg = await getActiveSupabaseConfig();
      if (sbCfg.configured) {
        const res = await pushAllToSupabase({ offloadToDrive: getDriveSessionStatus().connected });
        showToast(
          `Đã lưu hoàn thành & đồng bộ lên Supabase${
            res.driveImagesUploaded > 0 ? ` (+ ${res.driveImagesUploaded} ảnh lên Google Drive)` : ''
          }!`,
          'success'
        );
      } else if (mode === 'drive') {
        if (!getDriveSessionStatus().connected) {
          showToast(
            'Đã lưu dữ liệu! Để đồng bộ tự động lên Google Drive, hãy vào Quản trị → 🤖 Cài đặt AI & Drive để kết nối Google Drive.',
            'warning',
            5000
          );
        } else {
          const count = await syncStoryToGoogleDrive(story);
          await saveDatabaseToGoogleDrive();
          showToast(`Đã lưu hoàn thành & tự động đồng bộ ${count} trang + Database lên Google Drive!`, 'success');
        }
      } else {
        let handle = await getLocalFolderHandle(true);
        if (!handle) {
          handle = await pickLocalFolder();
        }
        const count = await syncStoryToLocalFolder(story);
        showToast(`Đã lưu hoàn thành & đồng bộ ${count} trang vào thư mục máy tính "${handle.name}"!`, 'success');
      }
    } catch (err) {
      if (err.name !== 'AbortError') {
        showToast(`Đã lưu vào trình duyệt (lỗi đồng bộ: ${err.message})`, 'warning', 5000);
      }
    } finally {
      btn.disabled = false;
      btn.textContent = '💾 Lưu hoàn thành & Đồng bộ';
    }
  });

  // Canvas interactions: Add Bubble OR Manual Redraw Brush
  const canvas = container.querySelector('#mangaCanvas');
  let activeStroke = null;

  canvas?.addEventListener('mousedown', async (e) => {
    const page = currentPage();
    if (!page) return;
    const rect = canvas.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;

    if (state.tool === 'add-bubble') {
      pushUndoSnapshot(false);
      const newBub = {
        id: uid('bub'),
        x: Math.max(0, Math.min(0.75, nx - 0.12)),
        y: Math.max(0, Math.min(0.85, ny - 0.06)),
        w: 0.26,
        h: 0.13,
        original: '',
        translated: 'Nhập lời thoại mới...',
        style: 'dialogue',
        fontId: 'patrick-hand',
        fontSize: 0,
        color: '#111111',
        strokeColor: '#ffffff',
        strokeWidth: 0,
        fillMode: 'clean-text',
        bold: false,
        italic: false,
        rotation: 0,
        align: 'center',
      };
      page.bubbles = page.bubbles || [];
      page.bubbles.push(newBub);
      state.selectedBubbleId = newBub.id;
      state.tool = 'select';
      container.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === 'select'));
      await saveStory(story);
      renderInspector();
      renderCanvasAndOverlays();
      return;
    }

    if (state.tool === 'brush' || state.tool === 'restore') {
      page.brushStrokes = page.brushStrokes || [];
      activeStroke = {
        mode: state.tool,
        color: state.brushColor,
        size: state.brushSize,
        points: [{ x: nx, y: ny }],
      };
      page.brushStrokes.push(activeStroke);
      renderCanvasAndOverlays();

      const onMove = (me) => {
        if (!activeStroke) return;
        const r = canvas.getBoundingClientRect();
        activeStroke.points.push({
          x: Math.max(0, Math.min(1, (me.clientX - r.left) / r.width)),
          y: Math.max(0, Math.min(1, (me.clientY - r.top) / r.height)),
        });
        renderCanvasAndOverlays();
      };
      const onUp = async () => {
        activeStroke = null;
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        await saveStory(story);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    }
  });

  await persistReadingProgress();
  renderPageList();
  updatePageCounter();
  renderFloatingHud();
  if (canEdit) renderInspector();
  await renderCanvasAndOverlays();
}
