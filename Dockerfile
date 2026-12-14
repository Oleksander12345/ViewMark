FROM node:22-bookworm-slim AS development

WORKDIR /workspace

RUN corepack enable \
  && apt-get update \
  && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps ./apps
COPY packages ./packages
COPY scripts/install-git-hooks.mjs ./scripts/

RUN pnpm install --frozen-lockfile \
  && pnpm --filter @viewmark/db run generate

CMD ["pnpm", "--filter", "@viewmark/web", "run", "dev"]

FROM development AS production

ENV NEXT_TELEMETRY_DISABLED=1 VIEWMARK_API_URL=http://api:4000
RUN pnpm -r run build
ENV NODE_ENV=production

ARG VIEWMARK_RELEASE_SHA
ENV VIEWMARK_RELEASE_SHA=${VIEWMARK_RELEASE_SHA}
LABEL org.opencontainers.image.revision=${VIEWMARK_RELEASE_SHA}
COPY docker/release-start.sh /usr/local/bin/viewmark-release-start

FROM production AS staging
