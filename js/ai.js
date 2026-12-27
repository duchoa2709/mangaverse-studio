import { matchFontForStyle, TRANSLATION_TONES } from './fonts.js';
import { uid, saveSettings } from './db.js';
import {
  extractDriveFileId,
  downloadDriveFileAsDataUrl,
  getDriveSessionStatus,
  blobToDataUrl,
} from './storage-sync.js';

export const DEFAULT_GEMINI_MODEL = 'gemini-flash-latest';
const DEPRECATED_MODELS = new Set(['gemini-2.0-flash', 'gemini-2.5-flash', 'gemini-2.5-pro']);
const EXCLUDED_MODEL_RE = /(embedding|aqa|imagen|veo|tts|audio|robotics|computer-use|live|native-audio|bisociative)/i;

function geminiModelRank(id = '') {
  const s = String(id).toLowerCase();
  if (s === 'gemini-flash-latest') return 0;
  if (/^gemini-3(\.\d+)?-flash/.test(s)) return 1;
  if (/flash/.test(s) && !DEPRECATED_MODELS.has(s)) return 2;
  if (s === 'gemini-pro-latest') return 3;
  if (/^gemini-3(\.\d+)?-pro/.test(s)) return 4;
  if (/pro/.test(s) && !DEPRECATED_MODELS.has(s)) return 5;
  if (DEPRECATED_MODELS.has(s)) return 9;
  return 6;
}

