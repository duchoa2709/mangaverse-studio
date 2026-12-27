import {
  uid,
  getAllStories,
  saveStory,
  deleteStory,
  getSettings,
  saveSettings,
  getCurrentUser,
  canView18Plus,
  canEditAndTranslate,
  isStoryPublished,
  isAdultTag,
  isAdultStory,
  getUserStoryProgress,
} from '../db.js';
import { DEFAULT_GENRE_TAGS, TRANSLATION_TONES } from '../fonts.js';
import { showToast } from '../jobs.js';

const filterState = {
  query: '',
  type: 'all', // 'all' | 'manga' | 'novel'
  selectedTags: new Set(),
};

const COVER_GRADIENTS = [
  'linear-gradient(135deg, #312e81 0%, #0ea5e9 100%)',
  'linear-gradient(135deg, #581c87 0%, #ec4899 100%)',
  'linear-gradient(135deg, #064e3b 0%, #10b981 100%)',
  'linear-gradient(135deg, #7c2d12 0%, #f59e0b 100%)',
  'linear-gradient(135deg, #1e293b 0%, #6366f1 100%)',
];

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getStoryChapterList(story) {
  if (story.type === 'novel') {
    return (story.chapters || []).map((ch, idx) => ({
      index: idx,
      title: ch.title || `Chương ${idx + 1}`,
      meta: ch.status === 'done' ? 'Đã dịch' : 'Bản gốc',
      extra: (ch.images || []).length ? `${ch.images.length} ảnh minh họa` : '',
    }));
  }
  // Manga: support story.chapters OR fallback single chapter from story.pages
  if (Array.isArray(story.chapters) && story.chapters.length > 0) {
    return story.chapters.map((ch, idx) => ({
      index: idx,
      title: ch.title || `Chương ${idx + 1}`,
      meta: `${(ch.pages || []).length} trang`,
      extra: '',
    }));
  }
  return [
    {
      index: 0,
      title: 'Chương 1',
      meta: `${(story.pages || []).length} trang`,
      extra: '',
    },
  ];
}

function openChapterPickerModal(story, { onSelectChapter }) {
  const modalRoot = document.getElementById('modalRoot');
  if (!modalRoot) return;
  const chapters = getStoryChapterList(story);
  const currentIdx = Math.min(story.progress?.currentChapterIndex || 0, Math.max(0, chapters.length - 1));

  const close = () => {
    modalRoot.classList.add('hidden');
    modalRoot.innerHTML = '';
  };

  modalRoot.classList.remove('hidden');
  modalRoot.innerHTML = `
    <div class="modal-card modal-pop" style="width:520px">
      <div class="row-between" style="margin-bottom:12px">
        <div>
          <h2 style="margin:0">${escapeHtml(story.title)}</h2>
          <div class="muted-xs">${story.type === 'manga' ? 'Manga' : 'Light Novel / Truyện chữ'} • ${chapters.length} chương</div>
        </div>
        <button id="closeChPickerBtn" class="btn-icon">✕</button>
      </div>

      <div class="row-gap" style="margin-bottom:14px">
        <button id="pickerStartBtn" class="btn btn-secondary btn-sm">Đọc từ đầu (Ch. 1)</button>
        <button id="pickerContinueBtn" class="btn btn-primary btn-sm">Đọc tiếp (${escapeHtml(chapters[currentIdx]?.title || 'Chương 1')})</button>
      </div>

      <div class="col-gap" style="gap:7px;max-height:360px;overflow-y:auto">
        ${chapters
          .map(
            (ch) => `
          <div class="chapter-picker-item ${ch.index === currentIdx ? 'current' : ''}" data-pick-ch="${ch.index}">
            <div>
              <strong style="font-size:13.5px">${escapeHtml(ch.title)}</strong>
              <div class="muted-xs">${escapeHtml(ch.meta)}${ch.extra ? ` • ${escapeHtml(ch.extra)}` : ''}</div>
            </div>
            <span class="btn btn-xs ${ch.index === currentIdx ? 'btn-primary' : 'btn-ghost'}">
              ${ch.index === currentIdx ? 'Đang đọc' : 'Đọc →'}
            </span>
          </div>
        `
          )
          .join('')}
      </div>
    </div>
  `;

  modalRoot.querySelector('#closeChPickerBtn')?.addEventListener('click', close);
  modalRoot.onclick = (e) => {
    if (e.target === modalRoot) close();
  };
  modalRoot.querySelector('#pickerStartBtn')?.addEventListener('click', () => {
    close();
    onSelectChapter(story.id, 0);
  });
  modalRoot.querySelector('#pickerContinueBtn')?.addEventListener('click', () => {
    close();
    onSelectChapter(story.id, currentIdx);
  });
  modalRoot.querySelectorAll('[data-pick-ch]').forEach((el) => {
    el.addEventListener('click', () => {
      const idx = Number(el.getAttribute('data-pick-ch'));
      close();
      onSelectChapter(story.id, idx);
    });
  });
}

