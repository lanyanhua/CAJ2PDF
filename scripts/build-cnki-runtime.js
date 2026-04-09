#!/usr/bin/env node

// 维护脚本：从解包后的 CNKI Linux 安装目录中裁剪最小运行时（libreaderex 以 .gz 输出）。

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const helper = fs.existsSync(path.join(__dirname, "linux_cnki_caj2pdf.js"))
  ? path.join(__dirname, "linux_cnki_caj2pdf.js")
  : path.join(__dirname, "..", "linux_cnki_caj2pdf.js");
const { extractAsarEntryByMagic } = require(helper);

const unpackedRoot = path.resolve(process.argv[2]);
const destRoot = path.resolve(process.argv[3]);

function mkdirp(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function findFileByName(root, baseName) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) stack.push(p);
      else if (ent.name === baseName) return p;
    }
  }
  return null;
}

const appAsar = findFileByName(unpackedRoot, "app.asar");
if (!appAsar) {
  throw new Error(`在 ${unpackedRoot} 下未找到 resources 内的 app.asar`);
}
const srcResFromAsar = path.dirname(appAsar);
if (path.basename(srcResFromAsar) !== "resources") {
  throw new Error(`app.asar 路径异常: ${appAsar}`);
}
const srcRoot = path.dirname(srcResFromAsar);

mkdirp(destRoot);
// libepub3 直接复制；libreaderex 体积大，入库 gzip 以符合 GitHub 单文件限制。
fs.copyFileSync(path.join(srcRoot, "libepub3.so"), path.join(destRoot, "libepub3.so"));
const readerSrc = path.join(srcRoot, "libreaderex_x64.so");
const readerGz = path.join(destRoot, "libreaderex_x64.so.gz");
fs.writeFileSync(readerGz, zlib.gzipSync(fs.readFileSync(readerSrc), { level: 9 }));

const srcRes = path.join(srcRoot, "resources");
const dstRes = path.join(destRoot, "resources");
const asarPath = path.join(srcRes, "app.asar");

mkdirp(dstRes);
if (fs.existsSync(srcRes)) {
  for (const name of fs.readdirSync(srcRes)) {
    if (name === "app.asar") continue;
    const s = path.join(srcRes, name);
    const d = path.join(dstRes, name);
    fs.cpSync(s, d, { recursive: true });
  }
}

if (!fs.existsSync(asarPath)) {
  throw new Error(`缺少 ${asarPath}`);
}

extractAsarEntryByMagic(asarPath, "cajnode.node", path.join(dstRes, "cajnode.node"), [0x7f, 0x45, 0x4c, 0x46]);
console.log("cnki runtime ->", destRoot);
