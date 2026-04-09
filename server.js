#!/usr/bin/env node

const { spawnSync } = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { URL } = require("url");

const { prepareRuntimeForWorkRoot } = require("./linux_cnki_caj2pdf");

const PORT = Number(process.env.PORT || 3000);
const API_WORK_DIR = path.resolve(process.env.API_WORK_DIR || path.join(os.tmpdir(), "cnki-api-work"));
const PUBLIC_DIR = path.join(__dirname, "public");

const CONTENT_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

// 统一输出结构化日志，便于容器内通过 stdout 收集请求与转换状态。
function logLine(message, extra) {
  const suffix = extra ? ` ${JSON.stringify(extra)}` : "";
  console.log(`[${new Date().toISOString()}] ${message}${suffix}`);
}

function sendJson(res, statusCode, body) {
  const payload = Buffer.from(JSON.stringify(body, null, 2));
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": payload.length,
  });
  res.end(payload);
}

function sendBuffer(res, statusCode, contentType, payload, method) {
  res.writeHead(statusCode, {
    "Content-Type": contentType,
    "Content-Length": payload.length,
  });
  res.end(method === "HEAD" ? undefined : payload);
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function convertBufferInChildProcess(buffer, filenameHint, outputRoot) {
  const requestId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const requestDir = path.join(outputRoot, requestId);
  const safeBaseName = path.basename(filenameHint || "input.caj");
  const inputPath = path.join(requestDir, safeBaseName.endsWith(".caj") ? safeBaseName : `${safeBaseName}.caj`);
  const outputPath = path.join(requestDir, `${path.basename(inputPath, path.extname(inputPath))}.pdf`);

  fs.mkdirSync(requestDir, { recursive: true });
  fs.writeFileSync(inputPath, buffer);

  const workRoot = path.join(requestDir, "runtime");
  const runtime = prepareRuntimeForWorkRoot(workRoot);
  const sep = path.delimiter;
  const ldLibraryPath = [runtime.runtimeRoot, process.env.LD_LIBRARY_PATH || ""].filter(Boolean).join(sep);

  const child = spawnSync(process.execPath, [path.join(__dirname, "linux_cnki_caj2pdf.js"), inputPath, outputPath], {
    env: {
      ...process.env,
      CNKI_WORK_ROOT: workRoot,
      LD_LIBRARY_PATH: ldLibraryPath,
    },
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });

  if (child.error) {
    logLine("convert.child.error", { requestId, message: child.error.message });
    throw child.error;
  }
  if (child.signal) {
    logLine("convert.child.signal", {
      requestId,
      signal: child.signal,
      stdout: (child.stdout || "").trim(),
      stderr: (child.stderr || "").trim(),
    });
    throw new Error(`转换子进程异常退出: signal=${child.signal}`);
  }
  if (child.status !== 0) {
    logLine("convert.child.exit", {
      requestId,
      status: child.status,
      stdout: (child.stdout || "").trim(),
      stderr: (child.stderr || "").trim(),
    });
    throw new Error((child.stderr || child.stdout || `转换失败，退出码: ${child.status}`).trim());
  }
  if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0) {
    throw new Error("输出 PDF 未生成或为空文件");
  }

  return { outputPath };
}

function contentDispositionFilename(filename) {
  const safeAscii = filename.replace(/[^\x20-\x7e]+/g, "_");
  return `attachment; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

// 静态文件只允许从 public 目录读取，避免路径穿越访问项目内其他文件。
function tryServeStatic(req, res, pathname) {
  const normalizedPath = pathname === "/" ? "/index.html" : pathname;
  const resolvedPath = path.resolve(PUBLIC_DIR, `.${normalizedPath}`);
  if (!resolvedPath.startsWith(PUBLIC_DIR + path.sep) && resolvedPath !== path.join(PUBLIC_DIR, "index.html")) {
    return false;
  }
  if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) {
    return false;
  }

  const payload = fs.readFileSync(resolvedPath);
  const ext = path.extname(resolvedPath).toLowerCase();
  sendBuffer(res, 200, CONTENT_TYPES[ext] || "application/octet-stream", payload, req.method);
  return true;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const startedAt = Date.now();
  const requestId = `${startedAt}-${Math.random().toString(16).slice(2, 8)}`;
  const clientIp = req.socket.remoteAddress;

  logLine("request.start", {
    requestId,
    method: req.method,
    path: url.pathname,
    query: url.search,
    clientIp,
  });

  if (req.method === "GET" && url.pathname === "/health") {
    logLine("request.ok", { requestId, statusCode: 200, durationMs: Date.now() - startedAt });
    sendJson(res, 200, { ok: true });
    return;
  }

  if ((req.method === "GET" || req.method === "HEAD") && tryServeStatic(req, res, url.pathname)) {
    logLine("request.ok", { requestId, statusCode: 200, durationMs: Date.now() - startedAt });
    return;
  }

  if (req.method === "POST" && url.pathname === "/convert") {
    try {
      const body = await readRequestBody(req);
      if (body.length === 0) {
        logLine("request.bad_request", { requestId, reason: "empty_body", durationMs: Date.now() - startedAt });
        sendJson(res, 400, { error: "请求体为空，请直接以 application/octet-stream 上传 CAJ 文件内容" });
        return;
      }

      const filename = url.searchParams.get("filename") || req.headers["x-filename"] || "input.caj";
      // 每次转换放到独立工作目录，并在子进程中执行，避免原生 addon 状态污染主进程。
      logLine("convert.begin", {
        requestId,
        filename,
        bytes: body.length,
      });
      const { outputPath } = convertBufferInChildProcess(body, filename, API_WORK_DIR);
      const pdf = fs.readFileSync(outputPath);
      const downloadName = path.basename(outputPath);

      logLine("convert.success", {
        requestId,
        filename,
        outputPath,
        outputBytes: pdf.length,
        durationMs: Date.now() - startedAt,
      });

      res.writeHead(200, {
        "Content-Type": "application/pdf",
        "Content-Length": pdf.length,
        "Content-Disposition": contentDispositionFilename(downloadName),
      });
      res.end(pdf);
    } catch (error) {
      logLine("convert.failure", {
        requestId,
        durationMs: Date.now() - startedAt,
        error: error instanceof Error ? error.message : String(error),
      });
      sendJson(res, 500, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }

  logLine("request.not_found", { requestId, statusCode: 404, durationMs: Date.now() - startedAt });
  sendJson(res, 404, {
    error: "not found",
    routes: {
      health: "GET /health",
      index: "GET /",
      convert: "POST /convert?filename=example.caj",
      convert_body: "请求体直接放 CAJ 二进制，Content-Type 建议 application/octet-stream",
    },
  });
});

server.listen(PORT, () => {
  console.log(`CNKI CAJ2PDF API listening on :${PORT}`);
});
