FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY tsconfig.json ./
COPY src ./src
RUN npm install -D typescript && npm run build && npm prune --omit=dev
RUN mkdir -p /app/storage/uploads /app/storage/generated /app/storage/stamps /app/storage/backups
EXPOSE 5000
CMD ["node", "dist/index.js"]
