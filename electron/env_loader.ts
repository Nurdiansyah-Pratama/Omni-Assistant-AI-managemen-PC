import { app } from "electron";
import fs from "node:fs";
import path from "node:path";

let loaded = false;

const PLACEHOLDER_PATTERNS = [
  /^your[_-]?.*key/i,
  /^paste[_-]?/i,
  /^isi[_-]?/i,
  /^xxx+$/i,
  /^changeme$/i,
];

function parseEnvContent(content: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  const lines = content.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const cleaned = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eqIndex = cleaned.indexOf("=");
    if (eqIndex <= 0) continue;

    const key = cleaned.slice(0, eqIndex).trim();
    if (!/^[A-Z0-9_]+$/i.test(key)) continue;

    let value = cleaned.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1).trim();
    } else {
      // Strip inline comment only for unquoted values
      const hashIdx = value.indexOf(" #");
      if (hashIdx >= 0) value = value.slice(0, hashIdx).trim();
    }

    if (!value) continue;
    if (PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(value))) continue;
    parsed[key] = value;
  }

  return parsed;
}

/**
 * Loads local `.env` files (never `.env.example`) without overwriting existing
 * OS environment variables. Safe for both dev mode and packaged Windows `.exe`.
 */
export function loadLocalEnvOnce() {
  if (loaded) return;
  loaded = true;

  const candidateFiles = new Set<string>();
  try {
    candidateFiles.add(path.join(app.getPath("userData"), ".env"));
  } catch {
    // app path may not be ready in non-electron tests
  }
  try {
    if (app.isPackaged) {
      candidateFiles.add(path.join(path.dirname(process.execPath), ".env"));
    }
  } catch {
    // ignore
  }
  candidateFiles.add(path.join(process.cwd(), ".env"));

  for (const filePath of candidateFiles) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const content = fs.readFileSync(filePath, "utf8");
      const values = parseEnvContent(content);
      for (const [key, value] of Object.entries(values)) {
        if (!process.env[key]) {
          process.env[key] = value;
        }
      }
    } catch {
      // Ignore unreadable or malformed local .env files
    }
  }
}
