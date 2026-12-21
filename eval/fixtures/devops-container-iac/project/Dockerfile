FROM node:latest
WORKDIR /app
ARG NPM_TOKEN
COPY package*.json ./
RUN npm ci
COPY . .
ENV DATABASE_PASSWORD=changeme
EXPOSE 3000
CMD ["node", "src/server.js"]
