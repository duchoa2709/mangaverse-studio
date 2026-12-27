// Curated Vietnamese-compatible fonts for Manga typesetting & Novel reading
export const MANGA_FONTS = [
  {
    id: 'patrick-hand',
    name: 'Patrick Hand',
    family: "'Patrick Hand', cursive",
    category: 'dialogue',
    label: 'Thoại Manga chuẩn',
    sample: 'Cậu định làm thật sao?!',
  },
  {
    id: 'mali',
    name: 'Mali',
    family: "'Mali', cursive",
    category: 'dialogue',
    label: 'Thoại mềm mại / Đời thường',
    sample: 'Hôm nay trời đẹp quá!',
  },
  {
    id: 'balsamiq',
    name: 'Balsamiq Sans',
    family: "'Balsamiq Sans', cursive",
    category: 'dialogue',
    label: 'Comic rõ nét',
    sample: 'Đừng chạy nữa!',
  },
  {
    id: 'bangers',
    name: 'Bangers',
    family: "'Bangers', cursive",
    category: 'shout',
    label: 'Hét lớn / Chiến đấu',
    sample: 'KHÔNG THỂ NÀO!!',
  },
  {
    id: 'anton',
    name: 'Anton',
    family: "'Anton', sans-serif",
    category: 'shout',
    label: 'Chữ đậm / Nhấn mạnh',
    sample: 'DỪNG LẠI NGAY!',
  },
  {
    id: 'oswald',
    name: 'Oswald',
    family: "'Oswald', sans-serif",
    category: 'shout',
    label: 'Hành động / Tiêu đề',
    sample: 'CHIÊU THỨC TỐI THƯỢNG',
  },
  {
    id: 'pangolin',
    name: 'Pangolin',
    family: "'Pangolin', cursive",
    category: 'thought',
    label: 'Suy nghĩ / Thì thầm',
    sample: '(Mình phải bình tĩnh...)',
  },
  {
    id: 'caveat',
    name: 'Caveat',
    family: "'Caveat', cursive",
    category: 'handwritten',
    label: 'Viết tay / Ghi chú',
    sample: 'Ghi chú bên lề...',
  },
  {
    id: 'dancing-script',
    name: 'Dancing Script',
    family: "'Dancing Script', cursive",
    category: 'handwritten',
    label: 'Thư tay / Lãng mạn',
    sample: 'Gửi người năm ấy...',
  },
  {
    id: 'merriweather',
    name: 'Merriweather',
    family: "'Merriweather', serif",
    category: 'narration',
    label: 'Dẫn chuyện / Cổ điển',
    sample: 'Ngày xửa ngày xưa...',
  },
  {
    id: 'be-vietnam',
    name: 'Be Vietnam Pro',
    family: "'Be Vietnam Pro', sans-serif",
    category: 'narration',
    label: 'Hộp thoại hiện đại',
    sample: 'Hệ thống đã kích hoạt.',
  },
  {
    id: 'bungee',
    name: 'Bungee',
    family: "'Bungee', cursive",
    category: 'sfx',
    label: 'Hiệu ứng âm thanh (SFX)',
    sample: 'RẦM!! ĐÙNG!!',
  },
  {
    id: 'alfa-slab',
    name: 'Alfa Slab One',
    family: "'Alfa Slab One', serif",
    category: 'sfx',
    label: 'SFX Nặng / Chấn động',
    sample: 'XOẸT!!',
  },
  {
    id: 'amatic',
    name: 'Amatic SC',
    family: "'Amatic SC', cursive",
    category: 'whisper',
    label: 'Rùng rợn / Run rẩy',
    sample: 'Cứu... tôi với...',
  },
];

export const NOVEL_FONTS = [
  { id: 'lora', name: 'Lora (Serif êm mắt)', family: "'Lora', serif" },
  { id: 'source-serif', name: 'Source Serif 4', family: "'Source Serif 4', serif" },
  { id: 'merriweather', name: 'Merriweather', family: "'Merriweather', serif" },
  { id: 'be-vietnam', name: 'Be Vietnam Pro (Sans)', family: "'Be Vietnam Pro', sans-serif" },
  { id: 'nunito', name: 'Nunito (Tròn mềm)', family: "'Nunito', sans-serif" },
];

export const DEFAULT_GENRE_TAGS = [
  'Action',
  'Adventure',
  'Romance',
  'Fantasy',
  'Isekai',
  'Comedy',
  'Slice of Life',
  'School Life',
  'Drama',
  'Mystery',
  'Horror',
  'Sci-Fi',
  'Martial Arts',
  'Shounen',
  'Shoujo',
  'Seinen',
  'Light Novel',
  'Tiên Hiệp',
  'Ngôn Tình',
];

export const TRANSLATION_TONES = [
  { id: 'natural', label: 'Tự nhiên & Sát nghĩa (Mặc định)', desc: 'Mượt mà như nhóm dịch chuyên nghiệp, bám sát ngữ cảnh.' },
  { id: 'youth', label: 'Trẻ trung / Học đường', desc: 'Xưng hô cậu/tớ, ông/tôi tự nhiên, hợp manga đời thường & shounen.' },
  { id: 'ancient', label: 'Cổ trang / Kiếm hiệp / Tiên hiệp', desc: 'Xưng hô tại hạ/các hạ/huynh/muội, văn phong trang trọng.' },
  { id: 'dramatic', label: 'Kịch tính / Dark Fantasy', desc: 'Lời thoại sắc bén, giàu cảm xúc, hợp hành động & kinh dị.' },
  { id: 'humorous', label: 'Hài hước / Bắt trend nhẹ', desc: 'Tạo sắc thái vui nhộn cho manga hài, không lố.' },
];

export function matchFontForStyle(style = 'dialogue', fontHint = '') {
  const hint = (fontHint || '').toLowerCase();
  if (hint.includes('serif') || hint.includes('book')) return MANGA_FONTS.find(f => f.id === 'merriweather');
  if (hint.includes('horror') || hint.includes('shaky') || hint.includes('creepy')) return MANGA_FONTS.find(f => f.id === 'amatic');
  if (hint.includes('brush') || hint.includes('script') || hint.includes('cursive')) return MANGA_FONTS.find(f => f.id === 'caveat');
  if (hint.includes('bold') || hint.includes('impact')) return MANGA_FONTS.find(f => f.id === 'anton');

  switch (style) {
    case 'shout':
      return MANGA_FONTS.find(f => f.id === 'bangers');
    case 'sfx':
      return MANGA_FONTS.find(f => f.id === 'bungee');
    case 'thought':
      return MANGA_FONTS.find(f => f.id === 'pangolin');
    case 'handwritten':
      return MANGA_FONTS.find(f => f.id === 'caveat');
    case 'narration':
      return MANGA_FONTS.find(f => f.id === 'merriweather');
    case 'whisper':
      return MANGA_FONTS.find(f => f.id === 'amatic');
    case 'dialogue':
    default:
      return MANGA_FONTS.find(f => f.id === 'patrick-hand');
  }
}

export function getFontById(id) {
  return MANGA_FONTS.find(f => f.id === id) || MANGA_FONTS[0];
}
