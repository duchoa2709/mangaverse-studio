import {
  uid,
  getStory,
  saveStory,
  getSettings,
  saveSettings,
  getCurrentUser,
  canEditAndTranslate,
  isStoryPublished,
  getUserStoryProgress,
  setUserStoryProgress,
} from '../db.js';
import { NOVEL_FONTS } from '../fonts.js';
import { runNovelTranslationJob, showToast } from '../jobs.js';
import { renderStoryMemoryPanel } from './story-memory.js';
import { fileToDataUrl } from './library.js';
import { renderReaderSidebar } from './reader-sidebar.js';

function esc(s = '') {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function openImageLightbox(src, caption = '') {
  const modalRoot = document.getElementById('modalRoot');
  if (!modalRoot) return;
  const close = () => {
    modalRoot.classList.add('hidden');
    modalRoot.innerHTML = '';
  };
  modalRoot.classList.remove('hidden');
  modalRoot.innerHTML = `
    <div style="position:relative;max-width:92vw;max-height:92vh;text-align:center">
      <button id="closeLightboxBtn" class="btn-icon" style="position:absolute;top:-14px;right:-14px;z-index:2">✕</button>
      <img src="${esc(src)}" alt="${esc(caption)}" style="max-width:90vw;max-height:82vh;border-radius:10px;box-shadow:0 20px 60px rgba(0,0,0,0.75)" />
      ${caption ? `<div style="margin-top:10px;color:#fff;font-size:14px">${esc(caption)}</div>` : ''}
    </div>
  `;
  modalRoot.querySelector('#closeLightboxBtn')?.addEventListener('click', close);
  modalRoot.onclick = (e) => {
    if (e.target === modalRoot) close();
  };
}

export async function renderNovelReader(container, storyId, { initialChapterIndex = null, editMode = false, onBack }) {
  let [story, settings, currentUser] = await Promise.all([getStory(storyId), getSettings(), getCurrentUser()]);
  if (!story) {
    onBack();
    return;
  }
  const canEdit = Boolean(editMode && canEditAndTranslate(currentUser));

  const userProg = getUserStoryProgress(story, currentUser);
  const startChIdx =
    typeof initialChapterIndex === 'number'
      ? initialChapterIndex
      : userProg?.currentChapterIndex || 0;

  const state = {
    chapterIndex: Math.min(Math.max(0, startChIdx), Math.max(0, (story.chapters?.length || 1) - 1)),
    theme: settings.novelTheme || 'dark',
    fontId: settings.novelFont || 'lora',
    fontSize: settings.novelFontSize || 18,
    bilingual: Boolean(settings.novelBilingual),
    rightCollapsed: false,
    editorRightTab: 'memory', // 'memory' | 'comments'
  };

  function renderNovelHud() {
    const dock = canEdit
      ? state.editorRightTab === 'comments'
        ? container.querySelector('#novelMemoryBox')
        : null
      : container.querySelector('#novelRightDock');

    const expandFab = container.querySelector('#novelExpandDockFab');
    if (expandFab) {
      expandFab.classList.toggle('hidden', canEdit || !state.rightCollapsed);
    }
    if (!dock) return;

    renderReaderSidebar(dock, {
      story,
      type: 'novel',
      chapterIndex: state.chapterIndex,
      onHome: onBack,
      onCollapse: () => {
        if (canEdit) return;
        state.rightCollapsed = !state.rightCollapsed;
        container.querySelector('.novel-layout')?.classList.toggle('right-collapsed', state.rightCollapsed);
        if (expandFab) expandFab.classList.toggle('hidden', !state.rightCollapsed);
      },
      onSwitchChapter: async (idx) => {
        const chapters = story.chapters || [];
        if (idx < 0 || idx >= chapters.length) return;
        state.chapterIndex = idx;
        await persistProgress(0);
        renderChaptersList();
        renderArticle();
        renderNovelHud();
        const surface = container.querySelector('#novelSurface');
        if (surface) surface.scrollTop = 0;
      },
      onScrollTop: () => {
        const surface = container.querySelector('#novelSurface');
        if (surface) surface.scrollTo({ top: 0, behavior: 'smooth' });
      },
    });
  }

  function currentChapter() {
    return (story.chapters || [])[state.chapterIndex] || null;
  }

  async function persistProgress(scrollPercent = 0) {
    if (canEdit) return; // Don't pollute reading history when editing in Studio
    const total = story.chapters?.length || 1;
    const chProgress = (state.chapterIndex + Math.max(0.1, scrollPercent / 100)) / total;
    setUserStoryProgress(story, currentUser, {
      currentChapterIndex: state.chapterIndex,
      scrollPercent,
      percent: Math.min(100, Math.round(chProgress * 100)),
    });
    await saveStory(story);
  }

  function renderChaptersList() {
    const listEl = container.querySelector('#novelChapterList');
    if (!listEl) return;
    const chapters = story.chapters || [];
    listEl.innerHTML = chapters.length
      ? chapters
          .map(
            (ch, idx) => `
          <div class="page-thumb-item ${idx === state.chapterIndex ? 'active' : ''}" data-cidx="${idx}">
            <div class="page-thumb-meta">
              <strong>${esc(ch.title)}</strong>
              <span class="status-pill ${ch.status || 'pending'}">
                ${ch.status === 'done' ? 'Đã dịch' : ch.status === 'translating' ? 'Đang dịch...' : 'Chưa dịch'}
              </span>
            </div>
          </div>
        `
          )
          .join('')
      : `<div class="muted-xs" style="padding:10px">Chưa có chương nào. Bấm "+ Thêm chương mới".</div>`;

    listEl.querySelectorAll('[data-cidx]').forEach((el) => {
      el.addEventListener('click', async () => {
        state.chapterIndex = Number(el.dataset.cidx);
        await persistProgress(0);
        renderChaptersList();
        renderArticle();
      });
    });
  }

  function renderArticle() {
    const surface = container.querySelector('#novelSurface');
    const article = container.querySelector('#novelArticle');
    if (!surface || !article) return;

    const fontMeta = NOVEL_FONTS.find((f) => f.id === state.fontId) || NOVEL_FONTS[0];
    surface.className = `novel-reader-surface theme-${state.theme}`;
    article.style.fontFamily = fontMeta.family;
    article.style.fontSize = `${state.fontSize}px`;
    article.style.lineHeight = '1.85';

    const ch = currentChapter();
    if (!ch) {
      article.innerHTML = `<div style="text-align:center;padding:48px 0"><p class="muted">Hãy thêm chương truyện chữ để bắt đầu dịch và đọc.</p></div>`;
      return;
    }

    const paras = ch.paragraphs && ch.paragraphs.length
      ? ch.paragraphs
      : (ch.originalText || '')
          .split(/\n\s*\n/)
          .map((t) => ({ original: t.trim(), translated: '' }))
          .filter((p) => p.original);

    const hasTrans = paras.some((p) => p.translated);
    const images = Array.isArray(ch.images) ? ch.images : [];

    const renderImagesAt = (afterIdx) => {
      const slotImgs = images.filter((img) => img.afterIndex === afterIdx);
      if (!slotImgs.length) return '';
      return slotImgs
        .map(
          (img) => `
        <figure class="novel-illustration">
          <img src="${esc(img.dataUrl)}" alt="${esc(img.caption || 'Minh họa Light Novel')}" data-zoom-img="${img.id}" />
          ${img.caption ? `<figcaption>${esc(img.caption)}</figcaption>` : ''}
          ${
            canEdit
              ? `<div class="row-gap-sm" style="justify-content:center;margin-top:6px">
                  <button class="btn btn-ghost btn-xs" data-edit-img-cap="${img.id}">✏️ Sửa chú thích</button>
                  <button class="btn btn-danger btn-xs" data-del-img="${img.id}">✕ Xóa ảnh</button>
                </div>`
              : ''
          }
        </figure>
      `
        )
        .join('');
    };

    const renderInsertTrigger = (afterIdx, label = '+ Chèn ảnh minh họa sau đoạn này') =>
      canEdit
        ? `<div class="novel-insert-row">
            <button class="btn btn-ghost btn-xs" style="border:1px dashed var(--border-strong)" data-insert-img-after="${afterIdx}">🖼️ ${label}</button>
          </div>`
        : '';

    article.innerHTML = `
      <h1 style="margin:0 0 8px;font-size:1.55em;line-height:1.3">${esc(ch.title)}</h1>
      <div class="muted-xs" style="margin-bottom:20px">
        ${esc(story.title)} • ${hasTrans ? 'Đã dịch tiếng Việt theo mạch truyện' : 'Đang hiển thị văn bản gốc'}${
      images.length ? ` • ${images.length} ảnh minh họa` : ''
    }
      </div>

      ${renderImagesAt(-1)}
      ${renderInsertTrigger(-1, '+ Chèn ảnh minh họa đầu chương')}

      ${paras
        .map((p, idx) => {
          const paraHtml =
            state.bilingual && p.translated
              ? `<div class="novel-paragraph-pair">
                  <div class="novel-orig-line">${esc(p.original)}</div>
                  <div>${esc(p.translated)}</div>
                </div>`
              : `<p style="margin:0 0 1.05em">${esc(p.translated || p.original)}</p>`;
          return `${paraHtml}${renderImagesAt(idx)}${renderInsertTrigger(idx)}`;
        })
        .join('')}

      <div class="row-between" style="margin-top:42px;padding-top:18px;border-top:1px solid rgba(128,128,128,0.2)">
        <button id="prevChBottom" class="btn btn-sm" ${state.chapterIndex === 0 ? 'disabled' : ''}>← Chương trước</button>
        <button id="nextChBottom" class="btn btn-primary btn-sm" ${state.chapterIndex >= (story.chapters?.length || 1) - 1 ? 'disabled' : ''}>Chương tiếp →</button>
      </div>
    `;

    // Lightbox zoom on click
    article.querySelectorAll('[data-zoom-img]').forEach((imgEl) => {
      imgEl.addEventListener('click', () => {
        const found = images.find((x) => x.id === imgEl.getAttribute('data-zoom-img'));
        if (found) openImageLightbox(found.dataUrl, found.caption);
      });
    });

    // Editor-only inline image controls
    if (canEdit) {
      article.querySelectorAll('[data-insert-img-after]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const afterIndex = Number(btn.getAttribute('data-insert-img-after'));
          openInsertIllustrationModal(ch, afterIndex);
        });
      });

      article.querySelectorAll('[data-edit-img-cap]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const imgId = btn.getAttribute('data-edit-img-cap');
          const target = images.find((x) => x.id === imgId);
          if (target) openInsertIllustrationModal(ch, target.afterIndex, target);
        });
      });

      article.querySelectorAll('[data-del-img]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const imgId = btn.getAttribute('data-del-img');
          ch.images = (ch.images || []).filter((x) => x.id !== imgId);
          await saveStory(story);
          showToast('Đã xóa ảnh minh họa.', 'info');
          renderArticle();
        });
      });
    }

    article.querySelector('#prevChBottom')?.addEventListener('click', async () => {
      if (state.chapterIndex > 0) {
        state.chapterIndex--;
        await persistProgress(0);
        renderChaptersList();
        renderArticle();
        surface.scrollTop = 0;
      }
    });
    article.querySelector('#nextChBottom')?.addEventListener('click', async () => {
      if (state.chapterIndex < story.chapters.length - 1) {
        state.chapterIndex++;
        await persistProgress(0);
        renderChaptersList();
        renderArticle();
        surface.scrollTop = 0;
      }
    });
  }

  function openInsertIllustrationModal(chapter, afterIndex, existingImg = null) {
    const modalRoot = document.getElementById('modalRoot');
    if (!modalRoot) return;
    let draftDataUrl = existingImg?.dataUrl || '';

    const close = () => {
      modalRoot.classList.add('hidden');
      modalRoot.innerHTML = '';
    };

    modalRoot.classList.remove('hidden');
    modalRoot.innerHTML = `
      <div class="modal-card modal-pop" style="width:480px">
        <div class="row-between" style="margin-bottom:12px">
          <h2 style="margin:0">${existingImg ? 'Chỉnh sửa ảnh minh họa' : 'Chèn ảnh minh họa Light Novel'}</h2>
          <button id="closeIllusModal" class="btn-icon">✕</button>
        </div>
        <form id="illusForm" class="col-gap">
          <div class="field">
            <label>Chọn ảnh từ máy tính hoặc dán URL ảnh</label>
            <div class="row-gap-sm">
              <input id="illusUrlInp" class="input" style="flex:1" value="${esc(draftDataUrl.startsWith('data:') ? '' : draftDataUrl)}" placeholder="https://... (hoặc tải ảnh từ máy)" />
              <label class="btn btn-secondary btn-sm" style="cursor:pointer;white-space:nowrap">
                Tải ảnh
                <input id="illusFileInp" type="file" accept="image/*" class="hidden" />
              </label>
            </div>
          </div>

          <div id="illusPreviewWrap" style="text-align:center;${draftDataUrl ? '' : 'display:none'}">
            <img id="illusPreviewImg" src="${esc(draftDataUrl)}" alt="" style="max-width:100%;max-height:220px;border-radius:8px;border:1px solid var(--border)" />
          </div>

          <div class="field">
            <label>Chú thích ảnh (Caption — tùy chọn)</label>
            <input id="illusCaptionInp" class="input" value="${esc(existingImg?.caption || '')}" placeholder="VD: Minh họa: Kael kích hoạt Lõi Tinh Quang" />
          </div>

          <div class="row-between" style="margin-top:4px">
            <button type="button" id="cancelIllusBtn" class="btn btn-ghost btn-sm">Hủy</button>
            <button type="submit" class="btn btn-primary btn-sm">${existingImg ? 'Lưu thay đổi' : 'Chèn ảnh vào đoạn này'}</button>
          </div>
        </form>
      </div>
    `;

    modalRoot.querySelector('#closeIllusModal')?.addEventListener('click', close);
    modalRoot.querySelector('#cancelIllusBtn')?.addEventListener('click', close);
    modalRoot.onclick = (e) => {
      if (e.target === modalRoot) close();
    };

    const showPrev = (src) => {
      const wrap = modalRoot.querySelector('#illusPreviewWrap');
      const img = modalRoot.querySelector('#illusPreviewImg');
      if (src) {
        img.src = src;
        wrap.style.display = 'block';
      } else {
        wrap.style.display = 'none';
      }
    };

    modalRoot.querySelector('#illusFileInp')?.addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      draftDataUrl = await fileToDataUrl(f);
      modalRoot.querySelector('#illusUrlInp').value = '';
      showPrev(draftDataUrl);
    });

    modalRoot.querySelector('#illusUrlInp')?.addEventListener('input', (e) => {
      draftDataUrl = e.target.value.trim();
      showPrev(draftDataUrl);
    });

    modalRoot.querySelector('#illusForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!draftDataUrl) {
        showToast('Hãy tải một ảnh từ máy hoặc dán URL ảnh.', 'warning');
        return;
      }
      const caption = modalRoot.querySelector('#illusCaptionInp').value.trim();
      chapter.images = chapter.images || [];
      if (existingImg) {
        existingImg.dataUrl = draftDataUrl;
        existingImg.caption = caption;
      } else {
        chapter.images.push({
          id: uid('nimg'),
          afterIndex,
          dataUrl: draftDataUrl,
          caption,
        });
      }
      await saveStory(story);
      close();
      showToast(existingImg ? 'Đã cập nhật ảnh minh họa!' : 'Đã chèn ảnh minh họa vào chương!', 'success');
      renderArticle();
    });
  }

  function openAddChapterModal() {
    const modalRoot = document.getElementById('modalRoot');
    if (!modalRoot) return;
    modalRoot.classList.remove('hidden');
    const nextNum = (story.chapters?.length || 0) + 1;
    modalRoot.innerHTML = `
      <div class="modal-card">
        <div class="row-between" style="margin-bottom:12px">
          <h2 style="margin:0">Thêm chương truyện chữ mới</h2>
          <button id="closeChModal" class="btn-icon">✕</button>
        </div>
        <form id="addChForm" class="col-gap">
          <div class="field">
            <label>Tên chương</label>
            <input id="newChTitle" class="input" required value="Chương ${nextNum}" />
          </div>
          <div class="field">
            <div class="row-between">
              <label>Nội dung văn bản gốc (bất kỳ ngôn ngữ nào)</label>
              <label class="btn btn-xs" style="cursor:pointer">
                Nạp file .txt / .md
                <input id="newChFile" type="file" accept=".txt,.md" class="hidden" />
              </label>
            </div>
            <textarea id="newChText" class="textarea" rows="8" required placeholder="Dán nội dung chương truyện vào đây..."></textarea>
          </div>
          <div class="row-between">
            <button type="button" id="cancelChModal" class="btn btn-ghost">Hủy</button>
            <button type="submit" class="btn btn-primary">Thêm chương</button>
          </div>
        </form>
      </div>
    `;

    const close = () => {
      modalRoot.classList.add('hidden');
      modalRoot.innerHTML = '';
    };
    modalRoot.querySelector('#closeChModal')?.addEventListener('click', close);
    modalRoot.querySelector('#cancelChModal')?.addEventListener('click', close);
    modalRoot.querySelector('#newChFile')?.addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      modalRoot.querySelector('#newChText').value = await f.text();
    });
    modalRoot.querySelector('#addChForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = modalRoot.querySelector('#newChTitle').value.trim();
      const originalText = modalRoot.querySelector('#newChText').value.trim();
      if (!title || !originalText) return;
      story.chapters = story.chapters || [];
      story.chapters.push({
        id: uid('ch'),
        title,
        originalText,
        paragraphs: [],
        status: 'pending',
      });
      state.chapterIndex = story.chapters.length - 1;
      await saveStory(story);
      close();
      showToast(`Đã thêm "${title}"!`, 'success');
      renderChaptersList();
      renderArticle();
      renderNovelHud();
    });
  }

  const isPub = isStoryPublished(story);
  container.innerHTML = `
    <button id="novelExpandDockFab" class="reader-expand-fab hidden" title="Mở bảng chuyển chương & bình luận">☰ Chuyển chương & Bình luận</button>
    <div class="novel-layout ${canEdit ? '' : 'reader-only'}">
      ${
        canEdit
          ? `
        <!-- Left: Chapters (Editors/Admin) -->
        <aside class="studio-sidebar">
          <div class="studio-sidebar-header">
            <div class="row-between">
              <button id="novelBackBtn" class="btn btn-ghost btn-xs">← Thư viện</button>
              <span class="mini-tag">Truyện chữ</span>
            </div>
            <strong style="font-size:14px">${esc(story.title)}</strong>
            <button id="togglePublishNovelBtn" class="btn btn-sm ${isPub ? 'btn-secondary' : 'btn-primary'}" style="width:100%">
              ${isPub ? '✅ Đã xuất bản (Ẩn về nháp)' : '📢 Xuất bản truyện'}
            </button>
            <button id="addChapterBtn" class="btn btn-secondary btn-sm" style="width:100%">+ Thêm chương mới</button>
          </div>
          <div id="novelChapterList" class="page-list"></div>
        </aside>
      `
          : ''
      }

      <!-- Center: Reader -->
      <section class="studio-center">
        <div class="studio-toolbar">
          <div class="row-gap-sm">
            ${canEdit ? `<button id="translateChapterBtn" class="btn btn-primary btn-sm">✨ Dịch chương này</button>` : ''}
            <button id="toggleBilingualBtn" class="btn btn-sm ${state.bilingual ? 'btn-secondary' : ''}">
              ${state.bilingual ? 'Đang xem Song ngữ' : 'Song ngữ Gốc/Việt'}
            </button>
          </div>

          <div class="row-gap-sm">
            <select id="novelFontSel" class="select" style="width:auto;padding:5px 8px;font-size:12px">
              ${NOVEL_FONTS.map((f) => `<option value="${f.id}" ${state.fontId === f.id ? 'selected' : ''}>${f.name}</option>`).join('')}
            </select>
            <button id="fontDecBtn" class="btn btn-xs">A-</button>
            <span id="fontSizeVal" class="muted-xs" style="min-width:30px;text-align:center">${state.fontSize}px</span>
            <button id="fontIncBtn" class="btn btn-xs">A+</button>
            <div class="seg-tabs">
              <button class="seg-tab ${state.theme === 'dark' ? 'active' : ''}" data-nth="dark">Tối</button>
              <button class="seg-tab ${state.theme === 'sepia' ? 'active' : ''}" data-nth="sepia">Giấy</button>
              <button class="seg-tab ${state.theme === 'light' ? 'active' : ''}" data-nth="light">Sáng</button>
            </div>
          </div>
        </div>

        <div id="novelSurface" class="novel-reader-surface theme-${state.theme}">
          <article id="novelArticle" class="novel-article"></article>
        </div>
      </section>

      ${
        canEdit
          ? `
        <!-- Right: Story Memory + Comments Tabs (Editors & Admin) -->
        <aside class="studio-inspector">
          <div class="inspector-tabs" style="grid-template-columns:1fr 1fr">
            <button class="inspector-tab active" data-nrtab="memory">Mạch truyện</button>
            <button class="inspector-tab" data-nrtab="comments">Bình luận</button>
          </div>
          <div id="novelMemoryBox" class="inspector-body"></div>
        </aside>
      `
          : `
        <!-- Right: Full-Height Docked Reader & Comments Sidebar (Matches user reference 1:1) -->
        <aside id="novelRightDock" class="reader-right-dock"></aside>
      `
      }
    </div>
  `;

  container.querySelector('#novelExpandDockFab')?.addEventListener('click', () => {
    state.rightCollapsed = false;
    container.querySelector('.novel-layout')?.classList.remove('right-collapsed');
    container.querySelector('#novelExpandDockFab')?.classList.add('hidden');
  });

  container.querySelectorAll('[data-nrtab]').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.editorRightTab = tab.getAttribute('data-nrtab');
      container.querySelectorAll('[data-nrtab]').forEach((t) => t.classList.toggle('active', t === tab));
      const box = container.querySelector('#novelMemoryBox');
      if (!box) return;
      if (state.editorRightTab === 'comments') {
        box.style.padding = '0';
        renderNovelHud();
      } else {
        box.style.padding = '';
        renderStoryMemoryPanel(box, story, { onStoryUpdated: (s) => (story = s) });
      }
    });
  });

  container.querySelector('#novelBackBtn')?.addEventListener('click', onBack);
  container.querySelector('#togglePublishNovelBtn')?.addEventListener('click', async (e) => {
    story.published = !isStoryPublished(story);
    await saveStory(story);
    e.target.className = `btn btn-sm ${story.published ? 'btn-secondary' : 'btn-primary'}`;
    e.target.textContent = story.published ? '✅ Đã xuất bản (Ẩn về nháp)' : '📢 Xuất bản truyện';
    showToast(
      story.published ? `Đã xuất bản "${story.title}" cho độc giả!` : `Đã chuyển "${story.title}" về Bản nháp.`,
      story.published ? 'success' : 'info'
    );
  });
  container.querySelector('#addChapterBtn')?.addEventListener('click', openAddChapterModal);

  container.querySelector('#translateChapterBtn')?.addEventListener('click', () => {
    const ch = currentChapter();
    if (!ch) return;
    runNovelTranslationJob({
      storyId: story.id,
      chapterId: ch.id,
      onChapterUpdated: (updated) => {
        story = updated;
        if (!document.body.contains(container)) return;
        renderChaptersList();
        renderArticle();
        renderStoryMemoryPanel(container.querySelector('#novelMemoryBox'), story, {
          onStoryUpdated: (s) => (story = s),
        });
      },
    });
  });

  container.querySelector('#toggleBilingualBtn')?.addEventListener('click', async (e) => {
    state.bilingual = !state.bilingual;
    e.target.classList.toggle('btn-secondary', state.bilingual);
    e.target.textContent = state.bilingual ? 'Đang xem Song ngữ' : 'Song ngữ Gốc/Việt';
    await saveSettings({ novelBilingual: state.bilingual });
    renderArticle();
  });

  container.querySelector('#novelFontSel')?.addEventListener('change', async (e) => {
    state.fontId = e.target.value;
    await saveSettings({ novelFont: state.fontId });
    renderArticle();
  });

  container.querySelector('#fontDecBtn')?.addEventListener('click', async () => {
    state.fontSize = Math.max(14, state.fontSize - 2);
    container.querySelector('#fontSizeVal').textContent = `${state.fontSize}px`;
    await saveSettings({ novelFontSize: state.fontSize });
    renderArticle();
  });

  container.querySelector('#fontIncBtn')?.addEventListener('click', async () => {
    state.fontSize = Math.min(28, state.fontSize + 2);
    container.querySelector('#fontSizeVal').textContent = `${state.fontSize}px`;
    await saveSettings({ novelFontSize: state.fontSize });
    renderArticle();
  });

  container.querySelectorAll('[data-nth]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.theme = btn.dataset.nth;
      container.querySelectorAll('[data-nth]').forEach((b) => b.classList.toggle('active', b === btn));
      await saveSettings({ novelTheme: state.theme });
      renderArticle();
    });
  });

  // Auto-save reading scroll progress (debounced)
  let scrollTimer = null;
  const surface = container.querySelector('#novelSurface');
  surface?.addEventListener('scroll', () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      const maxScroll = Math.max(1, surface.scrollHeight - surface.clientHeight);
      const pct = Math.round((surface.scrollTop / maxScroll) * 100);
      persistProgress(pct);
    }, 350);
  });

  renderChaptersList();
  renderArticle();
  renderNovelHud();
  if (canEdit) {
    renderStoryMemoryPanel(container.querySelector('#novelMemoryBox'), story, {
      onStoryUpdated: (s) => (story = s),
    });
  }
  await persistProgress(userProg?.scrollPercent || 0);
}
