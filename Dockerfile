FROM node:22-alpine AS base
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci --prefer-offline --no-audit

# The bundle needs node_modules only for the packages esbuild leaves outside (Sentry, node-cron) and native
# binaries, all of them runtime dependencies: development tools never reach the running image.
FROM base AS runtime-deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --prefer-offline --no-audit

# ─── Target 3: Pure Backend API Server (dist/server/server.js) ───
FROM deps AS backend-build
COPY api ./api
COPY contracts ./contracts
COPY db ./db
COPY tsconfig*.json package.json ./
RUN npm run backend:build

FROM node:22-alpine AS backend
WORKDIR /app
ENV NODE_ENV=production
COPY --from=runtime-deps /app/node_modules ./node_modules
COPY --from=backend-build /app/dist/server ./dist/server
COPY db/migrations ./db/migrations
COPY package.json ./
EXPOSE 3000
CMD ["node", "dist/server/server.js"]

# ─── Target 4: Standalone Admin Dashboard (dist/admin) ───
FROM deps AS admin-build
ARG VITE_API_URL=
ARG VITE_ADMIN_BASE=/
ENV VITE_API_URL=$VITE_API_URL
ENV VITE_ADMIN_BASE=$VITE_ADMIN_BASE
COPY admin ./admin
COPY contracts ./contracts
COPY db ./db
COPY api/router.ts ./api/router.ts
COPY tsconfig*.json package.json ./
RUN npm run admin:build

FROM nginx:1.27-alpine AS admin
COPY deploy/nginx-admin.conf /etc/nginx/conf.d/default.conf
COPY --from=admin-build /app/dist/admin /usr/share/nginx/html
EXPOSE 80

# ─── Target 5: Isolated Consumer PWA (dist/public; not deployed by default) ───
FROM deps AS pwa-build
ARG VITE_API_URL=
ARG VITE_CDN_URL=/
ARG VITE_TURNSTILE_SITE_KEY=
ARG VITE_VAPID_PUBLIC_KEY=
ENV VITE_API_URL=$VITE_API_URL
ENV VITE_CDN_URL=$VITE_CDN_URL
ENV VITE_TURNSTILE_SITE_KEY=$VITE_TURNSTILE_SITE_KEY
ENV VITE_VAPID_PUBLIC_KEY=$VITE_VAPID_PUBLIC_KEY
COPY index.html vite.config.ts tailwind.config.js postcss.config.js tsconfig*.json package.json ./
COPY src ./src
COPY public ./public
COPY contracts ./contracts
COPY db ./db
COPY api ./api
COPY scripts ./scripts
RUN npm run pwa:build

FROM nginx:1.27-alpine AS pwa
COPY deploy/nginx-spa.conf /etc/nginx/conf.d/default.conf
COPY --from=pwa-build /app/dist/public /usr/share/nginx/html
EXPOSE 80

# ─── Legacy / Combined Monolith Target (dist/boot.js; SERVE_WEB_APP=false by default) ───
FROM deps AS build
COPY . .
RUN npm run build

FROM node:22-alpine AS production
WORKDIR /app
ENV NODE_ENV=production
ENV SERVE_WEB_APP=false
COPY --from=runtime-deps /app/node_modules ./node_modules
COPY --from=build /app/dist/boot.js ./dist/boot.js
COPY --from=build /app/dist/public ./dist/public
COPY package.json ./

EXPOSE 3000
# Not `npm start`: it runs through cross-env, a development tool the image does not contain.
CMD ["node", "dist/boot.js"]
