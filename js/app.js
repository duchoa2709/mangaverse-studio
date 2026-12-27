import {
  getStory,
  getSettings,
  saveSettings,
  getCurrentUser,
  canView18Plus,
  canEditAndTranslate,
  isStoryPublished,
  isAdultStory,
} from './db.js';
import { seedDemoDataIfEmpty, seedExtraDemoStories } from './demo-data.js';
import { subscribeJobs, clearFinishedJobs, cancelJob, showToast } from './jobs.js';
import { renderLibraryView, openCreateStoryModal } from './components/library.js';
import { renderStoryDetailView } from './components/story-detail.js';
import { renderMangaStudio } from './components/manga-studio.js';
import { renderNovelReader } from './components/novel-reader.js';
import { renderAdminView } from './components/admin.js';
import { renderAccountDashboard } from './components/account-dashboard.js';
import { openAuthModal } from './components/auth-modal.js';
import { initAutoDriveDbSync, trySilentReconnectDrive } from './storage-sync.js';
import {
  pullAllFromSupabase,
  initAutoSupabaseSync,
  getActiveSupabaseConfig,
  pushAllToSupabase,
  syncNowAfterDriveConnect,
} from './supabase-sync.js';

const mainView = document.getElementById('mainView');
const appBody = document.getElementById('appBody');
const appSidebar = document.getElementById('appSidebar');
const jobDrawer = document.getElementById('jobDrawer');
const jobDrawerList = document.getElementById('jobDrawerList');
const jobCenterBtn = document.getElementById('jobCenterBtn');
const jobPillText = document.getElementById('jobPillText');
const jobCountBadge = document.getElementById('jobCountBadge');
const jobHeaderSpinner = document.getElementById('jobHeaderSpinner');
const jobHeaderIcon = document.getElementById('jobHeaderIcon');
const authUserBox = document.getElementById('authUserBox');
const brandLogoSlot = document.getElementById('brandLogoSlot');
const brandTitleText = document.getElementById('brandTitleText');
const brandSubText = document.getElementById('brandSubText');
const themeToggleBtn = document.getElementById('themeToggleBtn');
const themeIconSun = document.getElementById('themeIconSun');
const themeIconMoon = document.getElementById('themeIconMoon');
const autoSyncPill = document.getElementById('autoSyncPill');
let autoSyncHideTimer = null;

const collapsedGroups = new Set();

function getInitials(name = 'U') {
  return (name || 'U')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() || '')
    .join('') || 'U';
}

// Persist & restore exact route across F5 reloads via URL hash + localStorage
const ROUTE_STORAGE_KEY = 'mangaverse_last_route';

function serializeRouteToHash(route, payload = null) {
  if (route === 'library') {
    return payload?.typeFilter && payload.typeFilter !== 'all'
      ? `#/library/${encodeURIComponent(payload.typeFilter)}`
      : '#/library';
  }
  if (route === 'account') {
    return `#/account/${encodeURIComponent(payload?.tab || 'profile')}`;
  }
  if (route === 'admin') {
    return `#/admin/${encodeURIComponent(payload?.tab || 'branding')}`;
  }
  if (route === 'story-detail' && payload?.id) {
    return `#/story-detail/${encodeURIComponent(payload.id)}`;
  }
  if (route === 'story' && payload?.id) {
    const ch = typeof payload.chapterIndex === 'number' ? payload.chapterIndex : 0;
    const mode = payload.mode === 'edit' ? 'edit' : 'read';
    return `#/story/${encodeURIComponent(payload.id)}/${ch}/${mode}`;
  }
  return '#/library';
}

