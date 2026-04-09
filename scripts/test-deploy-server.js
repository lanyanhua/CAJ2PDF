#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const http = require("http");
const https = require("https");
const { URL } = require("url");

function usage() {
  console.error(
    [
      "用法:",
      "  node scripts/test-deploy-server.js <baseUrl> <input.caj> [output.pdf]",
      "",
      "示例:",
      "  node scripts/test-deploy-server.js http://124.220.6.23:3000 data/in/test.caj data/out/test.pdf",
    ].join("\n"),
  );
}

function mkdirp(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function requestBuffer(url, options, body) {
  const client = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.request(url, options, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const buffer = Buffer.concat(chunks);
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve({ statusCode: res.statusCode, headers: res.headers, body: buffer });
          return;
        }
        reject(
          new Error(
            `请求失败: ${res.statusCode}\n${buffer.toString("utf8") || "<empty>"}`,
          ),
        );
      });
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

async function main() {
  const [baseUrlArg, inputArg, outputArg] = process.argv.slice(2);
  if (!baseUrlArg || !inputArg) {
    usage();
    process.exit(1);
  }

  const inputPath = path.resolve(inputArg);
  const outputPath = path.resolve(
    outputArg || path.join(path.dirname(inputPath), `${path.basename(inputPath, path.extname(inputPath))}.deploy-test.pdf`),
  );

  if (!fs.existsSync(inputPath)) {
    throw new Error(`输入文件不存在: ${inputPath}`);
  }

  const baseUrl = new URL(baseUrlArg.endsWith("/") ? baseUrlArg : `${baseUrlArg}/`);
  const healthUrl = new URL("health", baseUrl);
  const convertUrl = new URL("convert", baseUrl);
  convertUrl.searchParams.set("filename", path.basename(inputPath));

  console.log(`检查健康状态: ${healthUrl.toString()}`);
  const healthRes = await requestBuffer(healthUrl, { method: "GET" });
  console.log(healthRes.body.toString("utf8"));

  const inputBuffer = fs.readFileSync(inputPath);
  console.log(`上传转换文件: ${inputPath}`);
  const convertRes = await requestBuffer(
    convertUrl,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": inputBuffer.length,
      },
    },
    inputBuffer,
  );

  mkdirp(path.dirname(outputPath));
  fs.writeFileSync(outputPath, convertRes.body);
  console.log(`转换完成: ${outputPath}`);
  console.log(`输出大小: ${fs.statSync(outputPath).size} bytes`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
