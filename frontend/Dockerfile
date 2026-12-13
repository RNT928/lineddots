
# Build the frontend
FROM node:24-trixie-slim AS build

WORKDIR /app

# Install dependencies
COPY package*.json ./
RUN npm ci

# Copy the project source
COPY . .

# Build the Vite frontend
RUN npm run build


# Serve the frontend with Nginx
FROM nginx:alpine

COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80

