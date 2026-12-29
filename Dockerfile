# 构建 Vite 前端产物。
FROM node:24-bookworm-slim AS web-build

RUN npm install --global pnpm@12.14.0

WORKDIR /app
COPY . .
RUN --mount=type=cache,target=/pnpm/store pnpm install --frozen-lockfile --ignore-scripts --store-dir=/pnpm/store
RUN pnpm --filter @infinite-canvas/web build

FROM web-build AS admin-build
RUN pnpm --filter @infinite-canvas/admin build

FROM nginx:1.27-alpine AS static-web

COPY --from=web-build /app/apps/web/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY apps/web/docker-entrypoint.sh /docker-entrypoint.d/40-runtime-config.sh
RUN sed -i 's/\r$//' /docker-entrypoint.d/40-runtime-config.sh \
    && chmod +x /docker-entrypoint.d/40-runtime-config.sh

EXPOSE 3000

# 悦目助手与 API 在同一个 Compose 网络内运行。
FROM static-web AS yumu
COPY --from=admin-build /app/apps/admin/dist /usr/share/nginx/html/admin
ENV YUMU_TRUSTED_INGRESS=127.0.0.1 YUMU_PUBLIC_SCHEME=http
COPY backend/nginx.conf /etc/nginx/templates/default.conf.template

# 保持仓库原有的独立静态镜像作为默认目标。
FROM static-web AS standalone
