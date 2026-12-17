FROM node:22-slim

WORKDIR /app
COPY package.json bun.lock* package-lock.json* ./
RUN npm install --omit=dev && npm install tsx

COPY firebase-applet-config.json tsconfig.json ./
COPY src/db ./src/db
COPY src/lib/firebase-admin.ts ./src/lib/firebase-admin.ts
COPY server/types.ts server/store.ts server/documents.ts ./server/
COPY views ./views
COPY services/shared ./services/shared
COPY services/auth-service ./services/auth-service

ENV NODE_ENV=production
ENV PORT=8080
EXPOSE 8080

CMD ["npx", "tsx", "services/auth-service/index.ts"]
