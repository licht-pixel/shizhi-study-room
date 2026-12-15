// Accept common model LaTeX delimiters without rewriting code examples or escaped slashes.
export function normalizeMathDelimiters(value) {
  const text = typeof value === "string" ? value : "";
  let out = "",
    i = 0;
  while (i < text.length) {
    if (i === 0 || text[i - 1] === "\n") {
      const fence = /^( {0,3})(`{3,}|~{3,})[^\n]*(?:\n|$)/.exec(text.slice(i));
      if (fence) {
        const end = new RegExp(
          `^ {0,3}${fence[2][0]}{${fence[2].length},}[ \\t]*(?:\\n|$)`,
          "m",
        ).exec(text.slice(i + fence[0].length));
        const stop = end
          ? i + fence[0].length + end.index + end[0].length
          : text.length;
        out += text.slice(i, stop);
        i = stop;
        continue;
      }
      if (/^(?: {4}|\t)/.test(text.slice(i))) {
        const newline = text.indexOf("\n", i);
        const stop = newline < 0 ? text.length : newline + 1;
        out += text.slice(i, stop);
        i = stop;
        continue;
      }
    }
    if (text[i] === "`") {
      const run = /^`+/.exec(text.slice(i))[0];
      let end = text.indexOf(run, i + run.length);
      while (
        end >= 0 &&
        (text[end - 1] === "`" || text[end + run.length] === "`")
      )
        end = text.indexOf(run, end + run.length);
      if (end >= 0) {
        out += text.slice(i, end + run.length);
        i = end + run.length;
        continue;
      }
    }
    if (text[i] === "\\" && text[i + 1] === "\\") {
      out += "\\\\";
      i += 2;
      continue;
    }
    const open = text.slice(i, i + 2);
    if (open === "\\(" || open === "\\[") {
      const close = open === "\\(" ? "\\)" : "\\]";
      const end = text.indexOf(close, i + 2);
      if (end >= 0) {
        const math = text.slice(i + 2, end);
        if (
          !math.includes("`") &&
          !math.includes("$") &&
          (open === "\\[" || !math.includes("\n"))
        ) {
          out +=
            open === "\\["
              ? `\n\n$$\n${math.trim()}\n$$\n\n`
              : `$${math.trim()}$`;
          i = end + 2;
          continue;
        }
      }
    }
    out += text[i++];
  }
  return out;
}
