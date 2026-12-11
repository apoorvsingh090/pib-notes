# syntax=docker/dockerfile:1

# ---- build ---------------------------------------------------------------
FROM node:22-bookworm-slim AS builder
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 build-essential \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# ---- run -----------------------------------------------------------------
# The runtime image keeps node_modules (no standalone trickery). python3 stays
# available so the corpus can be rebuilt inside the container if data/corpus.db
# is absent and no Turso database is configured.
FROM node:22-bookworm-slim AS runner
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production PORT=3000 NEXT_TELEMETRY_DISABLED=1
COPY --from=builder /app ./
EXPOSE 3000
# Self-healing start: build corpus.db from the committed releases if missing
# (skipped when TURSO_DATABASE_URL points at the remote index).
CMD ["sh", "-c", "if [ -z \"$TURSO_DATABASE_URL\" ] && [ ! -f data/corpus.db ]; then npm run build:db; fi; npm run start -- -H 0.0.0.0 -p ${PORT:-3000}"]
