#!/bin/sh
# Container entrypoint: (optionally) bootstrap secrets, migrate the database, start the server.
#
#   SEMESTRA_AUTO_SECRETS=true   generate SECRET_KEY / ENCRYPTION_KEY into $DATA_DIR/secrets.env on
#                                first start (self-hosting). The file is not parsed here: `Settings`
#                                reads it itself (environment variables win), so every process,
#                                including `docker exec ... semestra backup`, sees the same keys.
#                                (Reading it with `IFS='=' read` once dropped the trailing `=` of the
#                                Fernet key.)
#   SEMESTRA_SKIP_MIGRATIONS=true  do not run `alembic upgrade head` before starting.
set -eu

data_dir="${SEMESTRA_DATA_DIR:-/data}"
# `Settings` looks for secrets.env in the same directory.
export SEMESTRA_DATA_DIR="$data_dir"
secrets_file="$data_dir/secrets.env"

if [ "${SEMESTRA_AUTO_SECRETS:-false}" = "true" ]; then
    python -m semestra.core.secrets_file "$secrets_file"
fi

if [ "${SEMESTRA_SKIP_MIGRATIONS:-false}" != "true" ]; then
    alembic upgrade head
fi

exec "$@"
