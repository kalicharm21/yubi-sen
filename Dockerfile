FROM node:22.23.5-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV SERVER_PORT=3000
ENV DATABASE_PATH=/app/data/generated/yubi-sentinel.db

RUN mkdir -p /app/data/generated
EXPOSE 3000

CMD ["npm", "start"]
