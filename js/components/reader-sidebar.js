import { uid, getSettings, saveSettings, getCurrentUser, saveStory } from '../db.js';
import { showToast } from '../jobs.js';
import { openAuthModal, openAccountProfileModal } from './auth-modal.js';
import { fileToDataUrl } from './library.js';

const QUICK_EMOJIS = ['😂', '😍', '🔥', '😭', '😱', '👏', '❤️', '👍', '🤣', '😳', '🥺', '✨', '💢', '💀'];

function esc(s = '') {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function formatRelativeTime(ts) {
  const diff = Math.max(0, Math.floor((Date.now() - (ts || Date.now())) / 1000));
  if (diff < 60) return 'Vừa xong';
  if (diff < 3600) return `${Math.floor(diff / 60)} phút`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} giờ`;
  return `${Math.floor(diff / 86400)} ngày`;
}

function getInitials(name = 'U') {
  return (name || 'U')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() || '')
    .join('') || 'U';
}

function openReportModal(story, chapter, currentUser) {
  const modalRoot = document.getElementById('modalRoot');
  if (!modalRoot) return;
  const close = () => {
    modalRoot.classList.add('hidden');
    modalRoot.innerHTML = '';
  };

  modalRoot.classList.remove('hidden');
  modalRoot.innerHTML = `
    <div class="modal-card modal-pop" style="width:430px">
      <div class="row-between" style="margin-bottom:12px">
        <h2 style="margin:0">🚩 Báo lỗi chương</h2>
        <button id="closeRepModal" class="btn-icon">✕</button>
      </div>
      <p class="muted-xs" style="margin:0 0 12px">${esc(story.title)} — ${esc(chapter?.title || 'Chương 1')}</p>
      <form id="reportForm" class="col-gap">
        <div class="field">
          <label>Loại lỗi</label>
          <select id="repTypeSel" class="select">
            <option value="Lỗi ảnh / Thiếu trang">Lỗi ảnh / Thiếu trang</option>
            <option value="Lỗi dịch / Sai chính tả">Lỗi dịch / Sai chính tả</option>
            <option value="Sai thứ tự trang / chương">Sai thứ tự trang / chương</option>
            <option value="Khác">Khác</option>
          </select>
        </div>
        <div class="field">
          <label>Mô tả chi tiết (tùy chọn)</label>
          <textarea id="repNoteInp" class="textarea" rows="3" placeholder="VD: Trang 3 bị mất chữ hoặc chưa dịch..."></textarea>
        </div>
        <div class="row-between">
          <button type="button" id="cancelRepBtn" class="btn btn-ghost btn-sm">Hủy</button>
          <button type="submit" class="btn btn-primary btn-sm">Gửi báo lỗi</button>
        </div>
      </form>
    </div>
  `;

  modalRoot.querySelector('#closeRepModal')?.addEventListener('click', close);
  modalRoot.querySelector('#cancelRepBtn')?.addEventListener('click', close);
  modalRoot.onclick = (e) => {
    if (e.target === modalRoot) close();
  };

  modalRoot.querySelector('#reportForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const type = modalRoot.querySelector('#repTypeSel').value;
    const note = modalRoot.querySelector('#repNoteInp').value.trim();
    const settings = await getSettings();
    const reports = [
      {
        id: uid('rep'),
        storyId: story.id,
        storyTitle: story.title,
        chapterTitle: chapter?.title || 'Chương 1',
        type,
        note,
        by: currentUser?.displayName || currentUser?.username || 'Khách',
        createdAt: Date.now(),
      },
      ...(settings.reports || []),
    ].slice(0, 50);

    const notifications = [
      {
        id: uid('noti'),
        targetUserId: 'user_admin',
        text: `Báo lỗi "${type}" tại ${story.title} (${chapter?.title || 'Ch. 1'})${note ? `: ${note}` : ''}`,
        read: false,
        createdAt: Date.now(),
      },
      ...(settings.notifications || []),
    ].slice(0, 50);

    await saveSettings({ reports, notifications });
    close();
    showToast('Đã gửi báo lỗi tới Quản trị viên. Cảm ơn bạn!', 'success');
  });
}

function openNotificationsModal(currentUser, settings, onMarkedRead) {
  const modalRoot = document.getElementById('modalRoot');
  if (!modalRoot) return;
  const close = () => {
    modalRoot.classList.add('hidden');
    modalRoot.innerHTML = '';
  };

  const myNotis = (settings.notifications || []).filter(
    (n) => !n.targetUserId || n.targetUserId === currentUser?.id
  );

  modalRoot.classList.remove('hidden');
  modalRoot.innerHTML = `
    <div class="modal-card modal-pop" style="width:460px">
      <div class="row-between" style="margin-bottom:12px">
        <h2 style="margin:0">🔔 Thông báo (${myNotis.length})</h2>
        <div class="row-gap-sm">
          ${myNotis.length ? `<button id="markAllReadBtn" class="btn btn-ghost btn-xs">Đánh dấu đã đọc</button>` : ''}
          <button id="closeNotiModal" class="btn-icon">✕</button>
        </div>
      </div>
      <div class="col-gap" style="gap:8px;max-height:360px;overflow-y:auto">
        ${
          myNotis.length === 0
            ? `<div class="muted-xs" style="text-align:center;padding:24px 0">Chưa có thông báo mới.</div>`
            : myNotis
                .map(
                  (n) => `
              <div style="padding:10px 12px;border-radius:8px;background:var(--bg-card);border:1px solid ${
                n.read ? 'var(--border)' : 'var(--accent)'
              }">
                <div style="font-size:13px">${esc(n.text)}</div>
                <div class="muted-xs" style="margin-top:4px">${formatRelativeTime(n.createdAt)}</div>
              </div>
            `
                )
                .join('')
        }
      </div>
    </div>
  `;

  modalRoot.querySelector('#closeNotiModal')?.addEventListener('click', close);
  modalRoot.onclick = (e) => {
    if (e.target === modalRoot) close();
  };
  modalRoot.querySelector('#markAllReadBtn')?.addEventListener('click', async () => {
    const fresh = await getSettings();
    const notifications = (fresh.notifications || []).map((n) =>
      !n.targetUserId || n.targetUserId === currentUser?.id ? { ...n, read: true } : n
    );
    await saveSettings({ notifications });
    close();
    if (onMarkedRead) onMarkedRead();
  });
}

export async function renderReaderSidebar(
  container,
  {
    story,
    type = 'manga', // 'manga' | 'novel'
    chapterIndex = 0,
    pageIndex = 0,
    totalPages = 0,
    readMode = 'scroll',
    onHome,
    onCollapse,
    onSwitchChapter,
    onSwitchPage,
    onToggleReadMode,
    onScrollTop,
    onAuthRefresh,
  }
) {
  if (!container) return;
  const [settings, currentUser] = await Promise.all([getSettings(), getCurrentUser()]);
  const chapters = story.chapters || [];
  const chapter = chapters[chapterIndex] || chapters[0] || { id: 'ch_0', title: 'Chương 1', comments: [] };
  if (!Array.isArray(chapter.comments)) chapter.comments = [];

  const unreadNotis = (settings.notifications || []).filter(
    (n) => !n.read && (!n.targetUserId || n.targetUserId === currentUser?.id)
  ).length;

  let draftSpoiler = false;
  let draftImageUrl = '';
  let replyingToId = null;

  const rerender = () =>
    renderReaderSidebar(container, {
      story,
      type,
      chapterIndex,
      pageIndex,
      totalPages,
      readMode,
      onHome,
      onCollapse,
      onSwitchChapter,
      onSwitchPage,
      onToggleReadMode,
      onScrollTop,
      onAuthRefresh,
    });

  const totalComments = chapter.comments.reduce(
    (acc, c) => acc + 1 + (c.replies?.length || 0),
    0
  );

  container.innerHTML = `
    <div class="reader-dock-top">
      <!-- Header: Story Title + Chapter + Home / Report / Bell / Avatar -->
      <div class="reader-hud-head">
        <div class="reader-hud-title">
          <strong title="${esc(story.title)}">${esc(story.title)}</strong>
          <span>${esc(chapter.title)}</span>
        </div>
        <div class="row-gap-sm" style="gap:5px">
          <button id="rdHomeBtn" class="hud-btn" title="Về Thư viện">
            <svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 3l9 8h-3v9h-5v-6h-2v6H6v-9H3l9-8z"/></svg>
          </button>
          <button id="rdReportBtn" class="hud-btn" title="Báo lỗi chương">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>
          </button>
          <button id="rdNotiBtn" class="hud-btn" style="position:relative" title="Thông báo">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
            ${unreadNotis > 0 ? `<span class="hud-noti-badge">${unreadNotis}</span>` : ''}
          </button>
          <button id="rdAvatarBtn" class="hud-avatar-btn" title="${
            currentUser ? `${currentUser.displayName || currentUser.username} — Tài khoản` : 'Đăng nhập'
          }">
            ${currentUser ? esc(getInitials(currentUser.displayName || currentUser.username)) : '?'}
          </button>
        </div>
      </div>

      <!-- Row 1: Collapse Sidebar + Chapter Switcher + Scroll/Top Toggle -->
      <div class="reader-hud-row">
        <button id="rdCollapseBtn" class="hud-btn" title="Thu gọn thanh bên phải">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/></svg>
        </button>
        <button id="rdPrevChBtn" class="hud-btn" title="Chương trước" ${chapterIndex <= 0 ? 'disabled' : ''}>‹</button>
        <select id="rdChapterSel" class="hud-select" title="Chọn chương">
          ${chapters
            .map(
              (c, idx) =>
                `<option value="${idx}" ${idx === chapterIndex ? 'selected' : ''}>Ch. ${idx + 1}${
                  c.title && c.title !== `Chương ${idx + 1}` ? ` — ${esc(c.title)}` : ''
                }</option>`
            )
            .join('')}
        </select>
        <button id="rdNextChBtn" class="hud-btn" title="Chương sau" ${chapterIndex >= chapters.length - 1 ? 'disabled' : ''}>›</button>
        ${
          type === 'manga'
            ? `<button id="rdScrollModeBtn" class="hud-btn ${readMode === 'scroll' ? 'active' : ''}" title="${
                readMode === 'scroll' ? 'Đang Cuộn dọc (bấm để đọc từng trang)' : 'Đang đọc từng trang (bấm để Cuộn dọc)'
              }">↕</button>`
            : `<button id="rdTopBtn" class="hud-btn" title="Cuộn lên đầu chương">↑</button>`
        }
      </div>

      ${
        type === 'manga'
          ? `
        <!-- Row 2: Manga Page Switcher -->
        <div class="reader-hud-row">
          <button id="rdFirstPgBtn" class="hud-btn" title="Trang đầu" ${pageIndex <= 0 ? 'disabled' : ''}>«</button>
          <button id="rdPrevPgBtn" class="hud-btn" title="Trang trước" ${pageIndex <= 0 ? 'disabled' : ''}>‹</button>
          <select id="rdPageSel" class="hud-select" title="Chọn trang">
            ${
              totalPages === 0
                ? `<option value="0">0 / 0</option>`
                : Array.from({ length: totalPages })
                    .map((_, idx) => `<option value="${idx}" ${idx === pageIndex ? 'selected' : ''}>${idx + 1} / ${totalPages}</option>`)
                    .join('')
            }
          </select>
          <button id="rdNextPgBtn" class="hud-btn" title="Trang sau" ${pageIndex >= totalPages - 1 ? 'disabled' : ''}>›</button>
          <button id="rdLastPgBtn" class="hud-btn" title="Trang cuối" ${pageIndex >= totalPages - 1 ? 'disabled' : ''}>»</button>
        </div>
      `
          : ''
      }
    </div>

    <!-- Comments Section (Matches user reference) -->
    <div class="reader-comments-wrap">
      <div class="row-gap-sm" style="margin-bottom:10px">
        <strong style="font-size:14.5px">Bình luận</strong>
        <span class="comment-count-pill">${totalComments}</span>
      </div>

      ${
        currentUser
          ? `
        <div class="comment-composer">
          <div class="row-gap-sm" style="margin-bottom:8px">
            <span class="comment-avatar">${esc(getInitials(currentUser.displayName || currentUser.username))}</span>
            <strong style="font-size:13px">${esc(currentUser.displayName || currentUser.username)}</strong>
            <span id="rdSpoilerTag" class="mini-tag hidden" style="background:rgba(245,158,11,0.2);color:#fcd34d">Ẩn Spoiler</span>
          </div>
          <div class="comment-input-box">
            <textarea id="rdCommentInput" rows="3" placeholder="Viết bình luận..."></textarea>
            <div id="rdCommentImgPreview" class="hidden" style="padding:4px 10px 8px">
              <img id="rdCommentImgEl" src="" alt="" style="max-height:90px;border-radius:6px" />
              <button type="button" id="rdRemoveCmtImg" class="btn btn-ghost btn-xs">✕</button>
            </div>
            <div class="comment-toolbar">
              <div class="row-gap-sm" style="position:relative">
                <button type="button" id="rdMentionBtn" class="cmt-tool-btn" title="Nhắc tên (@)">@</button>
                <button type="button" id="rdSpoilerBtn" class="cmt-tool-btn" title="Đánh dấu bình luận Spoiler (ẩn nội dung)">👁️</button>
                <button type="button" id="rdEmojiBtn" class="cmt-tool-btn" title="Chèn biểu cảm">😊</button>
                <label class="cmt-tool-btn" style="cursor:pointer" title="Đính kèm ảnh">
                  🖼️
                  <input id="rdCmtFileInp" type="file" accept="image/*" class="hidden" />
                </label>
                <div id="rdEmojiPop" class="emoji-popover hidden">
                  ${QUICK_EMOJIS.map((em) => `<button type="button" data-pick-emoji="${em}">${em}</button>`).join('')}
                </div>
              </div>
              <button type="button" id="rdSendCommentBtn" class="cmt-send-btn" title="Gửi bình luận">➤</button>
            </div>
          </div>
          <div class="muted-xs" style="margin-top:6px;font-size:11px">Spam bình luận vô nghĩa sẽ bị ban vĩnh viễn.</div>
        </div>
      `
          : `
        <div class="comment-guest-box">
          <div class="muted-xs" style="margin-bottom:8px">Đăng nhập để viết bình luận, thích và trả lời cùng mọi người.</div>
          <button id="rdLoginToCommentBtn" class="btn btn-primary btn-xs">Đăng nhập ngay</button>
        </div>
      `
      }

      <div class="comment-list" id="rdCommentList">
        ${
          chapter.comments.length === 0
            ? `<div class="muted-xs" style="text-align:center;padding:20px 6px">Chưa có bình luận nào cho chương này. Hãy là người đầu tiên!</div>`
            : chapter.comments
                .map((c) => {
                  const liked = currentUser && (c.likes || []).includes(currentUser.id);
                  const canDel = currentUser && (currentUser.role === 'admin' || currentUser.id === c.userId);
                  return `
                  <div class="comment-item" data-cid="${c.id}">
                    <span class="comment-avatar">${esc(getInitials(c.authorName))}</span>
                    <div class="comment-body">
                      <div class="comment-author">${esc(c.authorName)}</div>
                      <div class="comment-text ${c.spoiler ? 'spoiler-blur' : ''}" ${c.spoiler ? 'title="Nhấn để xem Spoiler"' : ''}>${esc(c.text)}</div>
                      ${c.imageUrl ? `<img src="${esc(c.imageUrl)}" alt="" class="comment-attach-img" />` : ''}
                      <div class="comment-actions">
                        <button class="cmt-act-btn ${liked ? 'liked' : ''}" data-like-cid="${c.id}">
                          👍 ${(c.likes || []).length || ''}
                        </button>
                        <button class="cmt-act-btn" data-reply-cid="${c.id}">↩</button>
                        ${canDel ? `<button class="cmt-act-btn" data-del-cid="${c.id}" title="Xóa bình luận">⋯</button>` : ''}
                        <span class="cmt-time">${formatRelativeTime(c.createdAt)}</span>
                      </div>

                      <div class="reply-box hidden" id="replyBox_${c.id}">
                        <input class="input" style="padding:6px 8px;font-size:12px" id="replyInp_${c.id}" placeholder="Trả lời ${esc(c.authorName)}..." />
                        <button class="btn btn-primary btn-xs" data-send-reply="${c.id}">Gửi</button>
                      </div>

                      ${
                        (c.replies || []).length
                          ? `<div class="comment-replies">
                              ${c.replies
                                .map(
                                  (r) => `
                                <div class="comment-reply-item">
                                  <span class="comment-avatar sm">${esc(getInitials(r.authorName))}</span>
                                  <div class="comment-body">
                                    <div class="comment-author">${esc(r.authorName)} <span class="cmt-time">${formatRelativeTime(r.createdAt)}</span></div>
                                    <div class="comment-text">${esc(r.text)}</div>
                                  </div>
                                </div>
                              `
                                )
                                .join('')}
                            </div>`
                          : ''
                      }
                    </div>
                  </div>
                `;
                })
                .join('')
        }
      </div>
    </div>
  `;

  // Wire top header buttons
  container.querySelector('#rdHomeBtn')?.addEventListener('click', () => onHome && onHome());
  container.querySelector('#rdReportBtn')?.addEventListener('click', () =>
    openReportModal(story, chapter, currentUser)
  );
  container.querySelector('#rdNotiBtn')?.addEventListener('click', () =>
    openNotificationsModal(currentUser, settings, () => rerender())
  );
  container.querySelector('#rdAvatarBtn')?.addEventListener('click', () => {
    if (!currentUser) {
      openAuthModal({
        initialTab: 'login',
        onAuthSuccess: () => {
          window.dispatchEvent(new CustomEvent('mangaverse-auth-changed'));
          if (onAuthRefresh) onAuthRefresh();
          rerender();
        },
      });
    } else {
      openAccountProfileModal({
        onProfileUpdated: () => {
          window.dispatchEvent(new CustomEvent('mangaverse-auth-changed'));
          if (onAuthRefresh) onAuthRefresh();
          rerender();
        },
        onLogout: async () => {
          await saveSettings({ currentUserId: null });
          showToast('Đã đăng xuất.', 'info');
          window.dispatchEvent(new CustomEvent('mangaverse-auth-changed'));
          if (onAuthRefresh) onAuthRefresh();
          rerender();
        },
      });
    }
  });

  // Wire navigation controls
  container.querySelector('#rdCollapseBtn')?.addEventListener('click', () => onCollapse && onCollapse());
  container.querySelector('#rdPrevChBtn')?.addEventListener('click', () => onSwitchChapter && onSwitchChapter(chapterIndex - 1));
  container.querySelector('#rdNextChBtn')?.addEventListener('click', () => onSwitchChapter && onSwitchChapter(chapterIndex + 1));
  container.querySelector('#rdChapterSel')?.addEventListener('change', (e) => onSwitchChapter && onSwitchChapter(Number(e.target.value)));

  container.querySelector('#rdScrollModeBtn')?.addEventListener('click', () => onToggleReadMode && onToggleReadMode());
  container.querySelector('#rdTopBtn')?.addEventListener('click', () => onScrollTop && onScrollTop());

  container.querySelector('#rdFirstPgBtn')?.addEventListener('click', () => onSwitchPage && onSwitchPage(0));
  container.querySelector('#rdPrevPgBtn')?.addEventListener('click', () => onSwitchPage && onSwitchPage(pageIndex - 1));
  container.querySelector('#rdNextPgBtn')?.addEventListener('click', () => onSwitchPage && onSwitchPage(pageIndex + 1));
  container.querySelector('#rdLastPgBtn')?.addEventListener('click', () => onSwitchPage && onSwitchPage(totalPages - 1));
  container.querySelector('#rdPageSel')?.addEventListener('change', (e) => onSwitchPage && onSwitchPage(Number(e.target.value)));

  // Guest login prompt
  container.querySelector('#rdLoginToCommentBtn')?.addEventListener('click', () => {
    openAuthModal({
      initialTab: 'login',
      onAuthSuccess: () => {
        window.dispatchEvent(new CustomEvent('mangaverse-auth-changed'));
        if (onAuthRefresh) onAuthRefresh();
        rerender();
      },
    });
  });

  // Composer controls
  const cmtInput = container.querySelector('#rdCommentInput');
  const emojiPop = container.querySelector('#rdEmojiPop');

  container.querySelector('#rdMentionBtn')?.addEventListener('click', () => {
    if (!cmtInput) return;
    cmtInput.value += '@';
    cmtInput.focus();
  });

  container.querySelector('#rdSpoilerBtn')?.addEventListener('click', (e) => {
    draftSpoiler = !draftSpoiler;
    e.currentTarget.classList.toggle('active', draftSpoiler);
    container.querySelector('#rdSpoilerTag')?.classList.toggle('hidden', !draftSpoiler);
  });

  container.querySelector('#rdEmojiBtn')?.addEventListener('click', () => {
    emojiPop?.classList.toggle('hidden');
  });

  container.querySelectorAll('[data-pick-emoji]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (cmtInput) {
        cmtInput.value += btn.getAttribute('data-pick-emoji');
        cmtInput.focus();
      }
      emojiPop?.classList.add('hidden');
    });
  });

  container.querySelector('#rdCmtFileInp')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    draftImageUrl = await fileToDataUrl(f);
    const prev = container.querySelector('#rdCommentImgPreview');
    const imgEl = container.querySelector('#rdCommentImgEl');
    if (imgEl && prev) {
      imgEl.src = draftImageUrl;
      prev.classList.remove('hidden');
    }
  });

  container.querySelector('#rdRemoveCmtImg')?.addEventListener('click', () => {
    draftImageUrl = '';
    container.querySelector('#rdCommentImgPreview')?.classList.add('hidden');
  });

  const submitComment = async () => {
    if (!currentUser || !cmtInput) return;
    const text = cmtInput.value.trim();
    if (!text && !draftImageUrl) {
      showToast('Hãy nhập nội dung bình luận.', 'warning');
      return;
    }
    chapter.comments.unshift({
      id: uid('cmt'),
      userId: currentUser.id,
      authorName: currentUser.displayName || currentUser.username,
      text,
      spoiler: draftSpoiler,
      imageUrl: draftImageUrl,
      likes: [],
      replies: [],
      createdAt: Date.now(),
    });
    await saveStory(story);
    rerender();
  };

  container.querySelector('#rdSendCommentBtn')?.addEventListener('click', submitComment);
  cmtInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || !e.shiftKey)) {
      e.preventDefault();
      submitComment();
    }
  });

  // Spoiler reveal on click
  container.querySelectorAll('.spoiler-blur').forEach((el) => {
    el.addEventListener('click', () => el.classList.remove('spoiler-blur'));
  });

  // Like comment (Login required)
  container.querySelectorAll('[data-like-cid]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!currentUser) {
        showToast('Vui lòng đăng nhập để thích bình luận.', 'info');
        openAuthModal({
          initialTab: 'login',
          onAuthSuccess: () => {
            window.dispatchEvent(new CustomEvent('mangaverse-auth-changed'));
            if (onAuthRefresh) onAuthRefresh();
            rerender();
          },
        });
        return;
      }
      const cid = btn.getAttribute('data-like-cid');
      const target = chapter.comments.find((c) => c.id === cid);
      if (!target) return;
      target.likes = target.likes || [];
      const i = target.likes.indexOf(currentUser.id);
      if (i === -1) target.likes.push(currentUser.id);
      else target.likes.splice(i, 1);
      await saveStory(story);
      rerender();
    });
  });

  // Toggle reply box (Login required)
  container.querySelectorAll('[data-reply-cid]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!currentUser) {
        showToast('Vui lòng đăng nhập để trả lời bình luận.', 'info');
        openAuthModal({
          initialTab: 'login',
          onAuthSuccess: () => {
            window.dispatchEvent(new CustomEvent('mangaverse-auth-changed'));
            if (onAuthRefresh) onAuthRefresh();
            rerender();
          },
        });
        return;
      }
      const cid = btn.getAttribute('data-reply-cid');
      const box = container.querySelector(`#replyBox_${cid}`);
      if (box) {
        box.classList.toggle('hidden');
        if (!box.classList.contains('hidden')) {
          container.querySelector(`#replyInp_${cid}`)?.focus();
        }
      }
    });
  });

  // Submit reply
  container.querySelectorAll('[data-send-reply]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!currentUser) return;
      const cid = btn.getAttribute('data-send-reply');
      const inp = container.querySelector(`#replyInp_${cid}`);
      const text = inp?.value.trim();
      if (!text) return;
      const target = chapter.comments.find((c) => c.id === cid);
      if (!target) return;
      target.replies = target.replies || [];
      target.replies.push({
        id: uid('rep'),
        userId: currentUser.id,
        authorName: currentUser.displayName || currentUser.username,
        text,
        createdAt: Date.now(),
      });
      await saveStory(story);

      // Notify comment owner if someone else replied
      if (target.userId && target.userId !== currentUser.id) {
        const fresh = await getSettings();
        const notifications = [
          {
            id: uid('noti'),
            targetUserId: target.userId,
            text: `${currentUser.displayName || currentUser.username} đã trả lời bình luận của bạn tại ${story.title} (${chapter.title})`,
            read: false,
            createdAt: Date.now(),
          },
          ...(fresh.notifications || []),
        ].slice(0, 50);
        await saveSettings({ notifications });
      }
      rerender();
    });
  });

  // Delete comment
  container.querySelectorAll('[data-del-cid]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const cid = btn.getAttribute('data-del-cid');
      chapter.comments = chapter.comments.filter((c) => c.id !== cid);
      await saveStory(story);
      showToast('Đã xóa bình luận.', 'info');
      rerender();
    });
  });
}
