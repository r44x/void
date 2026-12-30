# syntax=docker/dockerfile:1

# The build runs on the builder's own CPU: its output (the web bundle) is the
# same for every target architecture.
FROM --platform=$BUILDPLATFORM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm test && npm run build \
  && find server shared -name '*.test.ts' -delete && rm -f server/testing.ts

# The server's own dependencies are installed for the target CPU, because the
# image library (sharp) ships a different native part for each one.
FROM node:26-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:26-alpine
ENV NODE_ENV=production PORT=8080 VOID_DATA_DIR=/data
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server
# Merge rules and limits used by both the server and the web app.
COPY --from=build /app/shared ./shared
RUN mkdir /data && chown 1000:1000 /data
USER 1000:1000
EXPOSE 8080
# Asks the server once a minute whether it still answers, so "docker ps" shows a server that has hung as unhealthy.
# This only reports: Docker does not restart a container for being unhealthy.
HEALTHCHECK --interval=60s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/api/status" || exit 1
CMD ["node", "server/index.ts"]
