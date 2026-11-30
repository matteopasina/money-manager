# The local app in a container: the same backend as the Cloudflare Worker,
# under Node with a SQLite file. Mount the database and its .key file:
#   docker run -p 8787:8787 -v $(pwd)/finances.db:/data/finances.db -v $(pwd)/finances.db.key:/data/finances.db.key money-manager
FROM node:22-alpine AS frontend
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM node:22-alpine AS backend
WORKDIR /app/backend
COPY backend/package*.json ./
RUN npm ci
COPY backend/ ./
RUN npm run build:local && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app/backend
RUN addgroup -S app && adduser -S -G app app && mkdir /data && chown app:app /data
COPY --from=backend /app/backend/dist ./dist
COPY --from=backend /app/backend/node_modules ./node_modules
COPY --from=backend /app/backend/package.json ./
COPY backend/migrations ./migrations
COPY backend/geodata ./geodata
COPY --from=frontend /app/backend/public ./public
USER app
ENV DB_PATH=/data/finances.db PORT=8787 HOST=0.0.0.0
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8787/api/settings > /dev/null || exit 1
CMD ["node", "dist/server.mjs"]
