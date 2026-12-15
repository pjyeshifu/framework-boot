FROM node:22-bookworm-slim AS build

WORKDIR /workspace
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build:frontend
ARG BUILD_COMMIT
ARG BUILD_VERSION
RUN BUILD_COMMIT="$BUILD_COMMIT" BUILD_VERSION="$BUILD_VERSION" node -e 'require("fs").writeFileSync("dist/frontend/deployment-version.json",JSON.stringify({commit:process.env.BUILD_COMMIT,version:process.env.BUILD_VERSION}))'

FROM nginx:1.29-alpine AS runtime
ARG BUILD_COMMIT
ARG BUILD_VERSION
LABEL org.opencontainers.image.revision=$BUILD_COMMIT
LABEL org.opencontainers.image.version=$BUILD_VERSION

COPY deploy/nginx/frontend.conf /etc/nginx/conf.d/default.conf
COPY --from=build /workspace/dist/frontend /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/ >/dev/null || exit 1