export async function fetchAvailableGeminiModels(apiKey) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('Chưa nhập Gemini API Key.');
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}&pageSize=100`
  );
  if (!res.ok) {
    const errText = await res.text();
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new Error(`API Key không hợp lệ hoặc bị chặn (HTTP ${res.status}): ${errText.slice(0, 180)}`);
    }
    throw new Error(`Không tải được danh sách model (HTTP ${res.status}): ${errText.slice(0, 180)}`);
  }
  const data = await res.json();
  const list = Array.isArray(data?.models) ? data.models : [];
  return list
    .filter((m) => {
      const methods = m.supportedGenerationMethods || [];
      if (!methods.includes('generateContent')) return false;
      const id = String(m.name || '').replace(/^models\//, '');
      if (!id.startsWith('gemini-')) return false;
      if (EXCLUDED_MODEL_RE.test(id)) return false;
      return true;
    })
    .map((m) => ({
      id: String(m.name || '').replace(/^models\//, ''),
      displayName: m.displayName || String(m.name || '').replace(/^models\//, ''),
      description: m.description || '',
    }))
    .sort((a, b) => {
      const ra = geminiModelRank(a.id);
      const rb = geminiModelRank(b.id);
      if (ra !== rb) return ra - rb;
      return a.id.localeCompare(b.id);
    });
}

async function pingGeminiModel(apiKey, modelId) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    modelId
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts: [{ text: 'Trả lời ngắn gọn: OK' }] }] }),
  });
}

function isTransientGeminiStatus(status) {
  return status === 500 || status === 502 || status === 503 || status === 504;
}

export async function testGeminiConnection(apiKey, preferredModel = DEFAULT_GEMINI_MODEL) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('Chưa nhập Gemini API Key.');
  const models = await fetchAvailableGeminiModels(key);
  const availableIds = new Set(models.map((m) => m.id));

  const candidates = [];
  const addCandidate = (id) => {
    if (!id || candidates.includes(id)) return;
    candidates.push(id);
  };

  if (preferredModel && (availableIds.has(preferredModel) || /-latest$/i.test(preferredModel))) {
    addCandidate(preferredModel);
  }
  addCandidate(DEFAULT_GEMINI_MODEL);
  for (const m of models) {
    if (candidates.length >= 5) break;
    if (!DEPRECATED_MODELS.has(m.id)) addCandidate(m.id);
  }
  if (!candidates.length) {
    for (const m of models.slice(0, 5)) addCandidate(m.id);
  }
  if (!candidates.length) {
    throw new Error('Không tìm thấy model Gemini hỗ trợ generateContent cho API Key này.');
  }

  let lastError = '';
  let lastStatus = 0;
  let lastErrText = '';
  let lastModel = '';
  for (const modelId of candidates) {
    let res = await pingGeminiModel(key, modelId);
    if (isTransientGeminiStatus(res.status)) {
      await new Promise((r) => setTimeout(r, 1500));
      res = await pingGeminiModel(key, modelId);
    }
    if (res.ok) {
      return {
        ok: true,
        model: modelId,
        models,
        autoSwitched: Boolean(preferredModel && modelId !== preferredModel),
      };
    }
    const errText = await res.text();
    if (res.status === 401 || res.status === 403) {
      throw new Error(`API Key không có quyền truy cập (HTTP ${res.status}): ${errText.slice(0, 200)}`);
    }
    lastStatus = res.status;
    lastErrText = errText;
    lastModel = modelId;
    lastError = `HTTP ${res.status} (${modelId}): ${errText.slice(0, 200)}`;
    if (res.status === 404 || res.status === 429 || isTransientGeminiStatus(res.status)) {
      // Model deprecated, quota exhausted, or temporarily overloaded -> try next candidate
      continue;
    }
  }
  if (lastStatus === 429) {
    throw new Error(formatGeminiQuotaError(lastErrText, lastModel));
  }
  if (isTransientGeminiStatus(lastStatus)) {
    throw new Error(
      `Máy chủ Google Gemini đang quá tải tạm thời (HTTP ${lastStatus} — high demand). Hãy đợi vài giây rồi thử lại.`
    );
  }
  throw new Error(lastError || 'Không thể kết nối với bất kỳ model Gemini nào.');
}

async function resolveImageForGemini(imageSrc) {
  if (!imageSrc) return null;
  const s = String(imageSrc);
  if (s.startsWith('data:')) {
    return parseDataUrl(s);
  }
  const driveId = extractDriveFileId(s);
  if (driveId && getDriveSessionStatus().connected) {
    try {
      const dataUrl = await downloadDriveFileAsDataUrl(driveId);
      return parseDataUrl(dataUrl);
    } catch {}
  }
  try {
    const res = await fetch(s, { referrerPolicy: 'no-referrer' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const dataUrl = await blobToDataUrl(blob);
    return parseDataUrl(dataUrl);
  } catch (err) {
    throw new Error(
      `Không đọc được ảnh từ liên kết ngoài để gửi cho Gemini OCR (${err.message}). Hãy kết nối Google Drive trong Cài đặt để đọc ảnh trực tiếp từ Drive.`
    );
  }
}

function getToneDescription(toneId) {
  const found = TRANSLATION_TONES.find((t) => t.id === toneId);
  return found ? `${found.label} (${found.desc})` : 'Tự nhiên & Sát nghĩa';
}

function buildContextPrompt(story, recentContext = '') {
  const mem = story.memory || { summary: '', glossary: [], notes: '' };
  const glossaryLines = (mem.glossary || [])
    .map((g) => `- "${g.source}" => "${g.target}"${g.pronouns ? ` (Xưng hô: ${g.pronouns})` : ''}${g.note ? ` [${g.note}]` : ''}`)
    .join('\n');

  return `
=== NGỮ CẢNH & MẠCH CỐT TRUYỆN ĐANG ĐỌC ===
Tên truyện: ${story.title}
Thể loại: ${(story.tags || []).join(', ') || 'Chưa phân loại'}
Ngôn ngữ gốc: ${story.sourceLang || 'Tự động nhận diện'}
Phong cách dịch: ${getToneDescription(story.tone || 'natural')}

[Tóm tắt mạch truyện hiện tại]:
${mem.summary || 'Chưa có tóm tắt (đây là phần mở đầu của truyện).'}

[Bảng nhân vật, thuật ngữ & xưng hô bắt buộc tuân thủ]:
${glossaryLines || 'Chưa có danh sách nhân vật cố định. Hãy tự giữ nhất quán.'}

