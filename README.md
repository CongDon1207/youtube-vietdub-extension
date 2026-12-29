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

Cloud translation must be enabled for each video. Check [API pricing](https://ai.google.dev/gemini-api/docs/pricing) and [rate limits](https://ai.google.dev/gemini-api/docs/rate-limits) before use. OpenRouter, Groq, DeepSeek and Cloudflare Workers AI also support caption translation.

### Gemini key storage

Keys stay in the current Chrome session by default. After setting up Gemini, select **Remember on this device** and confirm the warning to keep the Gemini key and model list in this browser profile. The extension does not encrypt the saved key. Anyone with profile access may be able to use it. Avoid shared devices.

**Use session only** removes the local copy. The delete key button clears both copies. Replacing the key requires a new opt-in. Remembering a key does not enable cloud translation or speech.

### Default narration voice

Choose **Google TTS** or **Gemini TTS** in the voice tab's **Default narration voice** menu. VietDub remembers the engine. New installations and old browser voice settings use Google TTS, which needs no API key. The previous local-only setting no longer restricts translation or narration. Ollama and Whisper still work locally. Both narration services send translated text to Google when used.

Choosing **Gemini TTS** pauses narration until you enable it for the current video. Set up Gemini access in the translation tab, start dubbing with any translation source, choose one of the 30 [Gemini voices](https://ai.google.dev/gemini-api/docs/speech-generation) and click **Enable for this video**. Gemini 3.8 Flash-Lite TTS may charge per request, including one prefetched line.

**Turn off**, stopping dubbing or leaving the video clears the active Gemini voice. Select **Google TTS** to resume Google narration. If speech fails, captions continue without switching providers.

## Example 2 — TranslateGemma 4B on Windows x64

1. Double-click `Setup-VietDub-AI.cmd` in the unpacked extension folder. Wait for setup to finish. It prepares Python, Whisper and Ollama, downloading missing components, and registers the Chrome launcher for your Windows account.
2. Trong tab **Dịch**, chọn **AI trên máy** và cấp quyền kết nối tới `127.0.0.1`.
3. Download **TranslateGemma 4B** (about 3.3 GB) in the model manager if needed. Keep the `models/` folder when updating VietDub.
4. Select TranslateGemma 4B and start translation with YouTube captions. Choose English audio to use Whisper for speech recognition.

Văn bản được dịch trên máy. Nếu chọn Google TTS, nội dung bản dịch sẽ được gửi đến Google để tạo giọng đọc.

### Starting local AI on demand

Chrome requires a registered [Native Messaging host](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) to launch programs. Run setup once per Windows account and repeat it if you move the extension folder. After updating, reload VietDub at `chrome://extensions/` and refresh YouTube.

With loopback access granted, selecting local AI or Whisper starts the service if needed. Local playback, including Alt + V, can also start it. VietDub reuses a running service and waits up to 45 seconds for startup. Automatic startup uses the prepared components. Download translation models separately in the popup.

Closing the popup or stopping narration leaves the service running. For manual operation or troubleshooting, open `VietDub-AI.cmd`. The existing `/register` and `/stop` commands remain available.

### Local caption performance

Selecting local AI in the popup preloads the chosen model. TranslateGemma 4B uses a 2,048-token context. Hy-MT2 and Hy-MT3 1.8B Q4 use 4,096 tokens. The service keeps up to 1,024 successful translation requests in memory for replay, keyed by model and text. Stopping the service clears the cache.

VietDub requests the first line on its own and translates captions starting within the next 25 seconds of video. **Smart sync** is on by default for local captions. Once captions load, it waits for 6 seconds of coverage and refills if the next untranslated line is less than 2 seconds away. Silent gaps count toward coverage. The popup shows how far the translated captions extend. Seeking prioritizes the new position.

Press Play to skip a wait. VietDub only resumes playback it paused itself and releases the pause after 15 seconds or a translation error. Turn off **Smart sync** to keep playing while translation catches up. The buffer measures captions, so voice generation or network delays can still affect narration.

After updating, stop the old service once with `VietDub-AI.cmd /stop`. Reload the extension, refresh YouTube and select local AI to start the new version. In the YouTube tab's DevTools Console, enable **Verbose** and filter for `[VietDub local]`. The logs show cache hits, caption loading, translation round trips, model loading, prompt processing, generation and TTS in milliseconds. The first translation and first audio times include elapsed time since enabling or seeking, including pauses. Buffer coverage is in video seconds. The logs omit dialogue and audio.
