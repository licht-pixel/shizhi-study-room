import { readdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
function modules(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? modules(join(dir, e.name))
      : /\.m?js$/.test(e.name)
        ? [join(dir, e.name)]
        : [],
  );
}
const files = ["server", "scripts", "tests"].flatMap(modules);
for (const file of files)
  execFileSync(process.execPath, ["--check", file], {
    stdio: "pipe",
    windowsHide: true,
  });
console.log(
  `Syntax verified: ${files.length} JavaScript modules; JSX is checked by the Vite production build.`,
);
