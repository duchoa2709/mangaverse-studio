import {
  getHandle,
  saveHandle,
  deleteHandle,
  getSettings,
  saveSettings,
  getAllStories,
  saveStory,
  exportAllData,
  importAllData,
  onDbMutated,
} from './db.js';
import { renderMangaPageToCanvas } from './redraw.js';

const LOCAL_DIR_KEY = 'local_output_dir';
const DRIVE_DB_FILENAME = 'mangaverse-db.json';
const DRIVE_SESSION_STORAGE_KEY = 'mv_drive_session_v1';
const DRIVE_EVER_CONNECTED_KEY = 'mv_drive_ever_connected';

// Persisted Google Drive OAuth session (survives F5 reload until expiry & silently renews)
const driveSession = {
  accessToken: null,
  expiresAt: 0,
  rootFolderId: null,
  userEmail: '',
};
let driveRefreshTimer = null;

function restoreDriveSession() {
  try {
    const raw = localStorage.getItem(DRIVE_SESSION_STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved?.accessToken && Number(saved.expiresAt) > Date.now() + 15000) {
      driveSession.accessToken = saved.accessToken;
      driveSession.expiresAt = Number(saved.expiresAt);
      driveSession.rootFolderId = saved.rootFolderId || null;
      driveSession.userEmail = saved.userEmail || 'Google Drive';
    } else {
      localStorage.removeItem(DRIVE_SESSION_STORAGE_KEY);
    }
  } catch {}
}

function persistDriveSession() {
  try {
    if (driveSession.accessToken && driveSession.expiresAt > Date.now()) {
      localStorage.setItem(
        DRIVE_SESSION_STORAGE_KEY,
        JSON.stringify({
          accessToken: driveSession.accessToken,
          expiresAt: driveSession.expiresAt,
          rootFolderId: driveSession.rootFolderId || null,
          userEmail: driveSession.userEmail || 'Google Drive',
        })
      );
      localStorage.setItem(DRIVE_EVER_CONNECTED_KEY, '1');
    }
  } catch {}
}

function scheduleSilentDriveRefresh() {
  if (driveRefreshTimer) {
    clearTimeout(driveRefreshTimer);
    driveRefreshTimer = null;
  }
  if (!driveSession.accessToken || !driveSession.expiresAt) return;
  const msUntilRefresh = Math.max(30000, driveSession.expiresAt - Date.now() - 120000);
  driveRefreshTimer = setTimeout(() => {
    trySilentReconnectDrive({ force: true }).catch(() => {});
  }, msUntilRefresh);
}

restoreDriveSession();
if (driveSession.accessToken) {
  scheduleSilentDriveRefresh();
}

// Cache folder creation/lookup promises so concurrent uploads never create duplicate folders
const folderPromiseCache = new Map();

