#!/usr/bin/env node

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");

const DEFAULT_APP_ROOT = "/opt/cnkiexpress";

function usage() {
  console.error(
    [
      "用法:",
      "  node linux_cnki_caj2pdf.js <input.caj> [output.pdf]",
      "",
      "环境变量:",
      "  CNKI_APP_ROOT     Linux 版全球学术快报解包目录，默认 /opt/cnkiexpress",
      "  CNKI_WORK_ROOT    运行时临时目录，默认 /tmp/cnki-caj2pdf-runtime",
    ].join("\n"),
  );
}

function parseArgs(argv) {
  if (argv.length < 1 || argv.length > 2) {
    usage();
    process.exit(1);
  }

  const input = path.resolve(argv[0]);
  const output = argv[1]
    ? path.resolve(argv[1])
    : path.join(path.dirname(input), `${path.basename(input, path.extname(input))}.pdf`);

  return { input, output };
}

function mkdirp(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 仓库中仅提交 libreaderex_x64.so.gz 时，首次解压到 appRoot 并缓存为 .so（与 Dockerfile 构建阶段解压二选一即可）。 */
function ensureLibreaderexSo(appRoot) {
  const soPath = path.join(appRoot, "libreaderex_x64.so");
  if (fs.existsSync(soPath)) return soPath;
  const gzPath = path.join(appRoot, "libreaderex_x64.so.gz");
  if (!fs.existsSync(gzPath)) {
    throw new Error(
      `未找到 ${soPath} 或 ${gzPath}，请用 scripts/build-cnki-runtime.js 从上游安装目录生成 vendor/cnkiexpress-runtime`,
    );
  }
  const tmpPath = path.join(appRoot, `libreaderex_x64.so.tmp.${process.pid}`);
  try {
    fs.writeFileSync(tmpPath, zlib.gunzipSync(fs.readFileSync(gzPath)));
    fs.renameSync(tmpPath, soPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch (_) {
      /* ignore */
    }
    if (fs.existsSync(soPath)) return soPath;
    throw err;
  }
  return soPath;
}

function loadAsarHeader(asarPath) {
  const buf = fs.readFileSync(asarPath);
  const headerJsonSize = buf.readUInt32LE(12);
  const header = JSON.parse(buf.subarray(16, 16 + headerJsonSize).toString("utf8"));
  return { buf, header, headerJsonSize };
}

function getAsarEntry(header, entryPath) {
  let node = header;
  for (const part of entryPath.split("/")) {
    node = node.files?.[part];
    if (!node) {
      throw new Error(`app.asar 中未找到 ${entryPath}`);
    }
  }
  return node;
}

// Linux 版 app.asar 的 payload 起点有偏移差异，因此通过 ELF 魔数扫描定位 cajnode.node。
function extractAsarEntryByMagic(asarPath, entryPath, outputPath, expectedMagic) {
  const { buf, header, headerJsonSize } = loadAsarHeader(asarPath);
  const entry = getAsarEntry(header, entryPath);
  const expected = Buffer.from(expectedMagic);
  const entryOffset = Number(entry.offset);
  const entrySize = Number(entry.size);

  for (let extra = 0; extra <= 8; extra += 1) {
    const start = 16 + headerJsonSize + extra + entryOffset;
    const sample = buf.subarray(start, start + expected.length);
    if (sample.equals(expected)) {
      fs.writeFileSync(outputPath, buf.subarray(start, start + entrySize));
      return;
    }
  }

  throw new Error(`无法在 asar 中提取 ${entryPath}，未匹配到期望魔数`);
}

function prepareRuntime() {
  const appRoot = path.resolve(process.env.CNKI_APP_ROOT || DEFAULT_APP_ROOT);
  const workRoot = mkdirp(path.resolve(process.env.CNKI_WORK_ROOT || path.join(os.tmpdir(), "cnki-caj2pdf-runtime")));
  const runtimeRoot = mkdirp(path.join(workRoot, "bundle"));
  const stateRoot = mkdirp(path.join(workRoot, "state"));

  fs.copyFileSync(path.join(appRoot, "libepub3.so"), path.join(runtimeRoot, "libepub3.so"));
  fs.copyFileSync(ensureLibreaderexSo(appRoot), path.join(runtimeRoot, "libreaderex_x64.so"));

  const asarPath = path.join(appRoot, "resources", "app.asar");
  const prebuiltCajnode = path.join(appRoot, "resources", "cajnode.node");
  const outCajnode = path.join(runtimeRoot, "cajnode.node");

  // 优先使用预提取的 cajnode.node；没有时再从 app.asar 中按魔数提取。
  if (fs.existsSync(prebuiltCajnode)) {
    fs.copyFileSync(prebuiltCajnode, outCajnode);
  } else if (fs.existsSync(asarPath)) {
    extractAsarEntryByMagic(asarPath, "cajnode.node", outCajnode, [0x7f, 0x45, 0x4c, 0x46]);
  } else {
    throw new Error(`未找到 ${prebuiltCajnode} 或 ${asarPath}，无法准备 cajnode.node`);
  }

  return {
    appRoot,
    resourcesDir: path.join(appRoot, "resources"),
    runtimeRoot,
    cacheDir: mkdirp(path.join(stateRoot, "cache")),
    docDir: mkdirp(path.join(stateRoot, "document")),
    tmpDir: mkdirp(path.join(stateRoot, "tmp")),
    logFile: path.join(mkdirp(path.join(stateRoot, "logs")), "main.log"),
  };
}

/** 在指定工作根下准备 bundle（供 server 在 spawn 子进程前调用，以便设置初始 LD_LIBRARY_PATH）。 */
function prepareRuntimeForWorkRoot(workRootAbs) {
  const prev = process.env.CNKI_WORK_ROOT;
  process.env.CNKI_WORK_ROOT = path.resolve(workRootAbs);
  try {
    return prepareRuntime();
  } finally {
    if (prev === undefined) delete process.env.CNKI_WORK_ROOT;
    else process.env.CNKI_WORK_ROOT = prev;
  }
}

function doConvert(input, output) {
  if (!fs.existsSync(input)) {
    throw new Error(`输入文件不存在: ${input}`);
  }

  const runtime = prepareRuntime();
  const previousCwd = process.cwd();
  const previousLdPath = process.env.LD_LIBRARY_PATH;
  // 子进程里 CNKI_WORK_ROOT 常为临时目录，不能沿用镜像里写死的 /data/work/runtime/bundle；
  // 动态链接器只认 LD_LIBRARY_PATH / RPATH，不会仅凭 cwd 找到 libepub3.so。
  const sep = path.delimiter;
  process.env.LD_LIBRARY_PATH = [runtime.runtimeRoot, previousLdPath || ""]
    .filter(Boolean)
    .join(sep);
  // 原生 addon 会按当前工作目录查找部分资源，切到 bundle 目录执行。
  process.chdir(runtime.runtimeRoot);
  const addon = require(path.join(runtime.runtimeRoot, "cajnode.node"));

  try {
    const initRet = addon.CAJInit(
      runtime.resourcesDir,
      runtime.cacheDir,
      runtime.docDir,
      runtime.tmpDir,
      runtime.logFile,
      4,
    );

    if (initRet !== 0) {
      throw new Error(`CAJInit 失败，返回值: ${initRet}`);
    }

    mkdirp(path.dirname(output));
    const ret = addon.DistillPage(input, output);
    if (ret !== 1) {
      throw new Error(`DistillPage 失败，返回值: ${ret}`);
    }

    if (!fs.existsSync(output) || fs.statSync(output).size === 0) {
      throw new Error("输出 PDF 未生成或为空文件");
    }
  } finally {
    try {
      addon.CAJFileShutdown();
    } catch (_) {
    }
    process.chdir(previousCwd);
    if (previousLdPath === undefined) {
      delete process.env.LD_LIBRARY_PATH;
    } else {
      process.env.LD_LIBRARY_PATH = previousLdPath;
    }
  }
}

function convertFile(input, output) {
  doConvert(path.resolve(input), path.resolve(output));
  return path.resolve(output);
}

function convertBuffer(buffer, filenameHint, outputDir) {
  const requestId = crypto.randomUUID();
  const safeBaseName = path.basename(filenameHint || `${requestId}.caj`);
  const workDir = mkdirp(path.join(outputDir, requestId));
  const inputPath = path.join(workDir, safeBaseName.endsWith(".caj") ? safeBaseName : `${safeBaseName}.caj`);
  const outputPath = path.join(workDir, `${path.basename(inputPath, path.extname(inputPath))}.pdf`);

  fs.writeFileSync(inputPath, buffer);
  doConvert(inputPath, outputPath);

  return { requestId, inputPath, outputPath };
}

if (require.main === module) {
  const { input, output } = parseArgs(process.argv.slice(2));
  convertFile(input, output);
  console.log(`转换完成: ${output}`);
}

module.exports = {
  convertBuffer,
  convertFile,
  extractAsarEntryByMagic,
  prepareRuntimeForWorkRoot,
};
