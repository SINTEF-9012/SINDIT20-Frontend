# See https://khromov.se/dockerizing-your-sveltekit-applications-a-practical-guide/
# Settings come from the environment when the container starts ($env/dynamic, see .env.example);
# .dockerignore keeps .env out of the build.

FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build
RUN npm prune --production

FROM node:22-alpine
WORKDIR /app
COPY --from=builder /app/build build/
COPY --from=builder /app/node_modules node_modules/
COPY package.json .
EXPOSE 3000
ENV NODE_ENV=production
# The base image's unprivileged user; the server writes nothing to disk.
USER node
# Healthy while the server renders the home page (no backend call): it fails when pages fail to
# render, as in 0.4.0. wget is BusyBox's, part of the base image.
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 \
	CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-3000}/" || exit 1
CMD [ "node", "build" ]
