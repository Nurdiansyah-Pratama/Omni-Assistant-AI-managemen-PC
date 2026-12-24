import crypto from "node:crypto";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { app } from "electron";
import { requestAiChat } from "./ai/ai_router";
import {
  handleOfficeRequest,
  type OfficeRequestPayload,
} from "./office_integration";

const DEFAULT_PORT = 17878;
const MAX_BODY_BYTES = 512 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 60;

let server: http.Server | null = null;
let sessionToken = crypto.randomBytes(32).toString("hex");
const rateWindow = new Map<string, { count: number; resetAt: number }>();

function getPort() {
  return Number(process.env.OMNI_LOCAL_API_PORT) || DEFAULT_PORT;
}

export function getLocalApiSessionToken() {
  return sessionToken;
}

function getAllowedOrigins(): Set<string> {
  const port = getPort();
  return new Set([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    `https://127.0.0.1:${port}`,
    `https://localhost:${port}`,
  ]);
}

function resolveAllowedOrigin(request: http.IncomingMessage): string | null {
  const origin = request.headers.origin;
  if (!origin) return null;
  return getAllowedOrigins().has(origin) ? origin : null;
}

function isOriginPermitted(request: http.IncomingMessage): boolean {
  const origin = request.headers.origin;
  // Native local clients (non-browser) do not send an Origin header.
  if (!origin) return true;
  return getAllowedOrigins().has(origin);
}

function checkRateLimit(clientKey: string): boolean {
  const now = Date.now();
  const entry = rateWindow.get(clientKey);
  if (!entry || now >= entry.resetAt) {
    rateWindow.set(clientKey, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (entry.count >= RATE_LIMIT_MAX_REQUESTS) {
    return false;
  }
  entry.count += 1;
  return true;
}

function verifyTokenHeader(request: http.IncomingMessage): boolean {
  const provided = String(request.headers["x-omni-token"] ?? "").trim();
  if (!provided || provided.length !== sessionToken.length) return false;
  try {
    return crypto.timingSafeEqual(
      Buffer.from(provided, "utf8"),
      Buffer.from(sessionToken, "utf8"),
    );
  } catch {
    return false;
  }
}

function getStaticRoot() {
  const candidates = [
    path.join(process.resourcesPath ?? "", "office-addin", "src"),
    path.join(process.cwd(), "office-addin", "src"),
    path.join(app.getAppPath(), "office-addin", "src"),
  ];
  return (
    candidates.find((candidate) => candidate && fs.existsSync(candidate)) ??
    candidates[1]
  );
}

function corsHeaders(request: http.IncomingMessage): Record<string, string> {
  const allowedOrigin = resolveAllowedOrigin(request);
  const headers: Record<string, string> = {
    Vary: "Origin",
    "X-Content-Type-Options": "nosniff",
  };
  if (allowedOrigin) {
    headers["Access-Control-Allow-Origin"] = allowedOrigin;
    headers["Access-Control-Allow-Headers"] = "Content-Type, X-Omni-Token";
    headers["Access-Control-Allow-Methods"] = "GET,POST,OPTIONS";
  }
  return headers;
}

function sendJson(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  statusCode: number,
  payload: unknown,
) {
  const body = JSON.stringify(payload);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    ...corsHeaders(request),
  });
  response.end(body);
}

function sendText(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  statusCode: number,
  body: string,
  contentType = "text/plain; charset=utf-8",
) {
  response.writeHead(statusCode, {
    "Content-Type": contentType,
    "Content-Length": Buffer.byteLength(body),
    ...corsHeaders(request),
  });
  response.end(body);
}

function contentTypeFor(filePath: string) {
  if (filePath.endsWith(".html")) return "text/html; charset=utf-8";
  if (filePath.endsWith(".css")) return "text/css; charset=utf-8";
  if (filePath.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (filePath.endsWith(".xml")) return "application/xml; charset=utf-8";
  return "application/octet-stream";
}

function readRequestBody(request: http.IncomingMessage) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];

    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("Payload terlalu besar."));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });

    request.on("end", () => {
      if (!chunks.length) {
        resolve({});
        return;
      }

      try {
        const parsed: unknown = JSON.parse(
          Buffer.concat(chunks).toString("utf8"),
        );
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject(new Error("Payload JSON harus berupa objek."));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new Error("JSON request tidak valid."));
      }
    });
    request.on("error", reject);
  });
}

function officeActionFromPath(pathname: string) {
  const map: Record<string, string> = {
    "/api/office/chat": "chat",
    "/api/office/analyze": "explain",
    "/api/office/rewrite": "rewrite",
    "/api/office/summarize": "summarize",
    "/api/office/generate": "generate",
    "/api/office/format": "format",
    "/api/office/excel/formula": "excelFormula",
    "/api/office/excel/analyze": "excelAnalyze",
    "/api/office/powerpoint/generate-slides": "powerpointSlides",
    "/api/office/powerpoint/slides": "powerpointSlides",
    "/api/office/project/create-plan": "projectPlan",
    "/api/office/project/schedule": "projectPlan",
    "/api/office/outlook/draft-email": "outlookEmail",
    "/api/office/outlook/email": "outlookEmail",
  };
  return map[pathname];
}

