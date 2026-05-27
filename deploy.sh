#!/usr/bin/env bash
# Exit immediately if any command fails
set -e

# Default values if arguments are not provided
TARGET_DIR=${1:-"/var/www/api"}
BRANCH=${2:-"master"}
SERVICE_NAME=${3:-"api"}

echo "Starting deployment..."
echo "Target Directory: $TARGET_DIR"
echo "Target Branch:    $BRANCH"
echo "Docker Service:   $SERVICE_NAME"

cd "$TARGET_DIR"

# Ensure we are on the correct branch and pull the latest changes
git fetch origin
git checkout "$BRANCH"
git pull origin "$BRANCH"

# Navigate to the container orchestrator
cd /var/www/container

# Build the new image for this specific service
docker-compose build "$SERVICE_NAME"

# Workaround for 'ContainerConfig' bug in docker-compose v1
docker-compose stop "$SERVICE_NAME" || true
docker-compose rm -f "$SERVICE_NAME" || true

# Restart the container in the background
docker-compose up -d "$SERVICE_NAME"

echo "🎉 Backend Deployed successfully!"
