# syntax=docker/dockerfile:1

FROM node:22-alpine AS base
RUN apk add --no-cache libc6-compat
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM base AS runner
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
# Inside Compose this should be http://host.docker.internal:11434
ENV OLLAMA_HOST=http://127.0.0.1:11434

RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs

# The index lives here. Created and chowned before USER so that a fresh named
# volume inherits this ownership and stays writable as uid 1001.
RUN mkdir -p /data && chown -R nextjs:nodejs /data
ENV KUMA_DATA_DIR=/data

COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs
EXPOSE 3000
CMD ["node", "server.js"]