function parseRouteFromHash(hashStr = '') {
  const clean = String(hashStr || '').replace(/^#\/?/, '').trim();
  if (!clean) return null;
  const parts = clean.split('/').map((p) => decodeURIComponent(p));
  const [head, a, b, c] = parts;
  if (head === 'library') return { name: 'library', payload: a ? { typeFilter: a } : null };
  if (head === 'account') return { name: 'account', payload: { tab: a || 'profile' } };
  if (head === 'admin') return { name: 'admin', payload: { tab: a || 'branding' } };
  if (head === 'story-detail' && a) return { name: 'story-detail', payload: { id: a } };
  if (head === 'story' && a) {
    return {
      name: 'story',
      payload: {
        id: a,
        chapterIndex: b !== undefined && b !== '' ? Number(b) : 0,
        mode: c === 'edit' ? 'edit' : 'read',
      },
    };
  }
  return null;
}

function saveCurrentRouteState(route, payload, { replace = false } = {}) {
  const nextHash = serializeRouteToHash(route, payload);
  if (window.location.hash !== nextHash) {
    try {
      if (replace) window.history.replaceState(null, '', nextHash);
      else window.history.pushState(null, '', nextHash);
    } catch {
      window.location.hash = nextHash;
    }
  }
  try {
    localStorage.setItem(ROUTE_STORAGE_KEY, JSON.stringify({ name: route, payload: payload || null }));
  } catch {}
}

function getSavedInitialRoute() {
  const fromHash = parseRouteFromHash(window.location.hash);
  if (fromHash) return fromHash;
  try {
    const raw = localStorage.getItem(ROUTE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.name) return parsed;
    }
  } catch {}
  return { name: 'library', payload: null };
}

function applyUiTheme(theme = 'dark') {
  const mode = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', mode);
  try {
    localStorage.setItem('mangaverse_ui_theme', mode);
  } catch {}
  if (themeIconSun && themeIconMoon) {
    themeIconSun.classList.toggle('hidden', mode !== 'dark');
    themeIconMoon.classList.toggle('hidden', mode !== 'light');
  }
  if (themeToggleBtn) {
    themeToggleBtn.title = mode === 'dark' ? 'Chuyển sang Light Mode (Sáng)' : 'Chuyển sang Dark Mode (Tối)';
  }
}

let currentRoute = { name: 'library', payload: null };