function getStoryProgressInfo(story, currentUser) {
  const prog = getUserStoryProgress(story, currentUser);
  if (story.type === 'manga') {
    const chList = getStoryChapterList(story);
    const total = story.pages?.length || 0;
    const translatedCount = (story.pages || []).filter((p) => p.status === 'done').length;
    if (!prog) {
      return {
        label: chList.length > 1 ? `${chList.length} chương • Chưa đọc` : 'Chưa đọc',
        sub: `Đã dịch ${translatedCount}/${total} trang`,
        percent: 0,
      };
    }
    const currentIdx = prog.currentPageIndex || 0;
    const percent = prog.percent ?? (total > 0 ? Math.min(100, Math.round(((currentIdx + 1) / total) * 100)) : 0);
    return {
      label: total ? `Trang ${Math.min(currentIdx + 1, total)}/${total}` : 'Chưa có trang',
      sub: `Đã dịch ${translatedCount}/${total} trang`,
      percent,
    };
  } else {
    const total = story.chapters?.length || 0;
    const translatedCount = (story.chapters || []).filter((c) => c.status === 'done').length;
    if (!prog) {
      return {
        label: total ? `${total} chương • Chưa đọc` : 'Chưa có chương',
        sub: `Đã dịch ${translatedCount}/${total} chương`,
        percent: 0,
      };
    }
    const currentIdx = prog.currentChapterIndex || 0;
    return {
      label: total ? `Chương ${Math.min(currentIdx + 1, total)}/${total}` : 'Chưa có chương',
      sub: `Đã dịch ${translatedCount}/${total} chương`,
      percent: prog.percent || 0,
    };
  }
}

