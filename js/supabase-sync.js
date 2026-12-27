import {
  getSettings,
  saveSettings,
  getAllStories,
  getStory,
  saveStory,
  importAllData,
  onDbMutated,
} from './db.js';
import {
  getDriveSessionStatus,
  uploadImageDataUrlToDrivePublic,
  cleanupDuplicateDriveFiles,
  sanitizeFileName,
} from './storage-sync.js';
import { PUBLIC_CONFIG } from './public-config.js';

export const SUPABASE_SCHEMA_SQL = `-- Chạy 1 lần trong Supabase Dashboard -> SQL Editor -> New Query
CREATE TABLE IF NOT EXISTS public.mv_kv_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.mv_stories (
  id TEXT PRIMARY KEY,
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.mv_kv_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mv_stories ENABLE ROW LEVEL SECURITY;

GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mv_kv_settings TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mv_stories TO anon, authenticated;

DROP POLICY IF EXISTS "Allow read settings" ON public.mv_kv_settings;
CREATE POLICY "Allow read settings" ON public.mv_kv_settings FOR SELECT USING (true);
DROP POLICY IF EXISTS "Allow write settings" ON public.mv_kv_settings;
CREATE POLICY "Allow write settings" ON public.mv_kv_settings FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow read stories" ON public.mv_stories;
CREATE POLICY "Allow read stories" ON public.mv_stories FOR SELECT USING (true);
DROP POLICY IF EXISTS "Allow write stories" ON public.mv_stories;
CREATE POLICY "Allow write stories" ON public.mv_stories FOR ALL USING (true) WITH CHECK (true);`;

export async function getActiveSupabaseConfig(overrideUrl = '', overrideKey = '') {
  const s = await getSettings();
  const rawUrl = (overrideUrl || s.supabaseUrl || PUBLIC_CONFIG.supabaseUrl || '').trim();
  const url = rawUrl.replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '');
  const anonKey = (overrideKey || s.supabaseAnonKey || PUBLIC_CONFIG.supabaseAnonKey || '').trim();
  return { url, anonKey, configured: Boolean(url && anonKey) };
}

function emitSyncStatus(state, detail = '') {
  try {
    window.dispatchEvent(
      new CustomEvent('mangaverse-sync-status', { detail: { state, detail, at: Date.now() } })
    );
  } catch {}
}

function isBodySmallEnoughForKeepalive(body) {
  if (!body) return true;
  if (typeof body !== 'string') return false;
  try {
    return new Blob([body]).size < 58000;
  } catch {
    return body.length < 30000;
  }
}

async function sbFetch(url, anonKey, path, options = {}) {
  const { keepalive, ...rest } = options;
  const fetchOpts = {
    ...rest,
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${anonKey}`,
      'Content-Type': 'application/json',
      ...(rest.headers || {}),
    },
  };
  if (keepalive && isBodySmallEnoughForKeepalive(rest.body)) {
    fetchOpts.keepalive = true;
  }
  const res = await fetch(`${url}/rest/v1/${path}`, fetchOpts);
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Supabase (${res.status}): ${txt.slice(0, 200)}`);
  }
  return res;
}

let lastKnownRemoteSig = '';

async function fetchRemoteSignature(url, anonKey) {
  const [settingsRes, storiesRes] = await Promise.all([
    sbFetch(url, anonKey, 'mv_kv_settings?key=eq.global_settings&select=updated_at'),
    sbFetch(url, anonKey, 'mv_stories?select=id,updated_at'),
  ]);
  const sRows = await settingsRes.json();
  const stRows = await storiesRes.json();
  const sPart = Array.isArray(sRows) && sRows[0]?.updated_at ? sRows[0].updated_at : '';
  const stPart = Array.isArray(stRows)
    ? stRows
        .map((r) => `${r.id}:${r.updated_at || ''}`)
        .sort()
        .join('|')
    : '';
  return `${sPart}##${stPart}`;
}

async function refreshRemoteSignatureQuietly(url, anonKey) {
  try {
    lastKnownRemoteSig = await fetchRemoteSignature(url, anonKey);
  } catch {}
}

export async function testSupabaseConnection(urlInput = '', keyInput = '') {
  const { url, anonKey, configured } = await getActiveSupabaseConfig(urlInput, keyInput);
  if (!configured) throw new Error('Hãy nhập đủ Supabase Project URL và Anon Key.');
  await sbFetch(url, anonKey, 'mv_kv_settings?select=key&limit=1');
  await sbFetch(url, anonKey, 'mv_stories?select=id&limit=1');
  return { ok: true, url };
}

