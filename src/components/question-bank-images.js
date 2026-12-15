export const IMAGE_IMPORT_LIMITS = Object.freeze({
  count: 20,
  eachBytes: 12 * 1024 ** 2,
  totalBytes: 96 * 1024 ** 2,
  pixels: 30_000_000,
});
export const isQuestionImage = (file) =>
  /\.(png|jpe?g)$/i.test(file?.name || "");
export function validateQuestionImages(files) {
  if (!files.length || files.length > IMAGE_IMPORT_LIMITS.count)
    throw new Error(
      "一次选择 1–20 张 PNG/JPG 试卷图片，按列表顺序生成同一个题库",
    );
  if (
    files.some(
      (file) =>
        !isQuestionImage(file) ||
        !file.size ||
        file.size > IMAGE_IMPORT_LIMITS.eachBytes,
    )
  )
    throw new Error("仅支持 PNG/JPG/JPEG，每张非空且不超过 12MiB");
  if (
    files.reduce((sum, file) => sum + file.size, 0) >
    IMAGE_IMPORT_LIMITS.totalBytes
  )
    throw new Error("本次图片总大小不得超过 96MiB");
}
export function imageHeader(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width,
    height,
    kind,
    orientation = 1;
  if (
    bytes.length >= 33 &&
    [137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => bytes[i] === n) &&
    String.fromCharCode(...bytes.slice(12, 16)) === "IHDR"
  ) {
    width = view.getUint32(16);
    height = view.getUint32(20);
    kind = "png";
  } else if (bytes.length > 4 && bytes[0] === 255 && bytes[1] === 216) {
    kind = "jpg";
    let p = 2;
    while (p + 4 <= bytes.length) {
      if (bytes[p++] !== 255) break;
      while (bytes[p] === 255) p++;
      const marker = bytes[p++];
      if (marker === 0xda || marker === 0xd9) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (p + 2 > bytes.length) break;
      const length = view.getUint16(p),
        end = p + length;
      if (length < 2 || end > bytes.length) break;
      if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8) {
        height = view.getUint16(p + 3);
        width = view.getUint16(p + 5);
      }
      if (
        marker === 0xe1 &&
        length >= 16 &&
        String.fromCharCode(...bytes.slice(p + 2, p + 8)) === "Exif\0\0"
      ) {
        const tiff = p + 8,
          little = view.getUint16(tiff) === 0x4949;
        if (
          [0x4949, 0x4d4d].includes(view.getUint16(tiff)) &&
          view.getUint16(tiff + 2, little) === 42
        ) {
          const ifd = tiff + view.getUint32(tiff + 4, little);
          if (ifd >= tiff + 8 && ifd + 2 <= end) {
            const count = Math.min(view.getUint16(ifd, little), 256);
            for (let i = 0; i < count && ifd + 2 + (i + 1) * 12 <= end; i++) {
              const entry = ifd + 2 + i * 12;
              if (
                view.getUint16(entry, little) === 0x112 &&
                view.getUint16(entry + 2, little) === 3 &&
                view.getUint32(entry + 4, little) === 1
              ) {
                const value = view.getUint16(entry + 8, little);
                if (value >= 1 && value <= 8) orientation = value;
              }
            }
          }
        }
      }
      p = end;
    }
  }
  if (
    !kind ||
    !width ||
    !height ||
    width > 16000 ||
    height > 16000 ||
    width * height > IMAGE_IMPORT_LIMITS.pixels
  )
    throw new Error(
      "图片损坏、格式不符或超过 3000 万像素，请导出清晰的 PNG/JPG 后重试",
    );
  return { kind, width, height, orientation };
}
export function orientationMatrix(orientation, w, h) {
  return {
    1: [1, 0, 0, 1, 0, 0],
    2: [-1, 0, 0, 1, w, 0],
    3: [-1, 0, 0, -1, w, h],
    4: [1, 0, 0, -1, 0, h],
    5: [0, -1, -1, 0, h, w],
    6: [0, -1, 1, 0, 0, w],
    7: [0, 1, 1, 0, 0, 0],
    8: [0, 1, -1, 0, h, 0],
  }[orientation];
}
export async function questionImagesToPdf(
  entries,
  { signal, onProgress = () => {} } = {},
) {
  validateQuestionImages(entries.map((entry) => entry.file));
  signal?.throwIfAborted();
  const {
    PDFDocument,
    pushGraphicsState,
    popGraphicsState,
    concatTransformationMatrix,
  } = await import("pdf-lib");
  const pdf = await PDFDocument.create(),
    pages = [];
  for (const [index, entry] of entries.entries()) {
    signal?.throwIfAborted();
    const bytes = new Uint8Array(await entry.file.arrayBuffer());
    const info = imageHeader(bytes),
      rotation = entry.rotation ?? 0;
    if (![0, 90, 180, 270].includes(rotation))
      throw new Error("图片旋转角度无效");
    if ((info.kind === "png") !== /\.png$/i.test(entry.file.name))
      throw new Error("图片后缀与实际格式不符，请用正确格式重新导出");
    let image;
    try {
      image =
        info.kind === "png"
          ? await pdf.embedPng(bytes)
          : await pdf.embedJpg(bytes);
    } catch {
      throw new Error(
        `图片「${entry.file.name}」无法解码，请重新导出 PNG/JPG 后重试`,
      );
    }

    signal?.throwIfAborted();
    const w = info.orientation >= 5 ? info.height : info.width,
      h = info.orientation >= 5 ? info.width : info.height;
    const rotated = rotation % 180 !== 0,
      pw = rotated ? h : w,
      ph = rotated ? w : h;
    const scale = Math.min(1, 2000 / Math.max(pw, ph));
    const page = pdf.addPage([pw * scale, ph * scale]);
    const turn = orientationMatrix(
      { 0: 1, 90: 6, 180: 3, 270: 8 }[rotation],
      w,
      h,
    );
    page.pushOperators(
      pushGraphicsState(),
      concatTransformationMatrix(scale, 0, 0, scale, 0, 0),
      concatTransformationMatrix(...turn),
      concatTransformationMatrix(
        ...orientationMatrix(info.orientation, info.width, info.height),
      ),
    );
    page.drawImage(image, {
      x: 0,
      y: 0,
      width: info.width,
      height: info.height,
    });
    page.pushOperators(popGraphicsState());
    const sha256 = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      (b) => b.toString(16).padStart(2, "0"),
    ).join("");
    pages.push({
      page: index + 1,
      filename: entry.file.name,
      sha256,
      rotation,
      exif_orientation: info.orientation,
    });
    onProgress({
      stage: `正在整理图片 ${index + 1}/${entries.length}`,
      filename: entry.file.name,
    });
  }
  pdf.setTitle("题库图片原件 · 按列表顺序分页");
  pdf.setSubject(JSON.stringify({ kind: "question-images-v1", pages }));
  pdf.setCreator("数媒自习室 · pdf-lib");
  const bytes = await pdf.save();
  signal?.throwIfAborted();
  const name =
    entries[0].file.name.replace(/\.[^.]+$/, "").slice(0, 140) +
    ` · ${entries.length}页图片.pdf`;
  return new File([bytes], name, { type: "application/pdf" });
}
