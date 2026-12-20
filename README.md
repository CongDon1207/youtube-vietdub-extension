# YouTube VietDub

VietDub dịch phụ đề YouTube sang tiếng Việt và đọc bản dịch thành tiếng. Có thể bắt đầu bằng Google Dịch và Google TTS mà không cần khóa API.

## Cài đặt trên Chrome

1. Tải ZIP từ GitHub và giải nén vào thư mục có quyền ghi.
2. Mở `chrome://extensions/`, bật **Chế độ dành cho nhà phát triển**, chọn **Tải tiện ích đã giải nén** và trỏ đến thư mục có `manifest.json`.
3. Mở video có phụ đề tiếng Anh, nhấn **nút micro VN** trên thanh điều khiển YouTube để bật thuyết minh bằng **Google Dịch**. Nhấn lần nữa để dừng. Sau khi cập nhật, tải lại tiện ích và làm mới YouTube.

Tab **Dịch** dùng để chọn nguồn dịch, tab **Giọng đọc** để chỉnh giọng và tốc độ, tab **Phụ đề** để chọn ngôn ngữ và cỡ chữ (14–48 px). Nguồn Google hoặc AI trên máy được bật gần nhất sẽ dùng cho phím tắt **Alt + V**.

## Ví dụ 1 — Dùng API Gemini

1. Tạo khóa tại [Google AI Studio](https://aistudio.google.com/api-keys). Trong tab **Dịch**, chọn **AI đám mây** rồi chọn **Gemini**.
2. Cấp quyền truy cập, dán khóa API. Nếu danh sách model chưa hiện, nhấn Enter sau khi nhập khóa.
3. Chọn **Phụ đề YouTube**, chọn `gemini-3.1-flash-lite` nếu có, rồi bật dịch. Tên model đang dùng hiển thị ở phần đầu.
4. Với video không có phụ đề, chọn **Âm thanh video** và model Gemini hỗ trợ âm thanh. Tiện ích sẽ gửi các đoạn âm thanh dài 5 giây đến Google.

Khi bật lại Gemini với cùng mô hình trên cùng video, VietDub dùng lại các đoạn phụ đề đã dịch trong tab đó. Bản dịch tạm được xóa khi chuyển video, tải lại trang hoặc đóng tab.

Khóa chỉ được lưu trong phiên Chrome hiện tại. Xem [giá API](https://ai.google.dev/gemini-api/docs/pricing) và [giới hạn sử dụng](https://ai.google.dev/gemini-api/docs/rate-limits) trước khi dùng. Cần bật dịch đám mây cho từng video. OpenRouter, Groq, DeepSeek và Cloudflare Workers AI cũng hỗ trợ dịch phụ đề.

## Ví dụ 2 — Dùng Qwen3 trên máy Windows x64

1. Chạy `VietDub-AI.cmd` để chuẩn bị Ollama và Whisper. Giữ cửa sổ dịch vụ mở trong lúc cài đặt hoặc sử dụng thủ công.
2. Trong tab **Dịch**, chọn **AI trên máy** và cấp quyền kết nối tới `127.0.0.1`.
3. Mở phần quản lý model, chọn **Qwen3 4B Instruct** (khoảng 2,5 GB) rồi tải xuống. Bỏ qua bước này nếu model đã có. Khi cập nhật tiện ích, giữ lại thư mục `models/`.
4. Chọn Qwen3, chọn **Phụ đề YouTube** và bật dịch. Chọn âm thanh tiếng Anh để dùng Whisper nhận dạng lời nói.

Văn bản được dịch trên máy. Nếu chọn Google TTS, nội dung bản dịch sẽ được gửi đến Google để tạo giọng đọc.

### Khởi động từ popup

Mở PowerShell tại thư mục tiện ích và chạy `.\VietDub-AI.cmd /register` một lần. Chạy lại lệnh này nếu chuyển thư mục. Thao tác đăng ký [Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) cho tiện ích trên tài khoản Windows hiện tại.

Khi dịch vụ chưa chạy, nhấn nút khởi động trong mục AI trên máy. Đóng popup hoặc dừng đọc không tắt dịch vụ. Để tắt, chạy `.\VietDub-AI.cmd /stop`.
