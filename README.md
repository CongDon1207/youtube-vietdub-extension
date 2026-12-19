# YouTube VietDub

VietDub translates YouTube videos into Vietnamese and reads the translation aloud. Start with Google Translate and Google TTS without an API key.

## Install in Chrome

1. Download the ZIP from GitHub and extract it to a writable folder.
2. Open `chrome://extensions/`, enable **Developer mode**, click **Load unpacked** and select the folder containing `manifest.json`.
3. Open a video with English captions and press **Alt + V**. Press it again to stop. After an update, reload the extension and refresh YouTube.

Use the first tab to choose a translator, the second to adjust voice and speed, and the third to change subtitle language and size (14–48 px). The last Google or local translator you start becomes the default for **Alt + V**.

## Example 1 — Gemini API

1. Create a key in [Google AI Studio](https://aistudio.google.com/api-keys). In the translation tab, choose cloud AI and select **Gemini**.
2. Grant access, paste the key and press Enter if the model list does not appear.
3. Choose YouTube captions, select `gemini-3.1-flash-lite` if available and press the start button. The header shows the active model.
4. For videos without captions, choose video audio and an audio-capable Gemini model. This sends five-second audio clips to Google.

Keys last for the current Chrome session. Check [pricing](https://ai.google.dev/gemini-api/docs/pricing) and [limits](https://ai.google.dev/gemini-api/docs/rate-limits) before starting. Cloud translation requires activation per video. OpenRouter, Groq, DeepSeek and Cloudflare Workers AI also support captions.

## Example 2 — Local Qwen3 on Windows x64

1. Run `VietDub-AI.cmd` once to prepare Ollama and Whisper. Keep the window open during setup and manual use.
2. Choose local AI in the translation tab and allow access to `127.0.0.1`.
3. Expand model management, select **Qwen3 4B Instruct** (about 2.5 GB) and download it. Skip this step if already installed. Keep the `models/` folder when updating.
4. Select Qwen3, choose YouTube captions and press the Qwen3 start button. Choose English audio instead to use Whisper for speech recognition.

Translation runs locally. Google TTS still receives the translated text when selected.

### Start from the popup

Run `.\VietDub-AI.cmd /register` once in PowerShell from the extension folder. Repeat after moving it. This registers a [Chrome native host](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) for this extension under your Windows account.

When offline, use the service start button in the local AI panel. Closing the popup or stopping narration leaves the service running. To shut it down, run `.\VietDub-AI.cmd /stop`.
