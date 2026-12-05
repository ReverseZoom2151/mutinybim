# syntax=docker/dockerfile:1
# Build from a reviewed, clean checkout before any sealed input is staged.
ARG NODE_IMAGE=docker.io/library/node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
FROM ${NODE_IMAGE}
WORKDIR /opt/mutinybench
COPY package.json package-lock.json tsconfig.json ./
COPY packages ./packages
# Lockfile only. No package lifecycle scripts, auth secrets, or holdout input at build time.
RUN npm ci --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY tools/mutinybench ./tools/mutinybench
RUN mkdir /bench-input /bench-output
ARG SOURCE_REVISION
RUN test "${#SOURCE_REVISION}" -eq 40 && printf '%s\n' "$SOURCE_REVISION" > .worker-source-revision
LABEL org.opencontainers.image.revision="${SOURCE_REVISION}"
USER 1000:1000
ENTRYPOINT ["/usr/bin/env", "-i", "PATH=/usr/local/bin:/usr/bin:/bin", "HOME=/tmp", "TMPDIR=/tmp", "GOMAXPROCS=2", "node", "--import", "tsx", "tools/mutinybench/isolated-worker.ts"]
