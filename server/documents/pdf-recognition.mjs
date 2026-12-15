// PDF.js only inspects the text layer; all actual OCR remains in MinerU Cloud.
export async function inspectPdfText(bytes, pageCount) {
  let task, pdf;
  const sparsePages = [];
  try {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    task = getDocument({
      data: new Uint8Array(bytes),
      isEvalSupported: false,
      enableXfa: false,
      disableFontFace: true,
      useSystemFonts: false,
      useWorkerFetch: false,
      stopAtErrors: true,
      verbosity: 0,
    });

    pdf = await task.promise;
    for (let number = 1; number <= pageCount; number++) {
      let page;
      try {
        page = await pdf.getPage(number);
        const content = await page.getTextContent();
        const text = content.items.map((item) => item.str || "").join("");
        const usable = text.match(/[\p{L}\p{N}]/gu)?.length || 0;
        const broken = text.match(/\uFFFD/g)?.length || 0;
        // A short header/page number does not make an otherwise scanned page text-readable.
        if (usable < 24 || broken > Math.max(2, text.length * 0.05))
          sparsePages.push(number);
      } catch {
        sparsePages.push(number);
      } finally {
        page?.cleanup();
      }
    }
    return { strategy: "pdfjs-text-layer-v1", pageCount, sparsePages };
  } catch {
    // An inconclusive inspection selects OCR rather than silently losing image-only text.
    return {
      strategy: "inspection-fallback-ocr",
      pageCount,
      sparsePages: Array.from({ length: pageCount }, (_, i) => i + 1),
    };
  } finally {
    await task?.destroy().catch(() => {});
  }
}
