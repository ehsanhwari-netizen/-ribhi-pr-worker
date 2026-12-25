FROM node:26-alpine

ENV NODE_ENV=production
WORKDIR /app

RUN echo "os-refresh 2026-12-25" && apk upgrade --no-cache

COPY --chown=node:node package.json ./
COPY --chown=node:node server ./server
COPY --chown=node:node public ./public

USER node
EXPOSE 8080

CMD ["node", "server/index.js"]
