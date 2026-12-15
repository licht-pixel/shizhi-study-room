"""ViNote adapter: reuse its real ingestion/ASR classes; retain unmerged cue times.
Protocol: one JSON request on stdin, bounded NDJSON progress/result on stdout.
No public HTTP server, model key, or user-controlled command is involved.
"""
import asyncio
import contextlib
import importlib.util
import json
import logging
import os
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
UPSTREAM = ROOT / "upstream"
REVISION = "e8e46a144caa718eb85bf053619892fc261fc1f9"
OUT = sys.stdout

def emit(event):
    OUT.write(json.dumps(event, ensure_ascii=False) + "\n")
    OUT.flush()

def probe():
    missing = [name for name in ("yt_dlp", "faster_whisper", "openai", "dotenv", "requests") if importlib.util.find_spec(name) is None]
    missing += [name for name in ("ffmpeg", "ffprobe", "git") if not shutil.which(name)]
    if not (UPSTREAM / "backend/services/media_ingestion.py").is_file():
        missing.append("ViNote source")
    actual_revision = None
    try:
        command = ["git", "-c", "safe.directory=" + UPSTREAM.as_posix(), "-C", str(UPSTREAM)]
        actual_revision = subprocess.check_output(command + ["rev-parse", "HEAD"], text=True, stderr=subprocess.DEVNULL, timeout=10).strip()
        dirty = subprocess.check_output(command + ["status", "--porcelain", "--untracked-files=no"], text=True, stderr=subprocess.DEVNULL, timeout=10).strip()
        if actual_revision != REVISION:
            missing.append("Pinned ViNote revision mismatch")
        if dirty:
            missing.append("ViNote tracked source modified")
    except (OSError, subprocess.SubprocessError):
        missing.append("Cannot verify ViNote revision")
    return {"ready": not missing, "missing": missing, "revision": actual_revision, "expectedRevision": REVISION, "engine": "ViNote / subtitle-first / faster-whisper", "model": os.getenv("ASR_MODEL", "base")}

def validate_local_header(filename):
    # Do not hand playlists, HTML, scripts or arbitrary paths to media decoders.
    path = Path(filename)
    with path.open("rb") as media:
        head = media.read(32)
    ext = path.suffix.lower()
    valid = False
    if ext in {".mp4", ".mov", ".m4v", ".m4a"}:
        valid = head[4:8] in {b"ftyp", b"moov", b"mdat", b"free", b"wide"}
    elif ext in {".mkv", ".webm"}:
        valid = head[:4] == b"\x1a\x45\xdf\xa3"
    elif ext == ".wav":
        valid = head[:4] in {b"RIFF", b"RF64"} and head[8:12] == b"WAVE"
    elif ext == ".mp3":
        valid = head[:3] == b"ID3" or (len(head) >= 2 and head[0] == 255 and head[1] & 224 == 224)
    if not valid:
        raise ValueError("Unsupported media header")

@contextlib.contextmanager
def local_media_scope(file_handler, capture):
    # ViNote imports the formatter by name. Only this single-job subprocess may
    # replace it, and neither the original set nor the upstream files are mutated.
    original_spawn = asyncio.create_subprocess_exec
    original_extensions = file_handler.VIDEO_EXTENSIONS
    original_formatter = file_handler._merge_and_format_segments

    async def local_spawn(program, *args, **kwargs):
        if Path(str(program)).stem.lower() in {"ffmpeg", "ffprobe"}:
            args = ("-protocol_whitelist", "file,pipe", "-format_whitelist", "mov,matroska,webm,mp3,wav", *args)
        return await original_spawn(program, *args, **kwargs)

    try:
        asyncio.create_subprocess_exec = local_spawn
        file_handler.VIDEO_EXTENSIONS = original_extensions | {".webm", ".m4v"}
        file_handler._merge_and_format_segments = capture
        yield
    finally:
        file_handler._merge_and_format_segments = original_formatter
        file_handler.VIDEO_EXTENSIONS = original_extensions
        asyncio.create_subprocess_exec = original_spawn


