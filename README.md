# YouTube VietDub — Thuyết Minh Tiếng Việt

Extension cho Google Chrome (Manifest V3) giúp **tự động dịch phụ đề tiếng Anh sang tiếng Việt** và **đọc thuyết minh đồng bộ theo video YouTube**, hoàn toàn miễn phí, không cần API key.

## Tính năng chính
- **Giọng đọc tiếng Việt miễn phí dùng ngay:** Mặc định dùng **Google TTS** (hoạt động ổn định trên mọi máy Chrome Windows), kèm tùy chọn chuyển sang **giọng hệ thống / Edge Neural** (Web Speech API) nếu trình duyệt có cài sẵn.
- **Gộp câu thông minh & đồng bộ tốc độ:** Tự động ghép các đoạn phụ đề ngắn rời rạc thành câu hoàn chỉnh trước khi dịch và đọc; tự động tăng/giảm tốc độ đọc (`preservesPitch = true`) để không bị trễ nhịp so với video.
- **Tự động giảm tiếng gốc (Auto-Ducking):** Hạ âm lượng video gốc khi giọng thuyết minh đang nói và khôi phục lại khi có khoảng lặng.
- **Phụ đề song ngữ Anh – Việt:** Hiển thị lớp phụ đề song ngữ (hoặc chỉ tiếng Việt / ẩn phụ đề) với cỡ chữ tùy chỉnh.
- **Điều khiển nhanh:** Nút micro **VN** ngay trên thanh công cụ trình phát YouTube hoặc phím tắt **`Alt + V`**.

## Hướng dẫn cài đặt vào Google Chrome
1. Mở Google Chrome và truy cập địa chỉ: `chrome://extensions/`
2. Bật công tắc **Developer mode (Chế độ dành cho nhà phát triển)** ở góc trên bên phải.
3. Nhấn nút **Load unpacked (Tải tiện ích đã giải nén)** ở góc trên bên trái.
4. Chọn thư mục `youtube-vietdub-extension`.
5. Mở một video tiếng Anh bất kỳ trên YouTube (nhớ tải lại trang nếu tab YouTube đã mở trước khi cài).
6. Nhấn vào nút biểu tượng **Micro + VN** trên thanh điều khiển video (hoặc nhấn **`Alt + V`**) để bắt đầu nghe thuyết minh.

## Lưu ý
- Video cần có phụ đề (phụ đề do tác giả tạo hoặc phụ đề tiếng Anh tự động của YouTube).
- Nếu bạn bật extension trên một tab YouTube đã mở sẵn từ trước khi cài, hãy nhấn `F5` tải lại trang một lần để extension gắn vào trình phát.
