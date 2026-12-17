FROM node:22-slim AS builder

WORKDIR /app
COPY package.json bun.lock* package-lock.json* ./
RUN npm install
COPY . .
RUN npm run build

FROM node:22-slim

WORKDIR /app
COPY package.json bun.lock* package-lock.json* ./
RUN npm install --omit=dev && npm install tsx
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/public ./public
COPY --from=builder /app/docs ./docs
COPY services/gateway ./services/gateway

ENV NODE_ENV=production
ENV PORT=8080
EXPOSE 8080

CMD ["npx", "tsx", "services/gateway/index.ts"]