export function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export async function renderLibraryView(container, { onOpenStory, onOpenDetail, onRequestLogin, initialTypeFilter = null, openCreateModalType = null }) {
  if (initialTypeFilter) filterState.type = initialTypeFilter;
  const [rawStories, settings, currentUser] = await Promise.all([
    getAllStories(),
    getSettings(),
    getCurrentUser(),
  ]);
  const allow18 = canView18Plus(currentUser);
  const canEdit = canEditAndTranslate(currentUser);

  // Hide 18+ stories when not authorized; hide draft/unpublished stories for non-editors
  const stories = rawStories.filter((s) => {
    if (!allow18 && isAdultStory(s, settings)) return false;
    if (!canEdit && !isStoryPublished(s)) return false;
    return true;
  });

  // Clear any active 18+ filter tags if user logged out
  if (!allow18) {
    for (const t of Array.from(filterState.selectedTags)) {
      if (isAdultTag(t, settings)) filterState.selectedTags.delete(t);
    }
  }

  const allTagsRaw = Array.from(
    new Set([
      ...(settings.genreTags || DEFAULT_GENRE_TAGS),
      ...(allow18 ? settings.adultTags || [] : []),
      ...(settings.customTags || []),
      ...stories.flatMap((s) => s.tags || []),
    ])
  );
  const allTags = allow18 ? allTagsRaw : allTagsRaw.filter((t) => !isAdultTag(t, settings));

  const filtered = stories.filter((s) => {
    if (filterState.type !== 'all' && s.type !== filterState.type) return false;
    if (filterState.query) {
      const q = filterState.query.toLowerCase();
      const hit =
        (s.title || '').toLowerCase().includes(q) ||
        (s.author || '').toLowerCase().includes(q) ||
        (s.tags || []).some((t) => t.toLowerCase().includes(q));
      if (!hit) return false;
    }
    if (filterState.selectedTags.size > 0) {
      for (const tag of filterState.selectedTags) {
        if (!(s.tags || []).includes(tag)) return false;
      }
    }
    return true;
  });

  // Only show stories THIS specific user has actually opened & read!
  const recentRead = stories
    .map((s) => ({ story: s, prog: getUserStoryProgress(s, currentUser) }))
    .filter((item) => Boolean(item.prog && item.prog.lastReadAt))
    .sort((a, b) => (b.prog.lastReadAt || 0) - (a.prog.lastReadAt || 0))
    .slice(0, 3)
    .map((item) => item.story);

  container.innerHTML = `
    <div class="hero-banner">
      <div>
        <h1>Thư Viện Đọc Manga & Light Novel</h1>
        <p>Khám phá kho Manga và Truyện chữ tiếng Việt đã được biên tập & xuất bản. Tự động lưu lại tiến độ đọc của bạn.</p>
      </div>
    </div>

    ${
      recentRead.length
        ? `
      <section class="continue-section">
        <h2 class="section-title">Tiếp tục đọc</h2>
        <div class="continue-grid">
          ${recentRead
            .map((s) => {
              const prog = getStoryProgressInfo(s, currentUser);
              return `
              <div class="continue-card" data-open-id="${s.id}">
                <div class="continue-thumb" style="${!s.coverUrl ? `background:${s.coverGradient || COVER_GRADIENTS[0]}` : ''}">
                  ${s.coverUrl ? `<img src="${s.coverUrl}" referrerpolicy="no-referrer" alt="" />` : ''}
                </div>
                <div class="continue-info">
                  <div>
                    <div class="row-between" style="margin-bottom:4px">
                      <span class="mini-tag">${s.type === 'manga' ? 'Manga' : 'Truyện chữ'}</span>
                      <span class="muted-xs">${prog.percent}%</span>
                    </div>
                    <h4>${escapeHtml(s.title)}</h4>
                    <div class="muted-xs">${prog.label} • ${prog.sub}</div>
                  </div>
                  <div class="progress-bar" style="margin-top:8px">
                    <div class="progress-fill" style="width:${prog.percent}%"></div>
                  </div>
                </div>
              </div>
            `;
            })
            .join('')}
        </div>
      </section>
    `
        : ''
    }

    <section class="filter-bar">
      <div class="search-row">
        <div class="search-box">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>
          <input id="libSearchInput" class="input" placeholder="Tìm tên truyện, tác giả hoặc thể loại..." value="${escapeHtml(filterState.query)}" />
        </div>
        <div class="seg-tabs">
          <button class="seg-tab ${filterState.type === 'all' ? 'active' : ''}" data-type="all">Tất cả (${stories.length})</button>
          <button class="seg-tab ${filterState.type === 'manga' ? 'active' : ''}" data-type="manga">Manga (${stories.filter((s) => s.type === 'manga').length})</button>
          <button class="seg-tab ${filterState.type === 'novel' ? 'active' : ''}" data-type="novel">Truyện chữ (${stories.filter((s) => s.type === 'novel').length})</button>
        </div>
      </div>

      <div class="tag-bar" id="genreTagBar">
        <span class="muted-xs" style="margin-right:4px">Thể loại:</span>
        ${allTags
          .map(
            (tag) => `
          <button class="tag-chip ${isAdultTag(tag, settings) ? 'adult-tag' : ''} ${filterState.selectedTags.has(tag) ? 'active' : ''}" data-tag="${escapeHtml(tag)}">${isAdultTag(tag, settings) ? '🔞 ' : ''}${escapeHtml(tag)}</button>
        `
          )
          .join('')}
        ${
          filterState.selectedTags.size > 0
            ? `<button id="clearTagsBtn" class="btn btn-ghost btn-xs">Xóa lọc tag</button>`
            : ''
        }
      </div>
    </section>

    <section>
      ${
        filtered.length === 0
          ? `<div class="panel" style="text-align:center;padding:48px 20px">
              <p class="muted">Không tìm thấy truyện nào phù hợp với bộ lọc hiện tại.</p>
              ${canEdit ? `<button id="emptyAddBtn" class="btn btn-primary" style="margin-top:10px">+ Tạo truyện mới ngay</button>` : ''}
            </div>`
          : `<div class="library-grid">
              ${filtered
                .map((s) => {
                  const prog = getStoryProgressInfo(s, currentUser);
                  const isPub = isStoryPublished(s);
                  return `
                  <article class="story-card" data-open-id="${s.id}">
                    <div class="story-cover">
                      ${
                        s.coverUrl
                          ? `<img src="${s.coverUrl}" referrerpolicy="no-referrer" alt="${escapeHtml(s.title)}" />`
                          : `<div class="story-cover-placeholder" style="background:${s.coverGradient || COVER_GRADIENTS[0]}">
                              <h3>${escapeHtml(s.title)}</h3>
                            </div>`
                      }
                      <span class="story-type-badge ${s.type}">${s.type === 'manga' ? 'Manga' : 'Truyện chữ'}</span>
                      <span class="story-lang-badge">${escapeHtml(s.sourceLang || 'Auto')}</span>
                      ${isAdultStory(s, settings) ? `<span class="adult-story-pill">18+</span>` : ''}
                      ${
                        canEdit
                          ? `<span class="publish-pill ${isPub ? 'pub' : 'draft'}">${isPub ? 'Đã xuất bản' : 'Bản nháp'}</span>`
                          : ''
                      }
                    </div>
                    <div class="story-body">
                      <h3 class="story-title">${escapeHtml(s.title)}</h3>
                      <div class="story-tags">
                        ${(s.tags || []).slice(0, 4).map((t) => `<span class="mini-tag">${escapeHtml(t)}</span>`).join('')}
                      </div>
                      <div class="progress-wrap">
                        <div class="progress-meta">
                          <span>${prog.label}</span>
                          <span>${prog.percent}%</span>
                        </div>
                        <div class="progress-bar">
                          <div class="progress-fill" style="width:${prog.percent}%"></div>
                        </div>
                        <div class="row-between" style="margin-top:6px">
                          <button class="btn btn-xs btn-secondary" data-detail-id="${s.id}" title="Xem trang chi tiết, các Tập & ảnh bìa từng Tập">
                            📖 Tập & Chương (${getStoryChapterList(s).length})
                          </button>
                          ${
                            canEdit
                              ? `<div class="row-gap-sm">
                                  <button class="btn btn-xs ${isPub ? 'btn-ghost' : 'btn-primary'}" data-pub-id="${s.id}">
                                    ${isPub ? 'Ẩn nháp' : '📢 Xuất bản'}
                                  </button>
                                  <button class="btn btn-ghost btn-xs" data-delete-id="${s.id}" title="Xóa truyện">Xóa</button>
                                </div>`
                              : ''
                          }
                        </div>
                      </div>
                    </div>
                  </article>
                `;
                })
                .join('')}
            </div>`
      }
    </section>
  `;

  // Event bindings
  container.querySelector('#btnNewManga')?.addEventListener('click', () =>
    openCreateStoryModal('manga', { allTags, onCreated: (story) => onOpenStory(story.id) })
  );
  container.querySelector('#btnNewNovel')?.addEventListener('click', () =>
    openCreateStoryModal('novel', { allTags, onCreated: (story) => onOpenStory(story.id) })
  );
  container.querySelector('#emptyAddBtn')?.addEventListener('click', () =>
    openCreateStoryModal('manga', { allTags, onCreated: (story) => onOpenStory(story.id) })
  );

  container.querySelector('#libSearchInput')?.addEventListener('input', async (e) => {
    const val = e.target.value;
    const pos = e.target.selectionStart ?? val.length;
    filterState.query = val;
    await renderLibraryView(container, { onOpenStory, onOpenDetail, onRequestLogin });
    const nextInp = container.querySelector('#libSearchInput');
    if (nextInp) {
      nextInp.focus();
      try {
        nextInp.setSelectionRange(pos, pos);
      } catch {}
    }
  });

  container.querySelectorAll('.seg-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      filterState.type = btn.dataset.type;
      renderLibraryView(container, { onOpenStory, onRequestLogin });
    });
  });

  container.querySelectorAll('.tag-chip[data-tag]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const tag = chip.dataset.tag;
      if (filterState.selectedTags.has(tag)) filterState.selectedTags.delete(tag);
      else filterState.selectedTags.add(tag);
      renderLibraryView(container, { onOpenStory, onRequestLogin });
    });
  });

  container.querySelector('#clearTagsBtn')?.addEventListener('click', () => {
    filterState.selectedTags.clear();
    renderLibraryView(container, { onOpenStory, onRequestLogin });
  });

  container.querySelectorAll('.story-card[data-open-id]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-delete-id]') || e.target.closest('[data-pub-id]') || e.target.closest('[data-detail-id]')) return;
      if (onOpenDetail) onOpenDetail(el.dataset.openId);
      else onOpenStory(el.dataset.openId);
    });
  });

  container.querySelectorAll('.continue-card[data-open-id]').forEach((el) => {
    el.addEventListener('click', () => onOpenStory(el.dataset.openId));
  });

  container.querySelectorAll('[data-detail-id]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-detail-id');
      if (onOpenDetail) onOpenDetail(id);
      else onOpenStory(id);
    });
  });

  container.querySelectorAll('[data-pub-id]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.dataset.pubId;
      const target = rawStories.find((x) => x.id === id);
      if (!target) return;
      target.published = !isStoryPublished(target);
      await saveStory(target);
      showToast(
        target.published ? `Đã xuất bản "${target.title}" cho độc giả!` : `Đã chuyển "${target.title}" về Bản nháp.`,
        target.published ? 'success' : 'info'
      );
      renderLibraryView(container, { onOpenStory, onRequestLogin });
    });
  });

  container.querySelectorAll('[data-delete-id]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.dataset.deleteId;
      if (confirm('Bạn có chắc muốn xóa bộ truyện này khỏi thư viện?')) {
        await deleteStory(id);
        showToast('Đã xóa truyện khỏi thư viện.', 'info');
        renderLibraryView(container, { onOpenStory, onRequestLogin });
      }
    });
  });

  if (openCreateModalType && canEdit) {
    openCreateStoryModal(openCreateModalType, { allTags, onCreated: (story) => onOpenStory(story.id) });
  }
}

