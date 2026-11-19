# Railway builds this automatically when the GitHub repo is connected.
# The container serves the site and refreshes listings itself (server/index.ts);
# no cron or other services needed.

FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json /app/tsconfig.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/ingest ./ingest
COPY --from=build /app/server ./server

# Listings and state go to the Railway volume if one is attached
# (RAILWAY_VOLUME_MOUNT_PATH), otherwise to /app/data, which resets on deploy.
EXPOSE 4321
CMD ["node", "--import", "tsx", "server/index.ts"]
