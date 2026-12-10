FROM node:24-alpine

WORKDIR /app

COPY package.json ./
COPY src ./src
COPY public ./public

RUN mkdir -p /app/data

ENV HOST=0.0.0.0
ENV PORT=3000
ENV DB_PATH=/app/data/school.db

EXPOSE 3000

CMD ["node", "src/server.ts"]
