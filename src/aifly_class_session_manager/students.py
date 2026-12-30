"""Student profile management."""

from datetime import date
from pathlib import Path
from uuid import uuid4

from .database import Database
from .errors import NotFoundError
from .models import Student
from ._shared import clean_text, iso_date, new_id, now, student_from_row

_UNSET = object()


class StudentService:
    def __init__(self, database: Database):
        self.database = database

    def create(
        self,
        name: str,
        *,
        phone: str = "",
        guardian_name: str = "",
        identity_number: str = "",
        gender: str = "",
        birth_date: date | str = "",
        address: str = "",
        notes: str = "",
    ) -> Student:
        student_id = new_id()
        timestamp = now()
        values = (
            student_id,
            clean_text(name, "Name", required=True),
            clean_text(phone, "Phone"),
            clean_text(guardian_name, "Guardian name"),
            clean_text(identity_number, "Identity number"),
            clean_text(gender, "Gender"),
            iso_date(birth_date) if birth_date else "",
            clean_text(address, "Address"),
            clean_text(notes, "Notes"),
            timestamp,
            timestamp,
        )
        with self.database.transaction() as connection:
            connection.execute(
                """
                INSERT INTO students
                    (id, name, phone, guardian_name, identity_number, gender, birth_date,
                     address, notes, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                values,
            )
            row = connection.execute("SELECT * FROM students WHERE id = ?", (student_id,)).fetchone()
        return student_from_row(row)

    def get(self, student_id: str) -> Student:
        with self.database.read() as connection:
            row = connection.execute("SELECT * FROM students WHERE id = ?", (student_id,)).fetchone()
        if row is None:
            raise NotFoundError(f"Student not found: {student_id}")
        return student_from_row(row)

    def list(self, *, query: str = "", include_archived: bool = False) -> list[Student]:
        search = f"%{clean_text(query, 'Search')}%"
        archive_filter = "" if include_archived else "AND archived = 0"
        with self.database.read() as connection:
            rows = connection.execute(
                f"""
                SELECT * FROM students
                WHERE (name LIKE ? OR phone LIKE ? OR guardian_name LIKE ? OR identity_number LIKE ?)
                    {archive_filter}
                ORDER BY archived, name COLLATE NOCASE, created_at
                """,
                (search, search, search, search),
            ).fetchall()
        return [student_from_row(row) for row in rows]

    def update(
        self,
        student_id: str,
        *,
        name: str | object = _UNSET,
        phone: str | object = _UNSET,
        guardian_name: str | object = _UNSET,
        identity_number: str | object = _UNSET,
        gender: str | object = _UNSET,
        birth_date: date | str | object = _UNSET,
        address: str | object = _UNSET,
        notes: str | object = _UNSET,
    ) -> Student:
        updates: dict[str, str] = {}
        for field, value, required in (
            ("name", name, True),
            ("phone", phone, False),
            ("guardian_name", guardian_name, False),
            ("identity_number", identity_number, False),
            ("gender", gender, False),
            ("address", address, False),
            ("notes", notes, False),
        ):
            if value is not _UNSET:
                updates[field] = clean_text(
                    value, field.replace("_", " ").title(), required=required
                )
        if birth_date is not _UNSET:
            updates["birth_date"] = iso_date(birth_date) if birth_date else ""
        if not updates:
            return self.get(student_id)

        updates["updated_at"] = now()
        assignments = ", ".join(f"{field} = ?" for field in updates)
        with self.database.transaction() as connection:
            cursor = connection.execute(
                f"UPDATE students SET {assignments} WHERE id = ?",
                (*updates.values(), student_id),
            )
            if cursor.rowcount == 0:
                raise NotFoundError(f"Student not found: {student_id}")
            row = connection.execute("SELECT * FROM students WHERE id = ?", (student_id,)).fetchone()
        return student_from_row(row)

    def set_photo(self, student_id: str, source_path: str | Path) -> Student:
        """Copy a validated portrait into the app's local data directory."""
        source = Path(source_path)
        if not source.is_file():
            raise FileNotFoundError(f"Portrait image not found: {source}")
        if source.stat().st_size > 10 * 1024 * 1024:
            raise ValueError("Portrait image must be no larger than 10 MiB.")
        data = source.read_bytes()
        if len(data) > 10 * 1024 * 1024:
            raise ValueError("Portrait image must be no larger than 10 MiB.")
        extension = _image_extension(data)
        if extension is None:
            raise ValueError("Portrait must be a JPEG, PNG, WebP, or HEIC image.")

        relative_path = Path("student_photos") / f"{uuid4().hex}{extension}"
        destination = self.database.path.parent / relative_path
        destination.parent.mkdir(parents=True, exist_ok=True)
        temporary = destination.with_suffix(destination.suffix + ".tmp")
        existed = destination.exists()
        try:
            with self.database.read() as connection:
                row = connection.execute(
                    "SELECT photo_path FROM students WHERE id = ?", (student_id,)
                ).fetchone()
                if row is None:
                    raise NotFoundError(f"Student not found: {student_id}")
                old_path = row["photo_path"]
            temporary.write_bytes(data)
            temporary.replace(destination)
            with self.database.transaction() as connection:
                cursor = connection.execute(
                    "UPDATE students SET photo_path = ?, updated_at = ? WHERE id = ?",
                    (relative_path.as_posix(), now(), student_id),
                )
                if cursor.rowcount == 0:
                    raise NotFoundError(f"Student not found: {student_id}")
                row = connection.execute("SELECT * FROM students WHERE id = ?", (student_id,)).fetchone()
        except Exception:
            temporary.unlink(missing_ok=True)
            if not existed:
                destination.unlink(missing_ok=True)
            raise
        if old_path and old_path != relative_path.as_posix():
            old_photo = _managed_photo_path(self.database, old_path)
            if old_photo.is_file():
                old_photo.unlink()
        return student_from_row(row)

    def remove_photo(self, student_id: str) -> Student:
        with self.database.transaction() as connection:
            row = connection.execute("SELECT * FROM students WHERE id = ?", (student_id,)).fetchone()
            if row is None:
                raise NotFoundError(f"Student not found: {student_id}")
            old_path = row["photo_path"]
            connection.execute(
                "UPDATE students SET photo_path = '', updated_at = ? WHERE id = ?",
                (now(), student_id),
            )
            updated = connection.execute("SELECT * FROM students WHERE id = ?", (student_id,)).fetchone()
        if old_path:
            photo = _managed_photo_path(self.database, old_path)
            if photo.is_file():
                photo.unlink()
        return student_from_row(updated)

    def archive(self, student_id: str, *, archived: bool = True) -> Student:
        with self.database.transaction() as connection:
            cursor = connection.execute(
                "UPDATE students SET archived = ?, updated_at = ? WHERE id = ?",
                (int(archived), now(), student_id),
            )
            if cursor.rowcount == 0:
                raise NotFoundError(f"Student not found: {student_id}")
            row = connection.execute("SELECT * FROM students WHERE id = ?", (student_id,)).fetchone()
        return student_from_row(row)


def _image_extension(data: bytes) -> str | None:
    if data.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    if len(data) >= 12 and data[4:8] == b"ftyp" and data[8:12] in {
        b"heic",
        b"heix",
        b"hevc",
        b"hevx",
        b"mif1",
        b"msf1",
    }:
        return ".heic"
    return None


def _managed_photo_path(database: Database, relative_path: str) -> Path:
    root = (database.path.parent / "student_photos").resolve()
    photo = (database.path.parent / relative_path).resolve()
    if root not in photo.parents:
        raise ValueError("Student photo path is outside the managed photo directory.")
    return photo
