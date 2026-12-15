# Match the installed playwright npm package. The image already contains browsers and fonts.
FROM mcr.microsoft.com/playwright:v1.63.0-noble@sha256:eff16c30e6f3f4af0a03fa4b706120d5e9b0891c344a27d64559aff5900a4a27

WORKDIR /app
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
COPY package.json pnpm-lock.yaml ./
COPY vendor/pngjs/ vendor/pngjs/
COPY vendor/singlefile.js vendor/marked.mjs vendor/MARKED-LICENSE.md vendor/
RUN npm install --global --ignore-scripts pnpm@11.19.0 \
    && pnpm install --prod --frozen-lockfile --ignore-scripts --config.node-linker=hoisted \
    && node -e "if (require('playwright/package.json').version !== '1.63.0') process.exit(1)" \
    && rm -rf /root/.cache /root/.npm /root/.local/share/pnpm/store

COPY src/ src/
COPY public/ public/
COPY scripts/doctor.mjs scripts/runtime.mjs scripts/
COPY deploy/fnos/health.mjs deploy/fnos/
COPY LICENSE THIRD_PARTY_NOTICES.txt ./
COPY licenses/ licenses/
RUN node --input-type=module -e "import './src/archive.mjs'; import './src/feishu.mjs'; import './src/store.mjs'"

ENV WX2MD_NAS=1 WX2MD_PORT=17881 WX2MD_BROWSER=chromium HOME=/tmp TZ=Asia/Shanghai
USER pwuser
HEALTHCHECK --interval=20s --timeout=4s --start-period=15s --retries=3 CMD ["node", "deploy/fnos/health.mjs"]
CMD ["node", "--no-warnings", "src/server.mjs"]
