import { PDFDocument } from "pdf-lib";
self.onmessage = async ({ data }) => {
  try {
    const pdf = await PDFDocument.load(data, {
      updateMetadata: false,
      throwOnInvalidObject: true,
    });
    self.postMessage({ pages: pdf.getPageCount() });
  } catch {
    self.postMessage({
      error: "PDF 已加密、损坏或结构不受支持，请解密或另存为标准 PDF。",
    });
  }
};