function isHeavyBase64Image(src) {
  return typeof src === 'string' && src.startsWith('data:image/') && !src.startsWith('data:image/svg+xml') && src.length > 4000;
}

// Offload heavy base64 images inside a story to Google Drive (public link) so Supabase DB stays tiny!
async function offloadStoryImagesToDrive(story) {
  if (!getDriveSessionStatus().connected) return { story, uploadedCount: 0 };
  const clone = JSON.parse(JSON.stringify(story));
  let uploadedCount = 0;

  // 1. Main cover
  const origMainCover = story.coverUrl;
  if (isHeavyBase64Image(clone.coverUrl)) {
    const up = await uploadImageDataUrlToDrivePublic(
      clone.coverUrl,
      `${sanitizeFileName(clone.title)}_cover.png`,
      clone.title
    );
    clone.coverUrl = up.url;
    uploadedCount++;
  }

  // 2. Volume covers (reuse main cover URL if volume uses the exact same image!)
  for (let i = 0; i < (clone.volumes || []).length; i++) {
    const v = clone.volumes[i];
    if (isHeavyBase64Image(v.coverUrl)) {
      if (v.coverUrl === origMainCover && clone.coverUrl !== origMainCover) {
        v.coverUrl = clone.coverUrl;
      } else {
        const up = await uploadImageDataUrlToDrivePublic(
          v.coverUrl,
          `${sanitizeFileName(clone.title)}_vol${i + 1}_cover.png`,
          clone.title
        );
        v.coverUrl = up.url;
        uploadedCount++;
      }
    }
  }

  // 3. Manga chapter pages & Light Novel inline images
  for (let c = 0; c < (clone.chapters || []).length; c++) {
    const ch = clone.chapters[c];
    for (let p = 0; p < (ch.pages || []).length; p++) {
      const pg = ch.pages[p];
      if (isHeavyBase64Image(pg.imageDataUrl)) {
        const fname = pg.storage?.originalFileName || `ch${c + 1}_p${String(p + 1).padStart(3, '0')}.png`;
        const up = await uploadImageDataUrlToDrivePublic(pg.imageDataUrl, fname, clone.title, {
          existingFileId: pg.storage?.driveFileId || null,
        });
        pg.imageDataUrl = up.url;
        pg.storage = { ...(pg.storage || {}), driveFileId: up.fileId, drivePublicUrl: up.url };
        uploadedCount++;
      }
    }
    for (let m = 0; m < (ch.images || []).length; m++) {
      const im = ch.images[m];
      if (isHeavyBase64Image(im.dataUrl)) {
        const up = await uploadImageDataUrlToDrivePublic(
          im.dataUrl,
          `ch${c + 1}_illus_${m + 1}.png`,
          clone.title
        );
        im.dataUrl = up.url;
        uploadedCount++;
      }
    }
  }

  // Keep top-level pages synced with chapter 0 if manga
  if (clone.type === 'manga' && clone.chapters?.[0]?.pages) {
    clone.pages = clone.chapters[0].pages;
  }

  return { story: clone, uploadedCount };
}

const SYNCED_IDS_KEY = 'mv_sb_synced_ids';
const PENDING_DELETES_KEY = 'mv_pending_sb_deletes';

function readIdSet(key) {
  try {
    return new Set(JSON.parse(localStorage.getItem(key) || '[]'));
  } catch {
    return new Set();
  }
}
function writeIdSet(key, set) {
  try {
    localStorage.setItem(key, JSON.stringify(Array.from(set)));
  } catch {}
}

// Remove stories deleted locally from Supabase too (otherwise they come back on next pull)
async function flushPendingDeletes(url, anonKey, { keepalive = false } = {}) {
  const pending = readIdSet(PENDING_DELETES_KEY);
  if (!pending.size) return 0;
  const ids = Array.from(pending)
    .map((id) => `"${String(id).replace(/"/g, '')}"`)
    .join(',');
  await sbFetch(url, anonKey, `mv_stories?id=in.(${encodeURIComponent(ids)})`, {
    method: 'DELETE',
    headers: { Prefer: 'return=minimal' },
    keepalive,
  });
  const synced = readIdSet(SYNCED_IDS_KEY);
  pending.forEach((id) => synced.delete(id));
  writeIdSet(SYNCED_IDS_KEY, synced);
  writeIdSet(PENDING_DELETES_KEY, new Set());
  return pending.size;
}

