"""Optional loopback companion for VietDub. The launcher prepares models before serving."""
import io
import json
import os
from pathlib import Path
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.request import Request, urlopen
from translation_runtime import HY_MT2, HY_MT3, TranslationRuntime, run_translation

ROOT = Path(os.getenv("VIETDUB_HOME", Path.home() / ".vietdub"))
WHISPER = ROOT / "base.en"
MODEL_DIR = Path(__file__).resolve().parents[1] / "models"
SELECTION = MODEL_DIR / "selected.txt"
GEMMA = "translategemma:4b"
CATALOG = {
    HY_MT3: ("Hy-MT3 1.8B Q4", 1.35),
    HY_MT2: ("Hy-MT2 1.8B Q4", 1.13),
    GEMMA: ("TranslateGemma 4B", 3.3),
}
# Only use the private runtime launched with this project's model directory.
PORT = int(os.getenv("VIETDUB_OLLAMA_PORT") or 0)
OLLAMA = f"http://127.0.0.1:{PORT}/api/"
model_lock = threading.Lock()
jobs = {}
asr_lock = threading.Lock()
recognizer = None
runtime = TranslationRuntime()


def context_size(model):
    return 2048 if model == GEMMA else 4096


def whisper_ready():
    files = ("model.bin", "config.json", "tokenizer.json", "vocabulary.txt")
    return all(path.is_file() and path.stat().st_size for path in (WHISPER / name for name in files))


def prepare(repair=False):
    if repair or not whisper_ready():
        from faster_whisper.utils import download_model
        download_model("base.en", output_dir=str(WHISPER))
    if not whisper_ready():
        raise RuntimeError("Missing files after download. Run VietDub-AI.cmd again.")


def listen(audio):
    global recognizer
    from faster_whisper import WhisperModel
    with asr_lock:
        if recognizer is None:
            recognizer = WhisperModel(str(WHISPER), device="cpu", compute_type="int8",
                                      local_files_only=True, cpu_threads=4)
        segments, _ = recognizer.transcribe(io.BytesIO(audio), language="en", beam_size=1,
                                            vad_filter=True, condition_on_previous_text=False)
        return " ".join(segment.text.strip() for segment in segments).strip()


def ollama(path, payload=None):
    data = None if payload is None else json.dumps(payload).encode()
    req = Request(OLLAMA + path, data, {"Content-Type": "application/json"})
    with urlopen(req, timeout=24 if payload else 2) as response:
        return json.load(response)


def installed_models():
    if not PORT:
        raise OSError("Start VietDub-AI.cmd to manage models.")
    tags = ollama("tags")["models"]
    names = {tag["name"].lower() for tag in tags}
    return {model for model in CATALOG if model.lower() in names}


def selection():
    try:
        return SELECTION.read_text(encoding="utf-8").strip()
    except (FileNotFoundError, UnicodeError):
        return ""


def health():
    # Snapshot jobs first. If a pull finishes during the tag lookup, keep polling once more.
    with model_lock:
        pending = jobs.copy()
    try:
        installed = installed_models()
        online = True
    except (OSError, ValueError, KeyError, TypeError):
        installed, online = set(), False
    with model_lock:
        chosen = selection()
    models = [{"id": key, "label": label, "gb": gb, "installed": key in installed,
               "job": pending.get(key, "")} for key, (label, gb) in CATALOG.items()]
    return {"ollamaOnline": online, "modelDirectory": str(MODEL_DIR), "models": models,
            "selectedModel": chosen if chosen in installed else "",
            "ollama": chosen in installed, "whisper": whisper_ready()}


def select_model(model):
    if not isinstance(model, str) or model not in CATALOG or model not in installed_models():
        return False
    with model_lock:
        temp = SELECTION.with_suffix(".tmp")
        temp.write_text(model, encoding="utf-8")
        temp.replace(SELECTION)
    return True


def pull_model(model):
    body = json.dumps({"model": model, "stream": True}).encode()
    req = Request(OLLAMA + "pull", body, {"Content-Type": "application/json"})
    with urlopen(req, timeout=120) as response:
        for line in response:
            event = json.loads(line)
            if event.get("error"):
                raise RuntimeError("Ollama pull failed")
            if event.get("status") == "success":
                return
            total = event.get("total", 0)
            if total > 10_000_000:
                percent = min(100, int(100 * event.get("completed", 0) / total))
                with model_lock:
                    jobs[model] = f"{percent}%"
    raise RuntimeError("Incomplete pull")


