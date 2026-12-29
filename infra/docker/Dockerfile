FROM node:22-alpine AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install -g "$(node -p 'require("./package.json").packageManager')"
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/

FROM base AS backend-deps
RUN --mount=type=cache,id=hookdeck-pnpm,target=/store \
    pnpm --filter @hookdeck-lite/api --filter @hookdeck-lite/worker install --store-dir=/store --frozen-lockfile

FROM backend-deps AS backend-build
COPY apps/api apps/api
COPY apps/worker apps/worker
RUN pnpm --filter @hookdeck-lite/api --filter @hookdeck-lite/worker build

FROM base AS backend-runtime
RUN --mount=type=cache,id=hookdeck-pnpm,target=/store \
    pnpm --filter @hookdeck-lite/api --filter @hookdeck-lite/worker install --store-dir=/store --frozen-lockfile --prod

FROM node:22-alpine AS backend
WORKDIR /app
ENV NODE_ENV=production
COPY --from=backend-runtime /app/node_modules ./node_modules
COPY --from=backend-runtime /app/apps ./apps
COPY --from=backend-build /app/apps/api/dist ./apps/api/dist
COPY --from=backend-build /app/apps/worker/dist ./apps/worker/dist
USER node
CMD ["node", "apps/api/dist/server.js"]

FROM base AS dashboard-build
RUN --mount=type=cache,id=hookdeck-pnpm,target=/store \
    pnpm --filter @hookdeck-lite/web install --fetch-timeout=600000 --store-dir=/store --frozen-lockfile
COPY apps/web apps/web
ENV API_ORIGIN=http://api:3000 NEXT_STANDALONE=1
RUN pnpm --filter @hookdeck-lite/web build

FROM node:22-alpine AS dashboard
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 API_ORIGIN=http://api:3000 HOSTNAME=0.0.0.0 PORT=3001
COPY --from=dashboard-build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=dashboard-build /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=dashboard-build /app/apps/web/public ./apps/web/public
USER node
CMD ["node", "apps/web/server.js"]
