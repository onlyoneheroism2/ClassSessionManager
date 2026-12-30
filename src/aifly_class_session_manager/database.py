"""SQLite persistence kept entirely on the user's device."""

import os
import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Iterator


SCHEMA_VERSION = 2


def default_database_path() -> Path:
    """Return a per-user local application-data path; no network location is used."""
    if os.name == "nt":
        root = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
    elif os.uname().sysname == "Darwin":
        root = Path.home() / "Library" / "Application Support"
    else:
        root = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share"))
    return root / "AiFlyClassSessionManager" / "class_manager.sqlite3"


class Database:
    """Small connection-per-operation SQLite wrapper with foreign keys enabled."""

    def __init__(self, path: str | os.PathLike[str] | None = None):
        self.path = Path(path) if path is not None else default_database_path()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.path, timeout=10)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA busy_timeout = 10000")
        return connection

    def _initialize(self) -> None:
        connection = self._connect()
        try:
            version = connection.execute("PRAGMA user_version").fetchone()[0]
            if version > SCHEMA_VERSION:
                raise ValueError(f"Database schema version {version} is newer than supported.")
            connection.execute("PRAGMA journal_mode = WAL")
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS students (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
                    phone TEXT NOT NULL DEFAULT '',
                    guardian_name TEXT NOT NULL DEFAULT '',
                    identity_number TEXT NOT NULL DEFAULT '',
                    gender TEXT NOT NULL DEFAULT '',
                    birth_date TEXT NOT NULL DEFAULT '',
                    address TEXT NOT NULL DEFAULT '',
                    photo_path TEXT NOT NULL DEFAULT '',
                    notes TEXT NOT NULL DEFAULT '',
                    archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS enrollments (
                    id TEXT PRIMARY KEY,
                    student_id TEXT NOT NULL REFERENCES students(id),
                    course_name TEXT NOT NULL CHECK (length(trim(course_name)) > 0),
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_enrollments_student
                    ON enrollments(student_id, created_at);

                CREATE TABLE IF NOT EXISTS lesson_transactions (
                    id TEXT PRIMARY KEY,
                    enrollment_id TEXT NOT NULL REFERENCES enrollments(id),
                    kind TEXT NOT NULL CHECK (kind IN ('purchase', 'consume', 'adjustment')),
                    minutes_delta INTEGER NOT NULL CHECK (minutes_delta <> 0),
                    occurred_on TEXT NOT NULL,
                    note TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    CHECK (
                        (kind = 'purchase' AND minutes_delta > 0)
                        OR (kind = 'consume' AND minutes_delta < 0)
                        OR kind = 'adjustment'
                    )
                );
                CREATE INDEX IF NOT EXISTS idx_transactions_enrollment_date
                    ON lesson_transactions(enrollment_id, occurred_on, created_at);
                """
            )
            connection.execute("DROP INDEX IF EXISTS idx_students_phone")
            columns = {
                row["name"] for row in connection.execute("PRAGMA table_info(students)")
            }
            additions = {
                "identity_number": "TEXT NOT NULL DEFAULT ''",
                "gender": "TEXT NOT NULL DEFAULT ''",
                "birth_date": "TEXT NOT NULL DEFAULT ''",
                "address": "TEXT NOT NULL DEFAULT ''",
                "photo_path": "TEXT NOT NULL DEFAULT ''",
            }
            for name, definition in additions.items():
                if name not in columns:
                    connection.execute(f"ALTER TABLE students ADD COLUMN {name} {definition}")
            connection.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
        finally:
            connection.close()

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        connection = self._connect()
        try:
            connection.execute("BEGIN IMMEDIATE")
            yield connection
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    @contextmanager
    def read(self) -> Iterator[sqlite3.Connection]:
        connection = self._connect()
        try:
            yield connection
        finally:
            connection.close()

    def backup_to(self, destination: str | os.PathLike[str]) -> Path:
        """Create a consistent SQLite backup at a user-selected local path."""
        target_path = Path(destination)
        if target_path.resolve() == self.path.resolve():
            raise ValueError("Backup destination must differ from the live database.")
        target_path.parent.mkdir(parents=True, exist_ok=True)
        with closing(self._connect()) as source, closing(sqlite3.connect(target_path)) as target:
            source.backup(target)
        return target_path

    def restore_from(self, source_path: str | os.PathLike[str]) -> None:
        """Replace local data from a SQLite backup with the expected schema."""
        backup_path = Path(source_path)
        if backup_path.resolve() == self.path.resolve():
            raise ValueError("Restore source must differ from the live database.")
        with closing(sqlite3.connect(backup_path)) as source:
            version = source.execute("PRAGMA user_version").fetchone()[0]
            if version != SCHEMA_VERSION:
                raise ValueError(f"Unsupported backup schema version: {version}")
            required_tables = {
                row[0]
                for row in source.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table'"
                )
            }
            if not {"students", "enrollments", "lesson_transactions"} <= required_tables:
                raise ValueError("Backup is missing required data tables.")
            with closing(self._connect()) as destination:
                source.backup(destination)
