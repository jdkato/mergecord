# Build stage: compile TypeScript with dev dependencies present.
FROM node:22-bookworm-slim AS build

WORKDIR /app

# better-sqlite3 falls back to compiling from source when no prebuilt binary
# matches, which needs a toolchain the runtime image should not carry.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Reinstall without dev dependencies, keeping the compiled native module.
RUN npm prune --omit=dev

# Runtime stage.
FROM node:22-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./

# Configuration is version-controlled and holds no secrets, so it is baked in.
# Bind-mount over /app/config to override it without rebuilding.
COPY config ./config

# The database lives here so a volume can be mounted over it.
ENV DATABASE_PATH=/data/mergecord.db
ENV CONFIG_PATH=/app/config/mergecord.yml
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]

USER node
EXPOSE 3000

# The bot answers /healthz once the HTTP server is listening.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/index.js"]
