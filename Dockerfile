FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts
COPY src ./src
RUN npm run build

FROM node:22-alpine
LABEL io.modelcontextprotocol.server.name="io.github.danielneuron/promptbill"
LABEL org.opencontainers.image.source="https://github.com/danielneuron/promptbill"
LABEL org.opencontainers.image.description="Local-first AI coding cost attribution and client PDF/CSV invoice MCP server"
LABEL org.opencontainers.image.licenses="MIT"
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/package.json ./
COPY --from=builder /app/dist ./dist
ENTRYPOINT ["node", "dist/cli.js", "mcp"]
