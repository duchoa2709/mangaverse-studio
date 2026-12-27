import { uid, getAllStories, saveStory, getSettings, saveSettings } from './db.js';

function makeCoverSvg(title, subtitle, c1, c2) {
  const safeT = String(title).replace(/[<>&"]/g, '');
  const safeS = String(subtitle).replace(/[<>&"]/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="480" viewBox="0 0 360 480">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></linearGradient></defs>
    <rect width="360" height="480" fill="url(#g)"/>
    <circle cx="290" cy="95" r="78" fill="rgba(255,255,255,0.12)"/>
    <circle cx="70" cy="390" r="110" fill="rgba(0,0,0,0.16)"/>
    <rect x="24" y="24" width="312" height="432" rx="14" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="2"/>
    <text x="180" y="215" fill="#ffffff" font-family="sans-serif" font-size="24" font-weight="700" text-anchor="middle">${safeT}</text>
    <text x="180" y="255" fill="rgba(255,255,255,0.88)" font-family="sans-serif" font-size="16" font-weight="600" text-anchor="middle">${safeS}</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function generateForeignMangaPage(langLabel, bubblesSpec, bgTone = '#f8fafc') {
  const canvas = document.createElement('canvas');
  canvas.width = 900;
  canvas.height = 1260;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = bgTone;
  ctx.fillRect(0, 0, 900, 1260);

  // Two clean manga panels
  const drawBox = (x, y, w, h, fill) => {
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, w, h);
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#111111';
    ctx.strokeRect(x, y, w, h);
  };

  drawBox(42, 42, 816, 560, '#e2e8f0');
  drawBox(42, 636, 816, 582, '#cbd5e1');

  // Subtle decorative scene lines
  ctx.strokeStyle = 'rgba(15,23,42,0.14)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(42, 440);
  ctx.lineTo(858, 440);
  ctx.moveTo(42, 1060);
  ctx.lineTo(858, 1060);
  ctx.stroke();

  // Language watermark corner
  ctx.fillStyle = 'rgba(15,23,42,0.35)';
  ctx.font = 'bold 18px sans-serif';
  ctx.fillText(langLabel, 64, 80);

  for (const b of bubblesSpec) {
    ctx.save();
    ctx.fillStyle = b.dark ? '#111111' : '#ffffff';
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = 4;
    ctx.beginPath();
    if (b.rect) {
      ctx.rect(b.cx - b.rx, b.cy - b.ry, b.rx * 2, b.ry * 2);
    } else {
      ctx.ellipse(b.cx, b.cy, b.rx, b.ry, 0, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = b.dark ? '#ffffff' : '#111111';
    ctx.font = 'bold 26px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const lh = 34;
    const sy = b.cy - ((b.lines.length - 1) * lh) / 2;
    b.lines.forEach((line, idx) => ctx.fillText(line, b.cx, sy + idx * lh));
    ctx.restore();
  }
  return canvas.toDataURL('image/png');
}

// Generate crisp demo manga pages using Canvas so users can test OCR/Redraw/Typeset immediately
function generateDemoMangaPageDataUrl(variant = 1) {
  const canvas = document.createElement('canvas');
  canvas.width = 900;
  canvas.height = 1280;
  const ctx = canvas.getContext('2d');

  // Paper background
  ctx.fillStyle = '#f8f8f6';
  ctx.fillRect(0, 0, 900, 1280);

  // Subtle manga screentone dots
  ctx.fillStyle = 'rgba(0,0,0,0.035)';
  for (let y = 0; y < 1280; y += 14) {
    for (let x = 0; x < 900; x += 14) {
      ctx.beginPath();
      ctx.arc(x, y, 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const drawPanel = (x, y, w, h, bgGrad) => {
    ctx.save();
    ctx.fillStyle = bgGrad || '#ffffff';
    ctx.fillRect(x, y, w, h);
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#111111';
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  };

  const drawSpeechBubble = (cx, cy, rx, ry, lines, style = 'normal') => {
    ctx.save();
    ctx.fillStyle = style === 'dark' ? '#141414' : '#ffffff';
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = style === 'shout' ? 5 : 3.5;

    ctx.beginPath();
    if (style === 'rect') {
      ctx.rect(cx - rx, cy - ry, rx * 2, ry * 2);
    } else if (style === 'shout') {
      const spikes = 18;
      for (let i = 0; i < spikes * 2; i++) {
        const angle = (i * Math.PI) / spikes;
        const mult = i % 2 === 0 ? 1.12 : 0.9;
        const px = cx + Math.cos(angle) * rx * mult;
        const py = cy + Math.sin(angle) * ry * mult;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    } else {
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = style === 'dark' ? '#ffffff' : '#111111';
    ctx.font = style === 'shout' ? 'bold 30px sans-serif' : 'bold 26px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const lh = 34;
    const startY = cy - ((lines.length - 1) * lh) / 2;
    lines.forEach((line, idx) => {
      ctx.fillText(line, cx, startY + idx * lh);
    });
    ctx.restore();
  };

  if (variant === 1) {
    // Panel 1: Night sky rooftop
    const g1 = ctx.createLinearGradient(40, 40, 40, 460);
    g1.addColorStop(0, '#1e2436');
    g1.addColorStop(1, '#4b5563');
    drawPanel(40, 40, 820, 410, g1);

    // Moon
    ctx.fillStyle = '#fef9c3';
    ctx.beginPath();
    ctx.arc(210, 155, 58, 0, Math.PI * 2);
    ctx.fill();

    // Silhouette swordsman
    ctx.fillStyle = '#09090b';
    ctx.beginPath();
    ctx.moveTo(120, 450);
    ctx.lineTo(175, 290);
    ctx.lineTo(240, 290);
    ctx.lineTo(280, 450);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.arc(208, 260, 26, 0, Math.PI * 2);
    ctx.fill();
    // Katana
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(235, 330);
    ctx.lineTo(395, 225);
    ctx.stroke();

    drawSpeechBubble(665, 130, 165, 65, ['その夜、月が', '赤く染まった…'], 'rect');
    drawSpeechBubble(560, 320, 155, 80, ['やっと見つけたぞ、', 'レン！'], 'normal');

    // Panel 2: Dramatic close-up
    const g2 = ctx.createLinearGradient(40, 480, 430, 860);
    g2.addColorStop(0, '#e5e7eb');
    g2.addColorStop(1, '#9ca3af');
    drawPanel(40, 480, 395, 370, g2);

    // Speed lines
    ctx.strokeStyle = 'rgba(0,0,0,0.22)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(235 + Math.cos(a) * 80, 670 + Math.sin(a) * 80);
      ctx.lineTo(235 + Math.cos(a) * 210, 670 + Math.sin(a) * 210);
      ctx.stroke();
    }
    drawSpeechBubble(240, 645, 145, 92, ['下がっていろ！', 'ここは俺がやる！'], 'shout');

    // Panel 3: Companion reaction
    drawPanel(460, 480, 400, 370, '#f3f4f6');
    drawSpeechBubble(665, 610, 155, 86, ['ダメよ、レン！', '相手は強すぎるわ…'], 'normal');

    // Panel 4: Bottom action clash
    const g4 = ctx.createLinearGradient(40, 880, 860, 1240);
    g4.addColorStop(0, '#18181b');
    g4.addColorStop(1, '#3f3f46');
    drawPanel(40, 880, 820, 355, g4);

    // Slash arc
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(460, 1080, 240, Math.PI * 1.1, Math.PI * 1.85);
    ctx.stroke();

    // Big SFX
    ctx.save();
    ctx.translate(225, 1045);
    ctx.rotate(-0.14);
    ctx.font = '900 72px sans-serif';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 12;
    ctx.strokeText('ゴゴゴ!!', -140, 0);
    ctx.fillStyle = '#111111';
    ctx.fillText('ゴゴゴ!!', -140, 0);
    ctx.restore();

    drawSpeechBubble(685, 1095, 138, 80, ['約束したはずだ。', '必ず守ると！'], 'dark');
  } else {
    // Page 2
    drawPanel(40, 40, 820, 560, '#f1f5f9');
    drawSpeechBubble(245, 180, 165, 95, ['これがお前の', '本当の力か…'], 'normal');
    drawSpeechBubble(660, 415, 160, 90, ['まだ終わりじゃない！', '第二の型だ！'], 'shout');

    drawPanel(40, 630, 820, 605, '#1e293b');
    drawSpeechBubble(250, 775, 165, 78, ['静寂が', '街を包み込んだ。'], 'rect');
    drawSpeechBubble(620, 1040, 185, 95, ['ありがとう、レン…', 'みんな助かったわ。'], 'normal');
  }

  return canvas.toDataURL('image/png');
}

export async function seedDemoDataIfEmpty() {
  const existing = await getAllStories();
  if (existing.length > 0) return false;

  const page1Img = generateDemoMangaPageDataUrl(1);
  const page2Img = generateDemoMangaPageDataUrl(2);

  const demoManga = {
    id: uid('story'),
    type: 'manga',
    published: true,
    title: 'Kiếm Sĩ Bóng Đêm (Demo Manga JP)',
    author: 'Studio Sample',
    sourceLang: 'Tiếng Nhật (JP)',
    tags: ['Action', 'Fantasy', 'Shounen'],
    tone: 'dramatic',
    coverUrl: page1Img,
    progress: { currentPageIndex: 0, percent: 0 },
    lastReadAt: Date.now(),
    memory: {
      summary: 'Trên mái nhà trong đêm trăng đỏ, kiếm sĩ trẻ Ren đối mặt với kẻ truy sát để bảo vệ đồng đội Yui.',
      glossary: [
        { id: uid('gl'), source: 'レン', target: 'Ren', pronouns: 'tôi / anh (với Yui), ta / ngươi (với địch)', note: 'Nhân vật chính, kiếm sĩ' },
        { id: uid('gl'), source: 'ユイ', target: 'Yui', pronouns: 'em / cậu', note: 'Đồng đội của Ren' },
      ],
      notes: 'Giữ giọng thoại mạnh mẽ, dứt khoát trong cảnh chiến đấu.',
    },
    pages: [
      {
        id: uid('pg'),
        name: 'Trang 01 (JP)',
        imageDataUrl: page1Img,
        status: 'pending',
        bubbles: [],
        brushStrokes: [],
        demoPreset: {
          detectedLanguage: 'Tiếng Nhật (JP)',
          updatedSummary: 'Đêm trăng đỏ, kẻ thù tìm thấy Ren trên mái nhà. Dù Yui lo lắng ngăn cản vì đối thủ quá mạnh, Ren vẫn rút kiếm quyết giữ lời hứa bảo vệ mọi người.',
          newGlossary: [
            { source: '第二の型', target: 'Thức Thứ Hai', pronouns: '', note: 'Kiếm kỹ của Ren' },
          ],
          bubbles: [
            {
              box_2d: [55, 555, 155, 922],
              original: 'その夜、月が赤く染まった…',
              translated: 'Đêm hôm ấy, vầng trăng nhuộm một màu đỏ thẫm...',
              style: 'narration',
              fontHint: 'serif',
              bgTone: 'light',
            },
            {
              box_2d: [188, 450, 315, 795],
              original: 'やっと見つけたぞ、レン！',
              translated: 'Cuối cùng cũng tìm thấy ngươi rồi, Ren!',
              speaker: 'Kẻ truy sát',
              style: 'dialogue',
              bgTone: 'light',
            },
            {
              box_2d: [430, 105, 580, 430],
              original: '下がっていろ！ここは俺がやる！',
              translated: 'Lùi lại đi! Chỗ này để tôi lo!',
              speaker: 'Ren',
              style: 'shout',
              bgTone: 'light',
            },
            {
              box_2d: [410, 565, 545, 910],
              original: 'ダメよ、レン！相手は強すぎるわ…',
              translated: 'Không được đâu, Ren! Hắn mạnh quá...',
              speaker: 'Yui',
              style: 'dialogue',
              bgTone: 'light',
            },
            {
              box_2d: [755, 75, 865, 420],
              original: 'ゴゴゴ!!',
              translated: 'RẦM RẦM!!',
              style: 'sfx',
              bgTone: 'dark',
              rotation: -8,
            },
            {
              box_2d: [792, 608, 920, 915],
              original: '約束したはずだ。必ず守ると！',
              translated: 'Tôi đã hứa rồi mà. Nhất định sẽ bảo vệ cậu!',
              speaker: 'Ren',
              style: 'thought',
              bgTone: 'dark',
            },
          ],
        },
      },
      {
        id: uid('pg'),
        name: 'Trang 02 (JP)',
        imageDataUrl: page2Img,
        status: 'pending',
        bubbles: [],
        brushStrokes: [],
        demoPreset: {
          detectedLanguage: 'Tiếng Nhật (JP)',
          updatedSummary: 'Ren tung ra Thức Thứ Hai đẩy lùi đối thủ. Màn đêm trở lại yên tĩnh, Yui cảm ơn Ren vì đã cứu mọi người.',
          newGlossary: [],
          bubbles: [
            {
              box_2d: [68, 90, 215, 455],
              original: 'これがお前の本当の力か…',
              translated: 'Đây là sức mạnh thực sự của ngươi sao...',
              speaker: 'Kẻ truy sát',
              style: 'dialogue',
              bgTone: 'light',
            },
            {
              box_2d: [255, 555, 395, 910],
              original: 'まだ終わりじゃない！第二の型だ！',
              translated: 'Chưa kết thúc đâu! Thức Thứ Hai!!',
              speaker: 'Ren',
              style: 'shout',
              bgTone: 'light',
            },
            {
              box_2d: [545, 95, 668, 460],
              original: '静寂が街を包み込んだ。',
              translated: 'Sự tĩnh lặng bao trùm lấy cả thành phố.',
              style: 'narration',
              fontHint: 'serif',
              bgTone: 'light',
            },
            {
              box_2d: [740, 485, 888, 895],
              original: 'ありがとう、レン…みんな助かったわ。',
              translated: 'Cảm ơn cậu, Ren... Mọi người đều an toàn rồi.',
              speaker: 'Yui',
              style: 'dialogue',
              bgTone: 'light',
            },
          ],
        },
      },
    ],
  };

  const demoNovel = {
    id: uid('story'),
    type: 'novel',
    published: true,
    title: 'Biên Niên Sử Tinh Vân (Demo Truyện Chữ)',
    author: 'A. Haruka',
    sourceLang: 'Tiếng Anh (EN)',
    tags: ['Light Novel', 'Sci-Fi', 'Fantasy', 'Adventure'],
    tone: 'natural',
    coverUrl: '',
    coverGradient: 'linear-gradient(135deg, #312e81 0%, #0ea5e9 100%)',
    progress: { currentChapterIndex: 0, scrollPercent: 0, percent: 0 },
    lastReadAt: Date.now() - 1000,
    memory: {
      summary: 'Kael là thợ sửa tàu trẻ tuổi sống tại Trạm Quỹ Đạo số 7. Cậu tình cờ nhặt được lõi tinh thể phát sáng mang ký ức của nền văn minh cổ đại.',
      glossary: [
        { id: uid('gl'), source: 'Kael', target: 'Kael', pronouns: 'cậu / tôi', note: 'Thợ cơ khí trẻ' },
        { id: uid('gl'), source: 'Station Seven', target: 'Trạm Quỹ Đạo Số 7', pronouns: '', note: 'Nơi Kael sinh sống' },
        { id: uid('gl'), source: 'Starlight Core', target: 'Lõi Tinh Quang', pronouns: '', note: 'Cổ vật bí ẩn' },
      ],
      notes: 'Văn phong giàu hình ảnh, mượt mà kiểu Light Novel.',
    },
    chapters: [
      {
        id: uid('ch'),
        title: 'Chương 1: Tiếng vọng từ Lõi Tinh Quang',
        status: 'pending',
        originalText: `The rain on Station Seven never came from clouds; it fell from the cooling pipes overhead, dripping steadily onto the rusted steel walkways.

Kael wiped grease from his forehead and stared at the tiny crystal resting on his workbench. Ever since he pulled the Starlight Core from the wreckage of an uncharted drift ship, the hum inside his workshop refused to fade.

"You shouldn't be awake," Kael whispered, tapping the glass casing. "Devices from the Old Era are supposed to stay silent."

As if answering him, a pale cyan light flared across the room, projecting a star map he had never seen in any guild archive.`,
        paragraphs: [],
        demoPreset: {
          updatedSummary: 'Tại Trạm Quỹ Đạo Số 7, Kael phát hiện Lõi Tinh Quang nhặt từ xác tàu vô danh bất ngờ kích hoạt và chiếu ra một bản đồ sao cổ đại chưa từng có trong hồ sơ.',
          newGlossary: [
            { source: 'Old Era', target: 'Kỷ Nguyên Cũ', pronouns: '', note: 'Thời đại nền văn minh cổ' },
          ],
          translations: [
            'Những cơn mưa trên Trạm Quỹ Đạo Số 7 chưa bao giờ rơi xuống từ mây trời; chúng nhỏ giọt đều đặn từ hệ thống ống làm mát phía trên, rơi tí tách xuống lối đi bằng thép đã hoen gỉ.',
            'Kael quệt vệt dầu mỡ trên trán, ánh mắt dán chặt vào viên tinh thể nhỏ bé đặt trên bàn làm việc. Kể từ lúc cậu gỡ Lõi Tinh Quang ra khỏi xác một con tàu trôi dạt không rõ nguồn gốc, tiếng ngân khe khẽ trong xưởng sửa chữa vẫn chẳng chịu lắng xuống.',
            '"Đáng lý ngươi không nên thức giấc mới phải," Kael khẽ thì thầm, gõ nhẹ lên lớp vỏ kính. "Những cổ vật từ Kỷ Nguyên Cũ lẽ ra phải ngủ yên mãi mãi chứ."',
            'Như thể đáp lại lời cậu, một luồng sáng xanh lam nhạt bừng lên khắp căn phòng, phóng chiếu một tấm bản đồ sao mà cậu chưa từng thấy trong bất kỳ kho lưu trữ nào của Hiệp Hội.',
          ],
        },
      },
    ],
  };

  await saveStory(demoManga);
  await saveStory(demoNovel);
  await seedExtraDemoStories();
  return true;
}

// Add 4 rich extra demo stories (KR Manhwa multi-volume, ZH Manhua draft, JP Light Novel with inline images, 18+ Manga)
export async function seedExtraDemoStories({ force = false } = {}) {
  const settings = await getSettings();
  if (!force && settings.demoSeedVersion >= 2) return 0;

  const existing = await getAllStories();
  const existingTitles = new Set(existing.map((s) => s.title));

  const krPage1 = generateForeignMangaPage('MANHWA KR — CH.1', [
    { cx: 260, cy: 210, rx: 170, ry: 90, lines: ['오늘부터 마법 학원', '입학식이야!'] },
    { cx: 650, cy: 420, rx: 165, ry: 85, lines: ['늦으면 큰일 나,', '빨리 뛰자!'] },
    { cx: 290, cy: 810, rx: 180, ry: 85, lines: ['저기, 혹시 1학년', '민수 아니야?'], rect: true },
    { cx: 635, cy: 1030, rx: 165, ry: 90, lines: ['맞아! 같이', '시험 치러 가자!'] },
  ]);
  const krPage2 = generateForeignMangaPage('MANHWA KR — CH.2', [
    { cx: 280, cy: 230, rx: 175, ry: 90, lines: ['첫 번째 실기 시험을', '시작하겠다!'] },
    { cx: 630, cy: 880, rx: 175, ry: 95, lines: ['내 마력이... 갑자기', '폭주하고 있어!!'], dark: true },
  ]);

  const zhPage1 = generateForeignMangaPage('MANHUA ZH — DRAFT', [
    { cx: 270, cy: 220, rx: 175, ry: 90, lines: ['十年磨一剑，', '今日出鞘！'] },
    { cx: 640, cy: 860, rx: 175, ry: 90, lines: ['前辈，请指教！'] },
  ]);

  const adultPage1 = generateForeignMangaPage('MANGA JP — 18+', [
    { cx: 280, cy: 230, rx: 170, ry: 90, lines: ['雨宿りしていきなよ、', 'もう終電ないでしょ？'] },
    { cx: 630, cy: 880, rx: 175, ry: 90, lines: ['…今夜だけ、', 'そばにいて。'] },
  ]);

  const krVol1 = uid('vol');
  const krVol2 = uid('vol');
  const zhVol1 = uid('vol');
  const jpLnVol1 = uid('vol');
  const jpLnVol2 = uid('vol');
  const adultVol1 = uid('vol');

  const krMainCover = makeCoverSvg('Học Viện Ma Thuật', 'Manhwa KR • Bìa Chính', '#4338ca', '#ec4899');
  const krVol2Cover = makeCoverSvg('Tập 02: Thức Tỉnh', 'Học Viện Ma Thuật', '#0f766e', '#38bdf8');
  const zhMainCover = makeCoverSvg('Thiên Kiếm Tuyệt Thế', 'Manhua ZH • Bản Nháp', '#7c2d12', '#f59e0b');
  const jpLnMainCover = makeCoverSvg('Quán Cà Phê Cuối Phố', 'Light Novel JP • Bìa Chính', '#78350f', '#d97706');
  const jpLnVol2Cover = makeCoverSvg('Tập 02: Mùa Thu Tới', 'Quán Cà Phê Cuối Phố', '#9d174d', '#fb7185');
  const jpLnIllus = makeCoverSvg('Minh họa: Tách cà phê mưa', 'Quán Cà Phê Cuối Con Phố', '#1e293b', '#f59e0b');
  const adultCover = makeCoverSvg('Đêm Mưa Ánh Neon', 'Demo Thể Loại 18+', '#881337', '#e11d48');

  const extras = [
    {
      id: uid('story'),
      type: 'manga',
      published: true,
      title: 'Học Viện Ma Thuật Seoul (Demo Manhwa KR)',
      author: 'Kim Hae-rin',
      sourceLang: 'Tiếng Hàn (KR)',
      tags: ['Fantasy', 'School Life', 'Romance'],
      tone: 'youth',
      coverUrl: krMainCover,
      coverGradient: 'linear-gradient(135deg,#4338ca,#ec4899)',
      progress: { currentChapterIndex: 0, currentPageIndex: 0, percent: 0 },
      lastReadAt: Date.now() - 3600000,
      memory: {
        summary: 'Min-su nhập học Học Viện Ma Thuật Seoul và gặp lại người bạn thời thơ ấu Ji-yeon ngay trong kỳ thi thực hành đầu tiên.',
        glossary: [
          { id: uid('gl'), source: '민수', target: 'Min-su', pronouns: 'cậu / tớ', note: 'Nam chính' },
        ],
        notes: 'Giữ giọng trẻ trung học đường.',
      },
      volumes: [
        { id: krVol1, title: 'Tập 01: Lễ Nhập Học', coverUrl: krMainCover, createdAt: Date.now() },
        { id: krVol2, title: 'Tập 02: Kỳ Thi Ma Pháp', coverUrl: krVol2Cover, createdAt: Date.now() },
      ],
      chapters: [
        {
          id: uid('mch'),
          volumeId: krVol1,
          title: 'Chương 1: Ngày đầu nhập học',
          pages: [
            {
              id: uid('pg'),
              name: 'kr-ch1-p01.png',
              imageDataUrl: krPage1,
              status: 'pending',
              mediaStatus: 'ok',
              storage: { originalFileName: 'kr-ch1-p01.png' },
              bubbles: [],
              demoPreset: {
                detectedLanguage: 'Tiếng Hàn (KR)',
                updatedSummary: 'Min-su vội vã đến lễ nhập học Học Viện Ma Thuật Seoul và gặp người bạn cũ rủ đi thi chung.',
                bubbles: [
                  { box_2d: [95, 100, 240, 470], original: '오늘부터 마법 학원 입학식이야!', translated: 'Hôm nay là lễ nhập học Học viện Ma thuật rồi!', style: 'dialogue', bgTone: 'light' },
                  { box_2d: [265, 535, 405, 905], original: '늦으면 큰일 나, 빨리 뛰자!', translated: 'Trễ mất thôi, chạy nhanh lên nào!', style: 'shout', bgTone: 'light' },
                  { box_2d: [575, 120, 715, 520], original: '저기, 혹시 1학년 민수 아니야?', translated: 'Này, cậu có phải Min-su năm nhất không?', style: 'narration', bgTone: 'light' },
                  { box_2d: [745, 520, 890, 890], original: '맞아! 같이 시험 치러 가자!', translated: 'Đúng rồi! Cùng đi thi thực hành nhé!', style: 'dialogue', bgTone: 'light' },
                ],
              },
            },
          ],
          comments: [
            {
              id: uid('cmt'),
              userId: 'user_admin',
              authorName: 'Quản trị viên',
              text: 'Chào mừng mọi người đến với bộ Manhwa demo! Bạn có thể thử bình luận hoặc bấm ↕ để đổi chế độ cuộn.',
              spoiler: false,
              likes: [],
              replies: [],
              createdAt: Date.now() - 7200000,
            },
          ],
        },
        {
          id: uid('mch'),
          volumeId: krVol2,
          title: 'Chương 2: Ma lực bộc phát',
          pages: [
            {
              id: uid('pg'),
              name: 'kr-ch2-p01.png',
              imageDataUrl: krPage2,
              status: 'pending',
              mediaStatus: 'ok',
              storage: { originalFileName: 'kr-ch2-p01.png' },
              bubbles: [],
              demoPreset: {
                detectedLanguage: 'Tiếng Hàn (KR)',
                updatedSummary: 'Kỳ thi thực hành đầu tiên bắt đầu, ma lực bên trong Min-su bất ngờ bộc phát.',
                bubbles: [
                  { box_2d: [110, 115, 260, 505], original: '첫 번째 실기 시험을 시작하겠다!', translated: 'Kỳ thi thực hành đầu tiên chính thức bắt đầu!', style: 'shout', bgTone: 'light' },
                  { box_2d: [620, 505, 775, 895], original: '내 마력이... 갑자기 폭주하고 있어!!', translated: 'Ma lực của mình... đang bộc phát mất kiểm soát!!', style: 'thought', bgTone: 'dark' },
                ],
              },
            },
          ],
          comments: [],
        },
      ],
      pages: [],
    },
    {
      id: uid('story'),
      type: 'manga',
      published: false, // Draft so Admin can test publishing!
      title: 'Thiên Kiếm Tuyệt Thế (Demo Manhua ZH — Bản nháp)',
      author: 'Lăng Phong',
      sourceLang: 'Tiếng Trung (ZH)',
      tags: ['Martial Arts', 'Tiên Hiệp', 'Action'],
      tone: 'ancient',
      coverUrl: zhMainCover,
      coverGradient: 'linear-gradient(135deg,#7c2d12,#f59e0b)',
      progress: { currentChapterIndex: 0, currentPageIndex: 0, percent: 0 },
      lastReadAt: Date.now() - 7200000,
      memory: {
        summary: 'Mười năm mài kiếm trên đỉnh Côn Luân, thiếu niên kiếm khách xuất sơn tỷ thí cùng các cao thủ võ lâm.',
        glossary: [],
        notes: 'Dùng văn phong kiếm hiệp cổ trang.',
      },
      volumes: [{ id: zhVol1, title: 'Tập 01: Xuất Sơn', coverUrl: zhMainCover, createdAt: Date.now() }],
      chapters: [
        {
          id: uid('mch'),
          volumeId: zhVol1,
          title: 'Chương 1: Kiếm ra khỏi vỏ',
          pages: [
            {
              id: uid('pg'),
              name: 'zh-ch1-p01.png',
              imageDataUrl: zhPage1,
              status: 'pending',
              mediaStatus: 'ok',
              storage: { originalFileName: 'zh-ch1-p01.png' },
              bubbles: [],
              demoPreset: {
                detectedLanguage: 'Tiếng Trung (ZH)',
                updatedSummary: 'Kiếm khách xuất kiếm sau mười năm tu luyện và chắp tay thỉnh giáo tiền bối.',
                bubbles: [
                  { box_2d: [105, 105, 250, 495], original: '十年磨一剑，今日出鞘！', translated: 'Mười năm mài một thanh kiếm, hôm nay rút vỏ!', style: 'shout', bgTone: 'light' },
                  { box_2d: [610, 515, 755, 905], original: '前辈，请指教！', translated: 'Tiền bối, xin hãy chỉ giáo!', style: 'dialogue', bgTone: 'light' },
                ],
              },
            },
          ],
          comments: [],
        },
      ],
      pages: [],
    },
    {
      id: uid('story'),
      type: 'novel',
      published: true,
      title: 'Quán Cà Phê Cuối Con Phố (Demo Light Novel JP)',
      author: 'Sato Renji',
      sourceLang: 'Tiếng Nhật (JP)',
      tags: ['Light Novel', 'Slice of Life', 'Romance', 'Comedy'],
      tone: 'natural',
      coverUrl: jpLnMainCover,
      coverGradient: 'linear-gradient(135deg,#78350f,#d97706)',
      progress: { currentChapterIndex: 0, scrollPercent: 0, percent: 0 },
      lastReadAt: Date.now() - 5400000,
      memory: {
        summary: 'Trong một buổi chiều mưa rào tại Tokyo, cậu sinh viên Haruto tình cờ ghé vào quán cà phê nhỏ cuối con hẻm và quen cô chủ quán kỳ lạ.',
        glossary: [
          { id: uid('gl'), source: 'ハルト', target: 'Haruto', pronouns: 'tôi / cậu', note: 'Sinh viên đại học' },
        ],
        notes: 'Giọng văn nhẹ nhàng, ấm áp kiểu Slice of Life.',
      },
      volumes: [
        { id: jpLnVol1, title: 'Tập 01: Cơn Mưa Tháng Sáu', coverUrl: jpLnMainCover, createdAt: Date.now() },
        { id: jpLnVol2, title: 'Tập 02: Hương Mùa Thu', coverUrl: jpLnVol2Cover, createdAt: Date.now() },
      ],
      chapters: [
        {
          id: uid('ch'),
          volumeId: jpLnVol1,
          title: 'Chương 1: Tách cà phê chiều mưa',
          status: 'done',
          originalText: `六月の雨は、いつも予告もなく降り始める。\n\nハルトは傘を持たずに路地裏へ駆け込み、古い木製の扉を押し開けた。カラン、と小さな鈴の音が店内に響く。`,
          paragraphs: [
            {
              original: '六月の雨は、いつも予告もなく降り始める。',
              translated: 'Những cơn mưa tháng Sáu lúc nào cũng bất chợt trút xuống chẳng báo trước lấy một lời.',
            },
            {
              original: 'ハルトは傘を持たずに路地裏へ駆け込み、古い木製の扉を押し開けた。カラン、と小さな鈴の音が店内に響く。',
              translated: 'Không mang theo ô, Haruto vội chạy vào con hẻm nhỏ rồi đẩy mở cánh cửa gỗ cũ kỹ. Tiếng chuông gió leng keng vang lên thật khẽ trong không gian ấm cúng.',
            },
          ],
          images: [
            {
              id: uid('nimg'),
              afterIndex: 0,
              dataUrl: jpLnIllus,
              caption: 'Minh họa: Tách cà phê nóng giữa chiều mưa tháng Sáu',
            },
          ],
          comments: [],
        },
        {
          id: uid('ch'),
          volumeId: jpLnVol2,
          title: 'Chương 2: Lá phong rơi trước hiên',
          status: 'pending',
          originalText: `秋風が吹き始めると、店の前の並木道は赤く色づいた。\n\n「今日もいつものブレンドでいい？」と彼女は微笑んだ。`,
          paragraphs: [],
          images: [],
          demoPreset: {
            updatedSummary: 'Mùa thu về, hàng cây trước quán chuyển đỏ, Haruto trở thành khách quen của quán.',
            translations: [
              'Khi những làn gió thu bắt đầu thổi tới, con đường rợp bóng cây trước quán dần nhuộm một sắc đỏ rực.',
              '"Hôm nay cậu vẫn dùng loại cà phê pha trộn như mọi khi chứ?" — cô mỉm cười khẽ hỏi.',
            ],
          },
          comments: [],
        },
      ],
    },
    {
      id: uid('story'),
      type: 'manga',
      published: true,
      title: 'Đêm Mưa Dưới Ánh Đèn Neon (Demo 18+)',
      author: 'Yoru Studio',
      sourceLang: 'Tiếng Nhật (JP)',
      tags: ['Romance', 'Drama', '18+'],
      tone: 'dramatic',
      coverUrl: adultCover,
      coverGradient: 'linear-gradient(135deg,#881337,#e11d48)',
      progress: { currentChapterIndex: 0, currentPageIndex: 0, percent: 0 },
      lastReadAt: Date.now() - 9000000,
      memory: {
        summary: 'Truyện mẫu gắn thẻ 18+ để kiểm tra ẩn hoàn toàn với khách/thành viên thường và chỉ hiện với Admin hoặc tài khoản được cấp quyền.',
        glossary: [],
        notes: '',
      },
      volumes: [{ id: adultVol1, title: 'Tập 01: Đêm Mưa', coverUrl: adultCover, createdAt: Date.now() }],
      chapters: [
        {
          id: uid('mch'),
          volumeId: adultVol1,
          title: 'Chương 1: Chuyến tàu cuối',
          pages: [
            {
              id: uid('pg'),
              name: 'neon-p01.png',
              imageDataUrl: adultPage1,
              status: 'pending',
              mediaStatus: 'ok',
              storage: { originalFileName: 'neon-p01.png' },
              bubbles: [],
              demoPreset: {
                detectedLanguage: 'Tiếng Nhật (JP)',
                updatedSummary: 'Cả hai cùng trú mưa sau khi lỡ chuyến tàu cuối cùng trong đêm.',
                bubbles: [
                  { box_2d: [110, 120, 260, 500], original: '雨宿りしていきなよ、もう終電ないでしょ？', translated: 'Vào trú mưa đi, hết chuyến tàu cuối rồi đúng không?', style: 'dialogue', bgTone: 'light' },
                  { box_2d: [620, 505, 770, 895], original: '…今夜だけ、そばにいて。', translated: '...Chỉ đêm nay thôi, hãy ở bên cạnh em nhé.', style: 'thought', bgTone: 'light' },
                ],
              },
            },
          ],
          comments: [],
        },
      ],
      pages: [],
    },
  ];

  let added = 0;
  for (const st of extras) {
    if (!existingTitles.has(st.title)) {
      if (st.type === 'manga' && st.chapters[0]?.pages) {
        st.pages = st.chapters[0].pages;
      }
      await saveStory(st);
      added++;
    }
  }
  await saveSettings({ demoSeedVersion: 2 }, { silent: true });
  return added;
}
