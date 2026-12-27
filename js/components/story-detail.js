import {
  uid,
  getStory,
  saveStory,
  deleteStory,
  getSettings,
  getCurrentUser,
  canEditAndTranslate,
  canView18Plus,
  isStoryPublished,
  isAdultStory,
  getUserStoryProgress,
} from '../db.js';
import { TRANSLATION_TONES } from '../fonts.js';
import { showToast } from '../jobs.js';
import { fileToDataUrl } from './library.js';

function esc(s = '') {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Ensure every Manga or Novel story has a valid volumes[] array and chapters[] linked via volumeId
export function ensureStoryVolumes(story) {
  let mutated = false;

  // For Manga: ensure story.chapters exists
  if (story.type === 'manga' && (!Array.isArray(story.chapters) || story.chapters.length === 0)) {
    story.chapters = [
      {
        id: uid('mch'),
        title: 'Chương 1',
        pages: story.pages || [],
        createdAt: story.createdAt || Date.now(),
      },
    ];
    mutated = true;
  }
  if (!Array.isArray(story.chapters)) {
    story.chapters = [];
    mutated = true;
  }

  // Ensure volumes[] exists
  if (!Array.isArray(story.volumes) || story.volumes.length === 0) {
    const defaultVolId = uid('vol');
    story.volumes = [
      {
        id: defaultVolId,
        title: 'Tập 01',
        coverUrl: story.coverUrl || '',
        createdAt: story.createdAt || Date.now(),
      },
    ];
    mutated = true;
  }

  const firstVolId = story.volumes[0].id;
  const volIds = new Set(story.volumes.map((v) => v.id));
  for (const ch of story.chapters) {
    if (!ch.volumeId || !volIds.has(ch.volumeId)) {
      ch.volumeId = firstVolId;
      mutated = true;
    }
  }
  return mutated;
}

function openCoverEditorModal({ title, currentCoverUrl = '', onSave }) {
  const modalRoot = document.getElementById('modalRoot');
  if (!modalRoot) return;
  let draftUrl = currentCoverUrl || '';

  const close = () => {
    modalRoot.classList.add('hidden');
    modalRoot.innerHTML = '';
  };

  modalRoot.classList.remove('hidden');
  modalRoot.innerHTML = `
    <div class="modal-card modal-pop" style="width:460px">
      <div class="row-between" style="margin-bottom:12px">
        <h2 style="margin:0">${esc(title)}</h2>
        <button id="closeCovModal" class="btn-icon">✕</button>
      </div>
      <form id="coverEditForm" class="col-gap">
        <div class="field">
          <label>Tải ảnh bìa từ máy hoặc dán URL ảnh</label>
          <div class="row-gap-sm">
            <input id="covUrlInp" class="input" style="flex:1" value="${esc(draftUrl.startsWith('data:') ? '' : draftUrl)}" placeholder="https://... (hoặc tải ảnh lên)" />
            <label class="btn btn-secondary btn-sm" style="cursor:pointer;white-space:nowrap">
              Tải ảnh
              <input id="covFileInp" type="file" accept="image/*" class="hidden" />
            </label>
          </div>
        </div>
        <div style="text-align:center">
          <div id="covPreviewWrap" style="display:inline-block;width:165px;aspect-ratio:3/4;border-radius:10px;overflow:hidden;border:1px solid var(--border);background:var(--bg-input)">
            ${
              draftUrl
                ? `<img id="covPreviewImg" src="${esc(draftUrl)}" referrerpolicy="no-referrer" alt="" style="width:100%;height:100%;object-fit:cover" />`
                : `<div style="height:100%;display:grid;place-items:center;color:var(--text-dim);font-size:12px">Chưa có ảnh bìa</div>`
            }
          </div>
        </div>
        <div class="row-between" style="margin-top:6px">
          <button type="button" id="clearCovBtn" class="btn btn-ghost btn-xs">Xóa ảnh bìa</button>
          <div class="row-gap-sm">
            <button type="button" id="cancelCovBtn" class="btn btn-ghost btn-sm">Hủy</button>
            <button type="submit" class="btn btn-primary btn-sm">Lưu ảnh bìa</button>
          </div>
        </div>
      </form>
    </div>
  `;

  const updatePrev = () => {
    const wrap = modalRoot.querySelector('#covPreviewWrap');
    if (!wrap) return;
    wrap.innerHTML = draftUrl
      ? `<img id="covPreviewImg" src="${esc(draftUrl)}" referrerpolicy="no-referrer" alt="" style="width:100%;height:100%;object-fit:cover" />`
      : `<div style="height:100%;display:grid;place-items:center;color:var(--text-dim);font-size:12px">Chưa có ảnh bìa</div>`;
  };

  modalRoot.querySelector('#closeCovModal')?.addEventListener('click', close);
  modalRoot.querySelector('#cancelCovBtn')?.addEventListener('click', close);
  modalRoot.onclick = (e) => {
    if (e.target === modalRoot) close();
  };
  modalRoot.querySelector('#covFileInp')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    draftUrl = await fileToDataUrl(f);
    modalRoot.querySelector('#covUrlInp').value = '';
    updatePrev();
  });
  modalRoot.querySelector('#covUrlInp')?.addEventListener('input', (e) => {
    draftUrl = e.target.value.trim();
    updatePrev();
  });
  modalRoot.querySelector('#clearCovBtn')?.addEventListener('click', () => {
    draftUrl = '';
    modalRoot.querySelector('#covUrlInp').value = '';
    updatePrev();
  });
  modalRoot.querySelector('#coverEditForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    close();
    await onSave(draftUrl);
  });
}

