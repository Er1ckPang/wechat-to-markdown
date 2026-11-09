FROM node:24-bookworm-slim

WORKDIR /app
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
COPY package.json pnpm-lock.yaml ./
COPY vendor/pngjs/ vendor/pngjs/
COPY scripts/build.mjs scripts/
RUN npm install --global --ignore-scripts pnpm@11.19.0 \
    && pnpm install --frozen-lockfile --ignore-scripts \
    && pnpm build \
    && node node_modules/playwright/cli.js install --with-deps chromium \
    && apt-get update \
    && apt-get install -y --no-install-recommends fonts-noto-cjk fonts-noto-color-emoji \
    && rm -rf /var/lib/apt/lists/* /root/.cache /root/.npm

COPY src/ src/
COPY public/ public/
COPY scripts/doctor.mjs scripts/runtime.mjs scripts/
COPY deploy/fnos/health.mjs deploy/fnos/
COPY LICENSE THIRD_PARTY_NOTICES.txt ./
COPY licenses/ licenses/

ENV WX2MD_NAS=1 WX2MD_PORT=17881 WX2MD_BROWSER=chromium HOME=/tmp TZ=Asia/Shanghai
USER node
HEALTHCHECK --interval=20s --timeout=4s --start-period=15s --retries=3 CMD ["node", "deploy/fnos/health.mjs"]
CMD ["node", "--no-warnings", "src/server.mjs"]
