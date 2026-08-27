# ── Build Stage ──────────────────────────────────────────────
FROM node:18-alpine AS builder

WORKDIR /app

# Install production dependencies only
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

# ── Runtime Stage ────────────────────────────────────────────
FROM node:18-alpine

# Security: run as non-root
RUN addgroup -S ats && adduser -S ats -G ats

WORKDIR /app

# Copy production dependencies from builder
COPY --from=builder /app/node_modules ./node_modules

# Copy application source
COPY package.json ./
COPY src/ ./src/
COPY dashboard/ ./dashboard/
COPY .env.example ./.env.example

# Health check using the admin health endpoint
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://localhost:3000/admin/health || exit 1

# Switch to non-root user
USER ats

# Expose HTTP port
EXPOSE 3000

# Default environment variables
ENV NODE_ENV=production \
    ATS_LOG_LEVEL=info \
    ATS_PORT=3000

CMD ["node", "src/index.js"]
