import {
  uid,
  getSettings,
  saveSettings,
  getCurrentUser,
  getAllStories,
  saveStory,
  hashPassword,
  isAdultStory,
  isAdultTag,
  isStoryPublished,
  DEFAULT_ADULT_TAGS,
} from '../db.js';
import { showToast } from '../jobs.js';
import { fileToDataUrl, openCreateStoryModal } from './library.js';
import { openAuthModal } from './auth-modal.js';
import { renderSettingsView } from './settings.js';
import { seedExtraDemoStories } from '../demo-data.js';

function esc(s = '') {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Centered modal: Rename an existing genre tag across settings & all stories
function openRenameGenreModal(oldName, onConfirm) {
  const modalRoot = document.getElementById('modalRoot');
  if (!modalRoot) return;
  const close = () => {
    modalRoot.classList.add('hidden');
    modalRoot.innerHTML = '';
  };
  modalRoot.classList.remove('hidden');
  modalRoot.innerHTML = `
    <div class="modal-card modal-pop" style="width:420px">
      <div class="row-between" style="margin-bottom:12px">
        <h2 style="margin:0">Đổi tên thể loại</h2>
        <button id="closeRenameModal" class="btn-icon">✕</button>
      </div>
      <form id="renameGenreForm" class="col-gap">
        <div class="field">
          <label>Tên thể loại hiện tại: <strong>${esc(oldName)}</strong></label>
          <input id="renameGenreInput" class="input" required value="${esc(oldName)}" placeholder="Nhập tên thể loại mới..." />
        </div>
        <div class="row-between">
          <button type="button" id="cancelRenameBtn" class="btn btn-ghost btn-sm">Hủy</button>
          <button type="submit" class="btn btn-primary btn-sm">Lưu tên mới</button>
        </div>
      </form>
    </div>
  `;
  modalRoot.querySelector('#closeRenameModal')?.addEventListener('click', close);
  modalRoot.querySelector('#cancelRenameBtn')?.addEventListener('click', close);
  modalRoot.onclick = (e) => {
    if (e.target === modalRoot) close();
  };
  modalRoot.querySelector('#renameGenreForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const newName = modalRoot.querySelector('#renameGenreInput').value.trim();
    if (!newName || newName === oldName) {
      close();
      return;
    }
    close();
    await onConfirm(newName);
  });
}

// Centered modal: Notify Admin about stories left without any genre after deletion (with Skip option)
function openUntaggedStoriesModal(untaggedStories, availableGenres, { onAssignGenre }) {
  const modalRoot = document.getElementById('modalRoot');
  if (!modalRoot || !untaggedStories.length) return;
  const close = () => {
    modalRoot.classList.add('hidden');
    modalRoot.innerHTML = '';
  };

  modalRoot.classList.remove('hidden');
  modalRoot.innerHTML = `
    <div class="modal-card modal-pop" style="width:520px">
      <div class="row-between" style="margin-bottom:10px">
        <h2 style="margin:0">⚠️ Có ${untaggedStories.length} truyện chưa có thể loại</h2>
        <button id="closeUntaggedModal" class="btn-icon">✕</button>
      </div>
      <p class="muted-xs" style="margin:0 0 12px">
        Sau khi xóa thể loại vừa rồi, các truyện sau hiện chưa được gắn thể loại nào. Bạn có thể gắn thể loại mới ngay bên dưới hoặc nhấn <strong>Bỏ qua</strong> để giữ trống.
      </p>

      <div class="col-gap" style="gap:6px;max-height:170px;overflow-y:auto;margin-bottom:14px;padding:10px;border-radius:8px;background:var(--bg-card);border:1px solid var(--border)">
        ${untaggedStories
          .map(
            (s) => `
          <div class="row-between" style="font-size:13px">
            <strong>• ${esc(s.title)}</strong>
            <span class="mini-tag">${s.type === 'manga' ? 'Manga' : 'Truyện chữ'}</span>
          </div>
        `
          )
          .join('')}
      </div>

      <form id="assignUntaggedForm" class="col-gap">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div class="field">
            <label>Chọn thể loại có sẵn</label>
            <select id="untaggedExistingSel" class="select">
              <option value="">-- Chọn thể loại --</option>
              ${availableGenres.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>Hoặc nhập thể loại mới</label>
            <input id="untaggedNewInp" class="input" placeholder="VD: Phiêu lưu, Manhwa..." />
          </div>
        </div>
        <div class="row-between" style="margin-top:4px">
          <button type="button" id="skipUntaggedBtn" class="btn btn-ghost btn-sm">Bỏ qua (Không thêm)</button>
          <button type="submit" class="btn btn-primary btn-sm">Gắn thể loại cho ${untaggedStories.length} truyện</button>
        </div>
      </form>
    </div>
  `;

  modalRoot.querySelector('#closeUntaggedModal')?.addEventListener('click', close);
  modalRoot.querySelector('#skipUntaggedBtn')?.addEventListener('click', () => {
    close();
    showToast('Đã bỏ qua — các truyện trên vẫn được giữ trống thể loại.', 'info');
  });
  modalRoot.onclick = (e) => {
    if (e.target === modalRoot) close();
  };
  modalRoot.querySelector('#assignUntaggedForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const newVal = modalRoot.querySelector('#untaggedNewInp').value.trim();
    const selVal = modalRoot.querySelector('#untaggedExistingSel').value.trim();
    const targetTag = newVal || selVal;
    if (!targetTag) {
      showToast('Hãy chọn một thể loại có sẵn, nhập thể loại mới, hoặc nhấn "Bỏ qua".', 'warning');
      return;
    }
    close();
    await onAssignGenre(
      untaggedStories.map((s) => s.id),
      targetTag
    );
  });
}

