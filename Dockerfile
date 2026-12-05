FROM node:22-alpine

WORKDIR /app

# Install backend dependencies first for layer caching
COPY server/package*.json ./server/
RUN npm --prefix server ci --omit=dev

# Copy frontend assets and backend source
COPY index.html captain.html admin.html legal.html contact.html 404.html ./
COPY css ./css
COPY js ./js
COPY server ./server

ENV NODE_ENV=production
ENV PORT=5000

EXPOSE 5000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 5000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server/src/index.js"]
