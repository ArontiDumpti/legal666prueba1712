# syntax=docker/dockerfile:1

FROM node:22-slim AS builder
WORKDIR /app

COPY package*.json ./
RUN npm install --no-audit --no-fund

COPY index.html vite.config.ts tsconfig.json firebase-applet-config.json ./
COPY src ./src
COPY public ./public

RUN npm run build

FROM node:22-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080
ENV NODE_OPTIONS="--max-old-space-size=768"

COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund \
    && npm install tsx --no-audit --no-fund \
    && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY firebase-applet-config.json tsconfig.json server.ts ./
COPY server ./server
COPY services ./services
COPY src/db ./src/db
COPY src/lib/firebase-admin.ts ./src/lib/firebase-admin.ts
COPY views ./views
COPY public ./public
COPY docs ./docs
COPY drizzle ./drizzle

USER node
EXPOSE 8080

CMD ["npx", "tsx", "server.ts"]
