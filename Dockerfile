# ProtoForge: one image runs the Next.js UI (:3000), the Hono API (:8787) and the isolated
# tscircuit PCB worker (pcb-worker/, its own dependencies because it needs zod 3).
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY pcb-worker/package.json pcb-worker/package-lock.json ./pcb-worker/
RUN cd pcb-worker && npm ci --no-audit --no-fund

# Firmware toolchain: arduino-cli with the ESP32 and RP2040 cores and every catalog library.
# Its own stage, so it is rebuilt only when the catalog's libraries change.
FROM node:24-slim AS toolchain
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates python3 && rm -rf /var/lib/apt/lists/*
ENV ARDUINO_DIRECTORIES_DATA=/opt/arduino/data ARDUINO_DIRECTORIES_USER=/opt/arduino/user ARDUINO_DIRECTORIES_DOWNLOADS=/tmp/arduino-dl \
    ARDUINO_BOARD_MANAGER_ADDITIONAL_URLS=https://espressif.github.io/arduino-esp32/package_esp32_index.json,https://github.com/earlephilhower/arduino-pico/releases/download/6.5.0/package_rp2040_index.json
RUN curl -fsSL -o /tmp/cli.tgz https://downloads.arduino.cc/arduino-cli/arduino-cli_1.1.1_Linux_64bit.tar.gz && tar -xzf /tmp/cli.tgz -C /usr/local/bin arduino-cli && rm /tmp/cli.tgz && arduino-cli version
# ESP32 is required; RP2040 is best-effort (its index host is sometimes unreachable from build servers).
RUN (arduino-cli core update-index || true) && arduino-cli core install esp32:esp32 && rm -rf /tmp/arduino-dl
# arduino-cli cannot fetch this index URL directly on some hosts, but curl can: install from a local copy.
RUN curl -fsSL -o /opt/arduino/rp2040_index.json https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json \
 && ARDUINO_BOARD_MANAGER_ADDITIONAL_URLS=file:///opt/arduino/rp2040_index.json arduino-cli core update-index \
 && ARDUINO_BOARD_MANAGER_ADDITIONAL_URLS=file:///opt/arduino/rp2040_index.json arduino-cli core install rp2040:rp2040 \
 || echo "rp2040 core not installed: RP2040 firmware will not be compiled here"; rm -rf /tmp/arduino-dl
COPY scripts/arduino-libs.mjs /tmp/arduino-libs.mjs
COPY lib/catalog/parts /tmp/parts
RUN arduino-cli lib update-index && node /tmp/arduino-libs.mjs /tmp/parts && rm -rf /tmp/arduino-dl

FROM node:24-slim AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/pcb-worker/node_modules ./pcb-worker/node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:24-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 DATA_DIR=/data CACHE_DIR=/data/cache \
    ARDUINO_DIRECTORIES_DATA=/opt/arduino/data ARDUINO_DIRECTORIES_USER=/opt/arduino/user ARDUINO_DIRECTORIES_DOWNLOADS=/data/arduino-dl ARDUINO_BUILD_CACHE_PATH=/data/arduino-cache
COPY --from=toolchain /usr/local/bin/arduino-cli /usr/local/bin/arduino-cli
# Cores and libraries in separate layers: a catalog change re-copies only the small library layer.
COPY --from=toolchain /opt/arduino/data /opt/arduino/data
COPY --from=toolchain /opt/arduino/user /opt/arduino/user
COPY --from=build /app ./
RUN mkdir -p /data && chown -R node:node /data /app/fixtures
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["npm", "start"]
