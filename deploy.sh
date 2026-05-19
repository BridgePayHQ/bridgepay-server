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

bun run build

pm2 restart "$PM2_NAME" || pm2 start dist/src/main.js --name "$PM2_NAME"

echo "Deployed successfully"