function openVolumeFormModal({ initialTitle = '', initialCover = '', isEdit = false, onSave }) {
  const modalRoot = document.getElementById('modalRoot');
  if (!modalRoot) return;
  let draftCover = initialCover || '';

  const close = () => {
    modalRoot.classList.add('hidden');
    modalRoot.innerHTML = '';
  };

  modalRoot.classList.remove('hidden');
  modalRoot.innerHTML = `
    <div class="modal-card modal-pop" style="width:460px">
      <div class="row-between" style="margin-bottom:12px">
        <h2 style="margin:0">${isEdit ? 'Chỉnh sửa Tập (Volume)' : 'Thêm Tập (Volume) mới'}</h2>
        <button id="closeVolModal" class="btn-icon">✕</button>
      </div>
      <form id="volForm" class="col-gap">
        <div class="field">
          <label>Tên Tập *</label>
          <input id="volTitleInp" class="input" required value="${esc(initialTitle)}" placeholder="VD: Tập 01, Tập 02: Khởi Nguyên..." />
        </div>
        <div class="field">
          <label>Ảnh bìa riêng của Tập này (Tải từ máy hoặc dán URL)</label>
          <div class="row-gap-sm">
            <input id="volCovUrlInp" class="input" style="flex:1" value="${esc(draftCover.startsWith('data:') ? '' : draftCover)}" placeholder="https://..." />
            <label class="btn btn-secondary btn-sm" style="cursor:pointer;white-space:nowrap">
              Tải ảnh
              <input id="volCovFileInp" type="file" accept="image/*" class="hidden" />
            </label>
          </div>
        </div>
        <div style="text-align:center">
          <div id="volCovPrev" style="display:inline-block;width:130px;aspect-ratio:3/4;border-radius:8px;overflow:hidden;border:1px solid var(--border);background:var(--bg-input)">
            ${
              draftCover
                ? `<img src="${esc(draftCover)}" referrerpolicy="no-referrer" alt="" style="width:100%;height:100%;object-fit:cover" />`
                : `<div style="height:100%;display:grid;place-items:center;color:var(--text-dim);font-size:11.5px">Chưa chọn bìa</div>`
            }
          </div>
        </div>
        <div class="row-between" style="margin-top:4px">
          <button type="button" id="cancelVolBtn" class="btn btn-ghost btn-sm">Hủy</button>
          <button type="submit" class="btn btn-primary btn-sm">${isEdit ? 'Lưu thay đổi' : 'Tạo Tập mới'}</button>
        </div>
      </form>
    </div>
  `;

  const updatePrev = () => {
    const box = modalRoot.querySelector('#volCovPrev');
    if (!box) return;
    box.innerHTML = draftCover
      ? `<img src="${esc(draftCover)}" referrerpolicy="no-referrer" alt="" style="width:100%;height:100%;object-fit:cover" />`
      : `<div style="height:100%;display:grid;place-items:center;color:var(--text-dim);font-size:11.5px">Chưa chọn bìa</div>`;
  };

  modalRoot.querySelector('#closeVolModal')?.addEventListener('click', close);
  modalRoot.querySelector('#cancelVolBtn')?.addEventListener('click', close);
  modalRoot.onclick = (e) => {
    if (e.target === modalRoot) close();
  };
  modalRoot.querySelector('#volCovFileInp')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    draftCover = await fileToDataUrl(f);
    modalRoot.querySelector('#volCovUrlInp').value = '';
    updatePrev();
  });
  modalRoot.querySelector('#volCovUrlInp')?.addEventListener('input', (e) => {
    draftCover = e.target.value.trim();
    updatePrev();
  });
  modalRoot.querySelector('#volForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = modalRoot.querySelector('#volTitleInp').value.trim();
    if (!title) return;
    close();
    await onSave({ title, coverUrl: draftCover });
  });
}