${mem.notes ? `[Ghi chú thêm của người dịch]:\n${mem.notes}\n` : ''}
${recentContext ? `[Diễn biến / lời thoại ngay trước đó để nối mạch]:\n${recentContext}\n` : ''}
==========================================
`.trim();
}

function extractJsonFromText(raw) {
  if (!raw) throw new Error('AI không trả về nội dung.');
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) return JSON.parse(fenced[1].trim());
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start !== -1 && end !== -1 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error('Không thể phân tích JSON từ phản hồi AI.');
  }
}

function parseDataUrl(dataUrl) {
  const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl || '');
  if (!match) throw new Error('Định dạng ảnh không hợp lệ.');
  return { mimeType: match[1], base64: match[2] };
}

function parseGeminiRetrySeconds(errText = '') {
  const s = String(errText || '');
  const m1 = s.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (m1) return Number(m1[1]);
  const m2 = s.match(/retry in\s+(\d+(?:\.\d+)?)\s*s/i);
  if (m2) return Number(m2[1]);
  return null;
}

function isZeroQuotaError(errText = '') {
  const s = String(errText || '');
  return /limit:\s*0\b/i.test(s) || /"quotaValue"\s*:\s*"0"/i.test(s) || /free_tier.*0/i.test(s);
}

function formatGeminiQuotaError(errText = '', modelId = '') {
  const retrySec = parseGeminiRetrySeconds(errText);
  if (isZeroQuotaError(errText) || !retrySec) {
    return `Gemini API đã hết hạn mức (HTTP 429 - ${modelId}). Lưu ý: gói thuê bao Google AI Pro trên web KHÔNG bao gồm hạn mức Gemini API — hãy kiểm tra quota hoặc bật thanh toán (Billing) tại Google AI Studio (aistudio.google.com/apikey), chọn model Flash-Lite khác, hoặc chuyển tạm sang Chế độ Demo trong Cài đặt AI.`;
  }
  return `Gemini API đang vượt giới hạn tốc độ/phút của gói miễn phí (HTTP 429 - ${modelId}). Hãy đợi khoảng ${Math.ceil(retrySec)} giây rồi bấm dịch lại, hoặc đổi sang model Flash-Lite.`;
}

function sortFallbackCandidates(modelIds = [], activeModel = '') {
  const unique = modelIds.filter((id, idx, arr) => id && id !== activeModel && arr.indexOf(id) === idx);
  const rank = (id) => {
    const s = id.toLowerCase();
    if (/flash-lite/.test(s)) return 0;
    if (/flash/.test(s) && !DEPRECATED_MODELS.has(s)) return 1;
    if (s === 'gemini-pro-latest') return 2;
    if (/pro/.test(s) && !DEPRECATED_MODELS.has(s)) return 3;
    return 4;
  };
  return unique.sort((a, b) => rank(a) - rank(b));
}

async function callGemini({ apiKey, model, prompt, imageDataUrl }) {
  if (!apiKey) throw new Error('Chưa nhập Gemini API Key trong phần Cài đặt AI.');
  const parts = [{ text: prompt }];
  if (imageDataUrl) {
    const { mimeType, base64 } = await resolveImageForGemini(imageDataUrl);
    parts.push({ inline_data: { mime_type: mimeType, data: base64 } });
  }

  const sendRequest = async (modelId) => {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      modelId
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: {
          temperature: 0.25,
          responseMimeType: 'application/json',
        },
      }),
    });
  };

  let activeModel = model || DEFAULT_GEMINI_MODEL;
  let res = await sendRequest(activeModel);

  // Temporary Google server overload (500/502/503/504) -> retry same model with exponential backoff
  if (isTransientGeminiStatus(res.status)) {
    const backoffDelays = [2000, 4000];
    for (const delayMs of backoffDelays) {
      await new Promise((r) => setTimeout(r, delayMs));
      res = await sendRequest(activeModel);
      if (!isTransientGeminiStatus(res.status)) break;
    }
  }

  if (res.status === 404 || res.status === 429 || isTransientGeminiStatus(res.status)) {
    const initialStatus = res.status;
    const errText = await res.text();
    let recovered = false;
    let authError = null;
    try {
      const models = await fetchAvailableGeminiModels(apiKey);
      const fallbackCandidates = sortFallbackCandidates(
        [DEFAULT_GEMINI_MODEL, ...models.map((m) => m.id)],
        activeModel
      );
      for (const fbModel of fallbackCandidates.slice(0, 4)) {
        const fbRes = await sendRequest(fbModel);
        if (fbRes.ok) {
          res = fbRes;
          activeModel = fbModel;
          recovered = true;
          // Persist model switch only on permanent/quota errors (404/429), not temporary 503 spikes
          if (initialStatus === 404 || initialStatus === 429) {
            await saveSettings({ geminiModel: fbModel }, { silent: true });
          }
          break;
        }
        if (fbRes.status === 401 || fbRes.status === 403) {
          const authTxt = await fbRes.text();
          authError = new Error(`API Key không có quyền truy cập (HTTP ${fbRes.status}): ${authTxt.slice(0, 200)}`);
          break;
        }
      }
    } catch {}
    if (authError) throw authError;

    // Temporary per-minute RPM limit -> wait retryDelay once (if <= 20s) and retry
    if (!recovered && initialStatus === 429) {
      const retrySec = parseGeminiRetrySeconds(errText);
      if (!isZeroQuotaError(errText) && retrySec && retrySec > 0 && retrySec <= 20) {
        await new Promise((r) => setTimeout(r, Math.ceil(retrySec * 1000) + 500));
        const retryRes = await sendRequest(activeModel);
        if (retryRes.ok) {
          res = retryRes;
          recovered = true;
        }
      }
    }

    if (!recovered) {
      if (initialStatus === 429) {
        throw new Error(formatGeminiQuotaError(errText, activeModel));
      }
      if (isTransientGeminiStatus(initialStatus)) {
        throw new Error(
          `Máy chủ Google Gemini đang quá tải tạm thời (HTTP ${initialStatus} — high demand) dù đã tự thử lại nhiều lần. Hãy đợi vài giây rồi bấm dịch lại.`
        );
      }
      throw new Error(`Lỗi Gemini API (404): ${errText.slice(0, 220)}`);
    }
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Lỗi Gemini API (${res.status}): ${errText.slice(0, 220)}`);
  }
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  return extractJsonFromText(text);
}

