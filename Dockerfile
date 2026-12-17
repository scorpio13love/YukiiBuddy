FROM python:3.13-alpine3.24 AS runtime
WORKDIR /app
RUN apk add --no-cache nodejs \
 && node -e "if (process.versions.node.split('.')[0] !== '24') process.exit(1)" \
 && addgroup -g 1000 node && adduser -D -G node -u 1000 node \
 && mkdir -m 700 .local && chown node:node .local

FROM runtime AS web
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
RUN apk add --no-cache npm && npm install -g pnpm@11.23.0 && pnpm install --frozen-lockfile
COPY . .
RUN node --input-type=module -e "import {bundle} from './apps/web/build.mjs'; import {writeFileSync} from 'node:fs'; writeFileSync('apps/web/workspace.bundle.js',await bundle())"

FROM runtime
COPY requirements-documents.txt ./
RUN pip install --only-binary=:all: --no-cache-dir -r requirements-documents.txt
COPY --from=web /app /app
USER node
CMD ["node","apps/gateway/main.ts","--container"]