export function sanitizeFileName(name = 'item') {
  return String(name)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[<>:"/\\|?*]+/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 72) || 'item';
}

export function dataUrlToBlob(dataUrl) {
  const [header, b64] = String(dataUrl).split(',');
  const mime = (header.match(/:(.*?);/) || [])[1] || 'image/png';
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export async function renderPageToPngDataUrl(page) {
  const offscreen = document.createElement('canvas');
  await renderMangaPageToCanvas(offscreen, page, { showOriginal: false });
  return offscreen.toDataURL('image/png');
}

// ============================================================
// 1. LOCAL FOLDER SYNC (File System Access API)
// ============================================================
export function isLocalFolderSupported() {
  return typeof window.showDirectoryPicker === 'function';
}

export async function pickLocalFolder() {
  if (!isLocalFolderSupported()) {
    throw new Error('Trình duyệt hiện tại không hỗ trợ chọn thư mục trực tiếp (hãy dùng Chrome hoặc Edge).');
  }
  const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
  await saveHandle(LOCAL_DIR_KEY, handle);
  await saveSettings({ localFolderName: handle.name });
  return handle;
}

export async function disconnectLocalFolder() {
  await deleteHandle(LOCAL_DIR_KEY);
  await saveSettings({ localFolderName: '', autoSaveLocal: false });
}

export async function getLocalFolderHandle(requestPermission = false) {
  const handle = await getHandle(LOCAL_DIR_KEY);
  if (!handle) return null;
  if (typeof handle.queryPermission === 'function') {
    const perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm === 'granted') return handle;
    if (requestPermission && typeof handle.requestPermission === 'function') {
      const next = await handle.requestPermission({ mode: 'readwrite' });
      if (next === 'granted') return handle;
    }
    return null;
  }
  return handle;
}

async function writeBlobToDir(dirHandle, filename, blob) {
  const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(blob);
  await writable.close();
}

export async function savePageToLocalFolder(story, page, pageIndex, translatedDataUrl = null) {
  const root = await getLocalFolderHandle(true);
  if (!root) throw new Error('Chưa kết nối hoặc chưa cấp quyền ghi thư mục cục bộ.');

  const storyFolderName = sanitizeFileName(story.title);
  const storyDir = await root.getDirectoryHandle(storyFolderName, { create: true });
  const origDir = await storyDir.getDirectoryHandle('originals', { create: true });
  const transDir = await storyDir.getDirectoryHandle('translated', { create: true });

  const padIdx = String(pageIndex + 1).padStart(3, '0');
  const origName = page.storage?.originalFileName || `${padIdx}_${sanitizeFileName(page.name || 'page')}.png`;
  const transName = `${padIdx}_${sanitizeFileName(story.title)}_vi.png`;

  if (page.imageDataUrl) {
    await writeBlobToDir(origDir, origName, dataUrlToBlob(page.imageDataUrl));
  }

  const finalTransUrl = translatedDataUrl || (await renderPageToPngDataUrl(page));
  await writeBlobToDir(transDir, transName, dataUrlToBlob(finalTransUrl));

  page.storage = {
    ...(page.storage || {}),
    originalFileName: origName,
    localRelPath: `${storyFolderName}/originals/${origName}`,
    translatedRelPath: `${storyFolderName}/translated/${transName}`,
    localSavedAt: Date.now(),
  };

  // Write lightweight story manifest for easy inspection & relink
  const manifest = {
    storyId: story.id,
    title: story.title,
    updatedAt: new Date().toISOString(),
    pages: (story.pages || []).map((p, idx) => ({
      id: p.id,
      index: idx + 1,
      name: p.name,
      originalFileName: p.storage?.originalFileName || '',
      localRelPath: p.storage?.localRelPath || '',
      translatedRelPath: p.storage?.translatedRelPath || '',
      driveFileId: p.storage?.driveFileId || '',
    })),
  };
  await writeBlobToDir(
    storyDir,
    'manifest.json',
    new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' })
  );

  return page.storage;
}

export async function syncStoryToLocalFolder(story, onProgress) {
  const pages = story.pages || [];
  let saved = 0;
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    if (!p.imageDataUrl) continue;
    await savePageToLocalFolder(story, p, i);
    saved++;
    if (onProgress) onProgress(i + 1, pages.length);
  }
  await saveStory(story);
  return saved;
}

// ============================================================
// 2. GOOGLE DRIVE INTEGRATION (GIS OAuth2 + Drive API v3)
// ============================================================
function loadGsiScript() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-gsi="1"]');
    if (existing) {
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', () => reject(new Error('Không thể tải Google Identity Services.')));
      return;
    }
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.defer = true;
    s.dataset.gsi = '1';
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Không thể tải thư viện đăng nhập Google (kiểm tra kết nối mạng).'));
    document.head.appendChild(s);
  });
}

export function getDriveSessionStatus() {
  const connected = Boolean(driveSession.accessToken && Date.now() < driveSession.expiresAt);
  return {
    connected,
    userEmail: driveSession.userEmail,
    rootFolderId: driveSession.rootFolderId,
  };
}

