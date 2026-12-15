import yauzl from "yauzl";
import { crc32 } from "node:zlib";

// No archive filename is ever used as a filesystem destination.
export function readZipEntries(
  buffer,
  select,
  {
    maxEntries = 20000,
    maxTotal = 512 * 1024 ** 2,
    maxEntry = 32 * 1024 ** 2,
  } = {},
) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(
      buffer,
      { lazyEntries: true, validateEntrySizes: true, strictFileNames: true },
      (error, zip) => {
        if (error) return reject(new Error("INVALID_PARSER_RESULT"));
        const result = new Map(),
          names = new Set();
        let count = 0,
          total = 0,
          settled = false;
        const fail = (code = "INVALID_PARSER_RESULT") => {
          if (settled) return;
          settled = true;
          zip.close();
          reject(new Error(code));
        };
        zip.on("error", () => fail());
        zip.on("entry", (entry) => {
          const name = entry.fileName;
          total += entry.uncompressedSize;
          if (++count > maxEntries || total > maxTotal)
            return fail("CLOUD_RESULT_TOO_LARGE");
          if (
            !safeArchivePath(name) ||
            names.has(name) ||
            entry.generalPurposeBitFlag & 1 ||
            ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000
          )
            return fail();
          names.add(name);
          if (name.endsWith("/") || !select(name)) return zip.readEntry();
          if (entry.uncompressedSize > maxEntry)
            return fail("CLOUD_RESULT_TOO_LARGE");
          zip.openReadStream(entry, (err, stream) => {
            if (err) return fail();
            const chunks = [];
            let size = 0;
            stream.on("data", (chunk) => {
              size += chunk.length;
              if (size > maxEntry) {
                stream.destroy();
                fail("CLOUD_RESULT_TOO_LARGE");
              } else chunks.push(chunk);
            });
            stream.on("error", () => fail());
            stream.on("end", () => {
              if (settled) return;
              const bytes = Buffer.concat(chunks);
              if (crc32(bytes) !== entry.crc32) return fail();
              result.set(name, bytes);
              zip.readEntry();
            });
          });
        });
        zip.on("end", () => {
          if (!settled) {
            settled = true;
            resolve(result);
          }
        });
        zip.readEntry();
      },
    );
  });
}
export const safeArchivePath = (name) =>
  typeof name === "string" &&
  name.length > 0 &&
  name.length < 1024 &&
  !/[\\:\x00-\x1f]/.test(name) &&
  !name.startsWith("/") &&
  !name.split("/").some((p) => p === ".." || p === ".");
