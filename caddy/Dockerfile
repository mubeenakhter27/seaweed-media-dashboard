FROM node:20-alpine AS frontend
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM caddy:2.9-alpine
COPY caddy/Caddyfile /etc/caddy/Caddyfile
COPY caddy/Caddyfile.http /etc/caddy/Caddyfile.http
COPY caddy/Caddyfile.api /etc/caddy/Caddyfile.api
COPY caddy/docker-entrypoint.sh /docker-entrypoint.sh
RUN chmod +x /docker-entrypoint.sh
COPY --from=frontend /app/dist /srv
ENTRYPOINT ["/docker-entrypoint.sh"]
