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
        self.hy, self.gemma, self.old_hy, self.qwen = server.CATALOG
        self.chats = []
        settings = patch.multiple(server, PORT=12345, SELECTION=Path(folder.name) / "selected.txt",
                                  jobs={}, ollama=self.api)
        settings.start()
        self.addCleanup(settings.stop)

    def api(self, path, payload=None):
        if path == "tags":
            return {"models": [{"name": model.lower()} for model in self.installed]}
        self.assertEqual(path, "chat")
        self.chats.append(payload)
        text = '{"0":"one","1":"two"}' if "format" in payload else "translated"
        return {"message": {"content": text}}

    def test_requires_project_runtime_and_explicit_selection(self):
        self.assertTrue(server.health()["ollamaOnline"])
        self.assertFalse(server.health()["ollama"])
        self.assertFalse(server.select_model(self.hy))
        self.installed.add(self.hy)
        self.assertFalse(server.health()["ollama"])
        self.assertTrue(server.select_model(self.hy))
        self.assertEqual(server.health()["selectedModel"], self.hy)
        self.assertEqual(server.SELECTION.read_text(), self.hy)
        with patch.object(server, "PORT", 0):
            self.assertFalse(server.health()["ollamaOnline"])
        self.installed = {self.qwen}
        self.assertFalse(server.health()["ollama"])
        with self.assertRaises(ValueError):
            server.translate(["a"], {})
        self.assertFalse(self.chats)

    def test_invalid_or_repeated_requests_never_start_pulls(self):
        with patch.object(server.threading, "Thread") as worker:
            for models in (None, [], {}, self.hy, [self.hy, "unknown"], [[]], [self.hy] * 5):
                self.assertFalse(server.queue_downloads(models))
            self.installed.add(self.hy)
            self.assertTrue(server.queue_downloads([self.hy]))
            worker.assert_not_called()
            self.assertTrue(server.queue_downloads([self.hy, self.gemma, self.gemma]))
            worker.assert_called_once_with(target=server.download_batch, args=([self.gemma],), daemon=True)
            self.assertFalse(server.queue_downloads([self.qwen]))
            self.assertEqual(server.jobs, {self.gemma: "Queued"})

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
            self.assertTrue(server.queue_downloads([self.hy, self.gemma]))
            self.assertTrue(finished.wait(3))
            self.assertEqual(calls, [self.hy, self.gemma])
            self.assertEqual(server.jobs, {self.hy: "Failed"})
            self.assertTrue(server.select_model(self.gemma))
            finished.clear()
            self.assertTrue(server.queue_downloads([self.hy]))
            self.assertTrue(finished.wait(3))
            self.assertEqual(server.jobs, {})
            self.assertEqual(server.health()["selectedModel"], self.gemma)

    def test_stream_progress_and_incomplete_download(self):
        progress = b'{"total":20000000,"completed":5000000}\n'
        with patch.object(server, "urlopen", return_value=io.BytesIO(progress)) as request:
            with self.assertRaises(RuntimeError):
                server.pull_model(self.hy)
            self.assertEqual(server.jobs[self.hy], "25%")
            req = request.call_args.args[0]
            self.assertEqual(req.full_url, server.OLLAMA + "pull")
            self.assertEqual(json.loads(req.data), {"model": self.hy, "stream": True})
        with patch.object(server, "urlopen", return_value=io.BytesIO(b'{"status":"success"}\n')):
            server.pull_model(self.hy)

    def test_each_active_translator_preserves_cue_count_and_order(self):
        self.installed.update(server.CATALOG)
        for model in (self.hy, self.old_hy, self.gemma):
            self.assertTrue(server.select_model(model))
            self.assertEqual(server.translate(["first", "second"], {}), ["translated"] * 2)
            for payload, source in zip(self.chats[-2:], ("first", "second")):
                self.assertEqual(payload["model"], model)
                self.assertEqual(len(payload["messages"]), 1)
                prompt = payload["messages"][0]["content"]
                self.assertTrue(prompt.endswith(source))
                self.assertIn("Vietnamese", prompt)
        self.assertTrue(server.select_model(self.qwen))
        self.assertEqual(server.translate(["first", "second"], {}), ["one", "two"])
        self.assertEqual(self.chats[-1]["model"], self.qwen)
        self.assertIn("format", self.chats[-1])
