"""Offline tests for the study room's ViNote adapter, without FFmpeg or models."""
import asyncio
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

import bridge


class AdapterTests(unittest.IsolatedAsyncioTestCase):
    def test_original_cues_are_not_merged(self):
        cues = [(2.25, 6.5, " A "), (6.5, 7, " "), (7, 8.25, "A")]
        self.assertEqual(bridge.timed_segments(iter(cues)), [
            {"start": 2.25, "end": 6.5, "text": "A"},
            {"start": 7.0, "end": 8.25, "text": "A"},
        ])

    async def test_local_scope_restores_upstream_on_failure(self):
        extensions = {".mp4"}
        formatter = object()
        handler = SimpleNamespace(VIDEO_EXTENSIONS=extensions, _merge_and_format_segments=formatter)
        with patch.object(asyncio, "create_subprocess_exec", new_callable=AsyncMock) as spawn:
            with self.assertRaisesRegex(ValueError, "invalid media"):
                with bridge.local_media_scope(handler, bridge.timed_segments):
                    self.assertIs(handler._merge_and_format_segments, bridge.timed_segments)
                    self.assertEqual(handler.VIDEO_EXTENSIONS, {".webm", ".m4v", ".mp4"})
                    self.assertEqual(extensions, {".mp4"})
                    await asyncio.create_subprocess_exec("ffprobe.exe", "input.mp4")
                    spawn.assert_awaited_once_with(
                        "ffprobe.exe", "-protocol_whitelist", "file,pipe",
                        "-format_whitelist", "mov,matroska,webm,mp3,wav", "input.mp4",
                    )
                    raise ValueError("invalid media")
            self.assertIs(asyncio.create_subprocess_exec, spawn)
            self.assertIs(handler._merge_and_format_segments, formatter)
            self.assertIs(handler.VIDEO_EXTENSIONS, extensions)

    async def test_speech_fallback_never_reuses_partial_subtitles(self):
        class Downloader:
            def __init__(self):
                self.base_ydl_opts = {}

        class Transcriber:
            def _format_transcript(self, values):
                return "speech"

        async def transcribe(url, workdir, progress, *, downloader, transcriber):
            downloader._merge_and_format_segments([(1, 2, "abandoned subtitle")])
            if with_speech:
                transcriber._format_transcript(iter([SimpleNamespace(start=3, end=4, text="speech")]))
            return SimpleNamespace(used_subtitles=False, video_title="fixture")

        modules = {
            "backend": SimpleNamespace(),
            "backend.services": SimpleNamespace(),
            "backend.services.video_downloader": SimpleNamespace(VideoDownloader=Downloader),
            "backend.services.audio_transcriber": SimpleNamespace(AudioTranscriber=Transcriber),
            "backend.services.media_ingestion": SimpleNamespace(
                transcribe_remote_media=transcribe, transcribe_local_media=None,
            ),
            "backend.utils": SimpleNamespace(file_handler=None),
            "backend.utils.video_helpers": SimpleNamespace(merge_and_format_segments=lambda cues: ""),
        }
        request = {"kind": "remote", "input": "fixture", "workdir": str(Path(__file__).parent)}
        with patch.dict("sys.modules", modules), patch.object(bridge, "emit") as emit:
            with_speech = True
            await bridge.run(request)
            result = emit.call_args.args[0]
            self.assertEqual(result["engine"], "ViNote/faster-whisper")
            self.assertEqual(result["segments"], [{"start": 3.0, "end": 4.0, "text": "speech"}])
            with_speech = False
            with self.assertRaisesRegex(ValueError, "No original timed segments"):
                await bridge.run(request)
            emit.assert_called_once()


if __name__ == "__main__":
    unittest.main()
