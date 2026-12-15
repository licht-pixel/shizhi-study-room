import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
const file = resolve(process.env.DATA_DIR || "data", "setup-token");
if (!existsSync(file)) {
  console.log("请先运行 npm start 启动新站，随后重新运行 npm run setup。");
  process.exitCode = 1;
} else
  console.log(
    `\n本机管理员初始化口令（仅首次初始化可用，请勿公开）：\n\n${readFileSync(file, "utf8").trim()}\n\n在 http://localhost:${process.env.PORT || 3200} 创建新的管理员账号。\n`,
  );
