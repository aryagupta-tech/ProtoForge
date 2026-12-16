# ProtoForge: one image runs the Next.js UI (:3000), the Hono API (:8787) and the isolated
# tscircuit PCB worker (pcb-worker/, its own dependencies because it needs zod 3).
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY pcb-worker/package.json pcb-worker/package-lock.json ./pcb-worker/
RUN cd pcb-worker && npm ci --no-audit --no-fund

FROM node:24-slim AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/pcb-worker/node_modules ./pcb-worker/node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 DATA_DIR=/data CACHE_DIR=/data/cache
COPY --from=build /app ./
RUN mkdir -p /data && chown -R node:node /data /app/fixtures
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["npm", "start"]
