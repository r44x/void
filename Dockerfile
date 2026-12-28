# syntax=docker/dockerfile:1

# The build runs on the builder's own CPU: its output (the web bundle and
# pure-JavaScript dependencies) is the same for every target architecture.
FROM --platform=$BUILDPLATFORM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm test && npm run build && npm prune --omit=dev && rm -f server/*.test.ts shared/*.test.ts

FROM node:26-alpine
ENV NODE_ENV=production PORT=8080 VOID_DATA_DIR=/data
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server
# Merge rules used by both the server and the web app.
COPY --from=build /app/shared ./shared
RUN mkdir /data && chown 1000:1000 /data
USER 1000:1000
EXPOSE 8080
CMD ["node", "server/index.ts"]
