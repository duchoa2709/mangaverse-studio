import { uid, getStory, saveStory, getSettings } from './db.js';
import { translateMangaPage, translateNovelChunk, mergeStoryMemory } from './ai.js';
import {
  savePageToLocalFolder,
  uploadPageToGoogleDrive,
  getDriveSessionStatus,
  getLocalFolderHandle,
} from './storage-sync.js';

const listeners = new Set();
const jobs = [];

export function subscribeJobs(fn) {
  listeners.add(fn);
  fn([...jobs]);
  return () => listeners.delete(fn);
}

function notify() {
  const snapshot = jobs.map((j) => ({ ...j }));
  listeners.forEach((fn) => fn(snapshot));
}

export function showToast(message, type = 'info', duration = 3800) {
  const root = document.getElementById('toastRoot');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<div style="flex:1;font-size:13px;line-height:1.45">${message}</div>`;
  root.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(8px)';
    el.style.transition = 'all 0.2s ease';
    setTimeout(() => el.remove(), 220);
  }, duration);
}

export function clearFinishedJobs() {
  for (let i = jobs.length - 1; i >= 0; i--) {
    if (jobs[i].status === 'done' || jobs[i].status === 'error' || jobs[i].status === 'cancelled') {
      jobs.splice(i, 1);
    }
  }
  notify();
}

export function cancelJob(jobId) {
  const job = jobs.find((j) => j.id === jobId);
  if (job && job.status === 'running') {
    job.cancelled = true;
    job.stage = 'Đang hủy...';
    notify();
  }
}

export function getJobs() {
  return [...jobs];
}

// Helper: locate all pages of a specific chapter (or search across all chapters + legacy story.pages)
function findMangaPageLocation(story, pageId, preferredChapterIndex = null) {
  if (Array.isArray(story.chapters) && story.chapters.length > 0) {
    if (typeof preferredChapterIndex === 'number' && story.chapters[preferredChapterIndex]) {
      const idx = (story.chapters[preferredChapterIndex].pages || []).findIndex((p) => p.id === pageId);
      if (idx !== -1) {
        return { pagesArr: story.chapters[preferredChapterIndex].pages, pageIdx: idx, chapterIndex: preferredChapterIndex };
      }
    }
    for (let c = 0; c < story.chapters.length; c++) {
      const idx = (story.chapters[c].pages || []).findIndex((p) => p.id === pageId);
      if (idx !== -1) {
        return { pagesArr: story.chapters[c].pages, pageIdx: idx, chapterIndex: c };
      }
    }
  }
  const legacyIdx = (story.pages || []).findIndex((p) => p.id === pageId);
  if (legacyIdx !== -1) {
    return { pagesArr: story.pages, pageIdx: legacyIdx, chapterIndex: null };
  }
  return null;
}

// Queue: Translate one or multiple Manga pages sequentially (preserving story plot memory!)
export async function runMangaTranslationJob({ storyId, chapterIndex = null, pageIds, onPageUpdated }) {
  const story = await getStory(storyId);
  if (!story) return;

  const targetPageIds = (pageIds || []).filter((pid) => Boolean(findMangaPageLocation(story, pid, chapterIndex)));
  if (!targetPageIds.length) {
    showToast('Không tìm thấy trang ảnh nào trong chương này để dịch.', 'warning');
    return;
  }

  const chapterLabel =
    typeof chapterIndex === 'number' && story.chapters?.[chapterIndex]?.title
      ? ` (${story.chapters[chapterIndex].title})`
      : '';

  const job = {
    id: uid('job'),
    storyId,
    storyTitle: `${story.title}${chapterLabel}`,
    type: 'manga',
    status: 'running',
    cancelled: false,
    total: targetPageIds.length,
    completed: 0,
    percent: 0,
    stage: `Chuẩn bị dịch ${targetPageIds.length} trang...`,
    startedAt: Date.now(),
    error: null,
  };
  jobs.unshift(job);
  notify();
  showToast(`Bắt đầu dịch <strong>${story.title}${chapterLabel}</strong> (${targetPageIds.length} trang)...`, 'info');

  try {
    const settings = await getSettings();

    for (let i = 0; i < targetPageIds.length; i++) {
      if (job.cancelled) {
        job.status = 'cancelled';
        job.stage = 'Đã hủy bởi người dùng';
        notify();
        showToast(`Đã hủy tiến trình dịch "${story.title}".`, 'warning');
        return;
      }

      const freshStory = await getStory(storyId);
      const loc = findMangaPageLocation(freshStory, targetPageIds[i], chapterIndex);
      if (!loc) continue;

      const { pagesArr, pageIdx } = loc;
      const page = pagesArr[pageIdx];
      page.status = 'translating';
      await saveStory(freshStory);
      if (onPageUpdated) onPageUpdated(freshStory, page.id);

      job.stage = `Trang ${pageIdx + 1}/${pagesArr.length}: Đang OCR, dịch theo mạch truyện & chọn font...`;
      job.percent = Math.round(((i + 0.25) / targetPageIds.length) * 100);
      notify();

      // Gather previous page dialogue as immediate narrative bridge
      let recentContext = '';
      if (pageIdx > 0) {
        const prev = pagesArr[pageIdx - 1];
        if (prev?.bubbles?.length) {
          recentContext = prev.bubbles
            .map((b) => `${b.speaker ? b.speaker + ': ' : ''}${b.translated}`)
            .join(' | ');
        }
      }

      if (settings.provider === 'gemini' && i > 0) {
        await new Promise((r) => setTimeout(r, 1200));
      }

      const result = await translateMangaPage({
        page,
        story: freshStory,
        settings,
        recentContext,
      });

      job.stage = `Trang ${pageIdx + 1}/${pagesArr.length}: Đang xóa chữ gốc & chèn lời dịch...`;
      job.percent = Math.round(((i + 0.85) / targetPageIds.length) * 100);
      notify();

      // Re-fetch in case user edited something while waiting
      const latestStory = await getStory(storyId);
      const latestLoc = findMangaPageLocation(latestStory, page.id, chapterIndex);
      if (latestLoc) {
        const updatedPage = {
          ...latestLoc.pagesArr[latestLoc.pageIdx],
          bubbles: result.bubbles,
          status: 'done',
          detectedLanguage: result.detectedLanguage,
          translatedAt: Date.now(),
        };
        latestLoc.pagesArr[latestLoc.pageIdx] = updatedPage;

        // Keep legacy top-level story.pages synced if this is chapter 0
        if (latestLoc.chapterIndex === 0 && Array.isArray(latestStory.pages)) {
          const legIdx = latestStory.pages.findIndex((p) => p.id === page.id);
          if (legIdx !== -1) latestStory.pages[legIdx] = updatedPage;
        }

        // Auto-sync strictly according to the selected exclusive storageMode ('local' OR 'drive')
        const storageMode = settings.storageMode || 'local';
        if (storageMode === 'local' && settings.autoSaveLocal !== false) {
          try {
            const hasDir = await getLocalFolderHandle(false);
            if (hasDir) {
              await savePageToLocalFolder(latestStory, updatedPage, latestLoc.pageIdx);
            }
          } catch (syncErr) {
            console.warn('Auto-save local skipped:', syncErr);
          }
        } else if (storageMode === 'drive' && settings.autoSyncDrive !== false && getDriveSessionStatus().connected) {
          try {
            await uploadPageToGoogleDrive(latestStory, updatedPage, latestLoc.pageIdx);
          } catch (driveErr) {
            console.warn('Auto-sync Drive skipped:', driveErr);
          }
        }
      }

      if (settings.autoUpdateMemory) {
        latestStory.memory = mergeStoryMemory(
          latestStory.memory,
          result.updatedSummary,
          result.newGlossary
        );
      }

      await saveStory(latestStory);
      if (onPageUpdated) onPageUpdated(latestStory, page.id);

      job.completed = i + 1;
      job.percent = Math.round(((i + 1) / targetPageIds.length) * 100);
      notify();
    }

    job.status = 'done';
    job.percent = 100;
    job.stage = `Hoàn tất dịch ${targetPageIds.length} trang!`;
    notify();
    showToast(`Hoàn tất dịch <strong>${story.title}${chapterLabel}</strong> (${targetPageIds.length} trang)!`, 'success');
  } catch (err) {
    console.error(err);
    job.status = 'error';
    job.error = err.message || 'Lỗi không xác định khi dịch.';
    job.stage = `Lỗi: ${job.error}`;
    notify();
    showToast(`Lỗi dịch "${story.title}": ${job.error}`, 'error', 5500);
  }
}

// Queue: Translate a Novel Chapter in chunks with live progress
export async function runNovelTranslationJob({ storyId, chapterId, onChapterUpdated }) {
  const story = await getStory(storyId);
  if (!story) return;
  const chapter = (story.chapters || []).find((c) => c.id === chapterId);
  if (!chapter) return;

  const paragraphs = (chapter.originalText || '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (!paragraphs.length) {
    showToast('Chương này chưa có nội dung gốc để dịch.', 'warning');
    return;
  }

  const CHUNK_SIZE = 5;
  const totalChunks = Math.ceil(paragraphs.length / CHUNK_SIZE);

  const job = {
    id: uid('job'),
    storyId,
    storyTitle: `${story.title} — ${chapter.title}`,
    type: 'novel',
    status: 'running',
    cancelled: false,
    total: totalChunks,
    completed: 0,
    percent: 0,
    stage: `Bắt đầu dịch ${paragraphs.length} đoạn văn...`,
    startedAt: Date.now(),
    error: null,
  };
  jobs.unshift(job);
  notify();
  showToast(`Đang dịch truyện chữ: <strong>${chapter.title}</strong>...`, 'info');

  try {
    const settings = await getSettings();
    const translatedParagraphs = [];

    for (let c = 0; c < totalChunks; c++) {
      if (job.cancelled) {
        job.status = 'cancelled';
        job.stage = 'Đã hủy bởi người dùng';
        notify();
        return;
      }

      const freshStory = await getStory(storyId);
      const start = c * CHUNK_SIZE;
      const chunk = paragraphs.slice(start, start + CHUNK_SIZE);

      job.stage = `Đang dịch đoạn ${start + 1}–${Math.min(start + CHUNK_SIZE, paragraphs.length)} / ${paragraphs.length} theo mạch truyện...`;
      job.percent = Math.round(((c + 0.3) / totalChunks) * 100);
      notify();

      const recentContext = translatedParagraphs.slice(-2).join('\n');
      const demoPresetChunk = chapter.demoPreset
        ? {
            translations: chapter.demoPreset.translations.slice(start, start + CHUNK_SIZE),
            updatedSummary: chapter.demoPreset.updatedSummary,
            newGlossary: chapter.demoPreset.newGlossary,
          }
        : null;

      if (settings.provider === 'gemini' && c > 0) {
        await new Promise((r) => setTimeout(r, 1200));
      }

      const res = await translateNovelChunk({
        paragraphs: chunk,
        story: freshStory,
        settings,
        recentContext,
        demoPreset: demoPresetChunk,
      });

      translatedParagraphs.push(...res.translations);

      const latestStory = await getStory(storyId);
      const chIdx = latestStory.chapters.findIndex((x) => x.id === chapterId);
      if (chIdx !== -1) {
        latestStory.chapters[chIdx] = {
          ...latestStory.chapters[chIdx],
          paragraphs: paragraphs.map((orig, idx) => ({
            original: orig,
            translated: translatedParagraphs[idx] || '',
          })),
          status: c + 1 === totalChunks ? 'done' : 'translating',
          translatedAt: Date.now(),
        };
      }

      if (settings.autoUpdateMemory) {
        latestStory.memory = mergeStoryMemory(
          latestStory.memory,
          res.updatedSummary,
          res.newGlossary
        );
      }

      await saveStory(latestStory);
      if (onChapterUpdated) onChapterUpdated(latestStory, chapterId);

      job.completed = c + 1;
      job.percent = Math.round(((c + 1) / totalChunks) * 100);
      notify();
    }

    job.status = 'done';
    job.percent = 100;
    job.stage = `Hoàn tất dịch "${chapter.title}"!`;
    notify();
    showToast(`Hoàn tất dịch <strong>${chapter.title}</strong>!`, 'success');
  } catch (err) {
    console.error(err);
    job.status = 'error';
    job.error = err.message || 'Lỗi dịch truyện chữ.';
    job.stage = `Lỗi: ${job.error}`;
    notify();
    showToast(`Lỗi dịch "${chapter.title}": ${job.error}`, 'error', 5500);
  }
}
