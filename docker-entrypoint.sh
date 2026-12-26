#!/bin/sh
set -e

# Define paths
PRISMA_DIR="/app/prisma"
PRISMA_TEMPLATE_DIR="/app/prisma-template"
DB_FILE="$PRISMA_DIR/db.sqlite"
LOCAL_DB_DIR="/app/local-db"

echo "=== Easy Dataset Database Initialization ==="

for dir in "$PRISMA_DIR" "$LOCAL_DB_DIR"; do
    if ! { mkdir -p "$dir" && touch "$dir/.write-test" && rm "$dir/.write-test"; }; then
        echo "ERROR: Cannot write to $dir. The application was not started."
        echo "Mount the folder without \":ro\", and let the user of the container (id $(id -u)) write to it."
        exit 1
    fi
done

# Check if database file exists
if [ ! -f "$DB_FILE" ]; then
    echo "Database file not found at: $DB_FILE"

    # Check if local-db has files (possible configuration issue)
    if [ -n "$(ls -A "$LOCAL_DB_DIR" | grep -v 'empty.txt')" ]; then
        echo "Note: local-db contains files but database is missing."
        echo "If you have existing data, ensure prisma volume is mounted."
    fi

    # Files of a source checkout, such as schema.prisma, may be here. Remains of a database may not:
    # a new empty database would hide that the real one is gone
    if ls -A "$PRISMA_DIR" | grep -q '\.sqlite'; then
        echo "ERROR: Database file missing, but other database files are here!"
        ls -lh "$PRISMA_DIR"
        echo ""
        echo "Please either:"
        echo "  - restore a backup: move every db.sqlite* file to another folder, then copy the backup (db-backup-*.sqlite) to db.sqlite here"
        echo "  - or start with an empty database: move every *.sqlite* file to another folder"
        echo ""
        exit 1
    fi

    # Under its final name only when complete. The other name has no ".sqlite", so a leftover does not stop the next start
    cp "$PRISMA_TEMPLATE_DIR/db.sqlite" "$PRISMA_DIR/db.new"
    mv "$PRISMA_DIR/db.new" "$DB_FILE"
    echo "Database initialized from template!"
else
    echo "Database file exists: $DB_FILE"

    # Use the image's sql.json: the mounted prisma directory may hold another version
    if ! node /app/electron/scripts/upgrade-db.cjs "$DB_FILE" "$PRISMA_TEMPLATE_DIR/sql.json" "$PRISMA_DIR"; then
        echo "ERROR: Database upgrade failed. The application was not started."
        exit 1
    fi
fi

echo "=== Database Ready! Starting application... ==="
echo ""

# Execute the command passed to the container
exec "$@"
