import {
  getSettings,
  saveSettings,
  getCurrentUser,
  getAllStories,
  saveStory,
  hashPassword,
  canEditAndTranslate,
  canView18Plus,
  isAdultStory,
  isStoryPublished,
} from '../db.js';
import { showToast } from '../jobs.js';
import { openAuthModal } from './auth-modal.js';
import { openCreateStoryModal } from './library.js';

function esc(s = '') {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function isValidGmail(email = '') {
  return /^[^\s@]+@gmail\.com$/i.test(email.trim());
}

function formatDate(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleString('vi-VN');
}

export async function renderAccountDashboard(
  container,
  { initialTab = 'profile', onProfileUpdated, onOpenDetail, onReadChapter, onEditChapter, onLogout }
) {
  const [settings, currentUser, rawStories] = await Promise.all([
    getSettings(),
    getCurrentUser(),
    getAllStories(),
  ]);

  if (!currentUser) {
    container.innerHTML = `
      <div style="max-width:440px;margin:48px auto;text-align:center" class="panel col-gap">
        <h2 style="margin:0">Trang Quản Lý Tài Khoản</h2>
        <p class="muted-xs">Vui lòng đăng nhập để quản lý hồ sơ, lịch sử đọc và bình luận của bạn.</p>
        <button id="accLoginBtn" class="btn btn-primary" style="width:100%">Đăng nhập ngay</button>
      </div>
    `;
    container.querySelector('#accLoginBtn')?.addEventListener('click', () => {
      openAuthModal({
        initialTab: 'login',
        onAuthSuccess: () => {
          if (onProfileUpdated) onProfileUpdated();
          renderAccountDashboard(container, { initialTab, onProfileUpdated, onOpenDetail, onReadChapter, onLogout });
        },
      });
    });
    return;
  }

  const canEdit = canEditAndTranslate(currentUser);
  const allow18 = canView18Plus(currentUser);
  let activeTab = initialTab;

  const visibleStories = rawStories.filter((s) => {
    if (!allow18 && isAdultStory(s, settings)) return false;
    if (!canEdit && !isStoryPublished(s)) return false;
    return true;
  });

  const readingHistory = visibleStories
    .filter((s) => s.lastReadAt)
    .sort((a, b) => (b.lastReadAt || 0) - (a.lastReadAt || 0));

  const myNotis = (settings.notifications || []).filter(
    (n) => !n.targetUserId || n.targetUserId === currentUser.id
  );
  const unreadNotis = myNotis.filter((n) => !n.read).length;

  // Gather comments posted by this user across all visible stories
  const myComments = [];
  for (const s of visibleStories) {
    (s.chapters || []).forEach((ch, chIdx) => {
      (ch.comments || []).forEach((c) => {
        if (c.userId === currentUser.id) {
          myComments.push({
            storyId: s.id,
            storyTitle: s.title,
            chapterIndex: chIdx,
            chapterTitle: ch.title || `Chương ${chIdx + 1}`,
            comment: c,
          });
        }
      });
    });
  }
  myComments.sort((a, b) => (b.comment.createdAt || 0) - (a.comment.createdAt || 0));

  const render = () => {
    container.innerHTML = `
      <div style="max-width:980px;margin:0 auto" class="col-gap">
        <div class="panel row-between" style="padding:18px 22px">
          <div class="row-gap">
            <div class="comment-avatar" style="width:48px;height:48px;font-size:18px">
              ${esc((currentUser.displayName || currentUser.username).slice(0, 2).toUpperCase())}
            </div>
            <div>
              <h1 style="margin:0;font-size:20px">${esc(currentUser.displayName || currentUser.username)}</h1>
              <div class="muted-xs">
                @${esc(currentUser.username)} • ${currentUser.role === 'admin' ? 'Quản trị viên (Admin)' : canEdit ? 'Biên tập viên (Dịch & Xuất bản)' : 'Thành viên Độc giả'}
                ${currentUser.email ? ` • ${esc(currentUser.email)}` : ''}
              </div>
            </div>
          </div>
          <button id="dashLogoutBtn" class="btn btn-danger btn-sm">Đăng xuất</button>
        </div>

        <!-- Account Dashboard Tabs -->
        <div class="seg-tabs" style="align-self:flex-start;flex-wrap:wrap">
          <button class="seg-tab ${activeTab === 'profile' ? 'active' : ''}" data-atab="profile">👤 Hồ sơ & Mật khẩu</button>
          <button class="seg-tab ${activeTab === 'history' ? 'active' : ''}" data-atab="history">📖 Lịch sử đọc (${readingHistory.length})</button>
          <button class="seg-tab ${activeTab === 'activity' ? 'active' : ''}" data-atab="activity">🔔 Thông báo & Bình luận${unreadNotis > 0 ? ` (${unreadNotis})` : ''}</button>
          ${
            canEdit
              ? `<button class="seg-tab ${activeTab === 'editor' ? 'active' : ''}" data-atab="editor">✏️ Bảng Biên Tập (${rawStories.length})</button>`
              : ''
          }
        </div>

        <div id="accountTabBody"></div>
      </div>
    `;

    container.querySelector('#dashLogoutBtn')?.addEventListener('click', () => onLogout && onLogout());
    container.querySelectorAll('[data-atab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.getAttribute('data-atab');
        render();
      });
    });

    const body = container.querySelector('#accountTabBody');
    if (!body) return;

    if (activeTab === 'profile') {
      body.innerHTML = `
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px">
          <form id="dashProfileForm" class="panel col-gap">
            <h3 style="margin:0">Thông tin cá nhân & Gmail</h3>
            <div class="field">
              <label>Tên đăng nhập</label>
              <input class="input" value="${esc(currentUser.username)}" disabled />
            </div>
            <div class="field">
              <label>Tên hiển thị *</label>
              <input id="dpName" class="input" required value="${esc(currentUser.displayName || currentUser.username)}" />
            </div>
            <div class="field">
              <label>Địa chỉ Gmail (dùng để lấy lại mật khẩu)</label>
              <input id="dpEmail" type="email" class="input" required value="${esc(currentUser.email || '')}" placeholder="tenban@gmail.com" />
            </div>
            <div>
              <button type="submit" class="btn btn-primary btn-sm">Lưu thông tin</button>
            </div>
          </form>

          <form id="dashPassForm" class="panel col-gap">
            <h3 style="margin:0">Đổi mật khẩu</h3>
            <div class="field">
              <label>Mật khẩu hiện tại *</label>
              <input id="dpOldPass" type="password" class="input" required placeholder="Nhập mật khẩu hiện tại..." />
            </div>
            <div class="field">
              <label>Mật khẩu mới *</label>
              <input id="dpNewPass" type="password" class="input" required minlength="4" placeholder="Tối thiểu 4 ký tự" />
            </div>
            <div class="field">
              <label>Xác nhận mật khẩu mới *</label>
              <input id="dpConfirmPass" type="password" class="input" required minlength="4" placeholder="Nhập lại mật khẩu mới" />
            </div>
            <div>
              <button type="submit" class="btn btn-secondary btn-sm">Cập nhật mật khẩu</button>
            </div>
          </form>
        </div>

        <div class="panel" style="margin-top:16px">
          <strong style="font-size:13.5px;display:block;margin-bottom:8px">Quyền hạn tài khoản hiện tại</strong>
          <div class="row-gap">
            <span class="mini-tag">📖 Đọc truyện đã xuất bản</span>
            <span class="mini-tag">💬 Bình luận, Thích & Trả lời</span>
            ${canEdit ? `<span class="mini-tag" style="background:var(--accent-soft);color:var(--accent)">✏️ Dịch truyện, Redraw, Thêm tag & Xuất bản</span>` : ''}
            ${allow18 ? `<span class="mini-tag" style="background:rgba(239,68,68,0.16);color:#fca5a5">🔞 Quyền xem thể loại 18+</span>` : ''}
            ${currentUser.role === 'admin' ? `<span class="mini-tag" style="background:rgba(34,197,94,0.16);color:#86efac">🛡️ Quản trị viên duy nhất</span>` : ''}
          </div>
        </div>
      `;

      body.querySelector('#dashProfileForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const displayName = body.querySelector('#dpName').value.trim();
        const email = body.querySelector('#dpEmail').value.trim().toLowerCase();
        if (!displayName || !isValidGmail(email)) {
          showToast('Vui lòng nhập Tên hiển thị và địa chỉ @gmail.com hợp lệ.', 'warning');
          return;
        }
        const fresh = await getSettings();
        if ((fresh.users || []).some((u) => u.id !== currentUser.id && (u.email || '').toLowerCase() === email)) {
          showToast('Gmail này đã được dùng bởi tài khoản khác.', 'error');
          return;
        }
        const users = (fresh.users || []).map((u) =>
          u.id === currentUser.id ? { ...u, displayName, email } : u
        );
        await saveSettings({ users });
        currentUser.displayName = displayName;
        currentUser.email = email;
        showToast('Đã cập nhật thông tin tài khoản!', 'success');
        if (onProfileUpdated) onProfileUpdated();
        render();
      });

      body.querySelector('#dashPassForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const oldP = body.querySelector('#dpOldPass').value;
        const newP = body.querySelector('#dpNewPass').value;
        const confP = body.querySelector('#dpConfirmPass').value;
        const fresh = await getSettings();
        const me = (fresh.users || []).find((u) => u.id === currentUser.id);
        if (!me || (await hashPassword(oldP)) !== me.passwordHash) {
          showToast('Mật khẩu hiện tại không đúng.', 'error');
          return;
        }
        if (newP.length < 4 || newP !== confP) {
          showToast('Mật khẩu mới cần ≥ 4 ký tự và khớp nhau.', 'warning');
          return;
        }
        const newHash = await hashPassword(newP);
        const users = (fresh.users || []).map((u) =>
          u.id === currentUser.id ? { ...u, passwordHash: newHash } : u
        );
        await saveSettings({ users });
        showToast('Đã đổi mật khẩu thành công!', 'success');
        render();
      });
      return;
    }

    if (activeTab === 'history') {
      body.innerHTML = `
        <div class="panel col-gap">
          <h3 style="margin:0">Lịch sử & Tiến độ đọc truyện</h3>
          ${
            readingHistory.length === 0
              ? `<div class="muted-xs">Bạn chưa đọc bộ truyện nào gần đây.</div>`
              : `<div class="col-gap" style="gap:10px">
                  ${readingHistory
                    .map((s) => {
                      const chIdx = s.progress?.currentChapterIndex || 0;
                      const pct = s.progress?.percent || 0;
                      return `
                      <div class="row-between" style="padding:10px 12px;border-radius:10px;background:var(--bg-card);border:1px solid var(--border)">
                        <div class="row-gap" style="min-width:0;flex:1">
                          <div style="width:46px;height:62px;border-radius:6px;overflow:hidden;flex-shrink:0;background:var(--bg-input)">
                            ${s.coverUrl ? `<img src="${esc(s.coverUrl)}" alt="" style="width:100%;height:100%;object-fit:cover" />` : ''}
                          </div>
                          <div style="min-width:0;flex:1">
                            <strong>${esc(s.title)}</strong>
                            <div class="muted-xs">${s.type === 'manga' ? 'Manga' : 'Light Novel'} • Tiến độ: ${pct}% • Đọc lần cuối: ${formatDate(s.lastReadAt)}</div>
                            <div class="progress-bar" style="max-width:260px;margin-top:6px"><div class="progress-fill" style="width:${pct}%"></div></div>
                          </div>
                        </div>
                        <div class="row-gap-sm">
                          <button class="btn btn-xs btn-ghost" data-hist-detail="${s.id}">Chi tiết</button>
                          <button class="btn btn-xs btn-primary" data-hist-read="${s.id}" data-hist-ch="${chIdx}">▶ Đọc tiếp</button>
                        </div>
                      </div>
                    `;
                    })
                    .join('')}
                </div>`
          }
        </div>
      `;
      body.querySelectorAll('[data-hist-detail]').forEach((b) =>
        b.addEventListener('click', () => onOpenDetail && onOpenDetail(b.getAttribute('data-hist-detail')))
      );
      body.querySelectorAll('[data-hist-read]').forEach((b) =>
        b.addEventListener('click', () =>
          onReadChapter && onReadChapter(b.getAttribute('data-hist-read'), Number(b.getAttribute('data-hist-ch')))
        )
      );
      return;
    }

    if (activeTab === 'activity') {
      body.innerHTML = `
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px">
          <div class="panel col-gap">
            <div class="row-between">
              <h3 style="margin:0">🔔 Thông báo (${myNotis.length})</h3>
              ${unreadNotis > 0 ? `<button id="dashMarkReadBtn" class="btn btn-ghost btn-xs">Đánh dấu đã đọc</button>` : ''}
            </div>
            ${
              myNotis.length === 0
                ? `<div class="muted-xs">Chưa có thông báo nào.</div>`
                : `<div class="col-gap" style="gap:8px;max-height:360px;overflow-y:auto">
                    ${myNotis
                      .map(
                        (n) => `
                      <div style="padding:10px;border-radius:8px;background:var(--bg-card);border:1px solid ${n.read ? 'var(--border)' : 'var(--accent)'}">
                        <div style="font-size:13px">${esc(n.text)}</div>
                        <div class="muted-xs" style="margin-top:4px">${formatDate(n.createdAt)}</div>
                      </div>
                    `
                      )
                      .join('')}
                  </div>`
            }
          </div>

          <div class="panel col-gap">
            <h3 style="margin:0">💬 Bình luận của tôi (${myComments.length})</h3>
            ${
              myComments.length === 0
                ? `<div class="muted-xs">Bạn chưa viết bình luận nào.</div>`
                : `<div class="col-gap" style="gap:8px;max-height:360px;overflow-y:auto">
                    ${myComments
                      .map(
                        (item) => `
                      <div style="padding:10px;border-radius:8px;background:var(--bg-card);border:1px solid var(--border)">
                        <div class="row-between">
                          <strong style="font-size:12.5px">${esc(item.storyTitle)} — ${esc(item.chapterTitle)}</strong>
                          <button class="btn btn-ghost btn-xs" data-go-cmt-story="${item.storyId}" data-go-cmt-ch="${item.chapterIndex}">Xem →</button>
                        </div>
                        <div style="font-size:13px;margin-top:4px">${esc(item.comment.text)}</div>
                        <div class="muted-xs" style="margin-top:4px">👍 ${(item.comment.likes || []).length} • ${formatDate(item.comment.createdAt)}</div>
                      </div>
                    `
                      )
                      .join('')}
                  </div>`
            }
          </div>
        </div>
      `;

      body.querySelector('#dashMarkReadBtn')?.addEventListener('click', async () => {
        const fresh = await getSettings();
        const notifications = (fresh.notifications || []).map((n) =>
          !n.targetUserId || n.targetUserId === currentUser.id ? { ...n, read: true } : n
        );
        await saveSettings({ notifications });
        showToast('Đã đánh dấu tất cả thông báo là đã đọc.', 'info');
        renderAccountDashboard(container, { initialTab: 'activity', onProfileUpdated, onOpenDetail, onReadChapter, onLogout });
      });

      body.querySelectorAll('[data-go-cmt-story]').forEach((b) =>
        b.addEventListener('click', () =>
          onReadChapter && onReadChapter(b.getAttribute('data-go-cmt-story'), Number(b.getAttribute('data-go-cmt-ch')))
        )
      );
      return;
    }

    if (activeTab === 'editor' && canEdit) {
      body.innerHTML = `
        <div class="panel col-gap">
          <div class="row-between">
            <div>
              <h3 style="margin:0">✏️ Bảng Biên Tập & Xuất Bản Truyện</h3>
              <p class="muted-xs">Thêm truyện mới, quản lý trạng thái Xuất bản / Bản nháp và mở Studio Dịch cho từng bộ truyện.</p>
            </div>
            <div class="row-gap-sm">
              <button id="edNewMangaBtn" class="btn btn-primary btn-xs">+ Thêm Manga</button>
              <button id="edNewNovelBtn" class="btn btn-secondary btn-xs">+ Thêm Light Novel</button>
            </div>
          </div>
          <div class="col-gap" style="gap:8px">
            ${rawStories
              .map((s) => {
                const isPub = isStoryPublished(s);
                return `
                <div class="row-between" style="padding:10px 12px;border-radius:10px;background:var(--bg-card);border:1px solid var(--border)">
                  <div>
                    <strong>${esc(s.title)}</strong>
                    <div class="muted-xs">${s.type === 'manga' ? 'Manga' : 'Light Novel'} • ${
                  isPub ? '<span style="color:#86efac">Đã xuất bản</span>' : '<span style="color:#fcd34d">Bản nháp</span>'
                } • ${(s.volumes || []).length || 1} tập</div>
                  </div>
                  <div class="row-gap-sm">
                    <button class="btn btn-xs ${isPub ? 'btn-ghost' : 'btn-primary'}" data-ed-pub="${s.id}">
                      ${isPub ? 'Ẩn về nháp' : '📢 Xuất bản'}
                    </button>
                    <button class="btn btn-xs btn-secondary" data-ed-detail="${s.id}">Tập & Bìa</button>
                    <button class="btn btn-xs" data-ed-studio="${s.id}">Mở Studio</button>
                  </div>
                </div>
              `;
              })
              .join('')}
          </div>
        </div>
      `;

      const editorTags = Array.from(
        new Set([...(settings.genreTags || []), ...(allow18 ? settings.adultTags || [] : [])])
      );
      body.querySelector('#edNewMangaBtn')?.addEventListener('click', () => {
        openCreateStoryModal('manga', {
          allTags: editorTags,
          onCreated: (story) => onOpenDetail && onOpenDetail(story.id),
        });
      });
      body.querySelector('#edNewNovelBtn')?.addEventListener('click', () => {
        openCreateStoryModal('novel', {
          allTags: editorTags,
          onCreated: (story) => onOpenDetail && onOpenDetail(story.id),
        });
      });

      body.querySelectorAll('[data-ed-pub]').forEach((b) =>
        b.addEventListener('click', async () => {
          const st = rawStories.find((x) => x.id === b.getAttribute('data-ed-pub'));
          if (!st) return;
          st.published = !isStoryPublished(st);
          await saveStory(st);
          showToast(st.published ? `Đã xuất bản "${st.title}"!` : `Đã chuyển "${st.title}" về Bản nháp.`, 'success');
          renderAccountDashboard(container, { initialTab: 'editor', onProfileUpdated, onOpenDetail, onReadChapter, onLogout });
        })
      );
      body.querySelectorAll('[data-ed-detail]').forEach((b) =>
        b.addEventListener('click', () => onOpenDetail && onOpenDetail(b.getAttribute('data-ed-detail')))
      );
      body.querySelectorAll('[data-ed-studio]').forEach((b) =>
        b.addEventListener('click', () =>
          (onEditChapter || onReadChapter)?.(b.getAttribute('data-ed-studio'), 0)
        )
      );
    }
  };

  render();
}