export function disconnectGoogleDrive() {
  if (driveRefreshTimer) {
    clearTimeout(driveRefreshTimer);
    driveRefreshTimer = null;
  }
  if (driveSession.accessToken && window.google?.accounts?.oauth2) {
    try {
      window.google.accounts.oauth2.revoke(driveSession.accessToken);
    } catch {}
  }
  driveSession.accessToken = null;
  driveSession.expiresAt = 0;
  driveSession.rootFolderId = null;
  driveSession.userEmail = '';
  folderPromiseCache.clear();
  try {
    localStorage.removeItem(DRIVE_SESSION_STORAGE_KEY);
    localStorage.removeItem(DRIVE_EVER_CONNECTED_KEY);
  } catch {}
}

async function driveFetch(url, options = {}) {
  if (!driveSession.accessToken || Date.now() >= driveSession.expiresAt) {
    throw new Error('Phiên kết nối Google Drive đã hết hạn. Vui lòng kết nối lại trong Cài đặt.');
  }
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${driveSession.accessToken}`,
      ...(options.headers || {}),
    },
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Google Drive API (${res.status}): ${txt.slice(0, 180)}`);
  }
  return res;
}

async function ensureDriveFolder(name, parentId = null) {
  const key = `${parentId || 'ROOT'}::${name}`;
  if (folderPromiseCache.has(key)) {
    return folderPromiseCache.get(key);
  }
  const promise = (async () => {
    const qParts = [
      `mimeType='application/vnd.google-apps.folder'`,
      `name='${name.replace(/'/g, "\\'")}'`,
      'trashed=false',
    ];
    if (parentId) qParts.push(`'${parentId}' in parents`);
    const searchRes = await driveFetch(
      `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(qParts.join(' and '))}&orderBy=createdTime%20asc&fields=files(id,name)`
    );
    const data = await searchRes.json();
    if (data.files && data.files.length > 0) return data.files[0].id;

    const createRes = await driveFetch('https://www.googleapis.com/drive/v3/files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        mimeType: 'application/vnd.google-apps.folder',
        ...(parentId ? { parents: [parentId] } : {}),
      }),
    });
    const created = await createRes.json();
    return created.id;
  })().catch((err) => {
    folderPromiseCache.delete(key);
    throw err;
  });
  folderPromiseCache.set(key, promise);
  return promise;
}

