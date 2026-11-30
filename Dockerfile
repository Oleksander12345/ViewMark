FROM node:22-bookworm-slim AS development

WORKDIR /workspace

RUN corepack enable \
  && apt-get update \
  && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps ./apps
COPY packages ./packages

RUN pnpm install --frozen-lockfile \
  && pnpm --filter @viewmark/db run generate

CMD ["pnpm", "--filter", "@viewmark/web", "run", "dev"]
