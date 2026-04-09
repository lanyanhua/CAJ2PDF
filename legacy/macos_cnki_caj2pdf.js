#!/usr/bin/env node

// 历史脚本：用于 macOS 本机调试，不属于当前开源仓库的主推荐运行方式。

// Node 内置文件系统模块，用来读写 app.asar、复制 dylib、检查输出文件是否存在。
const fs = require("fs");
// Node 内置系统模块，用来拿系统临时目录，例如 /tmp。
const os = require("os");
// Node 内置路径模块，用来做跨平台路径拼接、取目录名、取扩展名。
const path = require("path");

/**
 * 打印命令行帮助。
 *
 * 原理：
 * 1. 用户参数不合法时，先把用法打印到标准错误输出。
 * 2. 再由调用方决定退出。
 */
function usage() {
  console.error(
    [
      "用法:",
      "  node cnki_caj2pdf.js <input.caj> [output.pdf] [--app /Applications/全球学术快报.app/Contents]",
      "",
      "示例:",
      "  node cnki_caj2pdf.js ~/Downloads/test.caj",
      "  node cnki_caj2pdf.js ~/Downloads/test.caj ~/Desktop/test.pdf",
    ].join("\n"),
  );
}

/**
 * 解析命令行参数。
 *
 * 参数：
 * @param {string[]} argv
 * `process.argv.slice(2)` 的结果。
 * 这里面只包含用户真正输入的参数，不包含 `node` 和脚本路径。
 *
 * 返回值：
 * @returns {{ input: string, output: string, appContents: string }}
 * - `input`: 输入 CAJ 文件的绝对路径。
 * - `output`: 输出 PDF 文件的绝对路径。
 * - `appContents`: 全球学术快报 `.app/Contents` 的绝对路径。
 *
 * 原理：
 * 1. 支持一个可选参数 `--app`，允许用户指定应用安装目录。
 * 2. 剩余位置参数只接受 1 个或 2 个。
 * 3. 如果没有传 output，就自动把 `xxx.caj` 映射成同目录下的 `xxx.pdf`。
 */
function parseArgs(argv) {
  // 收集位置参数，例如 input/output。
  const args = [];
  // 默认把 app 安装目录写死为你当前机器上的标准安装位置。
  let appContents = "/Applications/全球学术快报.app/Contents";

  // 线性扫描参数。
  for (let i = 0; i < argv.length; i += 1) {
    // 当前正在处理的参数值。
    const arg = argv[i];
    // 如果用户传了 --app，下一项就是应用目录。
    if (arg === "--app") {
      appContents = argv[i + 1];
      // 多跳过一格，因为 argv[i + 1] 已经被当成 --app 的值消费掉了。
      i += 1;
      continue;
    }
    // 不是命名参数，就当作位置参数处理。
    args.push(arg);
  }

  // 只允许 1 或 2 个位置参数。
  // 少于 1 个说明没给 input。
  // 多于 2 个说明命令格式不符合预期。
  // `!appContents` 用来防御 `--app` 后面没跟值的情况。
  if (args.length < 1 || args.length > 2 || !appContents) {
    usage();
    process.exit(1);
  }

  // 把输入路径转成绝对路径，避免后续受当前工作目录影响。
  const input = path.resolve(args[0]);
  // 如果用户显式传了 output，就直接用它；
  // 否则按“同目录 + 同文件名 + .pdf”规则自动生成。
  const output = args[1]
    ? path.resolve(args[1])
    : path.join(path.dirname(input), `${path.basename(input, path.extname(input))}.pdf`);

  // 返回规范化后的参数对象。
  return { input, output, appContents: path.resolve(appContents) };
}

/**
 * 递归创建目录，并把目录本身返回出来，方便链式使用。
 *
 * 参数：
 * @param {string} dir
 * 要创建的目录路径。
 *
 * 返回值：
 * @returns {string}
 * 仍然返回原始目录路径，方便直接赋值给变量。
 */