async function findDriveFileInFolder(fileName, parentId) {
  if (!parentId || !fileName) return null;
  const escaped = String(fileName).replace(/'/g, "\\'");
  const q = [
    `name='${escaped}'`,
    `'${parentId}' in parents`,
    'trashed=false',
    `mimeType!='application/vnd.google-apps.folder'`,
  ].join(' and ');
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&orderBy=modifiedTime%20desc&fields=files(id,name,modifiedTime)`
  );
  const data = await res.json();
  return data.files && data.files.length > 0 ? data.files[0] : null;
}

export async function connectGoogleDrive(clientIdInput = null) {
  const settings = await getSettings();
  const clientId = (clientIdInput || settings.googleClientId || '').trim();
  if (!clientId) {
    throw new Error('Hãy nhập Google OAuth Client ID trước khi kết nối Google Drive.');
  }
  await loadGsiScript();

  const tokenResp = await new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: 'https://www.googleapis.com/auth/drive.file',
      callback: (resp) => {
        if (resp.error) reject(new Error(resp.error_description || resp.error));
        else resolve(resp);
      },
    });
    client.requestAccessToken({ prompt: 'consent' });
  });

  driveSession.accessToken = tokenResp.access_token;
  driveSession.expiresAt = Date.now() + (Number(tokenResp.expires_in || 3500) - 60) * 1000;

  // Ensure root folder exists
  const folderName = settings.googleDriveFolderName || 'MangaVerse Studio';
  driveSession.rootFolderId = await ensureDriveFolder(folderName);

  // Fetch user info if available
  try {
    const aboutRes = await driveFetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)');
    const about = await aboutRes.json();
    driveSession.userEmail = about?.user?.emailAddress || about?.user?.displayName || 'Google Drive';
  } catch {
    driveSession.userEmail = 'Google Drive';
  }

  persistDriveSession();
  scheduleSilentDriveRefresh();
  return getDriveSessionStatus();
}

// Silently restore/renew Google Drive OAuth token without showing a popup (when user previously connected)
export async function trySilentReconnectDrive({ force = false } = {}) {
  if (!force && getDriveSessionStatus().connected) {
    scheduleSilentDriveRefresh();
    return getDriveSessionStatus();
  }
  try {
    if (localStorage.getItem(DRIVE_EVER_CONNECTED_KEY) !== '1') {
      return getDriveSessionStatus();
    }
  } catch {
    return getDriveSessionStatus();
  }
  try {
    const settings = await getSettings();
    const clientId = (settings.googleClientId || '').trim();
    if (!clientId) return getDriveSessionStatus();
    await loadGsiScript();

    const tokenResp = await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Silent Drive token timeout'));
        }
      }, 8000);
      try {
        const client = window.google.accounts.oauth2.initTokenClient({
          client_id: clientId,
          scope: 'https://www.googleapis.com/auth/drive.file',
          callback: (resp) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (resp.error) reject(new Error(resp.error_description || resp.error));
            else resolve(resp);
          },
          error_callback: (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(err || new Error('Silent Drive auth declined'));
          },
        });
        client.requestAccessToken({ prompt: '' });
      } catch (err) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      }
    });

    driveSession.accessToken = tokenResp.access_token;
    driveSession.expiresAt = Date.now() + (Number(tokenResp.expires_in || 3500) - 60) * 1000;
    const folderName = settings.googleDriveFolderName || 'MangaVerse Studio';
    driveSession.rootFolderId = await ensureDriveFolder(folderName);
    try {
      const aboutRes = await driveFetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)');
      const about = await aboutRes.json();
      driveSession.userEmail = about?.user?.emailAddress || about?.user?.displayName || driveSession.userEmail || 'Google Drive';
    } catch {}
    persistDriveSession();
    scheduleSilentDriveRefresh();
  } catch {
    // Silent failure: never interrupt startup or show popups
  }
  return getDriveSessionStatus();
}

async function uploadBlobToDrive(blob, fileName, parentId, existingFileId = null) {
  const boundary = '-------mangaverse_boundary_' + Date.now();
  const metadata = existingFileId
    ? { name: fileName }
    : { name: fileName, parents: [parentId] };

  const b64 = (await blobToDataUrl(blob)).split(',')[1];
  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${blob.type || 'image/png'}\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n` +
    `${b64}\r\n` +
    `--${boundary}--`;

  const url = existingFileId
    ? `https://www.googleapis.com/upload/drive/v3/files/${existingFileId}?uploadType=multipart&fields=id,name,webViewLink`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink';

  const res = await driveFetch(url, {
    method: existingFileId ? 'PATCH' : 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  return res.json();
}

export async function uploadPageToGoogleDrive(story, page, pageIndex, translatedDataUrl = null) {
  if (!getDriveSessionStatus().connected) {
    throw new Error('Chưa kết nối Google Drive. Hãy vào Cài đặt để kết nối.');
  }
  const settings = await getSettings();
  if (!driveSession.rootFolderId) {
    driveSession.rootFolderId = await ensureDriveFolder(settings.googleDriveFolderName || 'MangaVerse Studio');
  }
  const storyFolderId = await ensureDriveFolder(sanitizeFileName(story.title), driveSession.rootFolderId);
  const padIdx = String(pageIndex + 1).padStart(3, '0');
  const origName = page.storage?.originalFileName || `${padIdx}_original.png`;
  const transName = `${padIdx}_translated_vi.png`;

  let origId = page.storage?.driveFileId || null;
  if (page.imageDataUrl) {
    if (String(page.imageDataUrl).startsWith('data:')) {
      if (!origId) {
        const existingOrig = await findDriveFileInFolder(origName, storyFolderId);
        origId = existingOrig?.id || null;
      }
      const upOrig = await uploadBlobToDrive(dataUrlToBlob(page.imageDataUrl), origName, storyFolderId, origId);
      origId = upOrig.id;
    } else {
      origId = origId || extractDriveFileId(page.imageDataUrl) || null;
    }
  }

  let transId = page.storage?.driveTranslatedFileId || null;
  if (!transId) {
    const existingTrans = await findDriveFileInFolder(transName, storyFolderId);
    transId = existingTrans?.id || null;
  }

  const finalTransUrl = translatedDataUrl || (await renderPageToPngDataUrl(page));
  const upTrans = await uploadBlobToDrive(
    dataUrlToBlob(finalTransUrl),
    transName,
    storyFolderId,
    transId
  );

  page.storage = {
    ...(page.storage || {}),
    originalFileName: origName,
    driveStoryFolderId: storyFolderId,
    driveFileId: origId,
    driveTranslatedFileId: upTrans.id,
    driveLink: upTrans.webViewLink || '',
    driveSyncedAt: Date.now(),
  };

  return page.storage;
}

export async function syncStoryToGoogleDrive(story, onProgress) {
  const pages = story.pages || [];
  let synced = 0;
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    if (!p.imageDataUrl) continue;
    await uploadPageToGoogleDrive(story, p, i);
    synced++;
    if (onProgress) onProgress(i + 1, pages.length);
  }
  await saveStory(story);
  return synced;
}

export async function downloadDriveFileAsDataUrl(fileId) {
  const res = await driveFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`);
  const blob = await res.blob();
  return blobToDataUrl(blob);
}

// Make a Google Drive file readable by anyone with the link (for hybrid Supabase DB + Drive Images)
export async function makeDriveFilePublic(fileId) {
  if (!fileId) return;
  await driveFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role: 'reader', type: 'anyone' }),
  });
}

export function getDrivePublicImageUrl(fileId) {
  return `https://drive.google.com/thumbnail?id=${encodeURIComponent(fileId)}&sz=w1600`;
}

export function extractDriveFileId(url = '') {
  const s = String(url || '');
  const m1 = s.match(/lh3\.googleusercontent\.com\/d\/([^/?#]+)/i);
  if (m1) return decodeURIComponent(m1[1]);
  const m2 = s.match(/drive\.google\.com\/(?:thumbnail\?id=|uc\?.*id=|file\/d\/)([^&/?#]+)/i);
  if (m2) return decodeURIComponent(m2[1]);
  return null;
}

// Upload any base64 dataUrl image to Google Drive (public viewer link) and return { fileId, url }
// Updates existing file with the same name in place (PATCH) instead of creating duplicate copies.
export async function uploadImageDataUrlToDrivePublic(dataUrl, fileName, storyTitle = 'Assets', { existingFileId = null } = {}) {
  if (!getDriveSessionStatus().connected) {
    throw new Error('Chưa kết nối Google Drive để tải ảnh lên.');
  }
  const settings = await getSettings();
  if (!driveSession.rootFolderId) {
    driveSession.rootFolderId = await ensureDriveFolder(settings.googleDriveFolderName || 'MangaVerse Studio');
  }
  const folderId = await ensureDriveFolder(sanitizeFileName(storyTitle), driveSession.rootFolderId);
  let targetId = existingFileId || null;
  if (!targetId) {
    const existing = await findDriveFileInFolder(fileName, folderId);
    targetId = existing?.id || null;
  }
  const blob = dataUrlToBlob(dataUrl);
  const uploaded = await uploadBlobToDrive(blob, fileName, folderId, targetId);
  try {
    await makeDriveFilePublic(uploaded.id);
  } catch (err) {
    if (!targetId) throw err;
  }
  return {
    fileId: uploaded.id,
    url: getDrivePublicImageUrl(uploaded.id),
  };
}

// Safely move duplicate files (same name in the same app folder) to Trash, keeping all active story references
export async function cleanupDuplicateDriveFiles() {
  if (!getDriveSessionStatus().connected) {
    throw new Error('Chưa kết nối Google Drive. Hãy kết nối trước khi dọn file trùng.');
  }
  const settings = await getSettings();
  if (!driveSession.rootFolderId) {
    driveSession.rootFolderId = await ensureDriveFolder(settings.googleDriveFolderName || 'MangaVerse Studio');
  }
  const rootId = driveSession.rootFolderId;

  // Collect every Drive file ID currently referenced by any story so we never trash an active image
  const stories = await getAllStories();
  const referencedIds = new Set();
  const addRef = (val) => {
    if (!val) return;
    const id = extractDriveFileId(val) || (typeof val === 'string' && !val.includes('/') && !val.includes(':') ? val : null);
    if (id) referencedIds.add(id);
  };
  for (const st of stories) {
    addRef(st.coverUrl);
    for (const v of st.volumes || []) addRef(v.coverUrl);
    for (const p of st.pages || []) {
      addRef(p.imageDataUrl);
      addRef(p.storage?.driveFileId);
      addRef(p.storage?.driveTranslatedFileId);
    }
    for (const ch of st.chapters || []) {
      for (const p of ch.pages || []) {
        addRef(p.imageDataUrl);
        addRef(p.storage?.driveFileId);
        addRef(p.storage?.driveTranslatedFileId);
      }
      for (const im of ch.images || []) addRef(im.dataUrl);
    }
  }

  const listAll = async (q, fields) => {
    const items = [];
    let pageToken = '';
    do {
      const url =
        `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}` +
        `&pageSize=1000&orderBy=modifiedTime%20desc&fields=${encodeURIComponent(`nextPageToken,files(${fields})`)}` +
        (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '');
      const res = await driveFetch(url);
      const data = await res.json();
      if (Array.isArray(data.files)) items.push(...data.files);
      pageToken = data.nextPageToken || '';
    } while (pageToken);
    return items;
  };

  const subfolders = await listAll(
    `mimeType='application/vnd.google-apps.folder' and '${rootId}' in parents and trashed=false`,
    'id,name,modifiedTime'
  );
  const folderIds = [rootId, ...subfolders.map((f) => f.id)];
  let trashedCount = 0;

  for (const folderId of folderIds) {
    const files = await listAll(
      `'${folderId}' in parents and trashed=false and mimeType!='application/vnd.google-apps.folder'`,
      'id,name,modifiedTime'
    );
    const byName = new Map();
    for (const f of files) {
      if (!byName.has(f.name)) byName.set(f.name, []);
      byName.get(f.name).push(f);
    }
    for (const list of byName.values()) {
      if (list.length <= 1) continue;
      const refMatches = list.filter((f) => referencedIds.has(f.id));
      const keepSet = new Set(refMatches.length > 0 ? refMatches.map((f) => f.id) : [list[0].id]);
      for (const f of list) {
        if (keepSet.has(f.id)) continue;
        await driveFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ trashed: true }),
        });
        trashedCount++;
      }
    }
  }

  return { trashedCount, foldersScanned: folderIds.length };
}

// ============================================================
// 2B. GOOGLE DRIVE CLOUD DATABASE (Cross-Browser Sync)
// ============================================================
export async function findDriveDatabaseFile() {
  if (!getDriveSessionStatus().connected) return null;
  const settings = await getSettings();
  if (!driveSession.rootFolderId) {
    driveSession.rootFolderId = await ensureDriveFolder(settings.googleDriveFolderName || 'MangaVerse Studio');
  }
  const q = [
    `name='${DRIVE_DB_FILENAME}'`,
    `'${driveSession.rootFolderId}' in parents`,
    'trashed=false',
  ].join(' and ');
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,modifiedTime,size)`
  );
  const data = await res.json();
  return data.files && data.files.length > 0 ? data.files[0] : null;
}

export async function saveDatabaseToGoogleDrive() {
  if (!getDriveSessionStatus().connected) {
    throw new Error('Chưa kết nối Google Drive. Hãy kết nối trước khi đồng bộ.');
  }
  const settings = await getSettings();
  if (!driveSession.rootFolderId) {
    driveSession.rootFolderId = await ensureDriveFolder(settings.googleDriveFolderName || 'MangaVerse Studio');
  }
  const existing = await findDriveDatabaseFile();
  const payload = await exportAllData({ keepApiKeys: false });
  const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
  const uploaded = await uploadBlobToDrive(
    blob,
    DRIVE_DB_FILENAME,
    driveSession.rootFolderId,
    existing?.id || null
  );
  const now = Date.now();
  await saveSettings({ lastDriveDbSyncAt: now }, { silent: true });
  return {
    fileId: uploaded.id,
    storiesCount: payload.stories.length,
    syncedAt: now,
  };
}

export async function loadDatabaseFromGoogleDrive({ replaceLocal = true } = {}) {
  if (!getDriveSessionStatus().connected) {
    throw new Error('Chưa kết nối Google Drive.');
  }
  const file = await findDriveDatabaseFile();
  if (!file) return { found: false };

  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?alt=media`
  );
  const json = await res.json();
  const count = await importAllData(json, {
    replaceStories: replaceLocal,
    restoreAllSettings: true,
  });
  await saveSettings({ lastDriveDbSyncAt: Date.now() }, { silent: true });
  return {
    found: true,
    storiesCount: count,
    exportedAt: json.exportedAt || file.modifiedTime || '',
  };
}

let autoSyncTimer = null;
let autoSyncInitialized = false;

export function initAutoDriveDbSync(onStatus) {
  if (autoSyncInitialized) return;
  autoSyncInitialized = true;

  onDbMutated(() => {
    if (!getDriveSessionStatus().connected) return;
    clearTimeout(autoSyncTimer);
    autoSyncTimer = setTimeout(async () => {
      try {
        const s = await getSettings();
        if (s.storageMode !== 'drive' || !s.autoSyncDriveDb || !getDriveSessionStatus().connected) return;
        if (onStatus) onStatus('syncing');
        await saveDatabaseToGoogleDrive();
        if (onStatus) onStatus('synced');
      } catch (err) {
        console.warn('Auto Drive DB sync failed:', err);
        if (onStatus) onStatus('error');
      }
    }, 2500);
  });
}

// ============================================================
// 3. MEDIA HEALTH CHECK & RELINK ENGINE
// ============================================================
export function checkImageLoadable(src) {
  if (!src) return Promise.resolve(false);
  const tryLoad = (url) =>
    new Promise((resolve) => {
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      img.onload = () => resolve(img.naturalWidth > 0);
      img.onerror = () => resolve(false);
      img.src = url;
    });

  return tryLoad(src).then(async (ok) => {
    if (ok) return true;
    const driveId = extractDriveFileId(src);
    if (driveId) {
      const alt = getDrivePublicImageUrl(driveId);
      if (alt !== src && (await tryLoad(alt))) return true;
    }
    return false;
  });
}

export async function verifyStoryMediaHealth(story) {
  const pages = story.pages || [];
  let missingCount = 0;
  for (const p of pages) {
    const ok = await checkImageLoadable(p.imageDataUrl);
    p.mediaStatus = ok ? 'ok' : 'missing';
    if (!ok) missingCount++;
  }
  await saveStory(story);
  return { total: pages.length, missingCount };
}

async function scanDirectoryImages(dirHandle, prefix = '', out = []) {
  for await (const [name, entry] of dirHandle.entries()) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (entry.kind === 'directory') {
      await scanDirectoryImages(entry, rel, out);
    } else if (entry.kind === 'file' && /\.(png|jpe?g|webp|gif|bmp)$/i.test(name)) {
      out.push({ name, rel, handle: entry });
    }
  }
  return out;
}

// Auto-Relink missing pages by scanning a chosen local folder
export async function autoRelinkStoryFromFolder(story, targetPageIds = null) {
  if (!isLocalFolderSupported()) {
    throw new Error('Trình duyệt không hỗ trợ chọn thư mục (hãy dùng Chrome/Edge hoặc chọn từng ảnh).');
  }
  const dirHandle = await window.showDirectoryPicker({ mode: 'read' });
  const files = await scanDirectoryImages(dirHandle);
  if (!files.length) {
    throw new Error('Không tìm thấy file ảnh nào trong thư mục đã chọn.');
  }

  const normalizeKey = (s = '') => s.toLowerCase().replace(/\.[^.]+$/, '').replace(/[^a-z0-9]/g, '');
  const pages = story.pages || [];
  let relinked = 0;
  let stillMissing = 0;

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const shouldCheck = targetPageIds ? targetPageIds.includes(p.id) : p.mediaStatus === 'missing' || !p.imageDataUrl;
    if (!shouldCheck) continue;

    const candidates = [
      p.storage?.originalFileName,
      p.name,
      String(i + 1).padStart(3, '0'),
      String(i + 1).padStart(2, '0'),
    ].filter(Boolean);

    // 1. Exact filename match
    let matched = files.find((f) =>
      candidates.some((c) => f.name.toLowerCase() === c.toLowerCase())
    );
    // 2. Normalized base name match
    if (!matched) {
      const normTargets = candidates.map(normalizeKey).filter(Boolean);
      matched = files.find((f) => {
        const nf = normalizeKey(f.name);
        return normTargets.some((t) => nf === t || (t.length >= 3 && nf.includes(t)));
      });
    }
    // 3. Fallback by sorted index if folder has exact page count
    if (!matched && files.length === pages.length) {
      const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      matched = sorted[i];
    }

    if (matched) {
      const fileObj = await matched.handle.getFile();
      p.imageDataUrl = await blobToDataUrl(fileObj);
      p.mediaStatus = 'ok';
      p.storage = {
        ...(p.storage || {}),
        originalFileName: matched.name,
        localRelPath: matched.rel,
        relinkedAt: Date.now(),
      };
      relinked++;
    } else {
      p.mediaStatus = 'missing';
      stillMissing++;
    }
  }

  if (relinked > 0 && (!story.coverUrl || story.pages[0]?.mediaStatus === 'ok')) {
    story.coverUrl = story.pages[0]?.imageDataUrl || story.coverUrl;
  }
  await saveStory(story);
  return { relinked, stillMissing };
}

