# syntax=docker/dockerfile:1
# The Node base image without its package managers (B1-1879). Nothing in this
# image runs npm, npx, corepack or Yarn 1, and npm bundles its own packages (tar
# among them): their advisories were reported against every release, for code
# that is never run here. The files are copied without them, which keeps them
# out of every layer and, unlike a RUN that deletes them, needs no emulation to
# build for another architecture. A stage that starts from scratch inherits
# nothing, so PATH and the entrypoint of the base image are set again.
FROM scratch
COPY --from=node:24-alpine \
  --exclude=usr/local/lib/node_modules \
  --exclude=usr/local/bin/npm \
  --exclude=usr/local/bin/npx \
  --exclude=usr/local/bin/corepack \
  --exclude=usr/local/bin/yarn \
  --exclude=usr/local/bin/yarnpkg \
  --exclude=opt/yarn-* \
  / /
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ENTRYPOINT ["docker-entrypoint.sh"]

ARG BUILD_VERSION
ARG BUILD_DATE
ARG BUILD_NAME
ARG BUILD_IMAGE

LABEL maintainer="Build.One"
LABEL version=${BUILD_VERSION}
LABEL date=${BUILD_DATE}
LABEL name=${BUILD_NAME}
LABEL image=${BUILD_IMAGE}

ENV NODE_ENV=production
ENV BUILD_VERSION=${BUILD_VERSION}
ENV BUILD_TIME=${BUILD_DATE}
ENV APP_DATA_FOLDER=/data/app
ENV B1_DATA_FOLDER=/data/b1
ENV B1_UPLOAD_DIR=/app-data/uploads
ENV B1_EXPORT_DATA_FOLDER=/data/local

WORKDIR /workspace/src/app-server-ts

COPY --chown=node:node ./node_modules /workspace/node_modules
COPY --chown=node:node ./*.json /workspace/
COPY --chown=node:node ./src/app-server-ts/*.json ./
COPY --chown=node:node ./src/app-server-ts/dist ./dist
COPY --chown=node:node ./src/app-server-ts/start.sh ./
COPY --chown=node:node ./src/app-server-ts/drizzle ./drizzle
COPY --chown=node:node ./node_modules/@buildone/swat-data /data/b1
COPY --chown=node:node ./src/data /data/app

RUN chmod +x ./start.sh

RUN mkdir -p /app-data/uploads && chown -R node:node /app-data

USER node
CMD ["./start.sh"]
