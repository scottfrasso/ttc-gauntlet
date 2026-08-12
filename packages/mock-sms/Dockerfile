# Workspace-aware build: the build context is the repo root (see
# docker-compose.yml), so pnpm can resolve @gauntlet/mock-sms's workspace
# dependencies via the lockfile before installing just its subgraph.
FROM node:20-alpine

WORKDIR /app
RUN corepack enable

COPY . .
RUN pnpm --filter @gauntlet/mock-sms... install --frozen-lockfile

# mock-sms imports @gauntlet/shared as a compiled package (its
# package.json "main" points at dist/index.js), but dist/ is
# .dockerignore'd from the build context like every other build output.
# Build it here so the workspace dependency resolves at runtime.
RUN pnpm --filter @gauntlet/shared build

ENV MOCK_SMS_PORT=7001
EXPOSE 7001

CMD ["pnpm", "--filter", "@gauntlet/mock-sms", "exec", "tsx", "src/server.ts"]
