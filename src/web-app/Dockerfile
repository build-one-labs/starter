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
ARG VERSION
ARG BUILD_IMAGE

LABEL maintainer="Build.One"
LABEL version=${BUILD_VERSION}
LABEL date=${BUILD_DATE}
LABEL name=${BUILD_NAME}
LABEL image=${BUILD_IMAGE}

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

WORKDIR /workspace/src/web-app

COPY --chown=node:node ./src/web-app/.output ./dist

USER node
CMD ["node", "dist/server/index.mjs"]