const DEFAULT_LOGO_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" /><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" /><path d="M9 7h6M9 11h6M9 15h4" /></svg>`;

async function applyBranding(settingsObj = null) {
  const s = settingsObj || (await getSettings());
  const siteName = s.siteName || 'MangaVerse';
  const siteSubtitle = s.siteSubtitle ?? 'Studio';
  if (brandTitleText) brandTitleText.textContent = siteName;
  if (brandSubText) {
    brandSubText.textContent = siteSubtitle;
    brandSubText.classList.toggle('hidden', !siteSubtitle);
  }
  if (brandLogoSlot) {
    brandLogoSlot.innerHTML = s.siteLogoUrl
      ? `<img src="${s.siteLogoUrl}" alt="${siteName}" />`
      : DEFAULT_LOGO_SVG;
  }
  document.title = `${siteName}${siteSubtitle ? ' ' + siteSubtitle : ''} — Dịch & Redraw Manga / Truyện Chữ AI`;
}

async function renderLeftSidebar() {
  if (!appSidebar) return;
  const [user, settings] = await Promise.all([getCurrentUser(), getSettings()]);
  const isAdmin = Boolean(user && user.role === 'admin');
  const canEdit = canEditAndTranslate(user);
  // Show docked left menu for ANY logged-in user when in their Dashboard (account or admin)
  const inDashboardSpace = Boolean(user && (currentRoute.name === 'admin' || currentRoute.name === 'account'));

  appBody?.classList.toggle('with-admin-sidebar', inDashboardSpace);
  appSidebar.classList.toggle('hidden', !inDashboardSpace);

  if (!inDashboardSpace) {
    appSidebar.innerHTML = '';
    return;
  }

  const reportsCount = (settings.reports || []).length;
  const unreadNotis = (settings.notifications || []).filter(
    (n) => !n.read && (!n.targetUserId || n.targetUserId === user?.id)
  ).length;

  const isKeyActive = (key) => {
    const r = currentRoute.name;
    const p = currentRoute.payload || {};
    if (key.startsWith('acc-')) return r === 'account' && (p.tab || 'profile') === key.slice(4);
    if (key.startsWith('adm-')) return r === 'admin' && (p.tab || 'branding') === key.slice(4);
    return false;
  };

  appSidebar.innerHTML = `
    <!-- Parent 1: Tài khoản cá nhân (Mọi tài khoản đã đăng nhập) -->
    <div class="side-group ${collapsedGroups.has('account') ? 'collapsed' : ''}" data-sgroup="account">
      <button type="button" class="side-parent-btn" data-toggle-sgroup="account">
        <span>👤 Tài khoản cá nhân</span>
        <span class="chev">▾</span>
      </button>
      <div class="side-children">
        <button type="button" class="side-item ${isKeyActive('acc-profile') ? 'active' : ''}" data-snav="acc-profile"><span>🪪 Hồ sơ & Mật khẩu</span></button>
        <button type="button" class="side-item ${isKeyActive('acc-history') ? 'active' : ''}" data-snav="acc-history"><span>🕒 Lịch sử đọc</span></button>
        <button type="button" class="side-item ${isKeyActive('acc-activity') ? 'active' : ''}" data-snav="acc-activity">
          <span>🔔 Thông báo & Bình luận</span>
          ${unreadNotis > 0 ? `<span class="side-badge">${unreadNotis}</span>` : ''}
        </button>
        ${
          canEdit
            ? `<button type="button" class="side-item ${isKeyActive('acc-editor') ? 'active' : ''}" data-snav="acc-editor"><span>✏️ Bảng Biên Tập</span></button>`
            : ''
        }
      </div>
    </div>

    ${
      canEdit && !isAdmin
        ? `
      <!-- Parent 2 (Biên tập viên được cấp quyền): Tạo truyện mới -->
      <div class="side-group ${collapsedGroups.has('editor') ? 'collapsed' : ''}" data-sgroup="editor">
        <button type="button" class="side-parent-btn" data-toggle-sgroup="editor">
          <span>✏️ Biên tập & Thêm truyện</span>
          <span class="chev">▾</span>
        </button>
        <div class="side-children">
          <button type="button" class="side-item" data-snav="act-new-manga"><span>➕ Thêm Manga mới</span></button>
          <button type="button" class="side-item" data-snav="act-new-novel"><span>➕ Thêm Light Novel mới</span></button>
        </div>
      </div>
    `
        : ''
    }

    ${
      isAdmin
        ? `
      <!-- Parent 2 (Chỉ Admin duy nhất): Quản trị hệ thống -->
      <div class="side-group ${collapsedGroups.has('admin') ? 'collapsed' : ''}" data-sgroup="admin">
        <button type="button" class="side-parent-btn" data-toggle-sgroup="admin">
          <span>🛡️ Quản trị hệ thống</span>
          <span class="chev">▾</span>
        </button>
        <div class="side-children">
          <div class="side-sublabel">Nội dung & Xuất bản</div>
          <button type="button" class="side-item indent-2" data-snav="act-new-manga"><span>➕ Thêm Manga mới</span></button>
          <button type="button" class="side-item indent-2" data-snav="act-new-novel"><span>➕ Thêm Light Novel mới</span></button>
          <button type="button" class="side-item indent-2 ${isKeyActive('adm-content') ? 'active' : ''}" data-snav="adm-content">
            <span>📚 Truyện, 18+ & Báo lỗi</span>
            ${reportsCount > 0 ? `<span class="side-badge">${reportsCount}</span>` : ''}
          </button>
          <button type="button" class="side-item indent-2 ${isKeyActive('adm-genres') ? 'active' : ''}" data-snav="adm-genres"><span>🏷️ Quản lý Thể loại</span></button>

          <div class="side-sublabel">Hệ thống & Kết nối</div>
          <button type="button" class="side-item indent-2 ${isKeyActive('adm-branding') ? 'active' : ''}" data-snav="adm-branding"><span>🎨 Thương hiệu & Logo</span></button>
          <button type="button" class="side-item indent-2 ${isKeyActive('adm-users') ? 'active' : ''}" data-snav="adm-users"><span>👥 Tài khoản & Phân quyền</span></button>
          <button type="button" class="side-item indent-2 ${isKeyActive('adm-ai') ? 'active' : ''}" data-snav="adm-ai"><span>🤖 Cài đặt AI, Drive & DB</span></button>
          <button type="button" class="side-item indent-2 ${isKeyActive('adm-gmail') ? 'active' : ''}" data-snav="adm-gmail"><span>✉️ Cấu hình Gmail (OTP)</span></button>
        </div>
      </div>
    `
        : ''
    }
  `;

  appSidebar.querySelectorAll('[data-toggle-sgroup]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const g = btn.getAttribute('data-toggle-sgroup');
      if (collapsedGroups.has(g)) collapsedGroups.delete(g);
      else collapsedGroups.add(g);
      btn.closest('.side-group')?.classList.toggle('collapsed');
    });
  });

  appSidebar.querySelectorAll('[data-snav]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const key = btn.getAttribute('data-snav');
      if (key.startsWith('acc-')) return navigateTo('account', { tab: key.slice(4) });
      if (key.startsWith('adm-')) return navigateTo('admin', { tab: key.slice(4) });
      if (key === 'act-new-manga' || key === 'act-new-novel') {
        const s = await getSettings();
        const allow18 = canView18Plus(user);
        const allTags = Array.from(new Set([...(s.genreTags || []), ...(allow18 ? s.adultTags || [] : [])]));
        openCreateStoryModal(key === 'act-new-manga' ? 'manga' : 'novel', {
          allTags,
          onCreated: (story) => openStoryDetailById(story.id),
        });
      }
    });
  });
}

async function refreshAuthHeader() {
  if (!authUserBox) return;
  const user = await getCurrentUser();
  const isAdmin = Boolean(user && user.role === 'admin');
  const canEdit = canEditAndTranslate(user);

  if (jobCenterBtn) jobCenterBtn.classList.toggle('hidden', !canEdit);
  if (!canEdit && jobDrawer) jobDrawer.classList.add('hidden');

  const doLogout = async () => {
    await saveSettings({ currentUserId: null });
    showToast('Đã đăng xuất.', 'info');
    await refreshAuthHeader();
    await navigateTo('library', { typeFilter: 'all' });
  };

  if (!user) {
    authUserBox.innerHTML = `<button id="topbarLoginBtn" class="btn btn-primary btn-sm">Đăng nhập</button>`;
    authUserBox.querySelector('#topbarLoginBtn')?.addEventListener('click', () => {
      openAuthModal({
        initialTab: 'login',
        onAuthSuccess: async () => {
          await refreshAuthHeader();
          await navigateTo(currentRoute.name, currentRoute.payload);
        },
      });
    });
  } else {
    const roleLabel = isAdmin ? 'Admin' : canEdit ? 'Biên tập viên' : 'Thành viên';
    authUserBox.innerHTML = `
      <button id="topbarProfileBtn" class="topbar-user-chip" title="Mở trang Tài khoản cá nhân">
        <span class="comment-avatar sm">${getInitials(user.displayName || user.username)}</span>
        <span class="topbar-user-meta">
          <strong>${user.displayName || user.username}</strong>
          <span>${roleLabel}</span>
        </span>
      </button>
      <button id="topbarLogoutBtn" class="btn btn-ghost btn-xs" title="Đăng xuất">Đăng xuất</button>
    `;
    authUserBox.querySelector('#topbarProfileBtn')?.addEventListener('click', () => {
      if (isAdmin) {
        navigateTo('admin', { tab: 'branding' });
      } else {
        navigateTo('account', { tab: 'profile' });
      }
    });
    authUserBox.querySelector('#topbarLogoutBtn')?.addEventListener('click', doLogout);
  }

  await renderLeftSidebar();
}

async function refreshProviderBadge() {}

async function navigateTo(route, payload = null, { pushHistory = true } = {}) {
  currentRoute = { name: route, payload };
  saveCurrentRouteState(route, payload, { replace: !pushHistory });
  mainView.classList.remove('full-bleed');

  const requestLogin = (reason = '') => {
    openAuthModal({
      initialTab: 'login',
      reason,
      onAuthSuccess: async () => {
        await refreshAuthHeader();
        await navigateTo(currentRoute.name, currentRoute.payload);
      },
    });
  };

  if (route === 'library') {
    await renderLibraryView(mainView, {
      onOpenStory: openStoryById,
      onOpenDetail: openStoryDetailById,
      onRequestLogin: requestLogin,
      initialTypeFilter: payload?.typeFilter || null,
      openCreateModalType: payload?.createType || null,
    });
  } else if (route === 'quick-translate') {
    const user = await getCurrentUser();
    if (!canEditAndTranslate(user)) return navigateTo('library');
    await renderLibraryView(mainView, {
      onOpenStory: openStoryById,
      onOpenDetail: openStoryDetailById,
      onRequestLogin: requestLogin,
      openCreateModalType: 'manga',
    });
  } else if (route === 'story-detail' && payload?.id) {
    const [story, settings, user] = await Promise.all([
      getStory(payload.id),
      getSettings(),
      getCurrentUser(),
    ]);
    if (!story) return navigateTo('library');
    if (isAdultStory(story, settings) && !canView18Plus(user)) return navigateTo('library');
    if (!isStoryPublished(story) && !canEditAndTranslate(user)) return navigateTo('library');
    await renderStoryDetailView(mainView, story.id, {
      onBack: () => navigateTo('library'),
      onReadChapter: (sid, chIdx) => openStoryById(sid, chIdx, 'read'),
      onEditChapter: (sid, chIdx) => openStoryById(sid, chIdx, 'edit'),
    });
  } else if (route === 'settings') {
    return navigateTo('admin', { tab: 'ai' });
  } else if (route === 'account') {
    await renderAccountDashboard(mainView, {
      initialTab: payload?.tab || 'profile',
      onProfileUpdated: () => refreshAuthHeader(),
      onOpenDetail: openStoryDetailById,
      onReadChapter: (sid, chIdx) => openStoryById(sid, chIdx, 'read'),
      onEditChapter: (sid, chIdx) => openStoryById(sid, chIdx, 'edit'),
      onLogout: async () => {
        await saveSettings({ currentUserId: null });
        showToast('Đã đăng xuất.', 'info');
        await refreshAuthHeader();
        await navigateTo('library', { typeFilter: 'all' });
      },
    });
  } else if (route === 'admin') {
    await renderAdminView(mainView, {
      initialTab: payload?.tab || 'branding',
      onBrandingChanged: (next) => applyBranding(next),
      onAuthChanged: () => refreshAuthHeader(),
      onSettingsChanged: (next) => refreshProviderBadge(next),
      onOpenDetail: openStoryDetailById,
    });
  } else if (route === 'story' && payload?.id) {
    const [story, settings, user] = await Promise.all([
      getStory(payload.id),
      getSettings(),
      getCurrentUser(),
    ]);
    if (!story) return navigateTo('library');
    if (isAdultStory(story, settings) && !canView18Plus(user)) {
      return navigateTo('library');
    }
    if (!isStoryPublished(story) && !canEditAndTranslate(user)) {
      return navigateTo('library');
    }
    mainView.classList.add('full-bleed');
    const initialChapterIndex =
      typeof payload.chapterIndex === 'number' ? payload.chapterIndex : null;
    const editMode = payload.mode === 'edit' && canEditAndTranslate(user);
    if (story.type === 'manga') {
      await renderMangaStudio(mainView, story.id, {
        initialChapterIndex,
        editMode,
        onBack: () => navigateTo('story-detail', { id: story.id }),
      });
    } else {
      await renderNovelReader(mainView, story.id, {
        initialChapterIndex,
        editMode,
        onBack: () => navigateTo('story-detail', { id: story.id }),
      });
    }
  }
  await renderLeftSidebar();
}

async function openStoryById(id, chapterIndex = null, mode = 'read') {
  await navigateTo('story', { id, chapterIndex, mode });
}

async function openStoryDetailById(id) {
  await navigateTo('story-detail', { id });
}

function renderJobDrawer(jobs) {
  const running = jobs.filter((j) => j.status === 'running');
  if (running.length > 0) {
    jobCenterBtn.classList.add('active-work');
    jobHeaderSpinner.classList.remove('hidden');
    jobHeaderIcon.classList.add('hidden');
    jobPillText.textContent = `Đang dịch (${running[0].percent}%)`;
    jobCountBadge.classList.remove('hidden');
    jobCountBadge.textContent = String(running.length);
  } else {
    jobCenterBtn.classList.remove('active-work');
    jobHeaderSpinner.classList.add('hidden');
    jobHeaderIcon.classList.remove('hidden');
    jobPillText.textContent = 'Tiến trình dịch';
    if (jobs.length > 0) {
      jobCountBadge.classList.remove('hidden');
      jobCountBadge.textContent = String(jobs.length);
    } else {
      jobCountBadge.classList.add('hidden');
    }
  }

  if (!jobs.length) {
    jobDrawerList.innerHTML = `<div class="muted-xs" style="text-align:center;padding:24px 8px">Chưa có tác vụ dịch nào đang chạy.</div>`;
    return;
  }

  jobDrawerList.innerHTML = jobs
    .map(
      (j) => `
      <div class="job-item ${j.status}">
        <div class="row-between">
          <strong style="font-size:13px">${j.storyTitle}</strong>
          <span class="status-pill ${j.status === 'done' ? 'done' : j.status === 'running' ? 'translating' : 'pending'}">
            ${j.status === 'done' ? 'Xong' : j.status === 'running' ? `${j.percent}%` : j.status === 'error' ? 'Lỗi' : 'Đã hủy'}
          </span>
        </div>
        <div class="muted-xs">${j.stage}</div>
        <div class="progress-bar">
          <div class="progress-fill" style="width:${j.percent}%"></div>
        </div>
        <div class="row-between">
          <span class="muted-xs">${j.completed}/${j.total} ${j.type === 'manga' ? 'trang' : 'phần'}</span>
          <div class="row-gap-sm">
            ${j.status === 'running' ? `<button class="btn btn-danger btn-xs" data-cancel-job="${j.id}">Hủy</button>` : ''}
            <button class="btn btn-ghost btn-xs" data-open-job-story="${j.storyId}">Mở truyện</button>
          </div>
        </div>
      </div>
    `
    )
    .join('');

  jobDrawerList.querySelectorAll('[data-cancel-job]').forEach((btn) => {
    btn.addEventListener('click', () => cancelJob(btn.dataset.cancelJob));
  });
  jobDrawerList.querySelectorAll('[data-open-job-story]').forEach((btn) => {
    btn.addEventListener('click', () => {
      jobDrawer.classList.add('hidden');
      openStoryById(btn.dataset.openJobStory);
    });
  });
}

// Wire topbar controls
document.getElementById('brandBtn')?.addEventListener('click', () => navigateTo('library', { typeFilter: 'all' }));

jobCenterBtn?.addEventListener('click', () => jobDrawer.classList.toggle('hidden'));
document.getElementById('closeJobDrawerBtn')?.addEventListener('click', () => jobDrawer.classList.add('hidden'));
document.getElementById('clearDoneJobsBtn')?.addEventListener('click', () => clearFinishedJobs());

themeToggleBtn?.addEventListener('click', async () => {
  const current = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  const next = current === 'dark' ? 'light' : 'dark';
  applyUiTheme(next);
  await saveSettings({ uiTheme: next });
});

subscribeJobs(renderJobDrawer);

window.addEventListener('mangaverse-auth-changed', () => {
  refreshAuthHeader();
});

window.addEventListener('mangaverse-sync-status', (e) => {
  if (!autoSyncPill) return;
  const state = e.detail?.state;
  if (autoSyncHideTimer) {
    clearTimeout(autoSyncHideTimer);
    autoSyncHideTimer = null;
  }
  autoSyncPill.classList.remove('hidden', 'syncing', 'synced', 'error');
  if (state === 'syncing') {
    autoSyncPill.classList.add('syncing');
    autoSyncPill.textContent = 'Đang đồng bộ...';
  } else if (state === 'synced') {
    autoSyncPill.classList.add('synced');
    autoSyncPill.textContent = '✓ Đã đồng bộ';
    autoSyncHideTimer = setTimeout(() => {
      autoSyncPill.classList.add('hidden');
    }, 2200);
  } else if (state === 'error') {
    autoSyncPill.classList.add('error');
    autoSyncPill.textContent = '⚠ Lỗi đồng bộ';
    autoSyncPill.title = e.detail?.detail || '';
    autoSyncHideTimer = setTimeout(() => {
      autoSyncPill.classList.add('hidden');
    }, 5000);
  } else {
    autoSyncPill.classList.add('hidden');
  }
});

window.addEventListener('mangaverse-remote-synced', async () => {
  await applyBranding();
  await refreshAuthHeader();
  const active = document.activeElement;
  const isTyping =
    active &&
    (active.tagName === 'INPUT' ||
      active.tagName === 'TEXTAREA' ||
      active.tagName === 'SELECT' ||
      active.isContentEditable);
  const isEditingManga = currentRoute.name === 'story' && currentRoute.payload?.mode === 'edit';
  if (!isTyping && !isEditingManga) {
    await navigateTo(currentRoute.name, currentRoute.payload, { pushHistory: false });
  }
});

// Automatically enhance every password input across the app with a Show/Hide eye toggle button
const EYE_OPEN_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
const EYE_OFF_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;

function enhancePasswordInputs(root = document) {
  root.querySelectorAll('input[type="password"]:not([data-pw-enhanced])').forEach((inp) => {
    inp.setAttribute('data-pw-enhanced', '1');
    const wrap = document.createElement('div');
    wrap.className = 'pw-wrap';
    inp.parentNode?.insertBefore(wrap, inp);
    wrap.appendChild(inp);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pw-toggle-btn';
    btn.title = 'Hiện / Ẩn mật khẩu';
    btn.setAttribute('aria-label', 'Hiện hoặc ẩn mật khẩu');
    btn.innerHTML = EYE_OPEN_SVG;
    btn.addEventListener('click', () => {
      const showing = inp.type === 'text';
      inp.type = showing ? 'password' : 'text';
      btn.innerHTML = showing ? EYE_OPEN_SVG : EYE_OFF_SVG;
      inp.focus();
    });
    wrap.appendChild(btn);
  });
}

const pwObserver = new MutationObserver((mutations) => {
  for (const m of mutations) {
    if (m.addedNodes && m.addedNodes.length) {
      enhancePasswordInputs(document);
      break;
    }
  }
});
pwObserver.observe(document.body, { childList: true, subtree: true });
enhancePasswordInputs(document);

// Boot app — restore exact previous route on F5 reload!
(async function init() {
  const cachedTheme = localStorage.getItem('mangaverse_ui_theme');
  if (cachedTheme) applyUiTheme(cachedTheme);
  let pushLocalAfterBoot = false;
  try {
    const sbCfg = await getActiveSupabaseConfig();
    if (sbCfg.configured) {
      const pullRes = await pullAllFromSupabase({ replaceStories: true });
      pushLocalAfterBoot = Boolean(pullRes?.localNewer);
    }
  } catch (err) {
    console.warn('Initial Supabase pull skipped:', err.message);
  }
  await seedDemoDataIfEmpty();
  await seedExtraDemoStories();
  initAutoDriveDbSync();
  initAutoSupabaseSync();
  if (pushLocalAfterBoot) {
    // Local copy had newer / unsynced stories -> upload them right away
    pushAllToSupabase({ offloadToDrive: false }).catch((err) =>
      console.warn('Boot Supabase push failed:', err.message)
    );
  }
  const s = await getSettings();
  applyUiTheme(s.uiTheme || cachedTheme || 'dark');
  await applyBranding(s);
  await refreshProviderBadge(s);
  await refreshAuthHeader();

  const savedRoute = getSavedInitialRoute();
  await navigateTo(savedRoute.name, savedRoute.payload, { pushHistory: false });

  // Silently restore Google Drive session & offload any pending images / clean duplicates in the background
  trySilentReconnectDrive()
    .then(async (st) => {
      if (st?.connected) {
        const cfg = await getActiveSupabaseConfig();
        if (cfg.configured) await syncNowAfterDriveConnect();
      }
    })
    .catch(() => {});

  window.addEventListener('hashchange', () => {
    const parsed = parseRouteFromHash(window.location.hash);
    if (parsed) navigateTo(parsed.name, parsed.payload);
  });
})();
