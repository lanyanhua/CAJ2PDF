# CNKI CAJ2PDF

面向 Linux 的 CAJ 转 PDF：命令行、HTTP API、简单上传页、Docker 部署。

演示（第三方环境）：[http://124.220.6.23:3000/](http://124.220.6.23:3000/)

## 说明

- 主路径为 **Linux**；macOS / Windows 请用 Docker。
- **直接使用镜像（推荐）**：从 Docker Hub 拉取即可运行，无需克隆仓库或本地构建。镜像：[lanyanhua1216/cnki-caj2pdf](https://hub.docker.com/r/lanyanhua1216/cnki-caj2pdf)。
- 若从源码构建：`vendor/cnkiexpress-runtime/` 为裁剪后的最小运行时；其中 `libreaderex_x64.so` 以 **`libreaderex_x64.so.gz`** 形式入库（gzip，约 61MB），克隆后 Docker 构建会解压，本地直跑则首次使用时解压到同目录 `.so`（已 gitignore）。

## 快速开始（Docker）

拉取并运行（`linux/amd64`）：

```bash
docker pull lanyanhua1216/cnki-caj2pdf:latest
docker run --rm --platform=linux/amd64 -p 3000:3000 -v "$PWD/data:/data" --name cnki-caj2pdf lanyanhua1216/cnki-caj2pdf:latest
```

从本仓库本地构建（可选）：

```bash
docker build --platform=linux/amd64 -t cnki-caj2pdf:latest .
docker run --rm --platform=linux/amd64 -p 3000:3000 -v "$PWD/data:/data" --name cnki-caj2pdf cnki-caj2pdf:latest
```

- 页面：`http://127.0.0.1:3000/`
- 健康检查：`GET /health`

## API

```bash
curl -X POST 'http://127.0.0.1:3000/convert?filename=test.caj' \
  -H 'Content-Type: application/octet-stream' \
  --data-binary '@/path/to/test.caj' -o test.pdf
```

## 命令行（Linux，已配置运行时）

```bash
node linux_cnki_caj2pdf.js /path/to/input.caj /path/to/output.pdf
```

## 目录

| 路径 | 说明 |
|------|------|
| `linux_cnki_caj2pdf.js` | Linux CLI 转换 |
| `server.js` | HTTP + 静态页 |
| `public/` | 前端 |
| `vendor/cnkiexpress-runtime/` | 最小运行时（含 `.so.gz`） |
| `Dockerfile` | 镜像 |
| `scripts/` | 维护脚本（`download-cnki-deb.sh`、`build-cnki-runtime.js`、`deploy-remote.sh` 等） |
| `legacy/` | 旧版 macOS 脚本 |

更细的 Docker 说明见 [README.docker.md](README.docker.md)。

## 维护者刷新运行时

1. `scripts/download-cnki-deb.sh` 下载上游 deb
2. 解包后执行 `node scripts/build-cnki-runtime.js <解包根目录> vendor/cnkiexpress-runtime`

## 注意

- 不提交示例 CAJ/PDF、`data/work/` 缓存。
- 生产部署建议在网关做限流与鉴权。
- 第三方二进制与 CAJ 格式的授权以原软件为准；本仓库代码与脚本以 [LICENSE](LICENSE) 为准。
