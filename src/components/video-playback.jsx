import { forwardRef, useState } from "react";
import {
  Video,
  Headphones,
  ExternalLink,
  Maximize2,
  Minimize2,
} from "lucide-react";
import { Button } from "./ui.jsx";
import { bilibiliEmbedUrl, localMediaKind } from "./video-playback.js";

/** The player stays mounted when the layout changes, preserving playback and seeking. */
export const VideoPlayback = forwardRef(function VideoPlayback(
  { job, expanded, onToggleExpanded, onTimeUpdate, seekRequest },
  ref,
) {
  const [missingVideoTrack, setMissingVideoTrack] = useState(false);
  const [error, setError] = useState("");
  const local =
    job.source_kind === "local" &&
    job.expected_bytes > 0 &&
    job.received_bytes === job.expected_bytes;
  const target = seekRequest?.jobId === job.id ? seekRequest : null;
  const embedded = bilibiliEmbedUrl(
    job.source_url,
    target?.seconds ?? 0,
    !!target,
  );
  const audioOnly =
    !embedded && (localMediaKind(job) === "audio" || missingVideoTrack);
  const visual = !!embedded || (local && !audioOnly);
  const Media = audioOnly ? "audio" : "video";
  return (
    <section className="vn-playback-panel" aria-label="视频回看">
      <div className="vn-playback-toolbar">
        <strong>
          {audioOnly ? <Headphones size={17} /> : <Video size={17} />}
          {audioOnly ? "转录音频" : "视频回看"}
        </strong>
        <div className="vn-playback-actions">
          {job.source_url && (
            <a
              className="button"
              href={job.source_url}
              target="_blank"
              rel="noreferrer"
            >
              原视频 <ExternalLink size={13} />
            </a>
          )}
          {visual && (
            <Button onClick={onToggleExpanded} aria-pressed={expanded}>
              {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              {expanded ? "恢复并排" : "放大播放"}
            </Button>
          )}
        </div>
      </div>
      <div className="vn-player">
        {embedded ? (
          <iframe
            key={target?.revision ?? 0}
            className="vn-bilibili-player"
            title="B站原视频播放器"
            src={embedded}
            allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            onError={() =>
              setError("B站播放器暂未加载成功，请点击“原视频”检查平台提示。")
            }
          />
        ) : local ? (
          <div className={audioOnly ? "vn-audio-only" : "vn-video-stage"}>
            {audioOnly && (
              <>
                <Headphones size={29} />
                <strong>当前文件只有声音，没有视频画面</strong>
                <p>
                  这是转录用的音频，并非视频加载失败。
                  {job.source_url
                    ? "可点击上方“原视频”回看画面，或导入含画面的视频文件。"
                    : "需要画面时，请导入含视频轨道的 MP4；现有笔记和字幕仍可正常使用。"}
                </p>
              </>
            )}
            <Media
              ref={ref}
              controls
              preload="metadata"
              aria-label={audioOnly ? "转录音频播放器" : "原视频播放器"}
              src={`/api/video-notes/${job.id}/media`}
              onTimeUpdate={onTimeUpdate}
              onLoadedMetadata={(event) => {
                setError("");
                // MP4 is a container: an audio-only MP4 must not leave a black video box.
                if (!audioOnly && event.currentTarget.videoWidth === 0)
                  setMissingVideoTrack(true);
              }}
              onError={() =>
                setError(
                  audioOnly
                    ? "音频暂未加载成功，请刷新重试；现有笔记和时间点已保留。"
                    : "视频暂未加载成功。请刷新重试，或打开原视频；本地文件建议使用 H.264 视频 + AAC 音频的 MP4。",
                )
              }
            />
          </div>
        ) : (
          <div className="vn-online-source">
            <Video size={34} />
            <strong>
              {job.source_url ? "在原平台回看视频" : "等待可回看的视频"}
            </strong>
            <p>
              {job.source_url
                ? "点击“原视频”查看画面，或点击笔记时间在原平台定位。"
                : job.source_kind === "local"
                  ? "文件上传完成后，即可在这里播放。"
                  : "当前导入的是字幕；点击时间可定位原文，导入视频后可回看画面。"}
            </p>
          </div>
        )}
      </div>
      {error && (
        <p className="vn-playback-error" role="alert">
          {error}
        </p>
      )}
      {visual && (
        <p className="vn-playback-hint">
          {embedded
            ? "B站官方播放器 · 直接在线播放，不下载视频副本。点击笔记时间会重新定位播放器；放大不重载。若提示登录或访问限制，可点击“原视频”。"
            : "点击笔记或字幕时间定位视频 · 放大播放不会中断进度 · 播放器支持全屏"}
        </p>
      )}
    </section>
  );
});
