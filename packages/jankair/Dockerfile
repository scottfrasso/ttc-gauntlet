# Workspace-aware build: the build context is the repo root (see
# docker-compose.yml), so pnpm can resolve @gauntlet/jankair's workspace
# dependencies via the lockfile before installing just its subgraph.
FROM node:20-alpine

WORKDIR /app
RUN corepack enable

COPY . .
RUN pnpm --filter @gauntlet/jankair... install --frozen-lockfile

# jankair imports @gauntlet/shared as a compiled package (its
# package.json "main" points at dist/index.js), but dist/ is
# .dockerignore'd from the build context like every other build output.
# Build it here so the workspace dependency resolves at runtime.
RUN pnpm --filter @gauntlet/shared build

# One process serves the SPA and the API, so the Vite bundle has to exist
# in the image: src/app.ts serves dist-web/ and only falls back to
# API-only mode when that directory is missing.
RUN pnpm --filter @gauntlet/jankair exec vite build

ENV JANKAIR_PORT=7002
EXPOSE 7002

CMD ["pnpm", "--filter", "@gauntlet/jankair", "exec", "tsx", "src/server.ts"]
