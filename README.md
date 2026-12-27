# MangaVerse Studio — Web App Dịch & Redraw Manga / Truyện Chữ AI

## Tính năng nổi bật
1. **Dịch & Redraw Manga đa ngôn ngữ sang tiếng Việt**:
   - Hỗ trợ tải nhiều trang ảnh manga (Nhật, Hàn, Trung, Anh, v.v.).
   - Tự động nhận diện chữ (OCR), xác định vị trí bong bóng thoại/hộp dẫn chuyện/SFX, xóa chữ gốc (Auto-Redraw lấy màu nền tự động hoặc làm mờ SFX) và chèn lời dịch tiếng Việt.
   - **14+ Font chữ tiếng Việt** theo từng sắc thái Manga (Thoại chuẩn, Hét lớn, Dẫn chuyện, Viết tay/Thì thầm, SFX) tự động khớp với phong cách chữ gốc và dễ dàng tùy chỉnh lại.
   - **Trình chỉnh sửa trực quan**: kéo thả khung thoại, đổi cỡ chữ/màu/viền/góc xoay, so sánh **Ảnh gốc / Bản dịch**, dùng **Cọ Redraw** và **Tẩy khôi phục ảnh gốc**, xuất ảnh PNG chất lượng cao.
2. **Dịch & Đọc Truyện Chữ (Light Novel / Web Novel)**:
   - Dán văn bản hoặc tải file `.txt` / `.md` bất kỳ ngôn ngữ nào.
   - Tự động chia đoạn để dịch mượt mà kèm thanh tiến trình, hỗ trợ chế độ **Đọc Song Ngữ** hoặc **Chỉ Tiếng Việt**, đổi font, cỡ chữ và nền đọc (Tối / Giấy vàng Sepia / Sáng).
3. **Dịch sát nghĩa theo mạch cốt truyện (Story Memory & Glossary)**:
   - Mỗi bộ truyện có bộ nhớ riêng gồm **Tóm tắt cốt truyện tự động cập nhật**, **Bảng nhân vật & cách xưng hô**, và **Phong cách dịch**.
4. **Thư viện, Tag Thể Loại & Lưu Tiến Độ Đọc**:
   - Phân loại theo tag thể loại (có thể tự tạo tag mới), lọc/tìm kiếm nhanh, mục **Tiếp tục đọc** tự động lưu trang/chương đang đọc.
5. **Thông báo Tiến Trình Dịch thời gian thực**:
   - Thanh tiến trình ở góc trên bên phải + thông báo Toast khi dịch xong từng trang/chương, có thể hủy hoặc mở truyện ngay.

## Cách chạy ứng dụng trên Windows
Mở PowerShell tại thư mục dự án và chạy:
```powershell
powershell -ExecutionPolicy Bypass -File .\start-server.ps1
```
Sau đó mở trình duyệt và truy cập: **http://localhost:8765**

## Cấu hình AI (Gemini / OpenAI)
- Mặc định ứng dụng chạy ở **Chế độ Demo** (có sẵn 1 bộ Manga JP mẫu và 1 bộ Truyện chữ mẫu để bạn bấm dịch & redraw thử ngay).
- Để dịch ảnh và truyện chữ thật của bạn, vào mục **Cài đặt AI** trên thanh điều hướng → chọn **Google Gemini API** (khuyên dùng `gemini-2.5-flash`) hoặc **OpenAI API** (`gpt-4o-mini` / `gpt-4o`) và dán API key của bạn.