export function openCreateStoryModal(initialType = 'manga', { allTags = DEFAULT_GENRE_TAGS, onCreated }) {
  const modalRoot = document.getElementById('modalRoot');
  if (!modalRoot) return;

  let currentType = initialType;
  const chosenTags = new Set(initialType === 'novel' ? ['Light Novel'] : ['Action']);
  let uploadedFiles = [];
  let mainCoverDataUrl = '';

  const renderModal = () => {
    modalRoot.classList.remove('hidden');
    modalRoot.innerHTML = `
      <div class="modal-card">
        <div class="row-between" style="margin-bottom:14px">
          <h2 style="margin:0">Thêm truyện mới vào Thư viện</h2>
          <button id="closeModalBtn" class="btn-icon">✕</button>
        </div>

        <div class="seg-tabs" style="margin-bottom:16px;width:100%;display:grid;grid-template-columns:1fr 1fr">
          <button type="button" class="seg-tab ${currentType === 'manga' ? 'active' : ''}" data-mtype="manga">Manga / Truyện tranh (Ảnh)</button>
          <button type="button" class="seg-tab ${currentType === 'novel' ? 'active' : ''}" data-mtype="novel">Truyện chữ (Light Novel)</button>
        </div>

        <form id="createStoryForm" class="col-gap">
          <div class="field">
            <label>Tên truyện *</label>
            <input id="storyTitleInput" class="input" required placeholder="VD: Solo Leveling, One Piece, hoặc Tên Light Novel..." />
          </div>

          <div class="field">
            <label>Ảnh bìa truyện chính (Tùy chọn — tải từ máy hoặc dán URL)</label>
            <div class="row-gap-sm">
              <input id="storyCoverUrlInput" class="input" style="flex:1" value="${escapeHtml(mainCoverDataUrl.startsWith('data:') ? '' : mainCoverDataUrl)}" placeholder="https://... (hoặc bấm Tải bìa)" />
              <label class="btn btn-secondary btn-sm" style="cursor:pointer;white-space:nowrap">
                🖼️ Tải bìa
                <input id="storyCoverFileInput" type="file" accept="image/*" class="hidden" />
              </label>
            </div>
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
            <div class="field">
              <label>Ngôn ngữ gốc</label>
              <select id="storyLangInput" class="select">
                <option value="Tự động nhận diện">Tự động nhận diện (Mọi thứ tiếng)</option>
                <option value="Tiếng Nhật (JP)">Tiếng Nhật (JP)</option>
                <option value="Tiếng Hàn (KR)">Tiếng Hàn (KR)</option>
                <option value="Tiếng Trung (ZH)">Tiếng Trung (ZH)</option>
                <option value="Tiếng Anh (EN)">Tiếng Anh (EN)</option>
                <option value="Ngôn ngữ khác">Ngôn ngữ khác</option>
              </select>
            </div>
            <div class="field">
              <label>Phong cách dịch</label>
              <select id="storyToneInput" class="select">
                ${TRANSLATION_TONES.map((t) => `<option value="${t.id}">${t.label}</option>`).join('')}
              </select>
            </div>
          </div>

          <div class="field">
            <label>Tag phân loại thể loại (chọn nhiều)</label>
            <div class="tag-bar" id="modalTagPicker">
              ${allTags
                .map(
                  (tag) => `
                <button type="button" class="tag-chip ${chosenTags.has(tag) ? 'active' : ''}" data-pick-tag="${escapeHtml(tag)}">${escapeHtml(tag)}</button>
              `
                )
                .join('')}
            </div>
            <div class="row-gap-sm" style="margin-top:6px">
              <input id="customTagInput" class="input" placeholder="Hoặc thêm tag mới (VD: Manhwa, Trinh thám)..." style="flex:1" />
              <button type="button" id="addCustomTagBtn" class="btn btn-sm">+ Thêm tag</button>
            </div>
          </div>

          <div class="field">
            <label>Tóm tắt cốt truyện ban đầu (Tùy chọn — giúp AI dịch sát mạch ngay từ trang đầu)</label>
            <textarea id="storySummaryInput" class="textarea" rows="2" placeholder="VD: Nhân vật chính là học sinh cấp 3 vô tình có năng lực nhìn thấy linh hồn..."></textarea>
          </div>

          ${
            currentType === 'manga'
              ? `
            <div class="field">
              <label>Tải ảnh Manga (Có thể chọn nhiều ảnh cùng lúc)</label>
              <label class="dropzone" id="modalDropzone">
                <input id="mangaFilesInput" type="file" accept="image/*" multiple class="hidden" />
                <div style="font-weight:600;margin-bottom:4px">Nhấn để chọn ảnh hoặc kéo thả vào đây</div>
                <div class="muted-xs" id="filesChosenText">${
                  uploadedFiles.length
                    ? `Đã chọn ${uploadedFiles.length} ảnh sẵn sàng`
                    : 'Hỗ trợ PNG, JPG, WebP (Có thể thêm tiếp sau khi tạo)'
                }</div>
              </label>
            </div>
          `
              : `
            <div class="field">
              <label>Nội dung Chương 1 (Dán văn bản gốc hoặc tải file .txt/.md)</label>
              <div class="row-gap-sm" style="margin-bottom:6px">
                <input id="novelChTitleInput" class="input" value="Chương 1" placeholder="Tên chương..." style="flex:1" />
                <label class="btn btn-sm" style="cursor:pointer">
                  Tải file .txt
                  <input id="novelTxtFileInput" type="file" accept=".txt,.md" class="hidden" />
                </label>
              </div>
              <textarea id="novelTextInput" class="textarea" rows="5" placeholder="Dán đoạn truyện chữ bất kỳ ngôn ngữ nào vào đây (mỗi đoạn cách nhau bởi 1 dòng trống)..."></textarea>
            </div>
          `
          }

          <div class="row-between" style="margin-top:6px">
            <button type="button" id="cancelModalBtn" class="btn btn-ghost">Hủy</button>
            <button type="submit" class="btn btn-primary">Tạo truyện & Mở ngay</button>
          </div>
        </form>
      </div>
    `;

    const close = () => {
      modalRoot.classList.add('hidden');
      modalRoot.innerHTML = '';
    };

    modalRoot.querySelector('#closeModalBtn')?.addEventListener('click', close);
    modalRoot.querySelector('#cancelModalBtn')?.addEventListener('click', close);
    modalRoot.addEventListener('click', (e) => {
      if (e.target === modalRoot) close();
    });

    modalRoot.querySelectorAll('[data-mtype]').forEach((btn) => {
      btn.addEventListener('click', () => {
        currentType = btn.dataset.mtype;
        renderModal();
      });
    });

    modalRoot.querySelectorAll('[data-pick-tag]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = btn.dataset.pickTag;
        if (chosenTags.has(t)) chosenTags.delete(t);
        else chosenTags.add(t);
        btn.classList.toggle('active');
      });
    });

    modalRoot.querySelector('#addCustomTagBtn')?.addEventListener('click', async () => {
      const inp = modalRoot.querySelector('#customTagInput');
      const val = inp.value.trim();
      if (!val) return;
      chosenTags.add(val);
      if (!allTags.includes(val)) allTags.push(val);
      const settings = await getSettings();
      const customTags = Array.from(new Set([...(settings.customTags || []), val]));
      const genreTags = Array.from(new Set([...(settings.genreTags || DEFAULT_GENRE_TAGS), val]));
      await saveSettings({ customTags, genreTags });
      inp.value = '';
      renderModal();
    });

    modalRoot.querySelector('#storyCoverFileInput')?.addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      mainCoverDataUrl = await fileToDataUrl(f);
      modalRoot.querySelector('#storyCoverUrlInput').value = '';
      showToast(`Đã chọn ảnh bìa chính "${f.name}"`, 'info');
    });
    modalRoot.querySelector('#storyCoverUrlInput')?.addEventListener('input', (e) => {
      mainCoverDataUrl = e.target.value.trim();
    });

    if (currentType === 'manga') {
      const fileInp = modalRoot.querySelector('#mangaFilesInput');
      const dz = modalRoot.querySelector('#modalDropzone');
      const info = modalRoot.querySelector('#filesChosenText');

      const handleFiles = (files) => {
        uploadedFiles = Array.from(files).filter((f) => f.type.startsWith('image/'));
        uploadedFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        info.textContent = `Đã chọn ${uploadedFiles.length} ảnh sẵn sàng`;
      };

      fileInp?.addEventListener('change', (e) => handleFiles(e.target.files));
      dz?.addEventListener('dragover', (e) => {
        e.preventDefault();
        dz.classList.add('dragover');
      });
      dz?.addEventListener('dragleave', () => dz.classList.remove('dragover'));
      dz?.addEventListener('drop', (e) => {
        e.preventDefault();
        dz.classList.remove('dragover');
        handleFiles(e.dataTransfer.files);
      });
    } else {
      modalRoot.querySelector('#novelTxtFileInput')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const text = await file.text();
        modalRoot.querySelector('#novelTextInput').value = text;
        showToast(`Đã nạp nội dung từ "${file.name}".`, 'info');
      });
    }

    modalRoot.querySelector('#createStoryForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = modalRoot.querySelector('#storyTitleInput').value.trim();
      if (!title) return;

      const sourceLang = modalRoot.querySelector('#storyLangInput').value;
      const tone = modalRoot.querySelector('#storyToneInput').value;
      const summary = modalRoot.querySelector('#storySummaryInput').value.trim();

      let story;
      modalRoot.querySelector('#storyCoverFileInput')?.addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      mainCoverDataUrl = await fileToDataUrl(f);
      modalRoot.querySelector('#storyCoverUrlInput').value = '';
      showToast(`Đã chọn ảnh bìa chính "${f.name}"`, 'info');
    });
    modalRoot.querySelector('#storyCoverUrlInput')?.addEventListener('input', (e) => {
      mainCoverDataUrl = e.target.value.trim();
    });

    if (currentType === 'manga') {
        const pages = [];
        for (let i = 0; i < uploadedFiles.length; i++) {
          const dataUrl = await fileToDataUrl(uploadedFiles[i]);
          pages.push({
            id: uid('pg'),
            name: uploadedFiles[i].name || `Trang ${i + 1}`,
            imageDataUrl: dataUrl,
            status: 'pending',
            mediaStatus: 'ok',
            storage: { originalFileName: uploadedFiles[i].name || `trang-${i + 1}.png` },
            bubbles: [],
            brushStrokes: [],
          });
        }
        const vol1Id = uid('vol');
        const resolvedCover = mainCoverDataUrl || pages[0]?.imageDataUrl || '';
        story = {
          id: uid('story'),
          type: 'manga',
          published: false,
          title,
          sourceLang,
          tone,
          tags: Array.from(chosenTags),
          coverUrl: resolvedCover,
          coverGradient: COVER_GRADIENTS[Math.floor(Math.random() * COVER_GRADIENTS.length)],
          progress: { currentChapterIndex: 0, currentPageIndex: 0, percent: 0 },
          lastReadAt: Date.now(),
          memory: { summary, glossary: [], notes: '' },
          volumes: [{ id: vol1Id, title: 'Tập 01', coverUrl: resolvedCover, createdAt: Date.now() }],
          chapters: [{ id: uid('mch'), volumeId: vol1Id, title: 'Chương 1', pages, createdAt: Date.now() }],
          pages,
        };
      } else {
        const vol1Id = uid('vol');
        const chTitle = modalRoot.querySelector('#novelChTitleInput')?.value.trim() || 'Chương 1';
        const originalText = modalRoot.querySelector('#novelTextInput')?.value.trim() || '';
        story = {
          id: uid('story'),
          type: 'novel',
          published: false,
          title,
          sourceLang,
          tone,
          tags: Array.from(chosenTags),
          coverUrl: mainCoverDataUrl || '',
          coverGradient: COVER_GRADIENTS[Math.floor(Math.random() * COVER_GRADIENTS.length)],
          progress: { currentChapterIndex: 0, scrollPercent: 0, percent: 0 },
          lastReadAt: Date.now(),
          memory: { summary, glossary: [], notes: '' },
          volumes: [{ id: vol1Id, title: 'Tập 01', coverUrl: mainCoverDataUrl || '', createdAt: Date.now() }],
          chapters: originalText
            ? [
                {
                  id: uid('ch'),
                  volumeId: vol1Id,
                  title: chTitle,
                  originalText,
                  paragraphs: [],
                  images: [],
                  status: 'pending',
                },
              ]
            : [],
        };
      }

      await saveStory(story);
      close();
      showToast(`Đã tạo bản nháp "${title}"! Dịch xong hãy bấm "Xuất bản" để độc giả có thể đọc.`, 'success', 4500);
      if (onCreated) onCreated(story);
    });
  };

  renderModal();
}
