#!/bin/sh
set -e

# Colors for output
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m' # No Color

# Define paths
PRISMA_DIR="/app/prisma"
PRISMA_TEMPLATE_DIR="/app/prisma-template"
DB_FILE="$PRISMA_DIR/db.sqlite"
LOCAL_DB_DIR="/app/local-db"

echo "${GREEN}=== Easy Dataset Database Initialization ===${NC}"

# Create prisma directory if it doesn't exist
if [ ! -d "$PRISMA_DIR" ]; then
    echo "${YELLOW}Creating prisma directory...${NC}"
    mkdir -p "$PRISMA_DIR"
fi

# Check if database file exists
if [ ! -f "$DB_FILE" ]; then
    echo "${YELLOW}Database file not found at: $DB_FILE${NC}"

    # Check if local-db has files (possible configuration issue)
    if [ -d "$LOCAL_DB_DIR" ] && [ -n "$(ls -A $LOCAL_DB_DIR 2>/dev/null | grep -v 'empty.txt')" ]; then
        echo "${YELLOW}Note: local-db contains files but database is missing.${NC}"
        echo "${YELLOW}If you have existing data, ensure prisma volume is mounted.${NC}"
    fi

    # Files of a source checkout, such as schema.prisma, may be here. Remains of a database may not:
    # a new empty database would hide that the real one is gone
    if ls -A "$PRISMA_DIR" | grep -q '\.sqlite'; then
        echo "${RED}ERROR: Database file missing, but other database files are here!${NC}"
        ls -lh "$PRISMA_DIR"
        echo ""
        echo "${YELLOW}Please either:${NC}"
        echo "  1. Copy the database or its latest backup (db-backup-*.sqlite) to db.sqlite in this directory"
        echo "  2. Or move the .sqlite files elsewhere to start with an empty database"
        echo ""
        exit 1
    fi

    cp "$PRISMA_TEMPLATE_DIR/db.sqlite" "$DB_FILE"
    echo "${GREEN}Database initialized from template!${NC}"
else
    echo "${GREEN}Database file exists: $DB_FILE${NC}"

    # Use the image's sql.json: the mounted prisma directory may hold another version
    if ! node /app/electron/scripts/upgrade-db.cjs "$DB_FILE" "$PRISMA_TEMPLATE_DIR/sql.json" "$PRISMA_DIR"; then
        echo "${RED}ERROR: Database upgrade failed. The application was not started.${NC}"
        exit 1
    fi
fi

echo "${GREEN}=== Database Ready! Starting application... ===${NC}"
echo ""

# Execute the command passed to the container
exec "$@"
