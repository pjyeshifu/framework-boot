FROM node:22-bookworm-slim AS build

WORKDIR /workspace
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ARG BUILD_COMMIT
ENV BUILD_COMMIT=${BUILD_COMMIT}
RUN test -n "$BUILD_COMMIT" \
  && npm run build:backend \
  && npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime
ARG BUILD_COMMIT
ARG BUILD_VERSION
LABEL org.opencontainers.image.revision=$BUILD_COMMIT
LABEL org.opencontainers.image.version=$BUILD_VERSION

ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /workspace/dist/backend ./dist/backend
COPY --from=build --chown=node:node /workspace/node_modules ./node_modules
USER node
EXPOSE 3100
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3100/api/health/live').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
ENTRYPOINT ["node"]
CMD ["dist/backend/server/main.js"]
