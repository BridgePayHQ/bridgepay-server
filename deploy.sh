#!/bin/bash
set -e

export BUN_INSTALL="$HOME/.bun"
export PATH="$BUN_INSTALL/bin:$PATH"

export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"

# Default values if arguments are not provided
TARGET_DIR=${1:-"/var/www/api"}
BRANCH=${2:-"master"}
PM2_NAME=${3:-"api"}

echo "Starting deployment..."
echo "Target Directory: $TARGET_DIR"
echo "Target Branch:    $BRANCH"
echo "PM2 Process Name: $PM2_NAME"

cd "$TARGET_DIR"

# Ensure we are on the correct branch and pull the latest changes
git fetch origin
git checkout "$BRANCH"
git pull origin "$BRANCH"

bun install

# Force kill any hanging NestJS build processes from previous timed-out deployments
echo "Cleaning up any stale build processes..."
pkill -f "nest build" || true
pkill -f "bun run build" || true

# Limit Node memory to force garbage collection and prevent OOM kill
export NODE_OPTIONS="--max-old-space-size=2048"

bun run build

# Launch or Restart Process under PM2
echo "Managing PM2 process via ecosystem.config.js..."

# Ensure PM2 daemon is spawned in the background without hanging
pm2 ping > /dev/null 2>&1 || true

# Start or restart the process using the ecosystem file
PM2_NAME=$PM2_NAME pm2 start ecosystem.config.js --update-env

# Save the PM2 configuration so it survives server reboots
pm2 save
echo "Deployed successfully"