def download_batch(batch):
    for model in batch:
        with model_lock:
            jobs[model] = "Downloading"
        try:
            pull_model(model)
            if model not in installed_models():
                raise RuntimeError("Missing model after pull")
        except Exception as exc:
            print(f"Download failed for {model} ({type(exc).__name__})", flush=True)
            with model_lock:
                jobs[model] = "Failed"
        else:
            with model_lock:
                jobs.pop(model, None)


def queue_downloads(models):
    if (not isinstance(models, list) or not 1 <= len(models) <= len(CATALOG)
            or any(not isinstance(m, str) or m not in CATALOG for m in models)):
        return False
    installed = installed_models()
    with model_lock:
        if any(state != "Failed" for state in jobs.values()):
            return False
        batch = [m for m in dict.fromkeys(models) if m not in installed]
        if batch:
            jobs.update(dict.fromkeys(batch, "Queued"))
            threading.Thread(target=download_batch, args=(batch,), daemon=True).start()
    return True


def translate_segment(model, line, report=None):
    # Dedicated translators expect a single user turn per segment. Preserve cue boundaries.
    if model == HY_MT2:
        prompt = "Translate the following segment into Vietnamese, without additional explanation.\n\n"
    elif model == HY_MT3:
        prompt = ("Translate the following text into Vietnamese. Note that you should only output "
                  "the translated result without any additional explanation:\n\n")
    else:
        prompt = ("You are a professional English (en) to Vietnamese (vi) translator. "
                  "Your goal is to accurately convey the meaning and nuances of the original English "
                  "text while adhering to Vietnamese grammar, vocabulary, and cultural sensitivities.\n"
                  "Produce only the Vietnamese translation, without any additional explanations or "
                  "commentary. Please translate the following English text into Vietnamese:\n\n\n")
    payload = {"model": model, "stream": False,
               "messages": [{"role": "user", "content": prompt + line}],
               "options": {"temperature": 0, "num_ctx": context_size(model), "num_predict": 512}}
    return run_translation(ollama, payload, report)


def translate(lines, context, report=None):
    model = selection()
    if model not in installed_models():
        raise ValueError("Select an installed model first")
    if report is not None:
        report["batchSize"] = 1
    if not all(isinstance(line, str) for line in lines):
        raise ValueError("Invalid caption")
    return runtime.translate(model, lines, None, report,
                             lambda: [translate_segment(model, line, report) for line in lines])


class Handler(BaseHTTPRequestHandler):
    def reply(self, status, data):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        origin = self.headers.get("Origin", "")
        if (self.headers.get("Host") != "127.0.0.1:8765" or self.headers.get("X-VietDub") != "1"
                or (origin and not origin.startswith("chrome-extension://"))):
            return self.reply(403, {})
        try:
            length = int(self.headers.get("Content-Length", 0))
            if not 0 < length <= 2_000_000:
                return self.reply(413, {})
            body = self.rfile.read(length)
            if self.path == "/listen":
                return self.reply(200, {"text": listen(body)})
            data = json.loads(body)
            if self.path == "/health":
                return self.reply(200, health())
            if self.path == "/warm" and isinstance(data, dict):
                model = data.get("model")
                if not isinstance(model, str) or model not in CATALOG or model not in installed_models():
                    return self.reply(400, {})
                runtime.warm(model, context_size(model), ollama)
                return self.reply(200, {})
            if self.path == "/download" and isinstance(data, dict):
                return self.reply(202 if queue_downloads(data.get("models")) else 400, {})
            if self.path == "/select" and isinstance(data, dict):
                return self.reply(200 if select_model(data.get("model")) else 400, {})
            if (self.path == "/translate" and isinstance(data, dict)
                    and isinstance(data.get("lines"), list) and "context" in data
                    and 0 < len(data["lines"]) <= 6):
                result = {}
                result["translations"] = translate(data["lines"], data["context"], result)
                return self.reply(200, result)
            self.reply(400, {})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as exc:
            # Avoid logging the submitted audio or dialogue.
            self.log_error("VietDub %s: %s", self.path, type(exc).__name__)
            self.reply(503, {})


if __name__ == "__main__":
    if "--check" in sys.argv:
        sys.exit(0 if whisper_ready() else 1)
    if "--prepare" in sys.argv or "--ensure" in sys.argv:
        prepare(repair="--prepare" in sys.argv)
    else:
        with ThreadingHTTPServer(("127.0.0.1", 8765), Handler) as server:
            server.daemon_threads = True
            stop = ROOT / "stop.request"
            stop.unlink(missing_ok=True)
            server.timeout = 1
            print("VietDub AI http://127.0.0.1:8765 - Ctrl+C to stop", flush=True)
            try:
                while not stop.exists():
                    server.handle_request()
            except KeyboardInterrupt:
                pass
