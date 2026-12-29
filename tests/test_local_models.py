"""Exercise the local model manager without downloading weights or starting Ollama."""
import io
import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "local-ai"))
import server


class ModelTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.installed = set()
        self.gemma = server.GEMMA
        self.qwen = "qwen3:4b-instruct"
        self.chats = []
        settings = patch.multiple(server, PORT=12345, SELECTION=Path(folder.name) / "selected.txt",
                                  jobs={}, ollama=self.api, runtime=server.TranslationRuntime())
        settings.start()
        self.addCleanup(settings.stop)

    def api(self, path, payload=None):
        if path == "tags":
            return {"models": [{"name": model.lower()} for model in self.installed]}
        self.chats.append(payload)
        if path == "generate":
            self.assertIn(payload["model"], (server.HY_MT2, server.HY_MT3))
            return {"response": "translated"}
        self.assertEqual(path, "chat")
        text = "translated"
        return {"message": {"content": text}, "load_duration": 1_250_000,
                "prompt_eval_duration": 2_000_000, "eval_duration": 47_000_000}

    def test_catalog_excludes_retired_model(self):
        retired = [self.qwen, "hf.co/tencent/HY-MT1.5-1.8B-GGUF:Q4_K_M",
                   "hf.co/tieubaoca/Hy-MT3-1.8B-en-vi-GGUF:Q8_0"]
        self.installed.update(retired)
        self.installed.update(server.CATALOG)
        self.assertEqual([m["id"] for m in server.health()["models"]],
                         [server.HY_MT3, server.HY_MT2, self.gemma])
        for model in retired:
            self.assertFalse(server.select_model(model))
            self.assertFalse(server.queue_downloads([model]))

    def test_requires_project_runtime_and_explicit_selection(self):
        self.assertTrue(server.health()["ollamaOnline"])
        self.assertFalse(server.health()["ollama"])
        self.assertFalse(server.select_model(self.gemma))
        self.installed.add(self.gemma)
        self.assertFalse(server.health()["ollama"])
        self.assertTrue(server.select_model(self.gemma))
        self.assertEqual(server.health()["selectedModel"], self.gemma)
        self.assertEqual(server.SELECTION.read_text(), self.gemma)
        with patch.object(server, "PORT", 0):
            self.assertFalse(server.health()["ollamaOnline"])
        self.installed = {self.qwen}
        self.assertFalse(server.health()["ollama"])
        with self.assertRaises(ValueError):
            server.translate(["a"], {})
        self.assertFalse(self.chats)

    def test_invalid_or_repeated_requests_never_start_pulls(self):
        with patch.object(server.threading, "Thread") as worker:
            oversized = [self.gemma] * (len(server.CATALOG) + 1)
            for models in (None, [], {}, self.gemma, [self.gemma, "unknown"], [[]], oversized):
                self.assertFalse(server.queue_downloads(models))
            self.assertTrue(server.queue_downloads([self.gemma]))
            worker.assert_called_once_with(target=server.download_batch, args=([self.gemma],), daemon=True)
            self.assertFalse(server.queue_downloads([self.gemma]))
            self.assertEqual(server.jobs, {self.gemma: "Queued"})
            server.jobs.clear()
            self.installed.add(self.gemma)
            self.assertTrue(server.queue_downloads([self.gemma]))
            worker.assert_called_once()

    def test_queue_survives_failure_and_supports_retry(self):
        calls = []
        finished = threading.Event()
        worker = server.download_batch

        def finish(batch):
            try:
                worker(batch)
            finally:
                finished.set()

        def pull(model):
            calls.append(model)
            if len(calls) == 1:
                raise OSError("interrupted")
            self.installed.add(model)

        with patch.object(server, "pull_model", pull), patch.object(server, "download_batch", finish):
            self.assertTrue(server.queue_downloads([self.gemma]))
            self.assertTrue(finished.wait(3))
            self.assertEqual(calls, [self.gemma])
            self.assertEqual(server.jobs, {self.gemma: "Failed"})
            finished.clear()
            self.assertTrue(server.queue_downloads([self.gemma]))
            self.assertTrue(finished.wait(3))
            self.assertEqual(server.jobs, {})
            self.assertTrue(server.select_model(self.gemma))
            self.assertEqual(server.health()["selectedModel"], self.gemma)

    def test_stream_progress_and_incomplete_download(self):
        progress = b'{"total":20000000,"completed":5000000}\n'
        with patch.object(server, "urlopen", return_value=io.BytesIO(progress)) as request:
            with self.assertRaises(RuntimeError):
                server.pull_model(self.gemma)
            self.assertEqual(server.jobs[self.gemma], "25%")
            req = request.call_args.args[0]
            self.assertEqual(req.full_url, server.OLLAMA + "pull")
            self.assertEqual(json.loads(req.data), {"model": self.gemma, "stream": True})
        with patch.object(server, "urlopen", return_value=io.BytesIO(b'{"status":"success"}\n')):
            server.pull_model(self.gemma)

    def test_each_active_translator_preserves_cue_count_and_order(self):
        self.installed.update(server.CATALOG)
        self.assertTrue(server.select_model(self.gemma))
        self.assertEqual(server.translate(["first", "second"], {}), ["translated"] * 2)
        for payload, source in zip(self.chats, ("first", "second")):
            self.assertEqual(payload["model"], self.gemma)
            self.assertEqual(len(payload["messages"]), 1)
            prompt = payload["messages"][0]["content"]
            self.assertTrue(prompt.endswith(source))
            self.assertIn("Vietnamese", prompt)

    def test_hy_models_use_source_text_and_separate_caches(self):
        self.installed.update(server.CATALOG)
        for model in (server.HY_MT2, server.HY_MT3):
            self.assertTrue(server.select_model(model))
            self.assertEqual(server.translate(["first"], {}), ["translated"])
            payload = self.chats[-1]
            self.assertEqual(payload["model"], model)
            self.assertTrue(payload["raw"])
            self.assertTrue(payload["prompt"].endswith("first<｜hy_Assistant｜>"))
            self.assertEqual(payload["options"]["num_ctx"], 4096)
        self.assertEqual(len(self.chats), 2)

    def test_translation_timings_and_model_specific_context_size(self):
        self.installed.update(server.CATALOG)
        self.assertTrue(server.select_model(self.gemma))
        report = {}
        server.translate(["first", "second"], {}, report)
        self.assertEqual(report, {"batchSize": 1, "timings": {
            "loadMs": 2.5, "promptMs": 4, "generationMs": 94}})
        self.assertEqual(self.chats[-1]["options"]["num_ctx"], 2048)

    def test_replay_cache_ignores_unused_context(self):
        self.installed.update(server.CATALOG)
        lines = ["first", "second"]
        server.select_model(self.gemma)
        result = server.translate(lines, {})
        result[0] = "modified"
        report = {}
        self.assertEqual(server.translate(lines, {"before": ["other"]}, report), ["translated"] * 2)
        self.assertEqual(report, {"batchSize": 1, "cached": True})
        self.assertEqual(len(self.chats), 2)

    def test_cache_is_bounded_and_does_not_store_incomplete_results(self):
        self.installed.add(self.gemma)
        server.select_model(self.gemma)
        server.runtime.capacity = 1
        for bad in ({"message": {"content": " "}}, {"message": {"content": "partial"}, "done_reason": "length"}):
            with patch.object(server, "ollama", side_effect=[self.api("tags"), bad]):
                with self.assertRaises(ValueError):
                    server.translate(["a"], {})
        for line in ["a", "a", "b", "a"]:
            server.translate([line], {})
        self.assertEqual(len(self.chats), 3)
        self.assertEqual(len(server.runtime.cache), 1)

    def test_warm_endpoint_only_loads_installed_models_without_changing_selection(self):
        self.installed.add(self.gemma)
        handler = object.__new__(server.Handler)
        handler.path = "/warm"
        handler.reply = lambda status, data: status
        for model, status in [("unknown", 400), (self.qwen, 400), (self.gemma, 200)]:
            body = json.dumps({"model": model}).encode()
            handler.headers = {"Content-Length": str(len(body)), "Host": "127.0.0.1:8765", "X-VietDub": "1"}
            handler.rfile = io.BytesIO(body)
            self.assertEqual(handler.do_POST(), status)
        self.assertEqual(self.chats, [{"model": self.gemma, "stream": False, "options": {"num_ctx": 2048}}])
        self.assertEqual(server.selection(), "")

    def test_overlapping_warm_requests_coalesce_and_can_retry_after_failure(self):
        def failing_request(path, payload):
            server.runtime.warm(self.gemma, 2048, self.api)
            raise OSError("offline")
        with self.assertRaises(OSError):
            server.runtime.warm(self.gemma, 2048, failing_request)
        self.assertFalse(self.chats)
        server.runtime.warm(self.gemma, 2048, self.api)
        self.assertEqual(len(self.chats), 1)
