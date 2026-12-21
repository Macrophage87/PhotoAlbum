# syntax=docker/dockerfile:1
# The base is pinned by digest, so a deploy builds on exactly the image the last reviewed change saw, not whatever the
# tag points at that minute; Dependabot proposes a new digest as a pull request (.github/dependabot.yml), which CI
# builds and tests like any other change. The Debian packages below (ffmpeg, tini) still come from the mirror at build
# time: see docs/DEPLOY.md, "What a deploy builds".
FROM node:25-bookworm-slim@sha256:81db02c4b671288a03915da9534dbd54f96d0e7c24d80ccc54f5b36b2e684370 AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable

FROM base AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

FROM base AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# NEXT_PUBLIC_* values are inlined into the client bundle at build time, so they must be
# supplied as build args (docker-compose.yml passes them through from .env).
ARG NEXT_PUBLIC_TILE_URL=
ARG NEXT_PUBLIC_MAP_STYLE_URL=
ARG NEXT_PUBLIC_MAP_GLYPHS_URL=
ENV NEXT_PUBLIC_TILE_URL=$NEXT_PUBLIC_TILE_URL \
    NEXT_PUBLIC_MAP_STYLE_URL=$NEXT_PUBLIC_MAP_STYLE_URL \
    NEXT_PUBLIC_MAP_GLYPHS_URL=$NEXT_PUBLIC_MAP_GLYPHS_URL
# No database is contacted during the build (the Prisma client is created lazily), but a
# syntactically valid URL keeps environment validation happy while Next collects page data.
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build
RUN pnpm build

FROM base AS runner
WORKDIR /app
# NEXT_MANUAL_SIG_HANDLE lets the app finish in-flight background jobs on SIGTERM before exiting.
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0 NEXT_MANUAL_SIG_HANDLE=1
# ffmpeg (Debian build, with libzimg for HDR tone mapping) transcodes uploaded clips.
RUN apt-get update && apt-get install -y --no-install-recommends tini ffmpeg && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/prisma.config.ts ./prisma.config.ts
# Prisma CLI (for `migrate deploy`) and tsx (for the seed and the standalone worker) come from the full node_modules.
COPY --from=deps /app/node_modules ./node_modules
# Sources, tsconfig (for the "@/" alias) and fixtures so `prisma/seed.ts` and `scripts/worker.ts` run inside the image.
COPY --from=build /app/src ./src
COPY --from=build /app/tsconfig.json ./tsconfig.json
COPY --from=build /app/tests/fixtures ./tests/fixtures
COPY --from=build /app/scripts ./scripts
# /data/imports is made here, owned by node, so the empty named volume compose mounts on it starts out node's too;
# otherwise Docker makes it root's and the app cannot delete a Takeout archive from it.
RUN chmod +x ./scripts/entrypoint.sh && mkdir -p /data/photos /data/imports && chown -R node:node /data /app
USER node
VOLUME ["/data/photos"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Last, so a new commit never invalidates the cached layers above. `docker image inspect` shows it.
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.revision=$GIT_SHA
ENTRYPOINT ["tini", "--"]
CMD ["./scripts/entrypoint.sh"]
