import { useEffect, useRef, useState } from "react";
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.mjs?url";
GlobalWorkerOptions.workerSrc = workerUrl;
export default function OriginalPdf({ docId, number, zoom }) {
  const canvas = useRef(null),
    [pdf, setPdf] = useState(null),
    [error, setError] = useState(""),
    [rendering, setRendering] = useState(true);
  useEffect(() => {
    let active = true;
    setPdf(null);
    setError("");
    setRendering(true);
    const task = getDocument({
      url: `/api/knowledge/${docId}/original.pdf`,
      withCredentials: true,
      disableAutoFetch: true,
      disableStream: true,
      rangeChunkSize: 1024 * 1024,
      isEvalSupported: false,
      enableXfa: false,
      cMapUrl: "/api/pdf-resources/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "/api/pdf-resources/standard_fonts/",
      wasmUrl: "/api/pdf-resources/wasm/",
    });
    task.promise
      .then((value) => {
        if (active) setPdf(value);
      })
      .catch(() => {
        if (active) setError("原 PDF 读取失败，请重试或下载原文件查看。");
      });
    return () => {
      active = false;
      task.destroy().catch(() => {});
    };
  }, [docId]);
  useEffect(() => {
    if (!pdf) return;
    let active = true,
      renderTask;
    setError("");
    setRendering(true);
    (async () => {
      try {
        const p = await pdf.getPage(number);
        if (!active) return;
        const scale = zoom,
          ratio = Math.min(window.devicePixelRatio || 1, 2),
          v = p.getViewport({ scale });
        const el = canvas.current;
        if (!el) return;
        // Bound even pathological PDF page sizes; viewing never invokes OCR.
        const factor = Math.min(
          ratio,
          Math.sqrt(24000000 / (v.width * v.height)),
        );
        el.width = Math.max(1, Math.floor(v.width * factor));
        el.height = Math.max(1, Math.floor(v.height * factor));
        el.style.width = `${v.width}px`;
        el.style.height = `${v.height}px`;
        renderTask = p.render({
          canvasContext: el.getContext("2d"),
          viewport: v,
          transform: [factor, 0, 0, factor, 0, 0],
        });
        await renderTask.promise;
        if (active) setRendering(false);
      } catch (e) {
        if (active && e.name !== "RenderingCancelledException")
          setError("该页渲染失败。解析成果不受影响，可下载原文件核对。");
      }
    })();
    return () => {
      active = false;
      renderTask?.cancel();
    };
  }, [pdf, number, zoom]);
  return (
    <div className="original-pdf">
      {error && <p role="alert">{error}</p>}
      {!error && rendering && (
        <p role="status">正在渲染原 PDF 第 {number} 页…</p>
      )}
      <canvas
        ref={canvas}
        aria-label={`原 PDF 第 ${number} 页`}
        style={{ visibility: rendering || error ? "hidden" : "visible" }}
      />
    </div>
  );
}
