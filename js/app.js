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
import { renderLibraryView } from './components/library.js';
import { renderStoryDetailView } from './components/story-detail.js';
import { renderMangaStudio } from './components/manga-studio.js';
import { renderNovelReader } from './components/novel-reader.js';
import { renderAdminView } from './components/admin.js';
import { renderAccountDashboard } from './components/account-dashboard.js';
import { openAuthModal } from './components/auth-modal.js';
import { initAutoDriveDbSync } from './storage-sync.js';
import { pullAllFromSupabase, initAutoSupabaseSync, getActiveSupabaseConfig } from './supabase-sync.js';

const mainView = document.getElementById('mainView');
const jobDrawer = document.getElementById('jobDrawer');
const jobDrawerList = document.getElementById('jobDrawerList');
const jobCenterBtn = document.getElementById('jobCenterBtn');
const jobPillText = document.getElementById('jobPillText');
const jobCountBadge = document.getElementById('jobCountBadge');
const jobHeaderSpinner = document.getElementById('jobHeaderSpinner');
const jobHeaderIcon = document.getElementById('jobHeaderIcon');
const providerBadge = document.getElementById('aiProviderBadge');
const authUserBox = document.getElementById('authUserBox');
const brandLogoSlot = document.getElementById('brandLogoSlot');
const brandTitleText = document.getElementById('brandTitleText');
const brandSubText = document.getElementById('brandSubText');
const themeToggleBtn = document.getElementById('themeToggleBtn');
const themeIconSun = document.getElementById('themeIconSun');
const themeIconMoon = document.getElementById('themeIconMoon');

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

async function refreshAuthHeader() {
  if (!authUserBox) return;
  const user = await getCurrentUser();
  const isAdmin = Boolean(user && user.role === 'admin');
  const canEdit = canEditAndTranslate(user);

  const adminTab = document.getElementById('adminNavTab');
  const accountTab = document.getElementById('accountNavTab');

  if (adminTab) adminTab.classList.toggle('hidden', !isAdmin);
  if (accountTab) accountTab.classList.toggle('hidden', !user);
  if (providerBadge) providerBadge.classList.toggle('hidden', !isAdmin);
  if (jobCenterBtn) jobCenterBtn.classList.toggle('hidden', !canEdit);
  if (!canEdit && jobDrawer) jobDrawer.classList.add('hidden');

  const doLogout = async () => {
    await saveSettings({ currentUserId: null });
    showToast('Đã đăng xuất.', 'info');
    await refreshAuthHeader();
    await navigateTo('library');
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
    authUserBox.innerHTML = `
      <button id="topbarProfileBtn" class="provider-badge live" title="Đổi tên hiển thị, Gmail & mật khẩu">
        <span class="dot"></span>
        <span>${user.displayName || user.username}</span>
      </button>
      <button id="topbarLogoutBtn" class="btn btn-ghost btn-xs" title="Đăng xuất">Đăng xuất</button>
    `;
    authUserBox.querySelector('#topbarProfileBtn')?.addEventListener('click', () => {
      navigateTo('account');
    });
    authUserBox.querySelector('#topbarLogoutBtn')?.addEventListener('click', doLogout);
  }
}

function setActiveNav(route) {
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.route === route);
  });
}

async function refreshProviderBadge(settingsObj = null) {
  const s = settingsObj || (await getSettings());
  const label = providerBadge.querySelector('.label');
  if (s.provider === 'gemini') {
    providerBadge.classList.add('live');
    label.textContent = `Gemini (${s.geminiModel})`;
  } else if (s.provider === 'openai') {
    providerBadge.classList.add('live');
    label.textContent = `OpenAI (${s.openaiModel})`;
  } else {
    providerBadge.classList.remove('live');
    label.textContent = 'Chế độ Demo';
  }
}

async function navigateTo(route, payload = null) {
  currentRoute = { name: route, payload };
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
    setActiveNav('library');
    await renderLibraryView(mainView, {
      onOpenStory: openStoryById,
      onOpenDetail: openStoryDetailById,
      onRequestLogin: requestLogin,
      openCreateModalType: payload?.createType || null,
    });
  } else if (route === 'quick-translate') {
    const user = await getCurrentUser();
    if (!canEditAndTranslate(user)) return navigateTo('library');
    setActiveNav('library');
    await renderLibraryView(mainView, {
      onOpenStory: openStoryById,
      onOpenDetail: openStoryDetailById,
      onRequestLogin: requestLogin,
      openCreateModalType: 'manga',
    });
  } else if (route === 'story-detail' && payload?.id) {
    setActiveNav('');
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
    setActiveNav('account');
    await renderAccountDashboard(mainView, {
      onProfileUpdated: () => refreshAuthHeader(),
      onOpenDetail: openStoryDetailById,
      onReadChapter: (sid, chIdx) => openStoryById(sid, chIdx, 'read'),
      onEditChapter: (sid, chIdx) => openStoryById(sid, chIdx, 'edit'),
      onLogout: async () => {
        await saveSettings({ currentUserId: null });
        showToast('Đã đăng xuất.', 'info');
        await refreshAuthHeader();
        await navigateTo('library');
      },
    });
  } else if (route === 'admin') {
    setActiveNav('admin');
    await renderAdminView(mainView, {
      initialTab: payload?.tab || null,
      onBrandingChanged: (next) => applyBranding(next),
      onAuthChanged: () => refreshAuthHeader(),
      onSettingsChanged: (next) => refreshProviderBadge(next),
      onOpenDetail: openStoryDetailById,
    });
  } else if (route === 'story' && payload?.id) {
    setActiveNav('');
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
document.getElementById('brandBtn')?.addEventListener('click', () => navigateTo('library'));
document.querySelectorAll('.nav-tab').forEach((btn) => {
  btn.addEventListener('click', () => navigateTo(btn.dataset.route));
});
providerBadge?.addEventListener('click', () => navigateTo('admin', { tab: 'ai' }));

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

// Boot app
(async function init() {
  const cachedTheme = localStorage.getItem('mangaverse_ui_theme');
  if (cachedTheme) applyUiTheme(cachedTheme);
  // If Supabase is configured (via settings or public-config.js), pull latest shared DB first!
  try {
    const sbCfg = await getActiveSupabaseConfig();
    if (sbCfg.configured) {
      await pullAllFromSupabase({ replaceStories: true });
    }
  } catch (err) {
    console.warn('Initial Supabase pull skipped:', err.message);
  }
  await seedDemoDataIfEmpty();
  await seedExtraDemoStories();
  initAutoDriveDbSync();
  initAutoSupabaseSync();
  const s = await getSettings();
  applyUiTheme(s.uiTheme || cachedTheme || 'dark');
  await applyBranding(s);
  await refreshProviderBadge(s);
  await refreshAuthHeader();
  await navigateTo('library');
})();
