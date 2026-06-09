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
echo "Managing PM2 process '$PM2_NAME'..."

# Prevent PM2 from prompting for telemetry or hanging in CI environments
export PM2_INTERACT=false
export CI=true

# Ensure PM2 daemon is spawned in the background without hanging
pm2 ping > /dev/null 2>&1 || true

# Check if process exists before restart
if pm2 show "$PM2_NAME" > /dev/null 2>&1; then
  echo "PM2 process '$PM2_NAME' is active. Restarting with new build..."
  pm2 restart "$PM2_NAME"
else
  echo "PM2 process '$PM2_NAME' not found. Registering a new process..."
  pm2 start dist/src/main.js --name "$PM2_NAME" --max-memory-restart 500M
fi

# Save the PM2 configuration so it survives server reboots
pm2 save
echo "Deployed successfully"
