import {
  verifyStoryMediaHealth,
  autoRelinkStoryFromFolder,
  autoRelinkStoryFromDrive,
  relinkSinglePageFromFile,
  getDriveSessionStatus,
  isLocalFolderSupported,
} from '../storage-sync.js';
import { showToast } from '../jobs.js';

function esc(s = '') {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function openRelinkModal(story, { onUpdated }) {
  const modalRoot = document.getElementById('modalRoot');
  if (!modalRoot) return;

  const close = () => {
    modalRoot.classList.add('hidden');
    modalRoot.innerHTML = '';
  };

  const render = () => {
    const pages = story.pages || [];
    const missingCount = pages.filter((p) => p.mediaStatus === 'missing' || !p.imageDataUrl).length;
    const driveStatus = getDriveSessionStatus();

    modalRoot.classList.remove('hidden');
    modalRoot.innerHTML = `
      <div class="modal-card" style="width:660px">
        <div class="row-between" style="margin-bottom:12px">
          <div>
            <h2 style="margin:0">Kiểm tra & Relink Ảnh Truyện</h2>
            <p class="muted-xs">${esc(story.title)} • ${pages.length} trang (${
      missingCount > 0 ? `<strong style="color:#fca5a5">${missingCount} ảnh bị thiếu/lỗi</strong>` : '<span style="color:#86efac">Tất cả ảnh đều hợp lệ</span>'
    })</p>
          </div>
          <button id="closeRelinkBtn" class="btn-icon">✕</button>
        </div>

        <div class="row-gap" style="margin-bottom:14px;padding:12px;border-radius:10px;background:var(--bg-card);border:1px solid var(--border)">
          <button id="scanHealthBtn" class="btn btn-sm">🔍 Kiểm tra lại tất cả ảnh</button>
          <button id="autoRelinkFolderBtn" class="btn btn-primary btn-sm" ${!isLocalFolderSupported() ? 'disabled' : ''}>
            📁 Quét thư mục máy tính để Relink tự động
          </button>
          <button id="autoRelinkDriveBtn" class="btn btn-secondary btn-sm" ${!driveStatus.connected ? 'title="Hãy kết nối Google Drive trong Cài đặt trước"' : ''}>
            ☁️ Khôi phục từ Google Drive
          </button>
        </div>

        <div class="col-gap" style="gap:8px;max-height:380px;overflow-y:auto">
          ${pages
            .map((p, idx) => {
              const isMissing = p.mediaStatus === 'missing' || !p.imageDataUrl;
              return `
              <div class="row-between" style="padding:10px 12px;border-radius:8px;background:var(--bg-card);border:1px solid ${
                isMissing ? 'rgba(239,68,68,0.45)' : 'var(--border)'
              }">
                <div class="row-gap" style="min-width:0;flex:1">
                  ${
                    !isMissing
                      ? `<img src="${p.imageDataUrl}" alt="" style="width:40px;height:52px;object-fit:cover;border-radius:5px;flex-shrink:0" />`
                      : `<div style="width:40px;height:52px;border-radius:5px;background:rgba(239,68,68,0.16);color:#fca5a5;display:grid;place-items:center;font-size:18px;flex-shrink:0">⚠️</div>`
                  }
                  <div style="min-width:0;flex:1">
                    <div class="row-gap-sm">
                      <strong style="font-size:13px">Trang ${idx + 1}: ${esc(p.name || 'Không tên')}</strong>
                      <span class="status-pill ${isMissing ? 'translating' : 'done'}" style="${
                isMissing ? 'background:rgba(239,68,68,0.2);color:#fca5a5' : ''
              }">
                        ${isMissing ? 'Mất ảnh' : 'Hợp lệ'}
                      </span>
                    </div>
                    <div class="muted-xs" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
                      ${
                        p.storage?.localRelPath
                          ? `Local: ${esc(p.storage.localRelPath)}`
                          : 'Chưa liên kết thư mục Local'
                      }
                      ${p.storage?.driveFileId ? ` • ☁️ Đã lưu trên Drive` : ''}
                    </div>
                  </div>
                </div>
                <label class="btn btn-xs ${isMissing ? 'btn-primary' : ''}" style="cursor:pointer;flex-shrink:0">
                  ${isMissing ? 'Chọn ảnh Relink' : 'Thay ảnh'}
                  <input type="file" accept="image/*" class="hidden" data-relink-file="${p.id}" />
                </label>
              </div>
            `;
            })
            .join('')}
        </div>

        <div class="row-between" style="margin-top:14px">
          <span class="muted-xs">Mẹo: Khi chọn thư mục, ứng dụng tự khớp ảnh theo tên file gốc hoặc số thứ tự trang.</span>
          <button id="doneRelinkBtn" class="btn btn-sm">Đóng</button>
        </div>
      </div>
    `;

    modalRoot.querySelector('#closeRelinkBtn')?.addEventListener('click', close);
    modalRoot.querySelector('#doneRelinkBtn')?.addEventListener('click', close);
    modalRoot.onclick = (e) => {
      if (e.target === modalRoot) close();
    };

    modalRoot.querySelector('#scanHealthBtn')?.addEventListener('click', async () => {
      const res = await verifyStoryMediaHealth(story);
      showToast(
        res.missingCount > 0
          ? `Phát hiện ${res.missingCount}/${res.total} trang bị thiếu hoặc lỗi ảnh!`
          : `Tất cả ${res.total} trang ảnh đều hợp lệ!`,
        res.missingCount > 0 ? 'warning' : 'success'
      );
      if (onUpdated) onUpdated(story);
      render();
    });

    modalRoot.querySelector('#autoRelinkFolderBtn')?.addEventListener('click', async () => {
      try {
        const res = await autoRelinkStoryFromFolder(story);
        showToast(
          `Đã Relink thành công ${res.relinked} trang!${res.stillMissing > 0 ? ` Còn ${res.stillMissing} trang chưa tìm thấy.` : ''}`,
          res.relinked > 0 ? 'success' : 'warning'
        );
        if (onUpdated) onUpdated(story);
        render();
      } catch (err) {
        if (err.name !== 'AbortError') showToast(`Lỗi Relink thư mục: ${err.message}`, 'error');
      }
    });

    modalRoot.querySelector('#autoRelinkDriveBtn')?.addEventListener('click', async () => {
      try {
        const res = await autoRelinkStoryFromDrive(story);
        showToast(
          `Đã khôi phục ${res.relinked} trang từ Google Drive!${res.stillMissing > 0 ? ` Còn ${res.stillMissing} trang chưa có trên Drive.` : ''}`,
          res.relinked > 0 ? 'success' : 'warning'
        );
        if (onUpdated) onUpdated(story);
        render();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    modalRoot.querySelectorAll('[data-relink-file]').forEach((inp) => {
      inp.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        await relinkSinglePageFromFile(story, inp.dataset.relinkFile, file);
        showToast(`Đã Relink ảnh "${file.name}" thành công!`, 'success');
        if (onUpdated) onUpdated(story);
        render();
      });
    });
  };

  render();
}