function openCoverLightbox(src, title = '') {
  if (!src) return;
  const modalRoot = document.getElementById('modalRoot');
  if (!modalRoot) return;
  const close = () => {
    modalRoot.classList.add('hidden');
    modalRoot.innerHTML = '';
  };
  modalRoot.classList.remove('hidden');
  modalRoot.innerHTML = `
    <div style="position:relative;max-width:90vw;max-height:90vh;text-align:center">
      <button id="closeCovLb" class="btn-icon" style="position:absolute;top:-14px;right:-14px;z-index:2">✕</button>
      <img src="${esc(src)}" referrerpolicy="no-referrer" alt="${esc(title)}" style="max-width:86vw;max-height:82vh;border-radius:12px;box-shadow:0 20px 60px rgba(0,0,0,0.75)" />
      ${title ? `<div style="margin-top:10px;color:#fff;font-weight:600">${esc(title)}</div>` : ''}
    </div>
  `;
  modalRoot.querySelector('#closeCovLb')?.addEventListener('click', close);
  modalRoot.onclick = (e) => {
    if (e.target === modalRoot) close();
  };
}

export async function renderStoryDetailView(container, storyId, { onBack, onReadChapter, onEditChapter }) {
  const openEdit = onEditChapter || onReadChapter;
  const [story, settings, currentUser] = await Promise.all([
    getStory(storyId),
    getSettings(),
    getCurrentUser(),
  ]);
  if (!story) {
    onBack();
    return;
  }

  if (ensureStoryVolumes(story)) {
    await saveStory(story);
  }

  const canEdit = canEditAndTranslate(currentUser);
  const allow18 = canView18Plus(currentUser);
  const isPub = isStoryPublished(story);
  const totalChapters = story.chapters.length;
  const userProg = getUserStoryProgress(story, currentUser);
  const currentChIdx = Math.min(userProg?.currentChapterIndex || 0, Math.max(0, totalChapters - 1));
  const hasReadBefore = Boolean(userProg && userProg.lastReadAt);

  container.innerHTML = `
    <div class="detail-shell col-gap">
      <div class="row-between">
        <button id="detailBackBtn" class="btn btn-ghost btn-sm">← Quay lại Thư viện</button>
        ${
          canEdit
            ? `<div class="row-gap-sm">
                <button id="detailTogglePubBtn" class="btn btn-sm ${isPub ? 'btn-secondary' : 'btn-primary'}">
                  ${isPub ? '✅ Đã xuất bản (Ẩn về nháp)' : '📢 Xuất bản truyện'}
                </button>
                <button id="detailAddVolBtn" class="btn btn-primary btn-sm">+ Thêm Tập (Volume) mới</button>
              </div>`
            : ''
        }
      </div>

      <!-- Hako-style Main Story Info Card -->
      <section class="panel detail-hero">
        <div class="detail-main-cover-wrap">
          <div class="detail-main-cover" id="mainCoverBox" title="Bấm để phóng to ảnh bìa chính">
            ${
              story.coverUrl
                ? `<img src="${esc(story.coverUrl)}" referrerpolicy="no-referrer" alt="${esc(story.title)}" />`
                : `<div class="story-cover-placeholder" style="background:${story.coverGradient || 'linear-gradient(135deg,#312e81,#0ea5e9)'}">
                    <h3>${esc(story.title)}</h3>
                  </div>`
            }
            <span class="story-type-badge ${story.type}">${story.type === 'manga' ? 'Manga' : 'Light Novel'}</span>
            ${isAdultStory(story, settings) ? `<span class="adult-story-pill">18+</span>` : ''}
          </div>
          ${
            canEdit
              ? `<button id="editMainCoverBtn" class="btn btn-secondary btn-xs" style="width:100%;margin-top:8px">🖼️ Đổi ảnh bìa chính</button>`
              : ''
          }
        </div>

        <div class="detail-info">
          <h1 style="margin:0 0 8px;font-size:24px;line-height:1.25">${esc(story.title)}</h1>

          <div class="story-tags" style="margin-bottom:12px">
            ${(story.tags || []).map((t) => `<span class="tag-chip" style="cursor:default">${esc(t)}</span>`).join('')}
          </div>

          <div class="detail-meta-grid">
            <div><span class="muted-xs">Tác giả:</span> <strong>${esc(story.author || 'Đang cập nhật')}</strong></div>
            <div><span class="muted-xs">Ngôn ngữ gốc:</span> <strong>${esc(story.sourceLang || 'Tự động')}</strong></div>
            <div><span class="muted-xs">Số Tập:</span> <strong>${story.volumes.length} tập</strong></div>
            <div><span class="muted-xs">Tổng số chương:</span> <strong>${totalChapters} chương</strong></div>
          </div>

          <div class="detail-synopsis">
            <div class="row-between" style="margin-bottom:4px">
              <strong style="font-size:13px">Tóm tắt nội dung</strong>
              ${canEdit ? `<button id="editSynopsisBtn" class="btn btn-ghost btn-xs">✏️ Sửa tóm tắt</button>` : ''}
            </div>
            <p class="muted" style="margin:0;white-space:pre-line;font-size:13.5px">${esc(
              story.memory?.summary || 'Chưa có tóm tắt nội dung cho bộ truyện này.'
            )}</p>
          </div>

          <div class="row-gap" style="margin-top:16px">
            <button id="detailReadFirstBtn" class="btn btn-secondary">▶ Đọc từ đầu</button>
            <button id="detailReadContinueBtn" class="btn btn-primary">
              ▶ Đọc tiếp (${esc(story.chapters[currentChIdx]?.title || 'Chương 1')})
            </button>
            ${
              canEdit
                ? `<button id="openStudioDirectBtn" class="btn btn-secondary" title="Mở thẳng Studio dịch truyện">🛠️ Mở Studio dịch</button>
                   <button id="editWholeStoryBtn" class="btn btn-ghost btn-sm" title="Chỉnh sửa tên, tác giả, tag, tóm tắt">✏️ Sửa thông tin</button>`
                : ''
            }
          </div>
        </div>
      </section>

      <!-- Volumes List (Each Volume has its OWN Cover Image + Chapter List, like Hako LN) -->
      <section class="col-gap" style="gap:16px">
        <div class="row-between">
          <h2 style="margin:0;font-size:18px">Danh sách Tập & Chương (${story.volumes.length} Tập)</h2>
          ${canEdit ? `<button id="detailAddVolBtn2" class="btn btn-secondary btn-sm">+ Thêm Tập mới</button>` : ''}
        </div>

        ${story.volumes
          .map((vol, vIdx) => {
            const volChapters = story.chapters
              .map((ch, globalIdx) => ({ ch, globalIdx }))
              .filter((item) => item.ch.volumeId === vol.id);
            const coverSrc = vol.coverUrl || story.coverUrl || '';

            return `
            <article class="panel volume-card">
              <div class="volume-card-head">
                <div class="row-gap-sm">
                  <strong style="font-size:16px">${esc(vol.title)}</strong>
                  <span class="mini-tag">${volChapters.length} chương</span>
                </div>
                ${
                  canEdit
                    ? `<div class="row-gap-sm">
                        <button class="btn btn-xs btn-secondary" data-vol-addch="${vol.id}">+ Thêm chương</button>
                        <button class="btn btn-xs" data-vol-cover="${vol.id}">🖼️ Đổi bìa tập</button>
                        <button class="btn btn-xs btn-ghost" data-vol-edit="${vol.id}">✏️ Sửa</button>
                        ${
                          story.volumes.length > 1
                            ? `<button class="btn btn-xs btn-danger" data-vol-del="${vol.id}">Xóa tập</button>`
                            : ''
                        }
                      </div>`
                    : ''
                }
              </div>

              <div class="volume-card-body">
                <div class="volume-cover-col">
                  <div class="volume-cover-box" data-zoom-vol-cov="${vol.id}" title="Bấm để xem ảnh bìa ${esc(vol.title)}">
                    ${
                      coverSrc
                        ? `<img src="${esc(coverSrc)}" referrerpolicy="no-referrer" alt="${esc(vol.title)}" />`
                        : `<div class="story-cover-placeholder" style="background:${story.coverGradient || 'linear-gradient(135deg,#312e81,#0ea5e9)'};padding:12px">
                            <h3 style="font-size:14px">${esc(vol.title)}</h3>
                          </div>`
                    }
                  </div>
                </div>

                <div class="volume-chapters-col">
                  ${
                    volChapters.length === 0
                      ? `<div class="muted-xs" style="padding:18px 8px">Tập này chưa có chương nào.${
                          canEdit ? ' Nhấn "+ Thêm chương" ở góc trên để thêm chương vào tập này.' : ''
                        }</div>`
                      : `<ul class="volume-chapter-list">
                          ${volChapters
                            .map(({ ch, globalIdx }) => {
                              const isCurrent = hasReadBefore && globalIdx === currentChIdx;
                              const metaText =
                                story.type === 'manga'
                                  ? `${(ch.pages || []).length} trang`
                                  : `${(ch.images || []).length ? `${ch.images.length} ảnh • ` : ''}${
                                      ch.status === 'done' ? 'Đã dịch' : 'Bản gốc'
                                    }`;
                              return `
                              <li class="volume-chapter-row ${isCurrent ? 'current' : ''}" data-open-ch="${globalIdx}">
                                <span class="ch-name">${esc(ch.title || `Chương ${globalIdx + 1}`)}</span>
                                <span class="ch-meta row-gap-sm">
                                  ${
                                    canEdit
                                      ? `<button type="button" class="btn btn-xs btn-secondary" data-edit-ch="${globalIdx}" title="Mở thẳng Studio dịch chương này">✏️ Chỉnh sửa</button>`
                                      : ''
                                  }
                                  <span>${metaText}</span>
                                  ${isCurrent ? `<span class="mini-tag" style="margin-left:2px;background:var(--accent-soft);color:var(--accent)">Đang đọc</span>` : ''}
                                </span>
                              </li>
                            `;
                            })
                            .join('')}
                        </ul>`
                  }
                </div>
              </div>
            </article>
          `;
          })
          .join('')}
      </section>
    </div>
  `;

  // Bind navigation & reading actions
  container.querySelector('#detailBackBtn')?.addEventListener('click', onBack);
  container.querySelector('#detailReadFirstBtn')?.addEventListener('click', () => onReadChapter(story.id, 0));
  container.querySelector('#detailReadContinueBtn')?.addEventListener('click', () =>
    onReadChapter(story.id, currentChIdx)
  );

  container.querySelectorAll('[data-open-ch]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-edit-ch]')) return;
      onReadChapter(story.id, Number(el.getAttribute('data-open-ch')));
    });
  });

  // Lightbox zoom on covers
  container.querySelector('#mainCoverBox')?.addEventListener('click', () => {
    if (story.coverUrl) openCoverLightbox(story.coverUrl, `${story.title} — Ảnh bìa chính`);
  });
  container.querySelectorAll('[data-zoom-vol-cov]').forEach((el) => {
    el.addEventListener('click', () => {
      const vol = story.volumes.find((v) => v.id === el.getAttribute('data-zoom-vol-cov'));
      const src = vol?.coverUrl || story.coverUrl;
      if (src) openCoverLightbox(src, `${story.title} — ${vol.title}`);
    });
  });

  if (!canEdit) return;

  // Open Studio directly for whole story (active chapter)
  container.querySelector('#openStudioDirectBtn')?.addEventListener('click', () => {
    openEdit(story.id, currentChIdx);
  });

  // Edit Whole Story Info (Title, Author, Lang, Tone, Tags, Summary, Delete)
  container.querySelector('#editWholeStoryBtn')?.addEventListener('click', () => {
    const modalRoot = document.getElementById('modalRoot');
    if (!modalRoot) return;
    const allTags = Array.from(
      new Set([
        ...(settings.genreTags || []),
        ...(allow18 ? settings.adultTags || [] : []),
        ...(story.tags || []),
      ])
    );
    const chosenTags = new Set(story.tags || []);

    const close = () => {
      modalRoot.classList.add('hidden');
      modalRoot.innerHTML = '';
    };

    modalRoot.classList.remove('hidden');
    modalRoot.innerHTML = `
      <div class="modal-card modal-pop" style="width:560px">
        <div class="row-between" style="margin-bottom:12px">
          <h2 style="margin:0">✏️ Chỉnh sửa toàn bộ thông tin truyện</h2>
          <button id="closeEditWholeBtn" class="btn-icon">✕</button>
        </div>
        <form id="editWholeStoryForm" class="col-gap">
          <div class="field">
            <label>Tên truyện *</label>
            <input id="ewTitle" class="input" required value="${esc(story.title)}" />
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
            <div class="field">
              <label>Tác giả</label>
              <input id="ewAuthor" class="input" value="${esc(story.author || '')}" placeholder="Tên tác giả..." />
            </div>
            <div class="field">
              <label>Ngôn ngữ gốc</label>
              <input id="ewLang" class="input" value="${esc(story.sourceLang || '')}" placeholder="VD: Tiếng Nhật (JP)" />
            </div>
          </div>
          <div class="field">
            <label>Phong cách dịch</label>
            <select id="ewTone" class="select">
              ${TRANSLATION_TONES.map(
                (t) => `<option value="${t.id}" ${story.tone === t.id ? 'selected' : ''}>${t.label}</option>`
              ).join('')}
            </select>
          </div>
          <div class="field">
            <label>Tag thể loại</label>
            <div class="tag-bar" id="ewTagPicker">
              ${allTags
                .map(
                  (t) =>
                    `<button type="button" class="tag-chip ${chosenTags.has(t) ? 'active' : ''}" data-ew-tag="${esc(t)}">${esc(t)}</button>`
                )
                .join('')}
            </div>
          </div>
          <div class="field">
            <label>Tóm tắt nội dung</label>
            <textarea id="ewSummary" class="textarea" rows="4">${esc(story.memory?.summary || '')}</textarea>
          </div>
          <div class="row-between" style="margin-top:6px">
            <button type="button" id="ewDeleteStoryBtn" class="btn btn-danger btn-sm">🗑️ Xóa truyện</button>
            <div class="row-gap-sm">
              <button type="button" id="cancelEditWholeBtn" class="btn btn-ghost btn-sm">Hủy</button>
              <button type="submit" class="btn btn-primary btn-sm">Lưu thay đổi</button>
            </div>
          </div>
        </form>
      </div>
    `;

    modalRoot.querySelector('#closeEditWholeBtn')?.addEventListener('click', close);
    modalRoot.querySelector('#cancelEditWholeBtn')?.addEventListener('click', close);
    modalRoot.onclick = (e) => {
      if (e.target === modalRoot) close();
    };
    modalRoot.querySelectorAll('[data-ew-tag]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = btn.getAttribute('data-ew-tag');
        if (chosenTags.has(t)) chosenTags.delete(t);
        else chosenTags.add(t);
        btn.classList.toggle('active');
      });
    });
    modalRoot.querySelector('#ewDeleteStoryBtn')?.addEventListener('click', async () => {
      if (!confirm(`Bạn có chắc muốn xóa toàn bộ truyện "${story.title}"?`)) return;
      await deleteStory(story.id);
      close();
      showToast(`Đã xóa "${story.title}".`, 'info');
      onBack();
    });
    modalRoot.querySelector('#editWholeStoryForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      story.title = modalRoot.querySelector('#ewTitle').value.trim() || story.title;
      story.author = modalRoot.querySelector('#ewAuthor').value.trim();
      story.sourceLang = modalRoot.querySelector('#ewLang').value.trim();
      story.tone = modalRoot.querySelector('#ewTone').value;
      story.tags = Array.from(chosenTags);
      story.memory = {
        ...(story.memory || { glossary: [], notes: '' }),
        summary: modalRoot.querySelector('#ewSummary').value.trim(),
      };
      await saveStory(story);
      close();
      showToast('Đã cập nhật toàn bộ thông tin truyện!', 'success');
      renderStoryDetailView(container, storyId, { onBack, onReadChapter, onEditChapter });
    });
  });

  // Clicking "✏️ Chỉnh sửa" on any chapter row opens Studio directly for that chapter
  container.querySelectorAll('[data-edit-ch]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const chIdx = Number(btn.getAttribute('data-edit-ch'));
      openEdit(story.id, chIdx);
    });
  });

  // Publish toggle
  container.querySelector('#detailTogglePubBtn')?.addEventListener('click', async () => {
    story.published = !isStoryPublished(story);
    await saveStory(story);
    showToast(
      story.published ? `Đã xuất bản "${story.title}"!` : `Đã chuyển "${story.title}" về Bản nháp.`,
      story.published ? 'success' : 'info'
    );
    renderStoryDetailView(container, storyId, { onBack, onReadChapter, onEditChapter });
  });

  // Edit Main Cover
  container.querySelector('#editMainCoverBtn')?.addEventListener('click', () => {
    openCoverEditorModal({
      title: 'Đổi ảnh bìa truyện chính',
      currentCoverUrl: story.coverUrl || '',
      onSave: async (newUrl) => {
        story.coverUrl = newUrl;
        await saveStory(story);
        showToast('Đã cập nhật ảnh bìa truyện chính!', 'success');
        renderStoryDetailView(container, storyId, { onBack, onReadChapter, onEditChapter });
      },
    });
  });

  // Edit Synopsis
  container.querySelector('#editSynopsisBtn')?.addEventListener('click', () => {
    const modalRoot = document.getElementById('modalRoot');
    if (!modalRoot) return;
    const close = () => {
      modalRoot.classList.add('hidden');
      modalRoot.innerHTML = '';
    };
    modalRoot.classList.remove('hidden');
    modalRoot.innerHTML = `
      <div class="modal-card modal-pop" style="width:520px">
        <div class="row-between" style="margin-bottom:12px">
          <h2 style="margin:0">Chỉnh sửa tóm tắt nội dung</h2>
          <button id="closeSynModal" class="btn-icon">✕</button>
        </div>
        <form id="synForm" class="col-gap">
          <textarea id="synTextarea" class="textarea" rows="6">${esc(story.memory?.summary || '')}</textarea>
          <div class="row-between">
            <button type="button" id="cancelSynBtn" class="btn btn-ghost btn-sm">Hủy</button>
            <button type="submit" class="btn btn-primary btn-sm">Lưu tóm tắt</button>
          </div>
        </form>
      </div>
    `;
    modalRoot.querySelector('#closeSynModal')?.addEventListener('click', close);
    modalRoot.querySelector('#cancelSynBtn')?.addEventListener('click', close);
    modalRoot.querySelector('#synForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      story.memory = { ...(story.memory || { glossary: [], notes: '' }), summary: modalRoot.querySelector('#synTextarea').value.trim() };
      await saveStory(story);
      close();
      showToast('Đã cập nhật tóm tắt truyện!', 'success');
      renderStoryDetailView(container, storyId, { onBack, onReadChapter, onEditChapter });
    });
  });

  // Add new Volume
  const triggerAddVol = () => {
    const nextNum = String(story.volumes.length + 1).padStart(2, '0');
    openVolumeFormModal({
      initialTitle: `Tập ${nextNum}`,
      initialCover: '',
      isEdit: false,
      onSave: async ({ title, coverUrl }) => {
        story.volumes.push({
          id: uid('vol'),
          title,
          coverUrl,
          createdAt: Date.now(),
        });
        await saveStory(story);
        showToast(`Đã thêm "${title}"!`, 'success');
        renderStoryDetailView(container, storyId, { onBack, onReadChapter, onEditChapter });
      },
    });
  };
  container.querySelector('#detailAddVolBtn')?.addEventListener('click', triggerAddVol);
  container.querySelector('#detailAddVolBtn2')?.addEventListener('click', triggerAddVol);

  // Change Volume Cover
  container.querySelectorAll('[data-vol-cover]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const vol = story.volumes.find((v) => v.id === btn.getAttribute('data-vol-cover'));
      if (!vol) return;
      openCoverEditorModal({
        title: `Đổi ảnh bìa — ${vol.title}`,
        currentCoverUrl: vol.coverUrl || '',
        onSave: async (newUrl) => {
          vol.coverUrl = newUrl;
          await saveStory(story);
          showToast(`Đã cập nhật ảnh bìa cho "${vol.title}"!`, 'success');
          renderStoryDetailView(container, storyId, { onBack, onReadChapter, onEditChapter });
        },
      });
    });
  });

  // Edit Volume Title & Cover
  container.querySelectorAll('[data-vol-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const vol = story.volumes.find((v) => v.id === btn.getAttribute('data-vol-edit'));
      if (!vol) return;
      openVolumeFormModal({
        initialTitle: vol.title,
        initialCover: vol.coverUrl || '',
        isEdit: true,
        onSave: async ({ title, coverUrl }) => {
          vol.title = title;
          vol.coverUrl = coverUrl;
          await saveStory(story);
          showToast(`Đã cập nhật "${title}"!`, 'success');
          renderStoryDetailView(container, storyId, { onBack, onReadChapter, onEditChapter });
        },
      });
    });
  });

  // Delete Volume (moves any chapters inside it to Volume 1)
  container.querySelectorAll('[data-vol-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const vid = btn.getAttribute('data-vol-del');
      const vol = story.volumes.find((v) => v.id === vid);
      if (!vol || story.volumes.length <= 1) return;
      if (!confirm(`Xóa "${vol.title}"? Các chương trong tập này sẽ được chuyển sang tập đầu tiên.`)) return;
      story.volumes = story.volumes.filter((v) => v.id !== vid);
      const fallbackVolId = story.volumes[0].id;
      story.chapters.forEach((ch) => {
        if (ch.volumeId === vid) ch.volumeId = fallbackVolId;
      });
      await saveStory(story);
      showToast(`Đã xóa "${vol.title}".`, 'info');
      renderStoryDetailView(container, storyId, { onBack, onReadChapter, onEditChapter });
    });
  });

  // Add Chapter directly into a specific Volume
  container.querySelectorAll('[data-vol-addch]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const vid = btn.getAttribute('data-vol-addch');
      const nextChNum = story.chapters.length + 1;
      if (story.type === 'manga') {
        story.chapters.push({
          id: uid('mch'),
          volumeId: vid,
          title: `Chương ${nextChNum}`,
          pages: [],
          createdAt: Date.now(),
        });
        const newIdx = story.chapters.length - 1;
        await saveStory(story);
        showToast(`Đã thêm Chương ${nextChNum}! Mở Studio để tải ảnh trang...`, 'success');
        openEdit(story.id, newIdx);
      } else {
        // Quick modal for Novel chapter in this Volume
        const modalRoot = document.getElementById('modalRoot');
        if (!modalRoot) return;
        const close = () => {
          modalRoot.classList.add('hidden');
          modalRoot.innerHTML = '';
        };
        modalRoot.classList.remove('hidden');
        modalRoot.innerHTML = `
          <div class="modal-card modal-pop" style="width:520px">
            <div class="row-between" style="margin-bottom:12px">
              <h2 style="margin:0">Thêm chương mới vào Tập</h2>
              <button id="closeAddChVol" class="btn-icon">✕</button>
            </div>
            <form id="addChVolForm" class="col-gap">
              <div class="field">
                <label>Tên chương</label>
                <input id="volChTitle" class="input" required value="Chương ${nextChNum}" />
              </div>
              <div class="field">
                <label>Nội dung văn bản gốc</label>
                <textarea id="volChText" class="textarea" rows="7" required placeholder="Dán nội dung chương truyện vào đây..."></textarea>
              </div>
              <div class="row-between">
                <button type="button" id="cancelAddChVol" class="btn btn-ghost btn-sm">Hủy</button>
                <button type="submit" class="btn btn-primary btn-sm">Thêm chương</button>
              </div>
            </form>
          </div>
        `;
        modalRoot.querySelector('#closeAddChVol')?.addEventListener('click', close);
        modalRoot.querySelector('#cancelAddChVol')?.addEventListener('click', close);
        modalRoot.querySelector('#addChVolForm')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const title = modalRoot.querySelector('#volChTitle').value.trim();
          const originalText = modalRoot.querySelector('#volChText').value.trim();
          if (!title || !originalText) return;
          story.chapters.push({
            id: uid('ch'),
            volumeId: vid,
            title,
            originalText,
            paragraphs: [],
            images: [],
            status: 'pending',
            createdAt: Date.now(),
          });
          await saveStory(story);
          close();
          showToast(`Đã thêm "${title}"!`, 'success');
          renderStoryDetailView(container, storyId, { onBack, onReadChapter, onEditChapter });
        });
      }
    });
  });
}
