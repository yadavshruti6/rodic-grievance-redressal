FROM node:20-alpine
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY schema.sql ./
COPY src ./src

# Uploads live on a volume in production so files survive restarts.
RUN mkdir -p uploads
VOLUME ["/app/uploads"]

EXPOSE 4000
COPY docker-entrypoint.sh ./
RUN chmod +x docker-entrypoint.sh
ENTRYPOINT ["./docker-entrypoint.sh"]
