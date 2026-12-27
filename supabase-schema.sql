-- ============================================================
-- MangaVerse Studio — Supabase Database Schema (Hybrid with Google Drive)
-- Chạy 1 lần duy nhất trong Supabase Dashboard -> SQL Editor -> New Query
-- ============================================================

-- 1. Bảng lưu cấu hình hệ thống (Logo/Tên web, Thể loại, Tài khoản & Phân quyền, Thông báo, Báo lỗi)
CREATE TABLE IF NOT EXISTS public.mv_kv_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Bảng lưu từng bộ truyện (Manga & Light Novel: Tập, Chương, Chữ, Khung thoại, Bình luận, Tiến độ)
-- Ảnh nặng được tự động đẩy sang Google Drive và chỉ lưu link ảnh gọn nhẹ trong cột data!
CREATE TABLE IF NOT EXISTS public.mv_stories (
  id TEXT PRIMARY KEY,
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Bật Row Level Security (RLS)
ALTER TABLE public.mv_kv_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mv_stories ENABLE ROW LEVEL SECURITY;

-- Cấp quyền đọc/ghi cho role anon & authenticated
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mv_kv_settings TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mv_stories TO anon, authenticated;

-- Policy cho phép ứng dụng MangaVerse Studio đọc/ghi qua Anon Key
DROP POLICY IF EXISTS "Allow read settings" ON public.mv_kv_settings;
CREATE POLICY "Allow read settings" ON public.mv_kv_settings FOR SELECT USING (true);

DROP POLICY IF EXISTS "Allow write settings" ON public.mv_kv_settings;
CREATE POLICY "Allow write settings" ON public.mv_kv_settings FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow read stories" ON public.mv_stories;
CREATE POLICY "Allow read stories" ON public.mv_stories FOR SELECT USING (true);

DROP POLICY IF EXISTS "Allow write stories" ON public.mv_stories;
CREATE POLICY "Allow write stories" ON public.mv_stories FOR ALL USING (true) WITH CHECK (true);
