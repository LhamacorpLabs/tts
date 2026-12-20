# The JavaScript build runs on the builder's own CPU, whatever the target. Only the final nginx stage is built for the
# target platform, and it just copies files, so no emulation is needed to make an arm64 image.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
# Identifies the build so open tabs can notice a newer deploy (see src/useNewVersion.ts). Falls back to a timestamp.
ARG APP_VERSION
RUN npm run build

FROM nginx:1.31-alpine
COPY --from=build /app/dist /usr/share/nginx/html
# The official image fills ${...} from the environment at start-up.
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
ENV BACKEND_URL=http://tts-backend:8000 LOGIN_URL=https://login.lhamacorp.com AUTH_URL=https://auth.lhamacorp.com
EXPOSE 80