async function callOpenAI({ apiKey, model, prompt, imageDataUrl }) {
  if (!apiKey) throw new Error('Chưa nhập OpenAI API Key trong phần Cài đặt AI.');
  const content = [{ type: 'text', text: prompt }];
  if (imageDataUrl) {
    content.push({
      type: 'image_url',
      image_url: { url: imageDataUrl, detail: 'high' },
    });
  }

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: model || 'gpt-4o-mini',
      temperature: 0.25,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            'Bạn là chuyên gia dịch thuật Manga/Light Novel sang tiếng Việt và định vị bong bóng thoại chính xác. Luôn trả về đúng JSON hợp lệ.',
        },
        { role: 'user', content },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Lỗi OpenAI API (${res.status}): ${errText.slice(0, 220)}`);
  }
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content || '';
  return extractJsonFromText(text);
}

// Normalize AI bubble output into our editor format
function normalizeBubbles(rawBubbles = []) {
  return rawBubbles
    .filter((b) => b && (b.translated || b.original))
    .map((b) => {
      // Support box_2d [ymin, xmin, ymax, xmax] in 0..1000 OR {x, y, w, h} in 0..1
      let x = 0.1, y = 0.1, w = 0.25, h = 0.14;
      if (Array.isArray(b.box_2d) && b.box_2d.length === 4) {
        const [ymin, xmin, ymax, xmax] = b.box_2d.map(Number);
        x = Math.max(0, Math.min(0.95, xmin / 1000));
        y = Math.max(0, Math.min(0.95, ymin / 1000));
        w = Math.max(0.05, Math.min(1 - x, (xmax - xmin) / 1000));
        h = Math.max(0.04, Math.min(1 - y, (ymax - ymin) / 1000));
      } else if (typeof b.x === 'number') {
        x = b.x;
        y = b.y;
        w = b.w;
        h = b.h;
      }

      const style = b.style || 'dialogue';
      const matchedFont = matchFontForStyle(style, b.fontHint);
      const isDarkBg = b.bgTone === 'dark';
      const isSfx = style === 'sfx';

      return {
        id: uid('bub'),
        x,
        y,
        w,
        h,
        original: b.original || '',
        translated: b.translated || b.original || '',
        speaker: b.speaker || '',
        style,
        fontId: matchedFont.id,
        fontSize: 0, // 0 = auto-fit
        color: b.textColor || (isDarkBg ? '#ffffff' : '#111111'),
        strokeColor: isDarkBg ? '#000000' : '#ffffff',
        strokeWidth: isSfx ? 3 : 0,
        fillMode: isSfx ? 'transparent' : 'clean-text', // 'clean-text' (erase only interior foreign text, no bg box) | 'transparent'
        bold: style === 'shout' || style === 'sfx',
        italic: style === 'thought' || style === 'whisper',
        rotation: Number(b.rotation || 0),
        align: 'center',
      };
    });
}

// Demo fallback translation for Manga pages
async function demoTranslateMangaPage(page, story) {
  await new Promise((r) => setTimeout(r, 900));
  if (page.demoPreset && Array.isArray(page.demoPreset.bubbles)) {
    return {
      bubbles: normalizeBubbles(page.demoPreset.bubbles),
      updatedSummary: page.demoPreset.updatedSummary || story.memory?.summary || '',
      newGlossary: page.demoPreset.newGlossary || [],
      detectedLanguage: page.demoPreset.detectedLanguage || 'Tiếng Nhật (JP)',
    };
  }
  // Generic demo for user-uploaded image without API key
  return {
    bubbles: normalizeBubbles([
      {
        box_2d: [90, 560, 260, 910],
        original: '[Chế độ Demo — Vùng thoại mẫu 1]',
        translated: 'Chế độ Demo: Nhập Gemini hoặc OpenAI API Key trong Cài đặt để OCR & dịch tự động ảnh thật!',
        style: 'dialogue',
        bgTone: 'light',
      },
      {
        box_2d: [380, 90, 520, 440],
        original: '[Chế độ Demo — Vùng thoại mẫu 2]',
        translated: 'Bạn vẫn có thể kéo khung này, đổi font chữ và dùng Cọ Redraw để thử ngay!',
        style: 'shout',
        bgTone: 'light',
      },
    ]),
    updatedSummary: story.memory?.summary || 'Đang chạy ở Chế độ Demo.',
    newGlossary: [],
    detectedLanguage: 'Demo',
  };
}

// Public: Translate & Detect Manga Page
export async function translateMangaPage({ page, story, settings, recentContext = '' }) {
  if (settings.provider === 'demo') {
    return demoTranslateMangaPage(page, story);
  }

  const contextBlock = buildContextPrompt(story, recentContext);
  const prompt = `
