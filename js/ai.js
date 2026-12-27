import { matchFontForStyle, TRANSLATION_TONES } from './fonts.js';
import { uid } from './db.js';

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

async function callGemini({ apiKey, model, prompt, imageDataUrl }) {
  if (!apiKey) throw new Error('Chưa nhập Gemini API Key trong phần Cài đặt AI.');
  const parts = [{ text: prompt }];
  if (imageDataUrl) {
    const { mimeType, base64 } = parseDataUrl(imageDataUrl);
    parts.push({ inline_data: { mime_type: mimeType, data: base64 } });
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model || 'gemini-2.5-flash'
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(url, {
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
