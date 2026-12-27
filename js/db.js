import { DEFAULT_GENRE_TAGS } from './fonts.js';

// Local-first IndexedDB persistence for MangaVerse Studio
const DB_NAME = 'MangaVerseStudioDB';
const DB_VERSION = 2;

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('stories')) {
        const store = db.createObjectStore('stories', { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('handles')) {
        db.createObjectStore('handles', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function txPromise(storeName, mode, fn) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = fn(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      })
  );
}

const dbMutationListeners = new Set();
let suppressMutationNotify = false;

export function onDbMutated(fn) {
  dbMutationListeners.add(fn);
  return () => dbMutationListeners.delete(fn);
}

function emitDbMutated(kind, entityId = null) {
  if (suppressMutationNotify) return;
  dbMutationListeners.forEach((fn) => {
    try {
      fn(kind, entityId);
    } catch {}
  });
}

export function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

// Stories CRUD
export async function getAllStories() {
  const list = await txPromise('stories', 'readonly', (s) => s.getAll());
  return list.sort((a, b) => (b.lastReadAt || b.updatedAt || 0) - (a.lastReadAt || a.updatedAt || 0));
}

export async function getStory(id) {
  return txPromise('stories', 'readonly', (s) => s.get(id));
}

export async function saveStory(story, { silent = false, preserveUpdatedAt = false } = {}) {
  const now = Date.now();
  const payload = {
    ...story,
    updatedAt: preserveUpdatedAt ? (story.updatedAt || now) : now,
    createdAt: story.createdAt || now,
  };
  await txPromise('stories', 'readwrite', (s) => s.put(payload));
  if (!silent) emitDbMutated('story', payload.id);
  return payload;
}

export async function deleteStory(id) {
  const res = await txPromise('stories', 'readwrite', (s) => s.delete(id));
  // Remember deletions so the cloud sync (Supabase) removes the row too, instead of re-downloading it later
  try {
    const pending = new Set(JSON.parse(localStorage.getItem('mv_pending_sb_deletes') || '[]'));
    pending.add(id);
    localStorage.setItem('mv_pending_sb_deletes', JSON.stringify(Array.from(pending)));
  } catch {}
  emitDbMutated('delete-story', id);
  return res;
}

// Settings
export const DEFAULT_ADULT_TAGS = ['18+', 'Mature', 'Adult', 'Ecchi', 'Smut'];

export async function hashPassword(password = '') {
  const data = new TextEncoder().encode(`mangaverse_v1::${password}`);
  if (crypto?.subtle) {
    const hashBuf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Fallback simple hash if non-secure context
  let h = 0;
  for (let i = 0; i < password.length; i++) h = (Math.imul(31, h) + password.charCodeAt(i)) | 0;
  return `fb_${h}`;
}

export const DEFAULT_SETTINGS = {
  provider: 'demo', // 'demo' | 'gemini' | 'openai'
  geminiApiKey: '',
  geminiModel: 'gemini-flash-latest',
  openaiApiKey: '',
  openaiModel: 'gpt-4o-mini',
  defaultTone: 'natural',
  autoUpdateMemory: true,
  customTags: [],
  novelTheme: 'dark',
  novelFont: 'lora',
  novelFontSize: 18,
  novelLineHeight: 1.85,
  novelBilingual: false,
  uiTheme: 'dark', // 'dark' | 'light'
  // Site branding & Admin settings
  siteName: 'MangaVerse',
  siteSubtitle: 'Studio',
  siteLogoUrl: '',
  genreTags: null, // initialized from DEFAULT_GENRE_TAGS on first load
  adultTags: [...DEFAULT_ADULT_TAGS],
  users: [], // seeded lazily with default admin
  currentUserId: null,
  // Exclusive Storage Mode: 'local' | 'drive'
  storageMode: 'local',
  localFolderName: '',
  autoSaveLocal: true,
  googleClientId: '',
  googleDriveFolderName: 'MangaVerse Studio',
  autoSyncDrive: true,
  autoSyncDriveDb: true,
  lastDriveDbSyncAt: 0,
  // Supabase Cloud DB (Hybrid: Supabase stores metadata/text/users/comments, Drive stores images)
  supabaseUrl: '',
  supabaseAnonKey: '',
  autoSyncSupabase: true,
  lastSupabaseSyncAt: 0,
  // Gmail OTP recovery (optional EmailJS real email delivery)
  emailjsServiceId: '',
  emailjsTemplateId: '',
  emailjsPublicKey: '',
  // Reader notifications & chapter error reports
  notifications: [],
  reports: [],
};

export async function getSettings() {
  const saved = await txPromise('settings', 'readonly', (s) => s.get('app_settings'));
  const merged = { ...DEFAULT_SETTINGS, ...(saved?.value || {}) };
  if (!Array.isArray(merged.adultTags) || merged.adultTags.length === 0) {
    merged.adultTags = [...DEFAULT_ADULT_TAGS];
  }
  if (!Array.isArray(merged.genreTags)) {
    merged.genreTags = [...DEFAULT_GENRE_TAGS];
  }
  if (!Array.isArray(merged.users) || merged.users.length === 0) {
    const defaultHash = await hashPassword('admin123');
    merged.users = [
      {
        id: 'user_admin',
        username: 'admin',
        displayName: 'Quản trị viên',
        email: 'admin@gmail.com',
        passwordHash: defaultHash,
        role: 'admin',
        allow18Plus: true,
        canManageContent: true,
        createdAt: Date.now(),
      },
    ];
    await txPromise('settings', 'readwrite', (s) => s.put({ key: 'app_settings', value: merged }));
  } else {
    // Enforce strictly 1 admin account invariant & ensure email field exists
    let adminSeen = false;
    let changed = false;
    merged.users = merged.users.map((u) => {
      const next = { ...u };
      if (!next.email) {
        next.email = next.role === 'admin' ? 'admin@gmail.com' : '';
        changed = true;
      }
      if (next.role === 'admin') {
        if (!adminSeen) {
          adminSeen = true;
          next.allow18Plus = true;
          next.canManageContent = true;
        } else {
          next.role = 'member';
          changed = true;
        }
      }
      return next;
    });
    if (changed) {
      await txPromise('settings', 'readwrite', (s) => s.put({ key: 'app_settings', value: merged }));
    }
  }
  return merged;
}

export async function getCurrentUser() {
  const s = await getSettings();
  if (!s.currentUserId) return null;
  return (s.users || []).find((u) => u.id === s.currentUserId) || null;
}

export function canView18Plus(user) {
  return Boolean(user && (user.role === 'admin' || user.allow18Plus));
}

export function canEditAndTranslate(user) {
  return Boolean(user && (user.role === 'admin' || user.canManageContent === true));
}

export function isStoryPublished(story) {
  return story?.published !== false;
}

// Per-user reading progress helpers (so new accounts start clean with 0% & empty reading history!)
export function getProgressUserKey(user) {
  return user?.id || 'guest';
}

export function getUserStoryProgress(story, user) {
  const key = getProgressUserKey(user);
  return story?.progressByUser?.[key] || null;
}

export function setUserStoryProgress(story, user, prog) {
  const key = getProgressUserKey(user);
  if (!story.progressByUser || typeof story.progressByUser !== 'object') {
    story.progressByUser = {};
  }
  story.progressByUser[key] = {
    ...(story.progressByUser[key] || {}),
    ...prog,
    lastReadAt: Date.now(),
  };
  return story.progressByUser[key];
}

export function isAdultTag(tag, settings) {
  const list = (settings?.adultTags || DEFAULT_ADULT_TAGS).map((t) => t.toLowerCase().trim());
  return list.includes(String(tag || '').toLowerCase().trim());
}

export function isAdultStory(story, settings) {
  return (story?.tags || []).some((t) => isAdultTag(t, settings));
}

const SHARED_SETTING_KEYS = new Set([
  'siteName',
  'siteSubtitle',
  'siteLogoUrl',
  'genreTags',
  'adultTags',
  'customTags',
  'users',
  'reports',
  'notifications',
  'emailjsServiceId',
  'emailjsTemplateId',
  'emailjsPublicKey',
]);

export async function saveSettings(partial, { silent = false } = {}) {
  const current = await getSettings();
  const hasSharedChange = Object.keys(partial || {}).some((k) => SHARED_SETTING_KEYS.has(k));
  const next = !silent && hasSharedChange
    ? { ...current, ...partial, settingsUpdatedAt: Date.now() }
    : { ...current, ...partial };
  await txPromise('settings', 'readwrite', (s) => s.put({ key: 'app_settings', value: next }));
  if (!silent && hasSharedChange) emitDbMutated('settings');
  return next;
}

export async function saveHandle(key, handle) {
  return txPromise('handles', 'readwrite', (s) => s.put({ key, handle }));
}

export async function getHandle(key) {
  const rec = await txPromise('handles', 'readonly', (s) => s.get(key));
  return rec?.handle || null;
}

export async function deleteHandle(key) {
  return txPromise('handles', 'readwrite', (s) => s.delete(key));
}

// Export / Import entire database (used for local JSON backup AND Google Drive Cloud DB sync)
export async function exportAllData({ keepApiKeys = false } = {}) {
  const [stories, settings] = await Promise.all([getAllStories(), getSettings()]);
  const safeSettings = keepApiKeys
    ? { ...settings }
    : { ...settings, geminiApiKey: '', openaiApiKey: '' };
  return {
    version: 2,
    exportedAt: new Date().toISOString(),
    app: 'MangaVerse Studio',
    stories,
    settings: safeSettings,
  };
}

export async function importAllData(jsonData, { replaceStories = false, restoreAllSettings = false } = {}) {
  if (!jsonData || !Array.isArray(jsonData.stories)) {
    throw new Error('Dữ liệu sao lưu không hợp lệ.');
  }
  suppressMutationNotify = true;
  try {
    if (replaceStories) {
      await txPromise('stories', 'readwrite', (s) => s.clear());
    }
    for (const story of jsonData.stories) {
      if (story.id && story.title) {
        await txPromise('stories', 'readwrite', (s) => s.put(story));
      }
    }
    if (jsonData.settings) {
      const current = await getSettings();
      const merged = restoreAllSettings
        ? {
            ...current,
            ...jsonData.settings,
            // Preserve local API keys / Google Client ID if cloud copy stripped them
            geminiApiKey: jsonData.settings.geminiApiKey || current.geminiApiKey,
            openaiApiKey: jsonData.settings.openaiApiKey || current.openaiApiKey,
            googleClientId: jsonData.settings.googleClientId || current.googleClientId,
            provider: jsonData.settings.provider || current.provider,
          }
        : {
            ...jsonData.settings,
            geminiApiKey: current.geminiApiKey,
            openaiApiKey: current.openaiApiKey,
            googleClientId: current.googleClientId,
            provider: current.provider,
          };
      await txPromise('settings', 'readwrite', (s) => s.put({ key: 'app_settings', value: merged }));
    }
  } finally {
    suppressMutationNotify = false;
  }
  return jsonData.stories.length;
}