Bạn là hệ thống OCR + Dịch thuật Manga chuyên nghiệp sang tiếng Việt.
Hãy phân tích trang truyện manga đính kèm (có thể là tiếng Nhật, Hàn, Trung, Anh hoặc bất kỳ ngôn ngữ nào).

${contextBlock}

NHIỆM VỤ:
1. Tìm TẤT CẢ bong bóng thoại, hộp dẫn chuyện (narration), chữ viết tay và hiệu ứng âm thanh (SFX) quan trọng theo đúng thứ tự đọc tự nhiên của trang truyện.
2. Trả về tọa độ chính xác \`box_2d\` theo định dạng \`[ymin, xmin, ymax, xmax]\` trên thang chuẩn hóa 0 đến 1000 (bao trọn phần chữ cần xóa & thay thế).
3. Dịch sang tiếng Việt SÁT NGHĨA, TỰ NHIÊN, ĐÚNG XƯNG HÔ và KHỚP MẠCH CỐT TRUYỆN ở trên.
4. Nhận diện phong cách chữ gốc (\`style\`: "dialogue" | "shout" | "thought" | "narration" | "handwritten" | "sfx" | "whisper") và gợi ý kiểu font (\`fontHint\`) cùng tông nền (\`bgTone\`: "light" | "dark") để hệ thống chọn font tiếng Việt giống ảnh gốc nhất.
5. Cập nhật tóm tắt mạch truyện ngắn gọn (2-4 câu) nối tiếp tóm tắt cũ, và trích xuất nhân vật/thuật ngữ mới (nếu có).

Trả về DUY NHẤT một JSON object với cấu trúc:
{
  "detectedLanguage": "Tên ngôn ngữ gốc",
  "bubbles": [
    {
      "box_2d": [ymin, xmin, ymax, xmax],
      "original": "Văn bản gốc OCR được",
      "translated": "Bản dịch tiếng Việt mượt mà",
      "speaker": "Tên người nói nếu đoán được",
      "style": "dialogue",
      "fontHint": "comic | bold | serif | brush | horror",
      "bgTone": "light",
      "rotation": 0
    }
  ],
  "updatedSummary": "Tóm tắt diễn biến cốt truyện tính đến hết trang này",
  "newGlossary": [
    { "source": "Tên gốc", "target": "Tên tiếng Việt", "pronouns": "cậu/tớ", "note": "Vai trò ngắn" }
  ]
}
`.trim();

  const res =
    settings.provider === 'gemini'
      ? await callGemini({
          apiKey: settings.geminiApiKey,
          model: settings.geminiModel,
          prompt,
          imageDataUrl: page.imageDataUrl,
        })
      : await callOpenAI({
          apiKey: settings.openaiApiKey,
          model: settings.openaiModel,
          prompt,
          imageDataUrl: page.imageDataUrl,
        });

  return {
    bubbles: normalizeBubbles(res.bubbles || []),
    updatedSummary: res.updatedSummary || story.memory?.summary || '',
    newGlossary: Array.isArray(res.newGlossary) ? res.newGlossary : [],
    detectedLanguage: res.detectedLanguage || story.sourceLang || 'Tự động',
  };
}

