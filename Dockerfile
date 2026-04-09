# 运行镜像直接使用仓库里已提交的最小 Linux 运行时依赖。
FROM node:18-bookworm-slim

# 部分网络环境下访问 deb.debian.org 会 502（代理/国际链路）。默认使用阿里云 Debian 镜像构建；
# 需要官方源时：docker build --build-arg APT_MIRROR=official .
ARG APT_MIRROR=cn

WORKDIR /app

COPY vendor/cnkiexpress-runtime /app/cnkiexpress
# 构建阶段解压大库，避免容器首次请求时再解压；并去掉 .gz 以减小镜像层体积。
RUN cd /app/cnkiexpress && \
    if [ -f libreaderex_x64.so.gz ] && [ ! -f libreaderex_x64.so ]; then \
      node -e "const fs=require('fs'),z=require('zlib');fs.writeFileSync('libreaderex_x64.so',z.gunzipSync(fs.readFileSync('libreaderex_x64.so.gz')));" && \
      rm -f libreaderex_x64.so.gz; \
    fi
COPY linux_cnki_caj2pdf.js /app/linux_cnki_caj2pdf.js
COPY server.js /app/server.js
COPY public /app/public

RUN set -eux; \
    printf '%s\n' \
      'Acquire::Retries "5";' \
      'Acquire::http::Timeout "120";' \
      'Acquire::https::Timeout "120";' \
      > /etc/apt/apt.conf.d/80-retries; \
    if [ "$APT_MIRROR" = "cn" ] || [ "$APT_MIRROR" = "aliyun" ]; then \
      find /etc/apt -name "*.sources" -type f -exec sed -i \
        -e 's/deb.debian.org/mirrors.aliyun.com/g' \
        -e 's/security.debian.org/mirrors.aliyun.com/g' \
        {} \; ; \
    fi; \
    i=0; \
    until [ "$i" -ge 5 ] || apt-get update; do \
      i=$((i + 1)); \
      echo "apt-get update failed, retry $i/5" >&2; \
      sleep 8; \
    done; \
    [ "$i" -lt 5 ] || exit 1; \
    apt-get install -y --no-install-recommends libcups2 wget ca-certificates; \
    SSL_DEB_URL="http://security.debian.org/debian-security/pool/updates/main/o/openssl/libssl1.1_1.1.1w-0+deb11u5_amd64.deb"; \
    if [ "$APT_MIRROR" = "cn" ] || [ "$APT_MIRROR" = "aliyun" ]; then \
      SSL_DEB_URL="https://mirrors.aliyun.com/debian-security/pool/updates/main/o/openssl/libssl1.1_1.1.1w-0+deb11u5_amd64.deb"; \
    fi; \
    wget -O /tmp/libssl1.1.deb "$SSL_DEB_URL"; \
    dpkg -i /tmp/libssl1.1.deb; \
    rm -f /tmp/libssl1.1.deb; \
    rm -rf /var/lib/apt/lists/*

RUN chmod +x /app/linux_cnki_caj2pdf.js /app/server.js \
    && mkdir -p /data/in /data/out /data/work

ENV CNKI_APP_ROOT=/app/cnkiexpress
ENV CNKI_WORK_ROOT=/data/work/runtime
ENV LD_LIBRARY_PATH=/data/work/runtime/bundle
ENV API_WORK_DIR=/data/work/api
ENV PORT=3000

VOLUME ["/data"]

EXPOSE 3000

CMD ["node", "/app/server.js"]