function buildSharedSettings(settings) {
  return {
    siteName: settings.siteName,
    siteSubtitle: settings.siteSubtitle,
    siteLogoUrl: settings.siteLogoUrl,
    genreTags: settings.genreTags,
    adultTags: settings.adultTags,
    customTags: settings.customTags,
    users: settings.users,
    reports: settings.reports,
    notifications: settings.notifications,
    emailjsServiceId: settings.emailjsServiceId,
    emailjsTemplateId: settings.emailjsTemplateId,
    emailjsPublicKey: settings.emailjsPublicKey,
    settingsUpdatedAt: settings.settingsUpdatedAt || Date.now(),
  };
}

export async function pushSettingsToSupabase({ keepalive = false } = {}) {
  const { url, anonKey, configured } = await getActiveSupabaseConfig();
  if (!configured) return { ok: false };

  const settings = await getSettings();
  await sbFetch(url, anonKey, 'mv_kv_settings', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify([
      {
        key: 'global_settings',
        value: buildSharedSettings(settings),
        updated_at: new Date().toISOString(),
      },
    ]),
    keepalive,
  });
  await saveSettings({ lastSupabaseSyncAt: Date.now() }, { silent: true });
  return { ok: true, usersCount: (settings.users || []).length };
}

export async function pushSingleStoryToSupabase(storyId, { offloadToDrive = true, keepalive = false } = {}) {
  const { url, anonKey, configured } = await getActiveSupabaseConfig();
  if (!configured || !storyId) return { ok: false };

  const st = await getStory(storyId);
  if (!st) return { ok: false };

  let prepared = st;
  let uploadedCount = 0;
  if (offloadToDrive && getDriveSessionStatus().connected) {
    const off = await offloadStoryImagesToDrive(st);
    prepared = off.story;
    uploadedCount = off.uploadedCount;
    if (uploadedCount > 0) {
      await saveStory(prepared, { silent: true, preserveUpdatedAt: true });
    }
  }

  await sbFetch(url, anonKey, 'mv_stories', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify([
      {
        id: prepared.id,
        data: prepared,
        updated_at: new Date().toISOString(),
      },
    ]),
    keepalive,
  });

  const synced = readIdSet(SYNCED_IDS_KEY);
  synced.add(prepared.id);
  writeIdSet(SYNCED_IDS_KEY, synced);

  await saveSettings({ lastSupabaseSyncAt: Date.now() }, { silent: true });
  return { ok: true, driveImagesUploaded: uploadedCount };
}

let pushInFlightPromise = null;

export async function pushAllToSupabase({ offloadToDrive = true } = {}) {
  if (pushInFlightPromise) {
    return pushInFlightPromise;
  }

  pushInFlightPromise = (async () => {
    const { url, anonKey, configured } = await getActiveSupabaseConfig();
    if (!configured) throw new Error('Chưa cấu hình Supabase URL & Anon Key.');

    const deletedCount = await flushPendingDeletes(url, anonKey);
    const [stories, settings] = await Promise.all([getAllStories(), getSettings()]);

    // Push shared global settings (accounts, tags, branding, reports, notifications) FIRST
    // so accounts & settings are always saved immediately even if a large story upload is slow or fails.
    await sbFetch(url, anonKey, 'mv_kv_settings', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify([
        {
          key: 'global_settings',
          value: buildSharedSettings(settings),
          updated_at: new Date().toISOString(),
        },
      ]),
    });

    let totalDriveUploads = 0;

    const rows = [];
    for (const st of stories) {
      const { story: prepared, uploadedCount } = offloadToDrive
        ? await offloadStoryImagesToDrive(st)
        : { story: st, uploadedCount: 0 };
      if (offloadToDrive && uploadedCount > 0) {
        // Persist Drive URLs back to local IndexedDB so subsequent syncs never re-upload the same base64 images
        await saveStory(prepared, { silent: true, preserveUpdatedAt: true });
      }
      totalDriveUploads += uploadedCount;
      rows.push({
        id: prepared.id,
        data: prepared,
        updated_at: new Date().toISOString(),
      });
    }

    // Upload story-by-story so one heavy story (many base64 images) can't make the whole sync fail
    const failed = [];
    for (const row of rows) {
      try {
        await sbFetch(url, anonKey, 'mv_stories', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify([row]),
        });
      } catch (err) {
        failed.push(`${row.data?.title || row.id}: ${err.message}`);
      }
    }
    const synced = readIdSet(SYNCED_IDS_KEY);
    rows.forEach((r) => synced.add(r.id));
    writeIdSet(SYNCED_IDS_KEY, synced);

    if (failed.length) {
      throw new Error(
        `Đã đồng bộ ${rows.length - failed.length}/${rows.length} truyện. Lỗi: ${failed.join(' | ').slice(0, 300)}${
          !offloadToDrive ? ' (Gợi ý: kết nối Google Drive để đẩy ảnh nặng sang Drive, giúp dữ liệu gửi lên Supabase nhẹ hơn)' : ''
        }`
      );
    }

    const now = Date.now();
    await saveSettings({ lastSupabaseSyncAt: now }, { silent: true });
    await refreshRemoteSignatureQuietly(url, anonKey);
    return {
      storiesCount: rows.length,
      usersCount: (settings.users || []).length,
      driveImagesUploaded: totalDriveUploads,
      deletedCount,
      syncedAt: now,
      driveConnected: offloadToDrive,
    };
  })().finally(() => {
    pushInFlightPromise = null;
  });

  return pushInFlightPromise;
}

