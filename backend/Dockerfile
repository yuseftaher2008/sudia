# ——— Build stage: compile the Prisma client and TypeScript ———————
FROM node:26-alpine AS build
WORKDIR /app

# bcrypt may need to compile from source when no musl prebuild matches.
RUN apk add --no-cache python3 make g++

COPY package.json package-lock.json ./
RUN npm ci

COPY prisma7.config.ts tsconfig.json ./
COPY prisma ./prisma
COPY src ./src

# prisma generate emits to ./generated/prisma (gitignored locally, so the
# image must build it); tsc emits to ./dist.
# prisma7.config.ts resolves DIRECT_URL when it loads, even though generate
# never connects to the database — .env is dockerignored, so give it a
# placeholder. Real values arrive at runtime via compose/env_file.
ENV DIRECT_URL="postgresql://placeholder@localhost:5432/studia"
RUN npm run build

# Keep the full node_modules: the image also runs `prisma migrate deploy`
# as the release step, which needs the prisma CLI.
# (Runtime deps only would save ~150 MB — revisit when image size matters.)

# ——— Runtime stage: no toolchain, non-root ——————————————————————
FROM node:26-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/generated ./generated
COPY package.json package-lock.json prisma7.config.ts ./
COPY prisma ./prisma

USER node
EXPOSE 3000

# Liveness probe for orchestrators / compose.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/api/health" || exit 1

CMD ["node", "dist/src/server.js"]
