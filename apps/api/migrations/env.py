from logging.config import fileConfig

from alembic import context
from sqlalchemy import (
    Connection,
    Engine,
    MetaData,
    Table,
    engine_from_config,
    event,
    inspect,
    literal,
    pool,
    select,
)

# this is the Alembic Config object, which provides
# access to the values within the .ini file in use.
config = context.config

# Interpret the config file for Python logging.
# This line sets up loggers basically.
if config.config_file_name is not None:
    fileConfig(config.config_file_name, disable_existing_loggers=False)

from semestra.core.config import get_settings  # noqa: E402
from semestra.core.db import Base, ensure_sqlite_dir, import_all_models  # noqa: E402

# Every module's models, so autogenerate and `alembic check` see all tables.
import_all_models()

target_metadata = Base.metadata


def include_object(
    obj: object, name: str | None, type_: str, reflected: bool, compare_to: object
) -> bool:
    """Leave out M07's FTS5 and vec0 virtual tables (and their shadow tables): they are created
    by SQL in a migration or at runtime, not by the models."""
    del obj, reflected, compare_to
    return not (type_ == "table" and name and name.startswith(("files_chunks_fts", "files_vec_")))


# Tests pass their own database through `Config.attributes`.
database_url = config.attributes.get("database_url") or get_settings().database_url
ensure_sqlite_dir(database_url)
config.set_main_option("sqlalchemy.url", database_url.replace("%", "%%"))  # a folder may have one

# other values from the config, defined by the needs of env.py,
# can be acquired:
# my_important_option = config.get_main_option("my_important_option")
# ... etc.


def run_migrations_offline() -> None:
    """Run migrations in 'offline' mode.

    This configures the context with just a URL
    and not an Engine, though an Engine is acceptable
    here as well.  By skipping the Engine creation
    we don't even need a DBAPI to be available.

    Calls to context.execute() here emit the given string to the
    script output.

    """
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        render_as_batch=True,
        compare_type=True,
        include_object=include_object,
    )

    with context.begin_transaction():
        context.run_migrations()


def _migrate_in_transactions(engine: Engine) -> None:
    """Makes each migration, together with its new version number, one transaction, so one that is
    interrupted leaves nothing behind. On its own, sqlite3 opens a transaction only before the
    first INSERT, UPDATE or DELETE, and every CREATE or ALTER until then stays. IMMEDIATE: waits
    for another writer here, not halfway, where SQLite would refuse at once."""

    @event.listens_for(engine, "connect")
    def leave_transactions_to_us(connection, _record) -> None:  # pyright: ignore
        connection.isolation_level = None

    @event.listens_for(engine, "begin")
    def begin(connection: Connection) -> None:
        connection.exec_driver_sql("BEGIN IMMEDIATE")


def _drop_leftovers(connection: Connection) -> None:
    """The copy of a table an upgrade was rebuilding when it was interrupted, before migrations
    were transactions: every later upgrade failed because it exists. It is always empty, since the
    rows were copied in the same transaction that put it in the old table's place; one with rows
    is not ours to delete."""
    for name in inspect(connection).get_table_names():
        if name.startswith("_alembic_tmp_"):
            table = Table(name, MetaData())
            if connection.execute(select(literal(1)).select_from(table).limit(1)).first() is None:
                table.drop(connection)
    connection.commit()


def run_migrations_online() -> None:
    """Run migrations in 'online' mode."""

    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )

    sqlite = connectable.dialect.name == "sqlite"
    if sqlite:
        _migrate_in_transactions(connectable)

    with connectable.connect() as connection:
        if sqlite:
            _drop_leftovers(connection)
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            render_as_batch=True,  # SQLite needs batch mode for most ALTERs
            compare_type=True,
            include_object=include_object,
        )

        with context.begin_transaction():
            context.run_migrations()

    connectable.dispose()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