export async function pullAllFromSupabase({ replaceStories = true } = {}) {
  const { url, anonKey, configured } = await getActiveSupabaseConfig();
  if (!configured) return { ok: false, reason: 'not_configured' };

  const [storiesRes, settingsRes] = await Promise.all([
    sbFetch(url, anonKey, 'mv_stories?select=id,data'),
    sbFetch(url, anonKey, 'mv_kv_settings?key=eq.global_settings&select=value'),
  ]);

  const storyRows = await storiesRes.json();
  const settingRows = await settingsRes.json();

  const normalizeDriveUrlsInStory = (st) => {
    const fixUrl = (u) => {
      if (typeof u !== 'string') return u;
      const m = u.match(/lh3\.googleusercontent\.com\/d\/([^/?#]+)/i);
      return m ? `https://drive.google.com/thumbnail?id=${encodeURIComponent(decodeURIComponent(m[1]))}&sz=w1600` : u;
    };
    st.coverUrl = fixUrl(st.coverUrl);
    (st.volumes || []).forEach((v) => (v.coverUrl = fixUrl(v.coverUrl)));
    (st.pages || []).forEach((p) => (p.imageDataUrl = fixUrl(p.imageDataUrl)));
    (st.chapters || []).forEach((ch) => {
      (ch.pages || []).forEach((p) => (p.imageDataUrl = fixUrl(p.imageDataUrl)));
      (ch.images || []).forEach((im) => (im.dataUrl = fixUrl(im.dataUrl)));
    });
    return st;
  };

  const remoteStories = Array.isArray(storyRows)
    ? storyRows.map((r) => r.data).filter((s) => s && s.id).map(normalizeDriveUrlsInStory)
    : [];

  // Smart merge (instead of blindly overwriting local data):
  // - same story on both sides -> keep the most recently updated copy
  // - only local & never synced before -> new unsynced story, keep it (and push later)
  // - only local & synced before -> deleted on another device, drop it
  // - deleted locally but not yet flushed -> don't resurrect it
  const pendingDeletes = readIdSet(PENDING_DELETES_KEY);
  const syncedIds = readIdSet(SYNCED_IDS_KEY);
  const localStories = await getAllStories();
  const localMap = new Map(localStories.map((s) => [s.id, s]));
  const remoteIds = new Set(remoteStories.map((s) => s.id));
  let localNewer = false;
  const stories = [];
  for (const rs of remoteStories) {
    if (pendingDeletes.has(rs.id)) continue;
    const ls = localMap.get(rs.id);
    if (ls && (ls.updatedAt || 0) > (rs.updatedAt || 0)) {
      stories.push(ls);
      localNewer = true;
    } else {
      stories.push(rs);
    }
  }
  for (const ls of localStories) {
    if (remoteIds.has(ls.id)) continue;
    if (!syncedIds.has(ls.id) || remoteStories.length === 0) {
      stories.push(ls);
      localNewer = true;
    }
  }
  remoteStories.forEach((s) => syncedIds.add(s.id));
  writeIdSet(SYNCED_IDS_KEY, syncedIds);
  const remoteSettings = Array.isArray(settingRows) && settingRows[0]?.value ? settingRows[0].value : null;

  if (remoteStories.length === 0 && !remoteSettings) {
    return { ok: true, empty: true, storiesCount: 0, localNewer: localStories.length > 0 };
  }

  const currentLocal = await getSettings();
  let mergedSettings = currentLocal;
  if (remoteSettings) {
    const localTs = currentLocal.settingsUpdatedAt || 0;
    const remoteTs = remoteSettings.settingsUpdatedAt || 0;
    if (localTs > remoteTs) {
      // Keep newer local accounts/settings and push them right away
      mergedSettings = currentLocal;
      localNewer = true;
    } else {
      mergedSettings = {
        ...currentLocal,
        ...remoteSettings,
        // Keep local user login session & local API keys untouched!
        currentUserId: currentLocal.currentUserId,
        geminiApiKey: currentLocal.geminiApiKey,
        openaiApiKey: currentLocal.openaiApiKey,
        provider: currentLocal.provider,
        supabaseUrl: currentLocal.supabaseUrl || url,
        supabaseAnonKey: currentLocal.supabaseAnonKey || anonKey,
      };
      // Legacy remote row without settingsUpdatedAt: preserve any extra local users missing remotely
      if (!remoteSettings.settingsUpdatedAt && Array.isArray(currentLocal.users)) {
        const remoteUsers = Array.isArray(remoteSettings.users) ? [...remoteSettings.users] : [];
        const remoteUserIds = new Set(remoteUsers.map((u) => u && u.id).filter(Boolean));
        let added = false;
        for (const lu of currentLocal.users) {
          if (lu && lu.id && !remoteUserIds.has(lu.id)) {
            remoteUsers.push(lu);
            remoteUserIds.add(lu.id);
            added = true;
          }
        }
        if (added) {
          mergedSettings.users = remoteUsers;
          mergedSettings.settingsUpdatedAt = Date.now();
          localNewer = true;
        }
      }
    }
  }

  await importAllData(
    { stories, settings: mergedSettings },
    { replaceStories: replaceStories && stories.length > 0, restoreAllSettings: true }
  );

  await saveSettings({ lastSupabaseSyncAt: Date.now() }, { silent: true });
  await refreshRemoteSignatureQuietly(url, anonKey);
  return { ok: true, empty: false, storiesCount: stories.length, localNewer };
}

let driveCleanupDone = false;
let driveConnectSyncInFlight = null;

export async function syncNowAfterDriveConnect() {
  if (driveConnectSyncInFlight) return driveConnectSyncInFlight;
  driveConnectSyncInFlight = (async () => {
    const cfg = await getActiveSupabaseConfig();
    if (!cfg.configured || !getDriveSessionStatus().connected) {
      return { ok: false };
    }
    emitSyncStatus('syncing', 'Đang đồng bộ ảnh Drive...');
    let res = null;
    try {
      res = await pushAllToSupabase({ offloadToDrive: true });
      if (!driveCleanupDone) {
        driveCleanupDone = true;
        try {
          const clean = await cleanupDuplicateDriveFiles();
          if (clean.trashedCount > 0) {
            const { showToast } = await import('./jobs.js');
            showToast(
              `Đã tự động dọn ${clean.trashedCount} file trùng lặp trên Google Drive vào Thùng rác!`,
              'info',
              4500
            );
          }
        } catch (err) {
          console.warn('Auto Drive duplicate cleanup skipped:', err.message);
        }
      }
      emitSyncStatus('synced');
      return { ok: true, ...res };
    } catch (err) {
      emitSyncStatus('error', err.message);
      throw err;
    }
  })().finally(() => {
    driveConnectSyncInFlight = null;
  });
  return driveConnectSyncInFlight;
}

const dirtyStoryIds = new Set();
let settingsDirty = false;
let deletesDirty = false;
let isFlushing = false;
let flushTimer = null;
let sbAutoInit = false;
let lastRemoteCheckAt = 0;

function hasDirtyWork() {
  return settingsDirty || deletesDirty || dirtyStoryIds.size > 0;
}

function scheduleFlush(delayMs = 400) {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushPendingSync({ keepalive: false });
  }, delayMs);
}

async function flushPendingSync({ keepalive = false } = {}) {
  if (isFlushing || !hasDirtyWork()) return;
  let cfg;
  let s;
  try {
    [s, cfg] = await Promise.all([getSettings(), getActiveSupabaseConfig()]);
  } catch {
    return;
  }
  if (!cfg.configured || s.autoSyncSupabase === false) return;

  isFlushing = true;
  const doSettings = settingsDirty;
  const doDeletes = deletesDirty;
  const storyBatch = Array.from(dirtyStoryIds);
  settingsDirty = false;
  deletesDirty = false;
  dirtyStoryIds.clear();

  let failedSettings = false;
  let failedDeletes = false;
  const failedStories = [];

  if (!keepalive) emitSyncStatus('syncing');

  try {
    if (doSettings) {
      try {
        await pushSettingsToSupabase({ keepalive });
      } catch (err) {
        failedSettings = true;
        throw err;
      }
    }

    if (doDeletes || readIdSet(PENDING_DELETES_KEY).size > 0) {
      try {
        await flushPendingDeletes(cfg.url, cfg.anonKey, { keepalive });
      } catch (err) {
        failedDeletes = true;
        throw err;
      }
    }

    for (const sid of storyBatch) {
      try {
        await pushSingleStoryToSupabase(sid, {
          offloadToDrive: !keepalive && getDriveSessionStatus().connected,
          keepalive,
        });
      } catch (err) {
        failedStories.push(sid);
        throw err;
      }
    }

    if (!keepalive) {
      await refreshRemoteSignatureQuietly(cfg.url, cfg.anonKey);
      emitSyncStatus('synced');
    }
  } catch (err) {
    if (failedSettings) settingsDirty = true;
    if (failedDeletes) deletesDirty = true;
    for (const sid of failedStories) dirtyStoryIds.add(sid);
    console.warn('Auto Supabase sync failed:', err.message);
    if (!keepalive) {
      emitSyncStatus('error', err.message);
      try {
        const { showToast } = await import('./jobs.js');
        showToast(`Tự động đồng bộ Supabase thất bại: ${err.message}`, 'error', 6500);
      } catch {}
    }
  } finally {
    isFlushing = false;
    if (!keepalive && hasDirtyWork()) {
      scheduleFlush(400);
    }
  }
}

async function checkRemoteUpdates() {
  if (document.visibilityState !== 'visible') return;
  if (isFlushing || pushInFlightPromise || hasDirtyWork()) return;
  const now = Date.now();
  if (now - lastRemoteCheckAt < 8000) return;
  lastRemoteCheckAt = now;

  try {
    const [s, cfg] = await Promise.all([getSettings(), getActiveSupabaseConfig()]);
    if (!cfg.configured || s.autoSyncSupabase === false) return;
    const remoteSig = await fetchRemoteSignature(cfg.url, cfg.anonKey);
    if (!lastKnownRemoteSig) {
      if (!remoteSig) return;
      lastKnownRemoteSig = remoteSig;
      return;
    }
    if (remoteSig === lastKnownRemoteSig) return;
    if (isFlushing || pushInFlightPromise || hasDirtyWork()) return;

    const pullRes = await pullAllFromSupabase({ replaceStories: true });
    lastKnownRemoteSig = remoteSig;
    if (pullRes?.ok && !pullRes.empty) {
      window.dispatchEvent(new CustomEvent('mangaverse-remote-synced', { detail: pullRes }));
    }
  } catch (err) {
    console.warn('Background remote check skipped:', err.message);
  }
}

export function initAutoSupabaseSync() {
  if (sbAutoInit) return;
  sbAutoInit = true;

  onDbMutated((kind, entityId) => {
    if (kind === 'settings') {
      settingsDirty = true;
      scheduleFlush(300);
    } else if (kind === 'delete-story') {
      deletesDirty = true;
      if (entityId) dirtyStoryIds.delete(entityId);
      scheduleFlush(250);
    } else if (kind === 'story') {
      if (entityId) dirtyStoryIds.add(entityId);
      scheduleFlush(450);
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (hasDirtyWork()) {
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        flushPendingSync({ keepalive: true });
      }
    } else if (document.visibilityState === 'visible') {
      checkRemoteUpdates();
    }
  });

  window.addEventListener('pagehide', () => {
    if (hasDirtyWork()) {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      flushPendingSync({ keepalive: true });
    }
  });

  setInterval(() => {
    checkRemoteUpdates();
  }, 25000);
}
