# Stage 1: Build the application using Bun
FROM oven/bun:alpine AS builder

WORKDIR /app

# Copy package management files
COPY package.json bun.lock ./

# Install dependencies
RUN bun install

# Copy application source code
COPY . .

# Build the NestJS application
RUN bun run build

# Stage 2: Production runner using Node.js Alpine
FROM node:20-alpine AS runner

WORKDIR /app

# Copy package configuration and compiled output from builder
COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist

# Start the application using Node
CMD ["node", "dist/src/main.js"]