function mkdirp(dir) {
  // `recursive: true` 表示父目录不存在时一并创建。
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * 读取 Electron 的 app.asar 头部。
 *
 * 参数：
 * @param {string} asarPath
 * app.asar 文件路径。
 *
 * 返回值：
 * @returns {{ buf: Buffer, header: object, payloadOffset: number }}
 * - `buf`: 整个 asar 文件的二进制内容。
 * - `header`: asar 的文件索引树。
 * - `payloadOffset`: 真正文件内容开始的偏移量。
 *
 * 原理：
 * 1. Electron 的 asar 前面有一小段头部。
 * 2. 头部里保存一个 JSON 文件索引。
 * 3. 每个 entry 的 `offset` 不是整个文件的绝对偏移，而是“payload 区域内偏移”。
 * 4. 所以必须先算出 payload 起点，再加 entry.offset 才能定位到目标文件。
 *
 * 这里有个关键细节：
 * 我在逆向时已经验证过，这个应用的 asar 在 JSON 头后面还有 1 个额外字节，
 * 因此 payload 起点需要用 `16 + headerJsonSize + 1`，这样抽出来的 `cajnode.node`
 * 才是合法的 Mach-O 文件。
 */
function loadAsarHeader(asarPath) {
  // 整个 asar 直接一次性读入内存，因为这里文件规模不大，逻辑也最直接。
  const buf = fs.readFileSync(asarPath);
  // 这个应用的 asar 头里，第 12 字节开始的 4 字节小端整数就是 JSON 头长度。
  const headerJsonSize = buf.readUInt32LE(12);
  // 从第 16 字节开始读到 JSON 头结束，再解析成 JS 对象。
  const header = JSON.parse(buf.subarray(16, 16 + headerJsonSize).toString("utf8"));
  // payloadOffset 表示 asar 真正文件数据区的起点。
  const payloadOffset = 16 + headerJsonSize + 1;
  // 把后续还会用到的 3 个值一次返回。
  return { buf, header, payloadOffset };
}

/**
 * 在 asar 头部索引树里查找某个文件条目。
 *
 * 参数：
 * @param {object} header
 * `loadAsarHeader()` 返回的 `header` 对象。
 * @param {string} entryPath
 * 例如 `cajnode.node` 或 `dir/subdir/file.js`。
 *
 * 返回值：
 * @returns {object}
 * 返回这个 entry 的元信息对象，里面至少有 `offset` 和 `size`。
 *
 * 原理：
 * asar 头部是一棵树：
 * `header.files["foo"].files["bar"].files["x.js"]`
 * 所以这里把 `dir/sub/file` 按 `/` 切开，一层层往下走即可。
 */
function getAsarEntry(header, entryPath) {
  // 一开始从根节点开始查。
  let node = header;
  // 依次处理路径里的每个片段。
  for (const part of entryPath.split("/")) {
    // asar 的目录节点都挂在 `.files` 上。
    node = node.files?.[part];
    // 任意一层不存在，就说明文件没找到，直接抛错。
    if (!node) {
      throw new Error(`app.asar 中未找到 ${entryPath}`);
    }
  }
  // 最终走到叶子节点后返回它。
  return node;
}

/**
 * 从 app.asar 中抽取单个文件到磁盘。
 *
 * 参数：
 * @param {string} asarPath
 * app.asar 的路径。
 * @param {string} entryPath
 * 要抽取的内部文件名，例如 `cajnode.node`。
 * @param {string} outputPath
 * 抽出来后写到哪里。
 *
 * 原理：
 * 1. 先读 asar 头。
 * 2. 再根据 entryPath 找到它的 `offset/size`。
 * 3. 最后从大 Buffer 里切片并写出。
 */
function extractAsarEntry(asarPath, entryPath, outputPath) {
  // 先拿到 asar 原始内容、索引树和 payload 起点。
  const { buf, header, payloadOffset } = loadAsarHeader(asarPath);
  // 找到目标文件的 entry 元信息。
  const entry = getAsarEntry(header, entryPath);
  // 目标文件在 asar 大 Buffer 里的开始位置。
  const start = payloadOffset + Number(entry.offset);
  // 目标文件在 asar 大 Buffer 里的结束位置。
  const end = start + Number(entry.size);
  // 直接把这段二进制写到输出文件。
  fs.writeFileSync(outputPath, buf.subarray(start, end));
}

/**
 * 准备运行时目录。
 *
 * 参数：
 * @param {string} appContents
 * 全球学术快报 `.app/Contents` 目录。
 *
 * 返回值：
 * @returns {{
 *   runtimeRoot: string,
 *   resourcesDir: string,
 *   cacheDir: string,
 *   docDir: string,
 *   tmpDir: string,
 *   logFile: string
 * }}
 *
 * 原理：
 * 这个 native addon 不是一个完全独立的单文件模块，它依赖：
 * 1. 当前工作目录下能找到 `libepub3.dylib`。
 * 2. 当前工作目录下能找到 `libreaderex.dylib`。
 * 3. `CAJInit()` 里还能读到 `Resources` 目录下的字体、映射表、配置文件。
 *
 * 所以这里做的事情是：
 * 1. 在系统临时目录创建一个运行目录。
 * 2. 把两个 dylib 复制进去。
 * 3. 从 app.asar 里把 `cajnode.node` 抽出来。
 * 4. 再创建 cache/document/tmp/logs 这些辅助目录，供 `CAJInit()` 使用。
 */
function prepareRuntime(appContents) {
  // 运行时根目录，放到系统临时目录下，避免污染项目目录。
  const runtimeRoot = mkdirp(path.join(os.tmpdir(), "cnki-caj2pdf-runtime"));
  // `.app/Contents/Frameworks` 里存放原生动态库。
  const frameworkDir = path.join(appContents, "Frameworks");
  // `.app/Contents/Resources` 里存放字体、映射表、asar 等资源。
  const resourcesDir = path.join(appContents, "Resources");
  // Electron 前端代码和 `cajnode.node` 被打包在 app.asar 里。
  const asarPath = path.join(resourcesDir, "app.asar");

  // 这两个 dylib 是 addon 在运行时会动态加载的依赖库。
  for (const dylib of ["libepub3.dylib", "libreaderex.dylib"]) {
    fs.copyFileSync(path.join(frameworkDir, dylib), path.join(runtimeRoot, dylib));
  }

  // `cajnode.node` 不在磁盘裸文件里，而在 app.asar 中，所以要先抽出来。
  extractAsarEntry(asarPath, "cajnode.node", path.join(runtimeRoot, "cajnode.node"));

  // 工作目录，用来放 cache、日志和临时文件。
  const workRoot = mkdirp(path.join(runtimeRoot, "work"));
  // 页面缓存目录。
  const cacheDir = mkdirp(path.join(workRoot, "cache"));
  // 文档目录。这个 addon 初始化时要求传入。
  const docDir = mkdirp(path.join(workRoot, "document"));
  // 临时目录。转换过程中会用到。
  const tmpDir = mkdirp(path.join(workRoot, "tmp"));
  // 日志目录。便于 addon 输出日志。
  const logDir = mkdirp(path.join(workRoot, "logs"));

  // 把后面初始化需要的所有路径返回出去。
  return {
    runtimeRoot,
    resourcesDir,
    cacheDir,
    docDir,
    tmpDir,
    logFile: path.join(logDir, "main.log"),
  };
}

/**
 * 执行一次 CAJ -> PDF 转换。
 *
 * 参数：
 * @param {string} input
 * 输入 CAJ 文件绝对路径。
 * @param {string} output
 * 输出 PDF 文件绝对路径。
 * @param {string} appContents
 * 全球学术快报 `.app/Contents` 绝对路径。
 *
 * 原理：
 * 1. 先准备运行环境，把 addon 和 dylib 放到一个独立目录。
 * 2. 把当前工作目录切到这个运行目录。
 *    因为 addon 内部会按相对路径 `./libepub3.dylib` 去找依赖。
 * 3. `require()` 原生模块，拿到它导出的函数。
 * 4. 调 `CAJInit()` 初始化底层阅读/渲染引擎。
 * 5. 调 `DistillPage(input, output)` 执行转换。
 * 6. 最后无论成功失败，都调用 `CAJFileShutdown()` 释放资源。
 */
function convert(input, output, appContents) {
  // 提前检查输入文件是否存在，避免把错误拖到 native 层。
  if (!fs.existsSync(input)) {
    throw new Error(`输入文件不存在: ${input}`);
  }

  // 先准备好运行环境。
  const runtime = prepareRuntime(appContents);
  // 保存旧的工作目录，结束后要切回去。
  const previousCwd = process.cwd();

  // 切换工作目录到 runtimeRoot，确保 addon 能通过相对路径找到 dylib。
  process.chdir(runtime.runtimeRoot);
  // 动态加载从 asar 中抽出来的 `cajnode.node`。
  const addon = require(path.join(runtime.runtimeRoot, "cajnode.node"));

  try {
    // 调用原生初始化函数。
    // 这 6 个参数来自 app 自己的调用方式，我已经通过逆向前端 `AppInit.init()` 确认过。
    const initRet = addon.CAJInit(
      // 参数 1: 资源目录，里面有字体、字体映射、fontmap.xml 等。
      runtime.resourcesDir,
      // 参数 2: 页面缓存目录。
      runtime.cacheDir,
      // 参数 3: 文档目录。
      runtime.docDir,
      // 参数 4: 临时目录。
      runtime.tmpDir,
      // 参数 5: 日志文件路径。
      runtime.logFile,
      // 参数 6: 日志级别。这里沿用 app 里观察到的值 4。
      4,
    );

    // 经验上，返回 0 代表初始化成功。
    if (initRet !== 0) {
      throw new Error(`CAJInit 失败，返回值: ${initRet}`);
    }

    // 先确保输出目录存在。
    mkdirp(path.dirname(output));
    // 调用真正的转换函数。
    // 这个函数就是全球学术快报“导出 PDF”菜单背后用的 native 方法。
    const ret = addon.DistillPage(input, output);
    // 实测返回 1 代表成功，0 代表失败。
    if (ret !== 1) {
      throw new Error(`DistillPage 失败，返回值: ${ret}`);
    }

    // 再做一层结果校验，避免 native 层声称成功但文件没落地。
    if (!fs.existsSync(output) || fs.statSync(output).size === 0) {
      throw new Error("输出 PDF 未生成或为空文件");
    }
  } finally {
    try {
      // 释放 native 层资源，避免下次转换时状态残留。
      addon.CAJFileShutdown();
    } catch (_) {
      // 这里故意忽略 shutdown 异常。
      // 原因是：如果主转换已经成功，不希望收尾阶段的异常覆盖掉主要结果。
    }
    // 无论成功还是失败，都切回原来的工作目录。
    process.chdir(previousCwd);
  }
}

/**
 * CLI 主入口。
 *
 * 原理：
 * 1. 解析参数。
 * 2. 执行转换。
 * 3. 打印结果。
 */
function main() {
  // 取到脚本实际参数，不包含 node 和脚本文件名本身。
  const { input, output, appContents } = parseArgs(process.argv.slice(2));
  // 执行一次真实转换。
  convert(input, output, appContents);
  // 控制台打印输出路径，方便用户知道文件在哪。
  console.log(`转换完成: ${output}`);
}

// 启动程序。
main();