// Auto-Relink missing pages from Google Drive
export async function autoRelinkStoryFromDrive(story) {
  if (!getDriveSessionStatus().connected) {
    throw new Error('Chưa kết nối Google Drive. Vui lòng kết nối trong Cài đặt trước.');
  }
  let relinked = 0;
  let stillMissing = 0;
  for (const p of story.pages || []) {
    if (p.mediaStatus !== 'missing' && p.imageDataUrl) continue;
    const fid = p.storage?.driveFileId || p.storage?.driveTranslatedFileId;
    if (!fid) {
      stillMissing++;
      continue;
    }
    try {
      p.imageDataUrl = await downloadDriveFileAsDataUrl(fid);
      p.mediaStatus = 'ok';
      p.storage = { ...(p.storage || {}), relinkedAt: Date.now() };
      relinked++;
    } catch {
      p.mediaStatus = 'missing';
      stillMissing++;
    }
  }
  await saveStory(story);
  return { relinked, stillMissing };
}

export async function relinkSinglePageFromFile(story, pageId, file) {
  const page = (story.pages || []).find((p) => p.id === pageId);
  if (!page) return false;
  page.imageDataUrl = await blobToDataUrl(file);
  page.mediaStatus = 'ok';
  page.storage = {
    ...(page.storage || {}),
    originalFileName: file.name,
    relinkedAt: Date.now(),
  };
  if (story.pages[0]?.id === page.id) {
    story.coverUrl = page.imageDataUrl;
  }
  await saveStory(story);
  return true;
}