async function handlePost(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  pathname: string,
) {
  if (!verifyTokenHeader(request)) {
    sendJson(request, response, 401, {
      success: false,
      result: "Unauthorized: header X-Omni-Token tidak valid atau tidak ada.",
      suggestedAction: "preview",
      warnings: [],
    });
    return;
  }

  const contentType = String(request.headers["content-type"] ?? "").toLowerCase();
  if (!contentType.includes("application/json")) {
    sendJson(request, response, 415, {
      success: false,
      result: "Content-Type harus application/json.",
      suggestedAction: "preview",
      warnings: [],
    });
    return;
  }

  const payload = await readRequestBody(request);

  if (pathname === "/api/ai/chat") {
    if (!Array.isArray(payload.messages) || payload.messages.length === 0) {
      sendJson(request, response, 400, {
        ok: false,
        error: { code: "invalid_payload", message: "Field messages wajib berupa array tidak kosong." },
      });
      return;
    }
    const result = await requestAiChat({
      messages: payload.messages,
      mode:
        payload.mode === "coding" || payload.mode === "design"
          ? payload.mode
          : "general",
      focus: typeof payload.focus === "string" ? payload.focus.slice(0, 500) : undefined,
    });
    sendJson(request, response, result.ok ? 200 : 400, result);
    return;
  }

  const action = officeActionFromPath(pathname);
  if (!action) {
    sendJson(request, response, 404, {
      success: false,
      result: "Endpoint tidak ditemukan.",
      suggestedAction: "preview",
      warnings: [],
    });
    return;
  }

  const result = await handleOfficeRequest({
    ...(payload as OfficeRequestPayload),
    action: String(payload.action || action),
  });
  sendJson(request, response, result.success ? 200 : 400, result);
}

/**
 * Canonical path boundary validation — prevents prefix collision (`src` vs `src-secret`),
 * encoded traversal (`..`), and symlink escapes on Windows & POSIX.
 */
export function resolveSafeStaticFile(
  staticRoot: string,
  pathname: string,
): string | null {
  const canonicalRoot = fs.existsSync(staticRoot)
    ? fs.realpathSync(staticRoot)
    : path.resolve(staticRoot);
  const rawRelative =
    pathname === "/office" || pathname === "/office/"
      ? "taskpane.html"
      : pathname.replace(/^\/office\//, "");

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawRelative);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) {
    return null;
  }

  const candidate = path.resolve(canonicalRoot, decoded);
  const rel = path.relative(canonicalRoot, candidate);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return null;
  }
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
    return null;
  }

  const canonicalCandidate = fs.realpathSync(candidate);
  const canonicalRel = path.relative(canonicalRoot, canonicalCandidate);
  if (canonicalRel.startsWith("..") || path.isAbsolute(canonicalRel)) {
    return null;
  }
  return canonicalCandidate;
}

function serveStatic(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  pathname: string,
) {
  const staticRoot = getStaticRoot();
  const safePath = resolveSafeStaticFile(staticRoot, pathname);
  if (!safePath) {
    sendText(request, response, 403, "Forbidden");
    return;
  }

  let content = fs.readFileSync(safePath, "utf8");
  // Inject per-session token ONLY into the localhost-served Office taskpane HTML
  if (safePath.endsWith("taskpane.html")) {
    const metaTag = `<meta name="omni-token" content="${sessionToken}">`;
    content = content.includes("</head>")
      ? content.replace("</head>", `  ${metaTag}\n</head>`)
      : `${metaTag}\n${content}`;
  }

  sendText(request, response, 200, content, contentTypeFor(safePath));
}

export function initializeLocalApiServer() {
  if (server) return;
  sessionToken = crypto.randomBytes(32).toString("hex");

  server = http.createServer((request, response) => {
    void (async () => {
      try {
        if (!isOriginPermitted(request)) {
          sendJson(request, response, 403, {
            success: false,
            result: "Forbidden origin.",
          });
          return;
        }

        if (request.method === "OPTIONS") {
          sendJson(request, response, 204, {});
          return;
        }

        const clientIp = request.socket.remoteAddress ?? "local";
        if (!checkRateLimit(clientIp)) {
          sendJson(request, response, 429, {
            success: false,
            result: "Terlalu banyak request. Coba lagi sebentar.",
          });
          return;
        }

        const url = new URL(
          request.url ?? "/",
          `http://127.0.0.1:${getPort()}`,
        );
        if (request.method === "GET" && url.pathname === "/api/health") {
          sendJson(request, response, 200, {
            ok: true,
            name: "Omni Assistant Local API",
            port: getPort(),
            authRequired: true,
            updatedAt: new Date().toISOString(),
          });
          return;
        }
        if (request.method === "GET" && url.pathname.startsWith("/office")) {
          serveStatic(request, response, url.pathname);
          return;
        }
        if (request.method === "POST") {
          await handlePost(request, response, url.pathname);
          return;
        }

        sendJson(request, response, 405, { ok: false, error: "Method not allowed" });
      } catch (error) {
        sendJson(request, response, 400, {
          success: false,
          result:
            error instanceof Error
              ? error.message
              : "Local API gagal memproses request.",
          suggestedAction: "preview",
          warnings: [],
        });
      }
    })();
  });

  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.on("error", (err: NodeJS.ErrnoException) => {
    console.warn(
      `[omni-local-api] server error (${err.code ?? "unknown"}): ${err.message}`,
    );
  });

  server.listen(getPort(), "127.0.0.1", () => {
    console.info(
      `[omni-local-api] listening on http://127.0.0.1:${getPort()} (token-protected)`,
    );
  });
}

export function stopLocalApiServer() {
  server?.close();
  server = null;
}
