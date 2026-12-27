import { uid, saveStory } from '../db.js';
import { TRANSLATION_TONES } from '../fonts.js';
import { showToast } from '../jobs.js';

function esc(s = '') {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function renderStoryMemoryPanel(container, story, { onStoryUpdated }) {
  const mem = story.memory || { summary: '', glossary: [], notes: '' };

  container.innerHTML = `
    <div class="col-gap">
      <div>
        <strong style="font-size:13.5px">Bộ nhớ Cốt truyện & Xưng hô</strong>
        <p class="muted-xs">AI sẽ đọc phần này trước khi dịch mỗi trang/chương để đảm bảo sát nghĩa, đúng tên riêng và liền mạch câu chuyện.</p>
      </div>

      <div class="field">
        <label>Phong cách dịch</label>
        <select id="memToneSelect" class="select">
          ${TRANSLATION_TONES.map(
            (t) => `<option value="${t.id}" ${story.tone === t.id ? 'selected' : ''}>${t.label}</option>`
          ).join('')}
        </select>
      </div>

      <div class="field">
        <label>Tóm tắt mạch cốt truyện đang diễn ra</label>
        <textarea id="memSummaryInput" class="textarea" rows="4" placeholder="Tự động cập nhật sau mỗi trang/chương hoặc bạn tự chỉnh sửa...">${esc(mem.summary)}</textarea>
      </div>

      <div class="field">
        <label>Ghi chú giọng văn / ngữ cảnh riêng</label>
        <textarea id="memNotesInput" class="textarea" rows="2" placeholder="VD: Nhân vật A luôn nói chuyện lạnh lùng, gọi B bằng 'ngươi'...">${esc(mem.notes)}</textarea>
      </div>

      <button id="saveMemBtn" class="btn btn-primary btn-sm">Lưu mạch truyện</button>

      <hr style="border:none;border-top:1px solid var(--border);margin:2px 0" />

      <div>
        <div class="row-between" style="margin-bottom:8px">
          <strong style="font-size:13px">Nhân vật & Thuật ngữ (${(mem.glossary || []).length})</strong>
        </div>

        <div class="col-gap" style="gap:7px;margin-bottom:10px">
          ${
            (mem.glossary || []).length === 0
              ? `<div class="muted-xs">Chưa có thuật ngữ nào. AI sẽ tự động bổ sung khi dịch hoặc bạn có thể thêm thủ công bên dưới.</div>`
              : (mem.glossary || [])
                  .map(
                    (g) => `
                  <div class="bubble-list-item" style="cursor:default">
                    <div class="row-between" style="flex-wrap:nowrap;align-items:flex-start">
                      <strong style="word-break:break-word;flex:1">${esc(g.source)} → ${esc(g.target)}</strong>
                      <button class="btn btn-ghost btn-xs" style="flex-shrink:0" data-del-gl="${g.id}">✕</button>
                    </div>
                    ${g.pronouns ? `<div class="muted-xs">Xưng hô: ${esc(g.pronouns)}</div>` : ''}
                    ${g.note ? `<div class="muted-xs">${esc(g.note)}</div>` : ''}
                  </div>
                `
                  )
                  .join('')
          }
        </div>

        <div class="col-gap" style="gap:6px;padding:10px;border-radius:10px;background:var(--bg-card);border:1px solid var(--border)">
          <div class="muted-xs" style="font-weight:600;color:var(--text)">+ Thêm nhân vật / thuật ngữ</div>
          <input id="glSource" class="input" placeholder="Tên gốc (VD: レン, Sensei)" />
          <input id="glTarget" class="input" placeholder="Tên tiếng Việt (VD: Ren, Thầy)" />
          <input id="glPronouns" class="input" placeholder="Xưng hô (VD: tôi/cậu, anh/em)" />
          <button id="addGlBtn" class="btn btn-secondary btn-sm">Thêm vào từ điển</button>
        </div>
      </div>
    </div>
  `;

  container.querySelector('#saveMemBtn')?.addEventListener('click', async () => {
    story.tone = container.querySelector('#memToneSelect').value;
    story.memory = {
      ...(story.memory || { glossary: [] }),
      summary: container.querySelector('#memSummaryInput').value.trim(),
      notes: container.querySelector('#memNotesInput').value.trim(),
    };
    const saved = await saveStory(story);
    showToast('Đã lưu Bộ nhớ cốt truyện!', 'success');
    if (onStoryUpdated) onStoryUpdated(saved);
  });

  container.querySelector('#addGlBtn')?.addEventListener('click', async () => {
    const source = container.querySelector('#glSource').value.trim();
    const target = container.querySelector('#glTarget').value.trim();
    const pronouns = container.querySelector('#glPronouns').value.trim();
    if (!source || !target) {
      showToast('Hãy nhập cả Tên gốc và Tên tiếng Việt.', 'warning');
      return;
    }
    story.memory = story.memory || { summary: '', glossary: [], notes: '' };
    story.memory.glossary = story.memory.glossary || [];
    story.memory.glossary.push({ id: uid('gl'), source, target, pronouns, note: '' });
    const saved = await saveStory(story);
    showToast(`Đã thêm "${source} → ${target}"`, 'success');
    renderStoryMemoryPanel(container, saved, { onStoryUpdated });
    if (onStoryUpdated) onStoryUpdated(saved);
  });

  container.querySelectorAll('[data-del-gl]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.delGl;
      story.memory.glossary = (story.memory.glossary || []).filter((g) => g.id !== id);
      const saved = await saveStory(story);
      renderStoryMemoryPanel(container, saved, { onStoryUpdated });
      if (onStoryUpdated) onStoryUpdated(saved);
    });
  });
}