async def validate_duration(filename):
    probe_process = await asyncio.create_subprocess_exec("ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", filename,
                                     stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    try:
        out, _ = await asyncio.wait_for(probe_process.communicate(), timeout=30)
    except asyncio.TimeoutError:
        probe_process.kill()
        await probe_process.wait()
        raise
    duration = float(json.loads(out).get("format", {}).get("duration", 0))
    if probe_process.returncode != 0 or duration <= 0 or duration > 43200:
        raise ValueError("Invalid media duration")

def timed_segments(cues):
    """Keep the original source positions, before ViNote merges adjacent cues."""
    result = []
    for start, end, text in cues:
        text = str(text).strip()
        if text:
            result.append({"start": float(start), "end": float(end), "text": text})
    return result


async def run(request):
    from backend.services.media_ingestion import transcribe_remote_media, transcribe_local_media
    from backend.services.video_downloader import VideoDownloader
    from backend.services.audio_transcriber import AudioTranscriber
    from backend.utils import file_handler
    from backend.utils.video_helpers import merge_and_format_segments

    subtitles = []

    def capture(cues):
        nonlocal subtitles
        subtitles = timed_segments(cues)
        return merge_and_format_segments(cues)

    class TimedDownloader(VideoDownloader):
        def __init__(self):
            super().__init__()
            self.base_ydl_opts.update({"socket_timeout": 30, "retries": 2, "fragment_retries": 2, "noplaylist": True, "max_filesize": 512 * 1024 * 1024})
        def _merge_and_format_segments(self, cues):
            return capture(cues)

    class TimedTranscriber(AudioTranscriber):
        speech = ()

        def _format_transcript(self, values, *args, **kwargs):
            values = list(values)
            self.speech = timed_segments((s.start, s.end, s.text) for s in values)
            return super()._format_transcript(values, *args, **kwargs)

    stages = {"checking_subtitles": "检查视频字幕", "subtitle_ready": "已取得原始字幕与时间轴", "extracting_audio": "正在提取本地视频音频", "downloading_audio": "字幕不可用，正在下载音频", "transcribing_audio": "正在语音转录（首次使用会下载 Whisper 模型）"}
    async def progress(stage):
        emit({"type": "progress", "stage": stage, "message": stages.get(stage, "正在转录")})
    temp = Path(request["workdir"]).resolve()
    temp.mkdir(parents=True, exist_ok=True)
    transcriber = TimedTranscriber()
    if request["kind"] == "local":
        validate_local_header(request["input"])
        with local_media_scope(file_handler, capture):
            await validate_duration(request["input"])
            result = await transcribe_local_media(
                request["input"], temp, "transcription", progress, transcriber=transcriber,
            )
    else:
        result = await transcribe_remote_media(
            request["input"], temp, progress, downloader=TimedDownloader(), transcriber=transcriber,
        )
    # A failed subtitle attempt can leave cues behind before ViNote falls back
    # to ASR. Only report timestamps from the source that actually succeeded.
    segments = subtitles if result.used_subtitles else transcriber.speech
    if not segments:
        raise ValueError("No original timed segments")
    emit({"type": "result", "title": result.video_title, "segments": segments, "engine": "ViNote/subtitles" if result.used_subtitles else "ViNote/faster-whisper", "revision": REVISION})

if __name__ == "__main__":
    if "--probe" in sys.argv:
        emit(probe())
    else:
        logging.basicConfig(level=logging.ERROR)
        try:
            request = json.loads(sys.stdin.readline())
            if not probe()["ready"]:
                emit({"type": "error", "message": "ViNote 转录依赖未就绪，请运行安装脚本"})
                sys.exit(2)
            # yt-dlp and imported providers may print; stdout is reserved for IPC.
            sys.path.insert(0, str(UPSTREAM))
            with contextlib.redirect_stdout(sys.stderr):
                asyncio.run(run(request))
        except Exception as exc:
            # Do not expose URLs, filesystem paths, cookies, or model data in errors.
            logging.error("ViNote transcription failed (%s)", type(exc).__name__)
            emit({"type": "error", "message": "视频提取未完成：请确认链接可访问、平台登录要求或本地文件有效；可导入 SRT/VTT 后重试"})
            sys.exit(1)