let activeAdminTab = 'branding'; // 'branding' | 'genres' | 'content' | 'users' | 'ai' | 'gmail'

export async function renderAdminView(
  container,
  { initialTab = null, onBrandingChanged, onAuthChanged, onSettingsChanged, onOpenDetail }
) {
  if (initialTab) activeAdminTab = initialTab;
  const [settings, currentUser, stories] = await Promise.all([
    getSettings(),
    getCurrentUser(),
    getAllStories(),
  ]);

  // Require the single Admin account to access Admin Panel
  if (!currentUser || currentUser.role !== 'admin') {
    container.innerHTML = `
      <div style="max-width:440px;margin:48px auto" class="panel col-gap" style="text-align:center">
        <div style="text-align:center">
          <h2 style="margin:0 0 6px">Không có quyền truy cập</h2>
          <p class="muted-xs">Trang này chỉ dành cho Quản trị viên.</p>
        </div>
        <button id="openAdminLoginBtn" class="btn btn-primary" style="width:100%">Đăng nhập</button>
      </div>
    `;
    container.querySelector('#openAdminLoginBtn')?.addEventListener('click', () => {
      openAuthModal({
        initialTab: 'login',
        onAuthSuccess: () => {
          if (onAuthChanged) onAuthChanged();
          renderAdminView(container, { onBrandingChanged, onAuthChanged });
        },
      });
    });
    return;
  }

  let draftLogoUrl = settings.siteLogoUrl || '';
  const allGenres = Array.from(
    new Set([
      ...(settings.genreTags || []),
      ...(settings.adultTags || []),
      ...(settings.customTags || []),
    ])
  );
  const untaggedCount = stories.filter((s) => !s.tags || s.tags.length === 0).length;
  const reports = settings.reports || [];

  container.innerHTML = `
    <div style="max-width:960px;margin:0 auto" class="col-gap">
      <div class="row-between">
        <div>
          <h1 style="margin:0 0 4px;font-size:22px">Trang Quản Trị Hệ Thống (Admin)</h1>
          <p class="muted" style="margin:0">Thêm truyện mới, quản lý thương hiệu, thể loại, xuất bản, cài đặt AI/Drive và phân quyền tài khoản.</p>
        </div>
        <div class="row-gap-sm">
          <button id="adminNewMangaBtn" class="btn btn-primary btn-sm">+ Thêm Manga</button>
          <button id="adminNewNovelBtn" class="btn btn-secondary btn-sm">+ Thêm Light Novel</button>
        </div>
      </div>

      <!-- Admin Section Tabs -->
      <div class="seg-tabs" style="align-self:flex-start;flex-wrap:wrap">
        <button class="seg-tab ${activeAdminTab === 'branding' ? 'active' : ''}" data-admtab="branding">🎨 Thương hiệu</button>
        <button class="seg-tab ${activeAdminTab === 'genres' ? 'active' : ''}" data-admtab="genres">🏷️ Thể loại (${allGenres.length})</button>
        <button class="seg-tab ${activeAdminTab === 'content' ? 'active' : ''}" data-admtab="content">📚 Truyện, 18+ & Báo lỗi${reports.length ? ` (${reports.length})` : ''}</button>
        <button class="seg-tab ${activeAdminTab === 'users' ? 'active' : ''}" data-admtab="users">👥 Tài khoản & Phân quyền (${(settings.users || []).length})</button>
        <button class="seg-tab ${activeAdminTab === 'ai' ? 'active' : ''}" data-admtab="ai">🤖 Cài đặt AI & Drive</button>
        <button class="seg-tab ${activeAdminTab === 'gmail' ? 'active' : ''}" data-admtab="gmail">✉️ Cấu hình Gmail</button>
      </div>

      <!-- Section 1: Site Branding (Logo & Name) -->
      <section class="panel col-gap ${activeAdminTab !== 'branding' ? 'hidden' : ''}">
        <h3 style="margin:0">1. Logo & Tên Trang Web</h3>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">
          <div class="field">
            <label>Tên trang web chính</label>
            <input id="adminSiteName" class="input" value="${esc(settings.siteName || 'MangaVerse')}" placeholder="VD: TruyenHay, MangaZone..." />
          </div>
          <div class="field">
            <label>Nhãn phụ (Badge cạnh tên)</label>
            <input id="adminSiteSub" class="input" value="${esc(settings.siteSubtitle || 'Studio')}" placeholder="VD: Studio, VIP, VN..." />
          </div>
        </div>

        <div class="field">
          <label>Logo trang web (Tải ảnh từ máy hoặc dán URL)</label>
          <div class="row-gap" style="align-items:center">
            <div id="logoPreviewBox" class="brand-icon" style="width:54px;height:54px;border-radius:12px;overflow:hidden;flex-shrink:0">
              ${
                draftLogoUrl
                  ? `<img src="${draftLogoUrl}" alt="Logo" style="width:100%;height:100%;object-fit:cover" />`
                  : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:26px;height:26px"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>`
              }
            </div>
            <div style="flex:1" class="col-gap" style="gap:8px">
              <input id="adminLogoUrlInput" class="input" value="${esc(draftLogoUrl.startsWith('data:') ? '' : draftLogoUrl)}" placeholder="Dán đường dẫn ảnh logo (https://...) hoặc tải ảnh lên bên cạnh" />
              <div class="row-gap-sm">
                <label class="btn btn-secondary btn-sm" style="cursor:pointer">
                  Tải ảnh Logo từ máy
                  <input id="adminLogoFileInput" type="file" accept="image/*" class="hidden" />
                </label>
                <button type="button" id="resetLogoBtn" class="btn btn-ghost btn-sm">Khôi phục logo mặc định</button>
              </div>
            </div>
          </div>
        </div>

        <div>
          <button id="saveBrandingBtn" class="btn btn-primary">Lưu Logo & Tên Trang Web</button>
        </div>
      </section>

      <!-- Section 2: Genre Management (Add / Edit / Delete) & Bulk Assign -->
      <section class="panel col-gap ${activeAdminTab !== 'genres' ? 'hidden' : ''}">
        <div class="row-between">
          <div>
            <h3 style="margin:0 0 4px">2. Quản Lý Thể Loại & Gắn Thể Loại Hàng Loạt</h3>
            <p class="muted-xs">Thêm, đổi tên, xóa thể loại và chọn nhiều truyện cùng lúc để gắn vào thể loại có sẵn hoặc thể loại mới.</p>
          </div>
          ${
            untaggedCount > 0
              ? `<button id="reviewUntaggedBtn" class="btn btn-xs" style="border-color:rgba(245,158,11,0.5);color:#fcd34d">⚠️ ${untaggedCount} truyện chưa có thể loại</button>`
              : ''
          }
        </div>

        <!-- Add new genre -->
        <div class="row-gap" style="padding:12px;border-radius:10px;background:var(--bg-card);border:1px solid var(--border)">
          <input id="adminNewGenreInp" class="input" style="flex:1;min-width:200px" placeholder="Nhập tên thể loại mới (VD: Trinh thám, Manhwa, Cổ trang)..." />
          <label class="row-gap-sm" style="cursor:pointer;font-size:12.5px;white-space:nowrap">
            <input id="adminNewGenreIs18" type="checkbox" />
            <span>Nhóm 18+</span>
          </label>
          <button id="adminAddGenreBtn" class="btn btn-primary btn-sm">+ Thêm thể loại</button>
        </div>

        <!-- Existing genres with Edit & Delete -->
        <div>
          <strong style="font-size:12.5px;display:block;margin-bottom:8px">Danh sách thể loại (${allGenres.length})</strong>
          <div class="tag-bar" id="adminGenreChips">
            ${allGenres
              .map((g) => {
                const is18 = isAdultTag(g, settings);
                const count = stories.filter((s) => (s.tags || []).includes(g)).length;
                return `
                <span class="tag-chip ${is18 ? 'adult-tag' : ''}" style="cursor:default;padding-right:6px">
                  <span>${is18 ? '🔞 ' : ''}${esc(g)} <small style="opacity:0.7">(${count})</small></span>
                  <button type="button" class="btn btn-ghost btn-xs" style="padding:1px 4px;font-size:11px" data-edit-genre="${esc(g)}" title="Đổi tên thể loại">✏️</button>
                  <button type="button" class="btn btn-ghost btn-xs" style="padding:1px 4px;font-size:11px;color:#fca5a5" data-del-genre="${esc(g)}" title="Xóa thể loại">✕</button>
                </span>
              `;
              })
              .join('')}
          </div>
        </div>

        <hr style="border:none;border-top:1px solid var(--border);margin:2px 0" />

        <!-- Bulk assign multiple stories to an existing or new genre -->
        <div class="col-gap" style="gap:10px">
          <div class="row-between">
            <strong style="font-size:13px">Chọn nhiều truyện để gắn vào 1 thể loại</strong>
            <label class="row-gap-sm" style="cursor:pointer;font-size:12.5px">
              <input id="bulkSelectAllStories" type="checkbox" />
              <span>Chọn tất cả (${stories.length})</span>
            </label>
          </div>

          <div class="col-gap" style="gap:6px;max-height:200px;overflow-y:auto;padding:10px;border-radius:10px;background:var(--bg-card);border:1px solid var(--border)">
            ${
              stories.length === 0
                ? `<div class="muted-xs">Chưa có truyện nào trong thư viện.</div>`
                : stories
                    .map(
                      (s) => `
                  <label class="row-between" style="cursor:pointer;padding:6px 8px;border-radius:6px;background:rgba(255,255,255,0.02)">
                    <div class="row-gap-sm" style="min-width:0">
                      <input type="checkbox" class="bulk-story-chk" value="${s.id}" />
                      <strong style="font-size:13px">${esc(s.title)}</strong>
                    </div>
                    <span class="muted-xs">${
                      (s.tags || []).length ? esc(s.tags.join(', ')) : '<span style="color:#fcd34d">Chưa có thể loại</span>'
                    }</span>
                  </label>
                `
                    )
                    .join('')
            }
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr auto;gap:8px;align-items:end">
            <div class="field">
              <label>Chọn thể loại có sẵn</label>
              <select id="bulkExistingGenreSel" class="select">
                <option value="">-- Chọn thể loại có sẵn --</option>
                ${allGenres.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label>Hoặc tạo thể loại mới</label>
              <input id="bulkNewGenreInp" class="input" placeholder="Nhập thể loại mới..." />
            </div>
            <button id="bulkApplyGenreBtn" class="btn btn-primary btn-sm" style="height:38px">Gắn cho truyện đã chọn</button>
          </div>
        </div>
      </section>

      <!-- Section 3: 18+ Content, Publish Control & Reader Reports -->
      <section class="panel col-gap ${activeAdminTab !== 'content' ? 'hidden' : ''}">
        <div>
          <h3 style="margin:0 0 4px">3. Kiểm Soát Xuất Bản & Thể Loại 18+</h3>
          <p class="muted-xs">Mọi tag thuộc danh sách dưới đây và các truyện có gắn tag đó sẽ bị ẩn hoàn toàn khi khách chưa đăng nhập.</p>
        </div>

        <div class="field">
          <label>Danh sách Tag thuộc nhóm 18+ (cách nhau bởi dấu phẩy)</label>
          <input id="adultTagsInput" class="input" value="${esc((settings.adultTags || DEFAULT_ADULT_TAGS).join(', '))}" />
        </div>
        <div>
          <button id="saveAdultTagsBtn" class="btn btn-secondary btn-sm">Lưu danh sách Tag 18+</button>
        </div>

        <hr style="border:none;border-top:1px solid var(--border);margin:4px 0" />

        <div>
          <div class="row-between" style="margin-bottom:8px">
            <strong style="font-size:13px">Quản lý Xuất bản & Nhãn 18+ cho truyện trong Thư viện (${stories.length})</strong>
            <button id="adminSeedDemosBtn" class="btn btn-xs btn-secondary">📦 Nạp thêm truyện Demo</button>
          </div>
          <div class="col-gap" style="gap:8px;max-height:260px;overflow-y:auto">
            ${
              stories.length === 0
                ? `<div class="muted-xs">Chưa có truyện nào trong thư viện.</div>`
                : stories
                    .map((s) => {
                      const is18 = isAdultStory(s, settings);
                      const isPub = isStoryPublished(s);
                      return `
                      <div class="row-between" style="padding:10px 12px;border-radius:8px;background:var(--bg-card);border:1px solid var(--border)">
                        <div>
                          <strong style="font-size:13.5px">${esc(s.title)}</strong>
                          <div class="muted-xs">${s.type === 'manga' ? 'Manga' : 'Truyện chữ'} • ${isPub ? '<span style="color:#86efac">Đã xuất bản</span>' : '<span style="color:#fcd34d">Bản nháp (Độc giả chưa thấy)</span>'} • Tags: ${(s.tags || []).join(', ') || 'Chưa có'}</div>
                        </div>
                        <div class="row-gap-sm">
                          <button class="btn btn-xs ${isPub ? 'btn-secondary' : 'btn-primary'}" data-toggle-pub="${s.id}">
                            ${isPub ? '✅ Đã xuất bản' : '📢 Xuất bản'}
                          </button>
                          <button class="btn btn-xs ${is18 ? 'btn-danger' : 'btn-ghost'}" data-toggle-adult="${s.id}">
                            ${is18 ? '🔞 18+' : '+ 18+'}
                          </button>
                        </div>
                      </div>
                    `;
                    })
                    .join('')
            }
          </div>
        </div>

        <hr style="border:none;border-top:1px solid var(--border);margin:4px 0" />

        <div>
          <div class="row-between" style="margin-bottom:8px">
            <strong style="font-size:13px">🚩 Báo lỗi chương từ độc giả (${reports.length})</strong>
            ${reports.length ? `<button id="clearAllReportsBtn" class="btn btn-ghost btn-xs">Xóa tất cả báo lỗi</button>` : ''}
          </div>
          <div class="col-gap" style="gap:7px;max-height:220px;overflow-y:auto">
            ${
              reports.length === 0
                ? `<div class="muted-xs">Chưa có báo lỗi chương nào từ độc giả.</div>`
                : reports
                    .map(
                      (r) => `
                  <div class="row-between" style="padding:9px 12px;border-radius:8px;background:var(--bg-card);border:1px solid var(--border)">
                    <div>
                      <strong style="font-size:13px">${esc(r.storyTitle)} — ${esc(r.chapterTitle)}</strong>
                      <div class="muted-xs">${esc(r.type)}${r.note ? `: ${esc(r.note)}` : ''} • Báo bởi: ${esc(r.by)}</div>
                    </div>
                    <button class="btn btn-xs btn-ghost" data-del-report="${r.id}">Đã xử lý ✓</button>
                  </div>
                `
                    )
                    .join('')
            }
          </div>
        </div>
      </section>

      <!-- Section 4: User & Role Permission Management (Strictly 1 Admin) -->
      <section class="panel col-gap ${activeAdminTab !== 'users' ? 'hidden' : ''}">
        <div>
          <h3 style="margin:0 0 4px">4. Phân Quyền & Quản Lý Tài Khoản (Duy nhất 1 Admin)</h3>
          <p class="muted-xs">Hệ thống chỉ có duy nhất 1 tài khoản Quản trị viên. Các tài khoản thành viên mới mặc định <strong>không thấy</strong> thể loại 18+ cho đến khi bạn cấp quyền bên dưới.</p>
        </div>

        <div class="col-gap" style="padding:14px;border-radius:10px;background:var(--bg-card);border:1px solid var(--border)">
          <strong style="font-size:13.5px">+ Tạo tài khoản thành viên mới</strong>
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px">
            <input id="addUserName" class="input" placeholder="Tên đăng nhập *" />
            <input id="addUserEmail" type="email" class="input" placeholder="Gmail (VD: user@gmail.com)" />
            <input id="addUserPass" type="password" class="input" placeholder="Mật khẩu (≥ 4 ký tự) *" />
          </div>
          <div class="row-between">
            <div class="row-gap">
              <label class="row-gap-sm" style="cursor:pointer;font-size:12.5px">
                <input id="addUser18" type="checkbox" />
                <span>Cấp quyền xem thể loại 18+</span>
              </label>
              <label class="row-gap-sm" style="cursor:pointer;font-size:12.5px">
                <input id="addUserEdit" type="checkbox" />
                <span>Cấp quyền dịch truyện, thêm tag & xuất bản</span>
              </label>
            </div>
            <button id="createUserBtn" class="btn btn-primary btn-sm">Tạo tài khoản</button>
          </div>
        </div>

        <div class="col-gap" style="gap:8px">
          <strong style="font-size:13px">Danh sách tài khoản (${(settings.users || []).length})</strong>
          ${(settings.users || [])
            .map(
              (u) => `
            <div class="row-between" style="padding:10px 12px;border-radius:8px;background:var(--bg-card);border:1px solid var(--border)">
              <div>
                <strong>${esc(u.displayName || u.username)}</strong> <span class="muted-xs">(@${esc(u.username)})</span>
                <span class="mini-tag" style="margin-left:6px">${u.role === 'admin' ? 'Admin duy nhất' : 'Thành viên'}</span>
                <div class="muted-xs">${u.email ? `Gmail: ${esc(u.email)}` : 'Chưa gắn Gmail'}</div>
              </div>
              <div class="row-gap-sm">
                ${
                  u.role !== 'admin'
                    ? `
                  <button class="btn btn-xs ${u.allow18Plus ? 'btn-secondary' : ''}" data-toggle-u18="${u.id}" title="Bật/tắt quyền xem thể loại 18+">
                    ${u.allow18Plus ? '🔞 Được xem 18+' : '🔒 Ẩn 18+'}
                  </button>
                  <button class="btn btn-xs ${u.canManageContent === true ? 'btn-secondary' : ''}" data-toggle-uedit="${u.id}" title="Bật/tắt quyền dịch truyện, thêm tag và xuất bản">
                    ${u.canManageContent === true ? '✏️ Dịch & Xuất bản' : '👁️ Chỉ đọc'}
                  </button>
                  <button class="btn btn-danger btn-xs" data-del-user="${u.id}">Xóa</button>
                `
                    : `<span class="muted-xs">Toàn quyền (Đổi tên/mật khẩu ở góc trên phải)</span>`
                }
              </div>
            </div>
          `
            )
            .join('')}
        </div>
      </section>

      <!-- Section 5: AI Settings, Local Folder & Google Drive Cloud DB -->
      <section id="adminAiSettingsHost" class="${activeAdminTab !== 'ai' ? 'hidden' : ''}"></section>

      <!-- Section 6: Gmail OTP Recovery Config (EmailJS) -->
      <section class="panel col-gap ${activeAdminTab !== 'gmail' ? 'hidden' : ''}">
        <div>
          <h3 style="margin:0 0 4px">5. Cấu Hình Gửi Mã Khôi Phục Mật Khẩu Qua Gmail (EmailJS)</h3>
          <p class="muted-xs">Tùy chọn: nhập thông tin từ <a href="https://www.emailjs.com/" target="_blank" rel="noopener" style="color:var(--secondary)">EmailJS</a> (miễn phí 200 email/tháng) để gửi mã OTP 6 số trực tiếp tới hộp thư Gmail của người dùng. Nếu để trống, hệ thống sẽ hiển thị mã OTP cục bộ để thử nghiệm.</p>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px">
          <div class="field">
            <label>Service ID</label>
            <input id="ejsService" class="input" value="${esc(settings.emailjsServiceId || '')}" placeholder="service_xxxx" />
          </div>
          <div class="field">
            <label>Template ID</label>
            <input id="ejsTemplate" class="input" value="${esc(settings.emailjsTemplateId || '')}" placeholder="template_xxxx" />
          </div>
          <div class="field">
            <label>Public Key</label>
            <input id="ejsPublic" class="input" value="${esc(settings.emailjsPublicKey || '')}" placeholder="Public Key..." />
          </div>
        </div>
        <div>
          <button id="saveEmailjsBtn" class="btn btn-secondary btn-sm">Lưu cấu hình Gmail</button>
        </div>
      </section>
    </div>
  `;

  const rerenderAdmin = () =>
    renderAdminView(container, { onBrandingChanged, onAuthChanged, onSettingsChanged, onOpenDetail });

  if (activeAdminTab === 'ai') {
    const aiHost = container.querySelector('#adminAiSettingsHost');
    if (aiHost) {
      await renderSettingsView(aiHost, {
        onSettingsChanged: (next) => {
          if (onSettingsChanged) onSettingsChanged(next);
        },
      });
    }
  }

  container.querySelector('#adminNewMangaBtn')?.addEventListener('click', () => {
    openCreateStoryModal('manga', {
      allTags: allGenres,
      onCreated: (story) => {
        if (onOpenDetail) onOpenDetail(story.id);
        else rerenderAdmin();
      },
    });
  });

  container.querySelector('#adminNewNovelBtn')?.addEventListener('click', () => {
    openCreateStoryModal('novel', {
      allTags: allGenres,
      onCreated: (story) => {
        if (onOpenDetail) onOpenDetail(story.id);
        else rerenderAdmin();
      },
    });
  });

  container.querySelectorAll('[data-admtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeAdminTab = btn.getAttribute('data-admtab');
      rerenderAdmin();
    });
  });

  container.querySelector('#clearAllReportsBtn')?.addEventListener('click', async () => {
    await saveSettings({ reports: [] });
    showToast('Đã xóa tất cả báo lỗi chương.', 'info');
    renderAdminView(container, { onBrandingChanged, onAuthChanged });
  });

  container.querySelectorAll('[data-del-report]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const rid = btn.getAttribute('data-del-report');
      const fresh = await getSettings();
      await saveSettings({ reports: (fresh.reports || []).filter((r) => r.id !== rid) });
      showToast('Đã đánh dấu xử lý báo lỗi.', 'success');
      renderAdminView(container, { onBrandingChanged, onAuthChanged });
    });
  });

  const updatePreview = () => {
    const box = container.querySelector('#logoPreviewBox');
    if (!box) return;
    box.innerHTML = draftLogoUrl
      ? `<img src="${draftLogoUrl}" alt="Logo" style="width:100%;height:100%;object-fit:cover" />`
      : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:26px;height:26px"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>`;
  };

  container.querySelector('#adminLogoFileInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    draftLogoUrl = await fileToDataUrl(file);
    container.querySelector('#adminLogoUrlInput').value = '';
    updatePreview();
  });

  container.querySelector('#adminLogoUrlInput')?.addEventListener('input', (e) => {
    draftLogoUrl = e.target.value.trim();
    updatePreview();
  });

  container.querySelector('#resetLogoBtn')?.addEventListener('click', () => {
    draftLogoUrl = '';
    container.querySelector('#adminLogoUrlInput').value = '';
    updatePreview();
  });

  container.querySelector('#saveBrandingBtn')?.addEventListener('click', async () => {
    const siteName = container.querySelector('#adminSiteName').value.trim() || 'MangaVerse';
    const siteSubtitle = container.querySelector('#adminSiteSub').value.trim();
    const next = await saveSettings({
      siteName,
      siteSubtitle,
      siteLogoUrl: draftLogoUrl,
    });
    showToast('Đã cập nhật Logo và Tên trang web!', 'success');
    if (onBrandingChanged) onBrandingChanged(next);
  });

  // Helper: assign a genre (existing or new) to multiple stories by ID
  async function assignGenreToStories(storyIds, genreName) {
    const tag = genreName.trim();
    if (!tag || !storyIds.length) return;
    const freshSettings = await getSettings();
    const nextGenres = Array.from(new Set([...(freshSettings.genreTags || []), tag]));
    await saveSettings({ genreTags: nextGenres });

    const allSt = await getAllStories();
    let updated = 0;
    for (const s of allSt) {
      if (!storyIds.includes(s.id)) continue;
      s.tags = Array.from(new Set([...(s.tags || []), tag]));
      await saveStory(s);
      updated++;
    }
    showToast(`Đã gắn thể loại "${tag}" cho ${updated} truyện!`, 'success');
    renderAdminView(container, { onBrandingChanged, onAuthChanged });
  }

  // Review currently untagged stories
  container.querySelector('#reviewUntaggedBtn')?.addEventListener('click', () => {
    const untagged = stories.filter((s) => !s.tags || s.tags.length === 0);
    openUntaggedStoriesModal(untagged, allGenres, { onAssignGenre: assignGenreToStories });
  });

  // Add Genre
  container.querySelector('#adminAddGenreBtn')?.addEventListener('click', async () => {
    const inp = container.querySelector('#adminNewGenreInp');
    const name = inp.value.trim();
    const is18 = container.querySelector('#adminNewGenreIs18').checked;
    if (!name) {
      showToast('Hãy nhập tên thể loại mới.', 'warning');
      return;
    }
    const fresh = await getSettings();
    const genreTags = Array.from(new Set([...(fresh.genreTags || []), name]));
    const adultTags = is18
      ? Array.from(new Set([...(fresh.adultTags || []), name]))
      : fresh.adultTags || [];
    await saveSettings({ genreTags, adultTags });
    showToast(`Đã thêm thể loại "${name}"!`, 'success');
    renderAdminView(container, { onBrandingChanged, onAuthChanged });
  });

  // Edit / Rename Genre
  container.querySelectorAll('[data-edit-genre]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const oldName = btn.getAttribute('data-edit-genre');
      openRenameGenreModal(oldName, async (newName) => {
        const fresh = await getSettings();
        const replaceTag = (arr = []) =>
          Array.from(new Set(arr.map((t) => (t === oldName ? newName : t))));
        await saveSettings({
          genreTags: replaceTag(fresh.genreTags),
          adultTags: replaceTag(fresh.adultTags),
          customTags: replaceTag(fresh.customTags),
        });
        const allSt = await getAllStories();
        for (const s of allSt) {
          if ((s.tags || []).includes(oldName)) {
            s.tags = replaceTag(s.tags);
            await saveStory(s);
          }
        }
        showToast(`Đã đổi tên thể loại "${oldName}" → "${newName}"!`, 'success');
        renderAdminView(container, { onBrandingChanged, onAuthChanged });
      });
    });
  });

  // Delete Genre -> remove from settings & stories -> alert if any stories become untagged (with Skip)
  container.querySelectorAll('[data-del-genre]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const targetGenre = btn.getAttribute('data-del-genre');
      const fresh = await getSettings();
      const removeTag = (arr = []) => arr.filter((t) => t !== targetGenre);
      const nextGenres = removeTag(fresh.genreTags);
      const nextAdult = removeTag(fresh.adultTags);
      const nextCustom = removeTag(fresh.customTags);
      await saveSettings({
        genreTags: nextGenres,
        adultTags: nextAdult,
        customTags: nextCustom,
      });

      const allSt = await getAllStories();
      const newlyUntagged = [];
      for (const s of allSt) {
        if ((s.tags || []).includes(targetGenre)) {
          s.tags = removeTag(s.tags);
          await saveStory(s);
          if (s.tags.length === 0) newlyUntagged.push(s);
        }
      }

      showToast(`Đã xóa thể loại "${targetGenre}".`, 'info');
      await renderAdminView(container, { onBrandingChanged, onAuthChanged });

      if (newlyUntagged.length > 0) {
        const remainingGenres = Array.from(new Set([...nextGenres, ...nextAdult]));
        openUntaggedStoriesModal(newlyUntagged, remainingGenres, {
          onAssignGenre: assignGenreToStories,
        });
      }
    });
  });

  // Bulk select all stories
  container.querySelector('#bulkSelectAllStories')?.addEventListener('change', (e) => {
    container.querySelectorAll('.bulk-story-chk').forEach((chk) => {
      chk.checked = e.target.checked;
    });
  });

  // Bulk assign stories to existing or new genre
  container.querySelector('#bulkApplyGenreBtn')?.addEventListener('click', async () => {
    const selectedIds = Array.from(container.querySelectorAll('.bulk-story-chk:checked')).map(
      (el) => el.value
    );
    if (!selectedIds.length) {
      showToast('Hãy chọn ít nhất 1 truyện để gắn thể loại.', 'warning');
      return;
    }
    const newGenre = container.querySelector('#bulkNewGenreInp').value.trim();
    const existingGenre = container.querySelector('#bulkExistingGenreSel').value.trim();
    const chosenGenre = newGenre || existingGenre;
    if (!chosenGenre) {
      showToast('Hãy chọn một thể loại có sẵn hoặc nhập thể loại mới.', 'warning');
      return;
    }
    await assignGenreToStories(selectedIds, chosenGenre);
  });

  container.querySelector('#saveAdultTagsBtn')?.addEventListener('click', async () => {
    const raw = container.querySelector('#adultTagsInput').value;
    const adultTags = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    await saveSettings({ adultTags: adultTags.length ? adultTags : [...DEFAULT_ADULT_TAGS] });
    showToast('Đã cập nhật danh sách Tag 18+!', 'success');
    renderAdminView(container, { onBrandingChanged, onAuthChanged });
  });

  container.querySelector('#adminSeedDemosBtn')?.addEventListener('click', async () => {
    const added = await seedExtraDemoStories({ force: true });
    showToast(
      added > 0 ? `Đã nạp thêm ${added} bộ truyện Demo mới!` : 'Tất cả các bộ truyện Demo đã có sẵn trong thư viện.',
      added > 0 ? 'success' : 'info'
    );
    rerenderAdmin();
  });

  container.querySelectorAll('[data-toggle-pub]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sid = btn.getAttribute('data-toggle-pub');
      const story = stories.find((s) => s.id === sid);
      if (!story) return;
      story.published = !isStoryPublished(story);
      await saveStory(story);
      showToast(
        story.published ? `Đã xuất bản "${story.title}" cho độc giả!` : `Đã chuyển "${story.title}" về Bản nháp.`,
        story.published ? 'success' : 'info'
      );
      renderAdminView(container, { onBrandingChanged, onAuthChanged });
    });
  });

  container.querySelectorAll('[data-toggle-adult]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sid = btn.getAttribute('data-toggle-adult');
      const story = stories.find((s) => s.id === sid);
      if (!story) return;
      const is18 = isAdultStory(story, settings);
      const adultSet = new Set((settings.adultTags || DEFAULT_ADULT_TAGS).map((t) => t.toLowerCase()));
      if (is18) {
        story.tags = (story.tags || []).filter((t) => !adultSet.has(t.toLowerCase()));
      } else {
        story.tags = Array.from(new Set([...(story.tags || []), '18+']));
      }
      await saveStory(story);
      showToast(is18 ? `Đã gỡ nhãn 18+ khỏi "${story.title}".` : `Đã gắn nhãn 18+ cho "${story.title}".`, 'info');
      renderAdminView(container, { onBrandingChanged, onAuthChanged });
    });
  });

  container.querySelector('#createUserBtn')?.addEventListener('click', async () => {
    const username = container.querySelector('#addUserName').value.trim();
    const email = container.querySelector('#addUserEmail').value.trim().toLowerCase();
    const password = container.querySelector('#addUserPass').value;
    const allow18Plus = container.querySelector('#addUser18').checked;
    const canManageContent = container.querySelector('#addUserEdit').checked;
    if (!username || password.length < 4) {
      showToast('Nhập tên đăng nhập và mật khẩu (≥ 4 ký tự).', 'warning');
      return;
    }
    const fresh = await getSettings();
    if ((fresh.users || []).some((u) => u.username.toLowerCase() === username.toLowerCase())) {
      showToast('Tên đăng nhập đã tồn tại.', 'error');
      return;
    }
    const users = [
      ...(fresh.users || []),
      {
        id: uid('usr'),
        username,
        displayName: username,
        email,
        passwordHash: await hashPassword(password),
        role: 'member', // Strictly enforce only 1 admin
        allow18Plus,
        canManageContent,
        createdAt: Date.now(),
      },
    ];
    await saveSettings({ users });
    showToast(`Đã tạo tài khoản thành viên "${username}".`, 'success');
    renderAdminView(container, { onBrandingChanged, onAuthChanged });
  });

  container.querySelectorAll('[data-toggle-u18]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const uidTarget = btn.getAttribute('data-toggle-u18');
      const fresh = await getSettings();
      const users = (fresh.users || []).map((u) =>
        u.id === uidTarget && u.role !== 'admin' ? { ...u, allow18Plus: !u.allow18Plus } : u
      );
      await saveSettings({ users });
      renderAdminView(container, { onBrandingChanged, onAuthChanged });
    });
  });

  container.querySelectorAll('[data-toggle-uedit]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const uidTarget = btn.getAttribute('data-toggle-uedit');
      const fresh = await getSettings();
      const users = (fresh.users || []).map((u) =>
        u.id === uidTarget && u.role !== 'admin'
          ? { ...u, canManageContent: !(u.canManageContent === true) }
          : u
      );
      await saveSettings({ users });
      renderAdminView(container, { onBrandingChanged, onAuthChanged });
    });
  });

  container.querySelector('#saveEmailjsBtn')?.addEventListener('click', async () => {
    await saveSettings({
      emailjsServiceId: container.querySelector('#ejsService').value.trim(),
      emailjsTemplateId: container.querySelector('#ejsTemplate').value.trim(),
      emailjsPublicKey: container.querySelector('#ejsPublic').value.trim(),
    });
    showToast('Đã lưu cấu hình gửi Gmail khôi phục mật khẩu!', 'success');
  });

  container.querySelectorAll('[data-del-user]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const uidTarget = btn.dataset.delUser;
      const fresh = await getSettings();
      const users = (fresh.users || []).filter((u) => u.id !== uidTarget);
      await saveSettings({ users });
      showToast('Đã xóa tài khoản.', 'info');
      renderAdminView(container, { onBrandingChanged, onAuthChanged });
    });
  });
}
