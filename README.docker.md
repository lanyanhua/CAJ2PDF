# Docker 说明

- 镜像：`linux/amd64`，与 CNKI 提供的 `cajnode.node` 架构一致。
- **推荐**：直接使用已发布的 Hub 镜像，无需本地构建：[lanyanhua1216/cnki-caj2pdf](https://hub.docker.com/r/lanyanhua1216/cnki-caj2pdf)。
- 从源码构建时从 `vendor/cnkiexpress-runtime/` 复制最小运行时；`libreaderex_x64.so.gz` 在镜像构建阶段解压为 `.so` 并删除 `.gz`，减小镜像体积。
- Apple Silicon 上构建会走 QEMU，原生扩展在转换时可能不稳定；稳定转换请在 **x86_64 Linux** 或云端 amd64 运行。

拉取并运行：

```bash
docker pull lanyanhua1216/cnki-caj2pdf:latest
docker run --rm --platform=linux/amd64 -p 3000:3000 -v "$PWD/data:/data" --name cnki-caj2pdf lanyanhua1216/cnki-caj2pdf:latest
```

从本仓库本地构建（可选）：

```bash
docker build --platform=linux/amd64 -t cnki-caj2pdf:latest .
docker run --rm --platform=linux/amd64 -p 3000:3000 -v "$PWD/data:/data" cnki-caj2pdf:latest
```

容器内 CLI：

```bash
docker exec -it <name> node /app/linux_cnki_caj2pdf.js /data/in/a.caj /data/out/a.pdf
```

刷新运行时：见主 README 的维护者步骤。
