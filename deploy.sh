#!/bin/bash
set -e

export BUN_INSTALL="$HOME/.bun"
export PATH="$BUN_INSTALL/bin:$PATH"

export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"

# Default values if arguments are not provided
TARGET_DIR=${1:-"/var/www/api"}
BRANCH=${2:-"master"}
CONTAINER_NAME=${3:-"api"}

echo "Starting deployment..."
echo "Target Directory: $TARGET_DIR"
echo "Target Branch:    $BRANCH"
echo "Container Name:   $CONTAINER_NAME"

cd "$TARGET_DIR"

# Ensure we are on the correct branch and pull the latest changes
git fetch origin
git checkout "$BRANCH"
git pull origin "$BRANCH"

echo "Building Docker image for '$CONTAINER_NAME'..."
CONTAINER_NAME=$CONTAINER_NAME docker compose -p $CONTAINER_NAME build

echo "Managing Docker container '$CONTAINER_NAME'..."
CONTAINER_NAME=$CONTAINER_NAME docker compose -p $CONTAINER_NAME up -d

echo "Deployed successfully"
