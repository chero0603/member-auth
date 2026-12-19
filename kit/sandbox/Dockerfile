# 無人実行の隔離環境（kit/sandbox.mjs が作る。#310）のイメージ。エージェントのコンテナとプロキシのコンテナが使う。
# ホストのファイルは何も入れない（このディレクトリのプロキシと確かめのスクリプトだけ）。作業ツリーとエージェントのホームは、
# コンテナ専用のボリューム（/work と /home/node）に置く。値はどれも kit/sandbox.mjs が kit.config.json の sandbox から渡す。
#   NODE_VERSION: kit と検査を動かす Node の版。PACKAGES: 検査に要る OS のパッケージ（空白で区切る）。
#   AGENT_INSTALL: エージェントの CLI を入れるコマンド（版を固定する）
ARG NODE_VERSION=lts
FROM node:${NODE_VERSION}-bookworm-slim
ARG PACKAGES=""
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git procps ${PACKAGES} \
 && rm -rf /var/lib/apt/lists/*
ARG AGENT_INSTALL
RUN sh -c "${AGENT_INSTALL}"
COPY proxy.mjs probe.mjs /opt/kit-sandbox/
RUN mkdir -p /work && chown node:node /work
USER node
WORKDIR /work
