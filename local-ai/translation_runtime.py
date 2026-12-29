"""Session-only translation cache and best-effort Ollama preloading."""
from collections import OrderedDict
import json
import threading


HY_MT2 = "hf.co/tencent/Hy-MT2-1.8B-GGUF:Q4_K_M"
HY_MT3 = "hf.co/tencent/Hy-MT3-1.8B-GGUF:Q4_K_M"


def run_translation(ollama, payload, report):
    if payload["model"] in (HY_MT2, HY_MT3):
        # Use the GGUF template because the imported Ollama template omits the source text.
        prompt = payload.pop("messages")[0]["content"]
        payload.update(raw=True, prompt=f"<｜hy_begin▁of▁sentence｜><｜hy_User｜>{prompt}<｜hy_Assistant｜>")
        payload["options"]["stop"] = ["<｜hy_place▁holder▁no▁2｜>", "<｜hy_place▁holder▁no▁8｜>"]
        response = ollama("generate", payload)
        text = response["response"]
    else:
        response = ollama("chat", payload)
        text = response["message"]["content"]
    if response.get("done_reason") == "length" or not text.strip():
        raise ValueError("Incomplete translation")
    if report is not None:
        timings = report.setdefault("timings", {})
        for field, label in (("load_duration", "loadMs"), ("prompt_eval_duration", "promptMs"),
                             ("eval_duration", "generationMs")):
            duration = response.get(field)
            if isinstance(duration, int) and duration >= 0:
                timings[label] = timings.get(label, 0) + round(duration / 1_000_000, 2)
    return text.strip()


class TranslationRuntime:
    def __init__(self, capacity=1024):
        self.cache = OrderedDict()
        self.capacity = capacity
        self.warming = set()
        self.lock = threading.Lock()

    def warm(self, model, context_size, ollama):
        with self.lock:
            if model in self.warming:
                return
            self.warming.add(model)
        try:
            ollama("chat", {"model": model, "stream": False, "options": {"num_ctx": context_size}})
        finally:
            with self.lock:
                self.warming.discard(model)

    def translate(self, model, lines, context, report, run):
        key = json.dumps([model, lines, context], ensure_ascii=False, sort_keys=True)
        if len(key) > 4096:
            return run()
        with self.lock:
            if key in self.cache:
                self.cache.move_to_end(key)
                if report is not None:
                    report["cached"] = True
                return list(self.cache[key])
        result = run()
        if all(isinstance(line, str) and line.strip() for line in result):
            with self.lock:
                self.cache[key] = tuple(result)
                if len(self.cache) > self.capacity:
                    self.cache.popitem(last=False)
        return result
