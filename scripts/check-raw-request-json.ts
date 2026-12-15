import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const API_ROOT = join(process.cwd(), "src", "app", "api");

function collectRouteFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectRouteFiles(fullPath));
    } else if (entry.isFile() && entry.name === "route.ts") {
      files.push(fullPath);
    }
  }
  return files;
}

const findings: Array<{ file: string; line: number; snippet: string }> = [];

for (const file of collectRouteFiles(API_ROOT)) {
  const source = readFileSync(file, "utf8");
  if (!/\b(request|req)\.json\s*\(/.test(source)) continue;
  const lines = source.split(/\r?\n/);
  lines.forEach((line, index) => {
    if (/\b(request|req)\.json\s*\(/.test(line) && !line.includes("//")) {
      findings.push({
        file: relative(process.cwd(), file),
        line: index + 1,
        snippet: line.trim().slice(0, 160),
      });
    }
  });
}

if (findings.length > 0) {
  console.error(
    "[raw-request-json] 禁止在 API Route 中直接调用 request.json()，请使用流式上限 helper："
  );
  for (const finding of findings) {
    console.error(`  ${finding.file}:${finding.line}  ${finding.snippet}`);
  }
  process.exit(1);
}

console.log("[raw-request-json] no findings");
