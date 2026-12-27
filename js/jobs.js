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

// Queue: Translate one or multiple Manga pages sequentially (preserving story plot memory!)
export async function runMangaTranslationJob({ storyId, pageIds, onPageUpdated }) {
  const story = await getStory(storyId);
  if (!story) return;

  const targetPages = (story.pages || []).filter((p) => pageIds.includes(p.id));
  if (!targetPages.length) return;

  const job = {
    id: uid('job'),
    storyId,
    storyTitle: story.title,
    type: 'manga',
    status: 'running',
    cancelled: false,
    total: targetPages.length,
    completed: 0,
    percent: 0,
    stage: `Chuẩn bị dịch ${targetPages.length} trang...`,
    startedAt: Date.now(),
    error: null,
  };
  jobs.unshift(job);
  notify();
  showToast(`Bắt đầu dịch <strong>${story.title}</strong> (${targetPages.length} trang)...`, 'info');

  try {
    const settings = await getSettings();

    for (let i = 0; i < targetPages.length; i++) {
      if (job.cancelled) {
        job.status = 'cancelled';
        job.stage = 'Đã hủy bởi người dùng';
        notify();
        showToast(`Đã hủy tiến trình dịch "${story.title}".`, 'warning');
        return;
      }

      const freshStory = await getStory(storyId);
      const pageIdx = freshStory.pages.findIndex((p) => p.id === targetPages[i].id);
      if (pageIdx === -1) continue;

      const page = freshStory.pages[pageIdx];
      page.status = 'translating';
      await saveStory(freshStory);
      if (onPageUpdated) onPageUpdated(freshStory, page.id);

      job.stage = `Trang ${pageIdx + 1}/${freshStory.pages.length}: Đang OCR, dịch theo mạch truyện & chọn font...`;
      job.percent = Math.round(((i + 0.25) / targetPages.length) * 100);
      notify();

      // Gather previous page dialogue as immediate narrative bridge
      let recentContext = '';
      if (pageIdx > 0) {
        const prev = freshStory.pages[pageIdx - 1];
        if (prev?.bubbles?.length) {
          recentContext = prev.bubbles
            .map((b) => `${b.speaker ? b.speaker + ': ' : ''}${b.translated}`)
            .join(' | ');
        }
      }

      const result = await translateMangaPage({
        page,
        story: freshStory,
        settings,
        recentContext,
      });

      job.stage = `Trang ${pageIdx + 1}/${freshStory.pages.length}: Đang Redraw & lưu kết quả...`;
      job.percent = Math.round(((i + 0.85) / targetPages.length) * 100);
      notify();

      // Re-fetch in case user edited something while waiting
      const latestStory = await getStory(storyId);
      const latestIdx = latestStory.pages.findIndex((p) => p.id === page.id);
      if (latestIdx !== -1) {
        latestStory.pages[latestIdx] = {
          ...latestStory.pages[latestIdx],
          bubbles: result.bubbles,
          status: 'done',
          detectedLanguage: result.detectedLanguage,
          translatedAt: Date.now(),
        };

        // Sync updated page back to manga chapters array if present
        if (Array.isArray(latestStory.chapters)) {
          for (const ch of latestStory.chapters) {
            const ci = (ch.pages || []).findIndex((p) => p.id === page.id);
            if (ci !== -1) ch.pages[ci] = latestStory.pages[latestIdx];
          }
        }

        // Auto-sync strictly according to the selected exclusive storageMode ('local' OR 'drive')
        const storageMode = settings.storageMode || 'local';
        if (storageMode === 'local' && settings.autoSaveLocal !== false) {
          try {
            const hasDir = await getLocalFolderHandle(false);
            if (hasDir) {
              await savePageToLocalFolder(latestStory, latestStory.pages[latestIdx], latestIdx);
            }
          } catch (syncErr) {
            console.warn('Auto-save local skipped:', syncErr);
          }
        } else if (storageMode === 'drive' && settings.autoSyncDrive !== false && getDriveSessionStatus().connected) {
          try {
            await uploadPageToGoogleDrive(latestStory, latestStory.pages[latestIdx], latestIdx);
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
      job.percent = Math.round(((i + 1) / targetPages.length) * 100);
      notify();
    }

    job.status = 'done';
    job.percent = 100;
    job.stage = `Hoàn tất dịch & Redraw ${targetPages.length} trang!`;
    notify();
    showToast(`Hoàn tất dịch & Redraw <strong>${story.title}</strong> (${targetPages.length} trang)!`, 'success');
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
