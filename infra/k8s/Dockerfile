# worker 與 dispatcher 共用一個映像檔，由 Deployment 的 args 決定跑哪一個
FROM node:24-alpine
RUN npm install -g pnpm@12.30.1
WORKDIR /app
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY packages packages
COPY apps/worker apps/worker
COPY apps/dispatcher apps/dispatcher
RUN pnpm install --frozen-lockfile --prod --filter "@poc/worker..." --filter "@poc/dispatcher..."
ENV NODE_ENV=production
USER node
ENTRYPOINT ["node"]
