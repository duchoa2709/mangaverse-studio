import {
  fetchAvailableGeminiModels,
  testGeminiConnection,
  DEFAULT_GEMINI_MODEL,
} from '../ai.js';
import { getSettings, saveSettings, exportAllData, importAllData } from '../db.js';
import { showToast } from '../jobs.js';
import {
  isLocalFolderSupported,
  pickLocalFolder,
  disconnectLocalFolder,
  connectGoogleDrive,
  disconnectGoogleDrive,
  getDriveSessionStatus,
  findDriveDatabaseFile,
  saveDatabaseToGoogleDrive,
  loadDatabaseFromGoogleDrive,
  cleanupDuplicateDriveFiles,
} from '../storage-sync.js';
import {
  SUPABASE_SCHEMA_SQL,
  getActiveSupabaseConfig,
  testSupabaseConnection,
  pushAllToSupabase,
  pullAllFromSupabase,
  syncNowAfterDriveConnect,
} from '../supabase-sync.js';

export async function renderSettingsView(container, { onSettingsChanged }) {
  const [settings, sbConfig] = await Promise.all([getSettings(), getActiveSupabaseConfig()]);
  const driveStatus = getDriveSessionStatus();
  const effectiveGeminiModel =
    settings.geminiModel && settings.geminiModel !== 'gemini-2.5-flash'
      ? settings.geminiModel
      : DEFAULT_GEMINI_MODEL;
  const builtinGeminiOptions = [
    { id: 'gemini-flash-latest', label: 'gemini-flash-latest (Tự động chọn Flash mới nhất — khuyên dùng)' },
    { id: 'gemini-pro-latest', label: 'gemini-pro-latest (Tự động chọn Pro mới nhất — dịch sâu)' },
  ];
  const hasCustomGeminiModel = !builtinGeminiOptions.some((o) => o.id === effectiveGeminiModel);

  container.innerHTML = `
    <div style="max-width:760px;margin:0 auto" class="col-gap">
      <div>
        <h1 style="margin:0 0 6px;font-size:22px">Cài đặt AI & Dữ liệu</h1>
        <p class="muted" style="margin:0">Chọn nhà cung cấp AI linh hoạt (Gemini API hoặc OpenAI API) để nhận diện chữ (OCR), dịch theo mạch truyện và tự động chọn font chữ phù hợp.</p>
      </div>

      <div class="panel col-gap">
        <h3 style="margin:0">1. Nhà cung cấp AI dịch thuật & OCR</h3>

        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px">
          <button type="button" class="font-option ${settings.provider === 'demo' ? 'active' : ''}" data-prov="demo" style="padding:12px">
            <span class="sample" style="font-size:14px;font-weight:700">Chế độ Demo</span>
            <span class="meta">Thử nghiệm miễn phí ngay, không cần API key</span>
          </button>
          <button type="button" class="font-option ${settings.provider === 'gemini' ? 'active' : ''}" data-prov="gemini" style="padding:12px">
            <span class="sample" style="font-size:14px;font-weight:700">Google Gemini API</span>
            <span class="meta">Định vị bong bóng manga & dịch tiếng Việt rất chuẩn</span>
          </button>
          <button type="button" class="font-option ${settings.provider === 'openai' ? 'active' : ''}" data-prov="openai" style="padding:12px">
            <span class="sample" style="font-size:14px;font-weight:700">OpenAI API</span>
            <span class="meta">Hỗ trợ GPT-4o / GPT-4o-mini đa ngôn ngữ</span>
          </button>
        </div>

        <div id="geminiFields" class="col-gap ${settings.provider !== 'gemini' ? 'hidden' : ''}">
          <div class="field">
            <label>Gemini API Key (Lưu cục bộ trên trình duyệt — lấy key tại <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener" style="color:var(--secondary)">Google AI Studio</a>)</label>
            <input id="geminiKeyInput" type="password" class="input" value="${settings.geminiApiKey || ''}" placeholder="AIzaSy..." />
          </div>
          <div class="muted-xs" style="padding:8px 10px;border-radius:8px;background:rgba(99,102,241,0.08);border:1px solid rgba(99,102,241,0.25)">
            ℹ️ <strong>Lưu ý về gói Gemini Pro:</strong> Gói thuê bao <strong>Google AI Pro</strong> trên web <em>gemini.google.com</em> tách biệt với <strong>Gemini API Key</strong>. Bạn vẫn có thể tạo API Key miễn phí (hoặc bật thanh toán Pay-as-you-go để có hạn mức cao hơn) tại <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener" style="color:var(--secondary)">aistudio.google.com/apikey</a> rồi dán vào ô trên.
          </div>
          <div class="field">
            <label>Model Gemini</label>
            <select id="geminiModelSelect" class="select">
              ${builtinGeminiOptions
                .map(
                  (o) =>
                    `<option value="${o.id}" ${effectiveGeminiModel === o.id ? 'selected' : ''}>${o.label}</option>`
                )
                .join('')}
              ${
                hasCustomGeminiModel
                  ? `<option value="${effectiveGeminiModel}" selected>${effectiveGeminiModel}</option>`
                  : ''
              }
            </select>
          </div>
          <div class="row-gap-sm" style="flex-wrap:wrap">
            <button type="button" id="testGeminiBtn" class="btn btn-secondary btn-sm">Kiểm tra kết nối Gemini</button>
            <button type="button" id="loadGeminiModelsBtn" class="btn btn-sm">🔄 Tải danh sách model từ Key</button>
          </div>
        </div>

        <div id="openaiFields" class="col-gap ${settings.provider !== 'openai' ? 'hidden' : ''}">
          <div class="field">
            <label>OpenAI API Key (Lưu cục bộ trên trình duyệt của bạn)</label>
            <input id="openaiKeyInput" type="password" class="input" value="${settings.openaiApiKey || ''}" placeholder="sk-..." />
          </div>
          <div class="field">
            <label>Model OpenAI</label>
            <select id="openaiModelSelect" class="select">
              <option value="gpt-4o-mini" ${settings.openaiModel === 'gpt-4o-mini' ? 'selected' : ''}>gpt-4o-mini (Nhanh & tiết kiệm)</option>
              <option value="gpt-4o" ${settings.openaiModel === 'gpt-4o' ? 'selected' : ''}>gpt-4o (OCR & dịch chất lượng cao)</option>
            </select>
          </div>
        </div>

        <label class="row-gap" style="cursor:pointer">
          <input id="autoMemCheck" type="checkbox" ${settings.autoUpdateMemory ? 'checked' : ''} />
          <span>Tự động cập nhật Tóm tắt cốt truyện & Từ điển nhân vật sau mỗi trang/chương dịch</span>
        </label>

        <div>
          <button id="saveSettingsBtn" class="btn btn-primary">Lưu cấu hình AI</button>
        </div>
      </div>

      <div class="panel col-gap">
        <h3 style="margin:0">2. Chế độ Lưu trữ & Tự động Đồng bộ (Chọn 1 trong 2)</h3>
        <p class="muted-xs">Chọn duy nhất 1 nơi lưu trữ chính. Khi bạn bấm <strong>"💾 Lưu hoàn thành & Đồng bộ"</strong> hoặc sau khi dịch xong, dữ liệu sẽ tự động đồng bộ về đúng nơi đã chọn.</p>

        <!-- Exclusive 1-of-2 Storage Mode Selector -->
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <button type="button" class="font-option ${(settings.storageMode || 'local') === 'local' ? 'active' : ''}" data-smode="local" style="padding:12px">
            <span class="sample" style="font-size:14px;font-weight:700">📁 Lưu Thư mục Local (Máy tính)</span>
            <span class="meta">Lưu ảnh gốc, ảnh đã dịch PNG & manifest vào thư mục trên ổ cứng</span>
          </button>
          <button type="button" class="font-option ${settings.storageMode === 'drive' ? 'active' : ''}" data-smode="drive" style="padding:12px">
            <span class="sample" style="font-size:14px;font-weight:700">☁️ Lưu & Đồng bộ Google Drive</span>
            <span class="meta">Tự động đồng bộ toàn bộ Database & ảnh đã dịch dùng chung mọi trình duyệt</span>
          </button>
        </div>

        <!-- Local Folder Panel (shown only when storageMode === 'local') -->
        <div id="localStoragePanel" class="col-gap ${(settings.storageMode || 'local') !== 'local' ? 'hidden' : ''}" style="padding:14px;border-radius:10px;background:var(--bg-card);border:1px solid var(--border)">
          <div class="row-between">
            <div>
              <strong style="font-size:13.5px">📁 Thư mục cục bộ trên máy tính</strong>
              <div class="muted-xs" id="localFolderStatusText">
                ${
                  settings.localFolderName
                    ? `Đang liên kết thư mục: <strong style="color:#86efac">${settings.localFolderName}</strong>`
                    : 'Chưa chọn thư mục lưu trên máy tính'
                }
              </div>
            </div>
            <div class="row-gap-sm">
              <button type="button" id="pickLocalFolderBtn" class="btn btn-secondary btn-sm" ${!isLocalFolderSupported() ? 'disabled' : ''}>
                ${settings.localFolderName ? 'Đổi thư mục' : 'Chọn thư mục trên máy'}
              </button>
              ${
                settings.localFolderName
                  ? `<button type="button" id="disconnectLocalBtn" class="btn btn-ghost btn-xs">Ngắt liên kết</button>`
                  : ''
              }
            </div>
          </div>
          <label class="row-gap" style="cursor:pointer;font-size:13px">
            <input id="autoSaveLocalCheck" type="checkbox" ${settings.autoSaveLocal !== false ? 'checked' : ''} />
            <span>Tự động lưu ảnh đã dịch (PNG) vào thư mục máy tính sau khi dịch xong</span>
          </label>
          <div>
            <button type="button" id="saveLocalModeBtn" class="btn btn-primary btn-sm">Lưu chế độ Local</button>
          </div>
        </div>

        <!-- Google Drive Panel (shown only when storageMode === 'drive') -->
        <div id="driveStoragePanel" class="col-gap ${settings.storageMode !== 'drive' ? 'hidden' : ''}" style="padding:14px;border-radius:10px;background:var(--bg-card);border:1px solid var(--border)">
          <div class="row-between">
            <div>
              <strong style="font-size:13.5px">☁️ Google Drive (Cloud Database dùng chung mọi trình duyệt)</strong>
              <div class="muted-xs">
                ${
                  driveStatus.connected
                    ? `<span style="color:#86efac">Đã kết nối: ${driveStatus.userEmail}</span>`
                    : 'Kết nối Google Drive để tự động đồng bộ toàn bộ truyện, ảnh, bình luận, tài khoản và tiến độ đọc.'
                }
                ${
                  settings.lastDriveDbSyncAt
                    ? ` • Đồng bộ gần nhất: ${new Date(settings.lastDriveDbSyncAt).toLocaleString('vi-VN')}`
                    : ''
                }
              </div>
            </div>
            <div class="row-gap-sm">
              ${
                driveStatus.connected
                  ? `<button type="button" id="disconnectDriveBtn" class="btn btn-danger btn-sm">Ngắt Google Drive</button>`
                  : `<button type="button" id="connectDriveBtn" class="btn btn-primary btn-sm">Kết nối Google Drive</button>`
              }
            </div>
          </div>

          <div style="display:grid;grid-template-columns:2fr 1fr;gap:10px">
            <div class="field">
              <label>Google OAuth Client ID (Web Application)</label>
              <input id="googleClientIdInput" class="input" value="${settings.googleClientId || ''}" placeholder="1234567890-xxxx.apps.googleusercontent.com" />
            </div>
            <div class="field">
              <label>Tên thư mục trên Drive</label>
              <input id="googleFolderNameInput" class="input" value="${settings.googleDriveFolderName || 'MangaVerse Studio'}" placeholder="MangaVerse Studio" />
            </div>
          </div>

          <div class="muted-xs">
            Hướng dẫn nhanh: Tạo OAuth Client ID (Web) trên <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener" style="color:var(--secondary)">Google Cloud Console</a>, bật Google Drive API và thêm <code>${window.location.origin}</code> vào mục Authorized JavaScript origins.
          </div>

          <label class="row-gap" style="cursor:pointer;font-size:13px">
            <input id="autoSyncDriveDbCheck" type="checkbox" ${settings.autoSyncDriveDb !== false ? 'checked' : ''} />
            <span><strong>Tự động đồng bộ toàn bộ Database (<code>mangaverse-db.json</code>) lên Google Drive</strong></span>
          </label>

          <label class="row-gap" style="cursor:pointer;font-size:13px">
            <input id="autoSyncDriveCheck" type="checkbox" ${settings.autoSyncDrive !== false ? 'checked' : ''} />
            <span>Tự động tải ảnh đã dịch (PNG) lên thư mục truyện trên Google Drive</span>
          </label>

          <div class="row-gap">
            <button type="button" id="saveStorageSettingsBtn" class="btn btn-secondary btn-sm">Lưu cấu hình Drive</button>
            <button type="button" id="pushDriveDbBtn" class="btn btn-primary btn-sm" ${!driveStatus.connected ? 'disabled title="Hãy kết nối Google Drive trước"' : ''}>⬆️ Lưu Database lên Drive ngay</button>
            <button type="button" id="pullDriveDbBtn" class="btn btn-sm" ${!driveStatus.connected ? 'disabled title="Hãy kết nối Google Drive trước"' : ''}>⬇️ Tải Database từ Drive về máy này</button>
            <button type="button" id="cleanupDriveDupBtn" class="btn btn-sm" ${!driveStatus.connected ? 'disabled title="Hãy kết nối Google Drive trước"' : ''}>🧹 Dọn file trùng trên Drive</button>
          </div>
        </div>
      </div>

      <div class="panel col-gap">
        <div class="row-between">
          <div>
            <h3 style="margin:0">3. 🟢 Supabase Database (Kết hợp lưu ảnh trên Google Drive)</h3>
            <p class="muted-xs">✅ Tự động đồng bộ 2 chiều theo thời gian thực khi có bất kỳ thay đổi nào (truyện, chương, bản dịch, tài khoản, phân quyền, thể loại, bình luận) — không cần bấm thủ công.</p>
          </div>
          <span class="status-pill ${sbConfig.configured ? 'done' : 'pending'}">
            ${sbConfig.configured ? 'Đã cấu hình' : 'Chưa kết nối'}
          </span>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div class="field">
            <label>Supabase Project URL</label>
            <input id="sbUrlInput" class="input" value="${settings.supabaseUrl || sbConfig.url || ''}" placeholder="https://xxxxxxxx.supabase.co" />
          </div>
          <div class="field">
            <label>Supabase Anon Key (Public)</label>
            <input id="sbKeyInput" type="password" class="input" value="${settings.supabaseAnonKey || sbConfig.anonKey || ''}" placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6..." />
          </div>
        </div>

        <label class="row-gap" style="cursor:pointer;font-size:13px">
          <input id="autoSyncSbCheck" type="checkbox" ${settings.autoSyncSupabase !== false ? 'checked' : ''} />
          <span>Tự động đồng bộ 2 chiều với Supabase (và tự đẩy ảnh nặng sang Google Drive khi đã kết nối Drive)</span>
        </label>

        ${
          settings.lastSupabaseSyncAt
            ? `<div class="muted-xs">Đồng bộ Supabase gần nhất: ${new Date(settings.lastSupabaseSyncAt).toLocaleString('vi-VN')}</div>`
            : ''
        }

        <div class="row-gap">
          <button type="button" id="copySbSqlBtn" class="btn btn-xs">📋 Copy mã SQL tạo bảng</button>
          <button type="button" id="testSbBtn" class="btn btn-secondary btn-sm">Kiểm tra kết nối</button>
          <button type="button" id="saveSbBtn" class="btn btn-primary btn-sm">Lưu cấu hình Supabase</button>
          <button type="button" id="pushSbBtn" class="btn btn-sm" ${!sbConfig.configured ? 'disabled' : ''}>⬆️ Đẩy dữ liệu lên Supabase</button>
          <button type="button" id="pullSbBtn" class="btn btn-sm" ${!sbConfig.configured ? 'disabled' : ''}>⬇️ Tải từ Supabase về</button>
        </div>

        <div class="muted-xs">
          Bước tạo bảng: Mở <strong>Supabase Dashboard → SQL Editor → New Query</strong>, dán mã từ nút <strong>📋 Copy mã SQL tạo bảng</strong> (hoặc file <code>supabase-schema.sql</code>) rồi bấm <strong>Run</strong>.
        </div>
      </div>

      <div class="panel col-gap">
        <h3 style="margin:0">4. Sao lưu & Khôi phục Thư viện cục bộ</h3>
        <p class="muted-xs">Toàn bộ truyện, ảnh manga, bản dịch, tiến độ đọc và bộ nhớ cốt truyện được lưu an toàn trong trình duyệt (IndexedDB). Bạn có thể xuất file JSON để chuyển sang máy khác.</p>
        <div class="row-gap">
          <button id="exportBackupBtn" class="btn btn-secondary">Xuất file sao lưu (.json)</button>
          <label class="btn" style="cursor:pointer">
            Nhập file sao lưu (.json)
            <input id="importBackupInput" type="file" accept=".json" class="hidden" />
          </label>
        </div>
      </div>
    </div>
  `;

  let selectedProvider = settings.provider;

  container.querySelectorAll('[data-prov]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedProvider = btn.dataset.prov;
      container.querySelectorAll('[data-prov]').forEach((b) => b.classList.toggle('active', b === btn));
      container.querySelector('#geminiFields').classList.toggle('hidden', selectedProvider !== 'gemini');
      container.querySelector('#openaiFields').classList.toggle('hidden', selectedProvider !== 'openai');
    });
  });

  const populateGeminiModelSelect = (models, preferredId) => {
    const sel = container.querySelector('#geminiModelSelect');
    if (!sel) return;
    const seen = new Set();
    const opts = [];
    const addOpt = (id, label) => {
      if (!id || seen.has(id)) return;
      seen.add(id);
      opts.push({ id, label });
    };
    addOpt('gemini-flash-latest', 'gemini-flash-latest (Tự động chọn Flash mới nhất — khuyên dùng)');
    addOpt('gemini-pro-latest', 'gemini-pro-latest (Tự động chọn Pro mới nhất — dịch sâu)');
    for (const m of models || []) {
      addOpt(m.id, m.displayName && m.displayName !== m.id ? `${m.id} — ${m.displayName}` : m.id);
    }
    const targetVal = seen.has(preferredId) ? preferredId : DEFAULT_GEMINI_MODEL;
    sel.innerHTML = opts
      .map(
        (o) =>
          `<option value="${o.id.replace(/"/g, '&quot;')}" ${o.id === targetVal ? 'selected' : ''}>${o.label
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')}</option>`
      )
      .join('');
  };

  if (settings.geminiApiKey) {
    fetchAvailableGeminiModels(settings.geminiApiKey)
      .then((models) => {
        if (models.length) {
          const sel = container.querySelector('#geminiModelSelect');
          populateGeminiModelSelect(models, sel?.value || effectiveGeminiModel);
        }
      })
      .catch(() => {});
  }

  container.querySelector('#loadGeminiModelsBtn')?.addEventListener('click', async (e) => {
    const key = container.querySelector('#geminiKeyInput').value.trim();
    if (!key) {
      showToast('Hãy nhập Gemini API Key trước khi tải danh sách model.', 'warning');
      return;
    }
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Đang tải model...';
    try {
      const models = await fetchAvailableGeminiModels(key);
      const currentVal = container.querySelector('#geminiModelSelect')?.value || DEFAULT_GEMINI_MODEL;
      populateGeminiModelSelect(models, currentVal);
      showToast(`Đã tải ${models.length} model Gemini khả dụng cho API Key của bạn!`, 'success', 4000);
    } catch (err) {
      showToast(`Không tải được danh sách model: ${err.message}`, 'error', 5500);
    } finally {
      btn.disabled = false;
      btn.textContent = '🔄 Tải danh sách model từ Key';
    }
  });

  container.querySelector('#testGeminiBtn')?.addEventListener('click', async (e) => {
    const key = container.querySelector('#geminiKeyInput').value.trim();
    const model = container.querySelector('#geminiModelSelect').value || DEFAULT_GEMINI_MODEL;
    if (!key) {
      showToast('Hãy nhập Gemini API Key trước khi kiểm tra.', 'warning');
      return;
    }
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Đang kiểm tra...';
    try {
      const res = await testGeminiConnection(key, model);
      populateGeminiModelSelect(res.models, res.model);
      selectedProvider = 'gemini';
      const next = await saveSettings({
        provider: 'gemini',
        geminiApiKey: key,
        geminiModel: res.model,
      });
      if (onSettingsChanged) onSettingsChanged(next);
      showToast(
        res.autoSwitched
          ? `Model cũ (${model}) không khả dụng cho key này — đã tự chuyển sang ${res.model} và lưu thành công!`
          : `Kết nối Gemini (${res.model}) thành công và đã tự động lưu cấu hình!`,
        'success',
        5000
      );
    } catch (err) {
      showToast(`Kết nối thất bại: ${err.message}`, 'error', 6500);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Kiểm tra kết nối Gemini';
    }
  });

  container.querySelector('#saveSettingsBtn')?.addEventListener('click', async () => {
    const next = await saveSettings({
      provider: selectedProvider,
      geminiApiKey: container.querySelector('#geminiKeyInput').value.trim(),
      geminiModel: container.querySelector('#geminiModelSelect').value,
      openaiApiKey: container.querySelector('#openaiKeyInput').value.trim(),
      openaiModel: container.querySelector('#openaiModelSelect').value,
      autoUpdateMemory: container.querySelector('#autoMemCheck').checked,
    });
    showToast('Đã lưu cài đặt AI!', 'success');
    if (onSettingsChanged) onSettingsChanged(next);
  });

  let selectedStorageMode = settings.storageMode || 'local';

  container.querySelectorAll('[data-smode]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      selectedStorageMode = btn.getAttribute('data-smode');
      container.querySelectorAll('[data-smode]').forEach((b) => b.classList.toggle('active', b === btn));
      container.querySelector('#localStoragePanel')?.classList.toggle('hidden', selectedStorageMode !== 'local');
      container.querySelector('#driveStoragePanel')?.classList.toggle('hidden', selectedStorageMode !== 'drive');
      await saveSettings({ storageMode: selectedStorageMode });
      showToast(
        selectedStorageMode === 'drive'
          ? 'Đã chuyển sang chế độ lưu & đồng bộ Google Drive.'
          : 'Đã chuyển sang chế độ lưu Thư mục Local trên máy.',
        'info'
      );
    });
  });

  container.querySelector('#saveLocalModeBtn')?.addEventListener('click', async () => {
    await saveSettings({
      storageMode: 'local',
      autoSaveLocal: container.querySelector('#autoSaveLocalCheck').checked,
    });
    showToast('Đã lưu chế độ lưu Thư mục Local!', 'success');
  });

  container.querySelector('#pickLocalFolderBtn')?.addEventListener('click', async () => {
    try {
      const handle = await pickLocalFolder();
      await saveSettings({ storageMode: 'local', autoSaveLocal: true });
      showToast(`Đã liên kết thư mục cục bộ: <strong>${handle.name}</strong>`, 'success');
      renderSettingsView(container, { onSettingsChanged });
    } catch (err) {
      if (err.name !== 'AbortError') showToast(err.message, 'error');
    }
  });

  container.querySelector('#disconnectLocalBtn')?.addEventListener('click', async () => {
    await disconnectLocalFolder();
    showToast('Đã ngắt liên kết thư mục cục bộ.', 'info');
    renderSettingsView(container, { onSettingsChanged });
  });

  container.querySelector('#saveStorageSettingsBtn')?.addEventListener('click', async () => {
    await saveSettings({
      storageMode: selectedStorageMode,
      autoSaveLocal: container.querySelector('#autoSaveLocalCheck').checked,
      googleClientId: container.querySelector('#googleClientIdInput').value.trim(),
      googleDriveFolderName: container.querySelector('#googleFolderNameInput').value.trim() || 'MangaVerse Studio',
      autoSyncDriveDb: container.querySelector('#autoSyncDriveDbCheck').checked,
      autoSyncDrive: container.querySelector('#autoSyncDriveCheck').checked,
    });
    showToast('Đã lưu cấu hình đồng bộ Google Drive!', 'success');
  });

  container.querySelector('#connectDriveBtn')?.addEventListener('click', async () => {
    const clientId = container.querySelector('#googleClientIdInput').value.trim();
    const folderName = container.querySelector('#googleFolderNameInput').value.trim() || 'MangaVerse Studio';
    await saveSettings({ googleClientId: clientId, googleDriveFolderName: folderName }, { silent: true });
    try {
      const status = await connectGoogleDrive(clientId);
      showToast(`Kết nối Google Drive thành công (${status.userEmail})!`, 'success');

      const latestSbCfg = await getActiveSupabaseConfig();
      if (latestSbCfg.configured) {
        await syncNowAfterDriveConnect();
        showToast('Đã tự động đẩy ảnh sang Google Drive, dọn file trùng và đồng bộ Supabase!', 'success', 4500);
      } else {
        // Drive-only mode: check if an existing cloud database file exists on Google Drive
        const existingDb = await findDriveDatabaseFile();
        if (existingDb) {
          if (
            confirm(
              `Tìm thấy bản Database đã lưu trên Google Drive (${existingDb.name}). Bạn có muốn tải toàn bộ dữ liệu từ Google Drive về trình duyệt này ngay không?`
            )
          ) {
            const res = await loadDatabaseFromGoogleDrive({ replaceLocal: true });
            showToast(`Đã khôi phục ${res.storiesCount} truyện & toàn bộ cấu hình từ Google Drive!`, 'success', 4500);
            window.dispatchEvent(new CustomEvent('mangaverse-auth-changed'));
          }
        } else {
          // First time connecting on this Drive -> push initial DB backup
          await saveDatabaseToGoogleDrive();
          showToast('Đã tạo bản lưu Database đầu tiên trên Google Drive!', 'info');
        }
      }

      renderSettingsView(container, { onSettingsChanged });
    } catch (err) {
      showToast(`Lỗi kết nối Google Drive: ${err.message}`, 'error', 5500);
    }
  });

  container.querySelector('#pushDriveDbBtn')?.addEventListener('click', async (e) => {
    const btn = e.target;
    btn.disabled = true;
    btn.textContent = 'Đang đồng bộ lên Drive...';
    try {
      const res = await saveDatabaseToGoogleDrive();
      showToast(`Đã lưu toàn bộ Database (${res.storiesCount} truyện) lên Google Drive!`, 'success');
      renderSettingsView(container, { onSettingsChanged });
    } catch (err) {
      showToast(`Lỗi đẩy Database lên Drive: ${err.message}`, 'error', 5000);
      btn.disabled = false;
      btn.textContent = '⬆️ Lưu Database lên Drive ngay';
    }
  });

  container.querySelector('#pullDriveDbBtn')?.addEventListener('click', async (e) => {
    if (!confirm('Tải Database từ Google Drive sẽ cập nhật dữ liệu trên trình duyệt này theo bản trên Google Drive. Tiếp tục?')) {
      return;
    }
    const btn = e.target;
    btn.disabled = true;
    btn.textContent = 'Đang tải từ Drive...';
    try {
      const res = await loadDatabaseFromGoogleDrive({ replaceLocal: true });
      if (!res.found) {
        showToast('Chưa tìm thấy file mangaverse-db.json trên Google Drive.', 'warning');
      } else {
        showToast(`Đã tải về thành công ${res.storiesCount} truyện & toàn bộ dữ liệu từ Google Drive!`, 'success', 4500);
        window.dispatchEvent(new CustomEvent('mangaverse-auth-changed'));
      }
      renderSettingsView(container, { onSettingsChanged });
    } catch (err) {
      showToast(`Lỗi tải Database từ Drive: ${err.message}`, 'error', 5000);
      btn.disabled = false;
      btn.textContent = '⬇️ Tải Database từ Drive về máy này';
    }
  });

  container.querySelector('#disconnectDriveBtn')?.addEventListener('click', () => {
    disconnectGoogleDrive();
    showToast('Đã ngắt kết nối Google Drive.', 'info');
    renderSettingsView(container, { onSettingsChanged });
  });

  container.querySelector('#cleanupDriveDupBtn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Đang dọn file trùng...';
    try {
      const res = await cleanupDuplicateDriveFiles();
      if (res.trashedCount > 0) {
        showToast(
          `Đã chuyển ${res.trashedCount} file trùng lặp trên Google Drive vào Thùng rác (quét ${res.foldersScanned} thư mục), giữ nguyên toàn bộ ảnh đang dùng!`,
          'success',
          5500
        );
      } else {
        showToast('Google Drive đã gọn gàng, không có file trùng lặp nào!', 'success');
      }
    } catch (err) {
      showToast(`Lỗi dọn file trùng: ${err.message}`, 'error', 5500);
    } finally {
      btn.disabled = false;
      btn.textContent = '🧹 Dọn file trùng trên Drive';
    }
  });

  // Supabase DB handlers
  container.querySelector('#copySbSqlBtn')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(SUPABASE_SCHEMA_SQL);
      showToast('Đã copy mã SQL! Hãy dán vào Supabase SQL Editor và bấm Run.', 'success', 4500);
    } catch {
      showToast('Bạn có thể mở file supabase-schema.sql trong thư mục dự án để copy.', 'info');
    }
  });

  container.querySelector('#testSbBtn')?.addEventListener('click', async (e) => {
    const url = container.querySelector('#sbUrlInput').value.trim();
    const key = container.querySelector('#sbKeyInput').value.trim();
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Đang kiểm tra...';
    try {
      await testSupabaseConnection(url, key);
      showToast('Kết nối Supabase thành công và đã tìm thấy 2 bảng mv_stories & mv_kv_settings!', 'success', 4500);
    } catch (err) {
      showToast(`Kết nối Supabase thất bại: ${err.message}`, 'error', 5500);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Kiểm tra kết nối';
    }
  });

  container.querySelector('#saveSbBtn')?.addEventListener('click', async () => {
    const cleanUrl = container.querySelector('#sbUrlInput').value.trim().replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '');
    const cleanKey = container.querySelector('#sbKeyInput').value.trim();
    const autoSync = container.querySelector('#autoSyncSbCheck').checked;
    await saveSettings(
      {
        supabaseUrl: cleanUrl,
        supabaseAnonKey: cleanKey,
        autoSyncSupabase: autoSync,
      },
      { silent: true }
    );
    if (cleanUrl && cleanKey && autoSync) {
      try {
        await pullAllFromSupabase({ replaceStories: true });
        await pushAllToSupabase({ offloadToDrive: getDriveSessionStatus().connected });
        showToast('Đã lưu cấu hình & tự động đồng bộ 2 chiều với Supabase!', 'success', 4500);
        window.dispatchEvent(new CustomEvent('mangaverse-auth-changed'));
      } catch (err) {
        showToast(`Đã lưu cấu hình, nhưng đồng bộ ngay gặp lỗi: ${err.message}`, 'warning', 5500);
      }
    } else {
      showToast('Đã lưu cấu hình Supabase Database!', 'success');
    }
    renderSettingsView(container, { onSettingsChanged });
  });

  container.querySelector('#pushSbBtn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Đang đẩy lên Supabase...';
    try {
      const res = await pushAllToSupabase({ offloadToDrive: getDriveSessionStatus().connected });
      showToast(
        `Đã đồng bộ ${res.storiesCount} truyện & ${res.usersCount || 0} tài khoản lên Supabase${
          res.driveImagesUploaded > 0 ? ` (tự đẩy ${res.driveImagesUploaded} ảnh sang Google Drive)` : ''
        }${res.deletedCount > 0 ? `, xóa ${res.deletedCount} truyện đã bị xóa` : ''}!${
          res.driveConnected ? '' : ' Lưu ý: Google Drive chưa kết nối nên ảnh được lưu thẳng trong Supabase (tốn dung lượng 500MB).'
        }`,
        'success',
        6000
      );
      renderSettingsView(container, { onSettingsChanged });
    } catch (err) {
      showToast(`Lỗi đẩy lên Supabase: ${err.message}`, 'error', 5500);
      btn.disabled = false;
      btn.textContent = '⬆️ Đẩy dữ liệu lên Supabase';
    }
  });

  container.querySelector('#pullSbBtn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Đang tải từ Supabase...';
    try {
      const res = await pullAllFromSupabase({ replaceStories: true });
      if (res.empty) {
        showToast('Supabase hiện chưa có dữ liệu truyện nào.', 'info');
      } else {
        showToast(`Đã tải ${res.storiesCount} truyện & cấu hình mới nhất từ Supabase!`, 'success', 4500);
        window.dispatchEvent(new CustomEvent('mangaverse-auth-changed'));
      }
      renderSettingsView(container, { onSettingsChanged });
    } catch (err) {
      showToast(`Lỗi tải từ Supabase: ${err.message}`, 'error', 5500);
      btn.disabled = false;
      btn.textContent = '⬇️ Tải từ Supabase về';
    }
  });

  container.querySelector('#exportBackupBtn')?.addEventListener('click', async () => {
    const data = await exportAllData();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mangaverse-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Đã tải xuống file sao lưu thư viện!', 'success');
  });

  container.querySelector('#importBackupInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const json = JSON.parse(await file.text());
      const count = await importAllData(json);
      showToast(`Đã khôi phục thành công ${count} bộ truyện!`, 'success');
    } catch (err) {
      showToast(`Lỗi nhập sao lưu: ${err.message}`, 'error');
    }
  });
}