// Public: Translate Novel Chunk (array of paragraphs) with Story Memory
export async function translateNovelChunk({ paragraphs, story, settings, recentContext = '', demoPreset = null }) {
  if (settings.provider === 'demo') {
    await new Promise((r) => setTimeout(r, 650));
    if (demoPreset && Array.isArray(demoPreset.translations)) {
      return {
        translations: paragraphs.map((_, i) => demoPreset.translations[i] || `[Bản dịch Demo] ${paragraphs[i]}`),
        updatedSummary: demoPreset.updatedSummary || story.memory?.summary || '',
        newGlossary: demoPreset.newGlossary || [],
      };
    }
    return {
      translations: paragraphs.map(
        (p) => `[Chế độ Demo — Hãy nhập Gemini/OpenAI API Key ở Cài đặt để dịch thật] ${p}`
      ),
      updatedSummary: story.memory?.summary || '',
      newGlossary: [],
    };
  }

  const contextBlock = buildContextPrompt(story, recentContext);
  const numbered = paragraphs.map((p, idx) => `[${idx}] ${p}`).join('\n\n');

  const prompt = `
Bạn là dịch giả Light Novel / Tiểu thuyết chuyên nghiệp sang tiếng Việt.

${contextBlock}

NHIỆM VỤ:
Dịch chính xác, giàu văn phong, sát nghĩa và đúng mạch cốt truyện từng đoạn văn bản sau sang tiếng Việt.
Giữ nguyên số lượng và thứ tự chính xác ${paragraphs.length} đoạn.

VĂN BẢN GỐC:
${numbered}

Trả về DUY NHẤT một JSON object:
{
  "translations": ["Đoạn dịch 0", "Đoạn dịch 1", "..."],
  "updatedSummary": "Cập nhật tóm tắt mạch truyện ngắn gọn đến hết đoạn này",
  "newGlossary": [
    { "source": "Tên gốc", "target": "Tên tiếng Việt", "pronouns": "xưng hô", "note": "ghi chú" }
  ]
}
`.trim();

  const res =
    settings.provider === 'gemini'
      ? await callGemini({
          apiKey: settings.geminiApiKey,
          model: settings.geminiModel,
          prompt,
        })
      : await callOpenAI({
          apiKey: settings.openaiApiKey,
          model: settings.openaiModel,
          prompt,
        });

  const translations = Array.isArray(res.translations) ? res.translations : [];
  return {
    translations: paragraphs.map((orig, i) => translations[i] || orig),
    updatedSummary: res.updatedSummary || story.memory?.summary || '',
    newGlossary: Array.isArray(res.newGlossary) ? res.newGlossary : [],
  };
}

// Merge newly extracted glossary items into existing story memory without duplicates
export function mergeStoryMemory(currentMemory, updatedSummary, newGlossary = []) {
  const mem = {
    summary: updatedSummary || currentMemory?.summary || '',
    glossary: [...(currentMemory?.glossary || [])],
    notes: currentMemory?.notes || '',
  };

  for (const item of newGlossary || []) {
    if (!item?.source || !item?.target) continue;
    const exists = mem.glossary.some(
      (g) => g.source.trim().toLowerCase() === item.source.trim().toLowerCase()
    );
    if (!exists) {
      mem.glossary.push({
        id: uid('gl'),
        source: item.source.trim(),
        target: item.target.trim(),
        pronouns: item.pronouns || '',
        note: item.note || '',
      });
    }
  }
  return mem;
}
