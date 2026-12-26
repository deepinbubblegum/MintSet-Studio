# Base image with Node.js (matches .nvmrc and CI)
FROM node:24-alpine AS base
# Absolute database path: used for template creation during build and at runtime
ENV DATABASE_URL=file:/app/prisma/db.sqlite

# Build stage
FROM base AS builder
WORKDIR /app

ARG TARGETPLATFORM

# Install native build dependencies
RUN apk add --no-cache --virtual .build-deps \
    python3 \
    make \
    g++ \
    cairo-dev \
    pango-dev \
    jpeg-dev \
    giflib-dev \
    librsvg-dev \
    build-base \
    pixman-dev \
    pkgconfig

# Install dependencies from package-lock.json
COPY package.json package-lock.json .npmrc ./
RUN npm ci

# Copy source code
COPY . .

# Configure Prisma binary targets for target platform and build
RUN if [ "$TARGETPLATFORM" = "linux/arm64" ]; then \
        echo "Configuring for ARM64 platform"; \
        sed -i 's/binaryTargets = \[.*\]/binaryTargets = \["linux-musl-arm64-openssl-3.0.x"\]/' prisma/schema.prisma; \
        PRISMA_CLI_BINARY_TARGETS="linux-musl-arm64-openssl-3.0.x" npm run build; \
    else \
        echo "Configuring for AMD64 platform (default)"; \
        sed -i 's/binaryTargets = \[.*\]/binaryTargets = \["linux-musl-openssl-3.0.x"\]/' prisma/schema.prisma; \
        PRISMA_CLI_BINARY_TARGETS="linux-musl-openssl-3.0.x" npm run build; \
    fi

# Remove devDependencies, keep only production dependencies
RUN npm prune --omit=dev

# Production runner stage
FROM base AS runner
WORKDIR /app

# Install runtime native dependencies only
RUN apk add --no-cache \
    cairo \
    pango \
    jpeg \
    giflib \
    librsvg \
    pixman

# Copy package.json and next.config.js (Next reads next.config.js at runtime)
COPY package.json next.config.js ./

# Copy pruned production node_modules
COPY --from=builder /app/node_modules ./node_modules

# Copy build artifacts and shared server/scripts
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/public ./public
COPY --from=builder /app/server ./server
COPY --from=builder /app/scripts ./scripts

# Copy Prisma schema/template for automatic database initialization
COPY --from=builder /app/prisma /app/prisma-template

# Copy and prepare entrypoint script (strip CRLF if built from Windows checkout)
COPY docker-entrypoint.sh /usr/local/bin/
RUN sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh && \
    chmod +x /usr/local/bin/docker-entrypoint.sh

ENV NODE_ENV=production

EXPOSE 1717

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["npm", "start"]
