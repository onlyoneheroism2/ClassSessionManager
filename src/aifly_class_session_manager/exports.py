"""Portable, per-student export bundles."""

import csv
import json
import os
import tempfile
import zipfile
from dataclasses import asdict
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

from ._shared import student_from_row
from .database import Database
from .errors import NotFoundError


class StudentExportService:
    """Export a student's profile, course balances, lesson ledger, and photo."""

    def __init__(self, database: Database):
        self.database = database

    def export(self, student_id: str, destination: str | os.PathLike[str]) -> Path:
        target = Path(destination)
        if target.resolve() == self.database.path.resolve():
            raise ValueError("Export destination must differ from the live database.")
        target.parent.mkdir(parents=True, exist_ok=True)

        with self.database.read() as connection:
            row = connection.execute("SELECT * FROM students WHERE id = ?", (student_id,)).fetchone()
            if row is None:
                raise NotFoundError(f"Student not found: {student_id}")
            student = student_from_row(row)
            enrollments = connection.execute(
                """
                SELECT e.id, e.student_id, e.course_name, e.created_at,
                       COALESCE(SUM(t.minutes_delta), 0) AS balance_minutes
                FROM enrollments e
                LEFT JOIN lesson_transactions t ON t.enrollment_id = e.id
                WHERE e.student_id = ?
                GROUP BY e.id
                ORDER BY e.created_at, e.course_name COLLATE NOCASE
                """,
                (student_id,),
            ).fetchall()
            transactions = connection.execute(
                """
                SELECT t.*, e.course_name
                FROM lesson_transactions t
                JOIN enrollments e ON e.id = t.enrollment_id
                WHERE e.student_id = ?
                ORDER BY t.occurred_on, t.created_at
                """,
                (student_id,),
            ).fetchall()

        profile = asdict(student)
        photo_member = None
        if student.photo_path:
            photo_path = _managed_photo_path(self.database, student.photo_path)
            if not photo_path.is_file():
                raise FileNotFoundError(f"Student portrait is missing: {photo_path}")
            if target.resolve() == photo_path:
                raise ValueError("Export destination must differ from the student portrait.")
            photo_member = f"photos/{photo_path.name}"
            profile["photo_path"] = photo_member

        balance_rows = [
            {
                "enrollment_id": enrollment["id"],
                "course_name": enrollment["course_name"],
                "enrolled_at": enrollment["created_at"],
                "balance_minutes": enrollment["balance_minutes"],
                "balance_hours": str(Decimal(enrollment["balance_minutes"]) / Decimal(60)),
            }
            for enrollment in enrollments
        ]
        transaction_rows = [
            {
                "transaction_id": transaction["id"],
                "enrollment_id": transaction["enrollment_id"],
                "course_name": transaction["course_name"],
                "kind": transaction["kind"],
                "minutes_delta": transaction["minutes_delta"],
                "hours_delta": str(Decimal(transaction["minutes_delta"]) / Decimal(60)),
                "occurred_on": transaction["occurred_on"],
                "note": transaction["note"],
                "created_at": transaction["created_at"],
            }
            for transaction in transactions
        ]
        payload = {
            "format_version": 1,
            "exported_at": datetime.now().astimezone().isoformat(timespec="seconds"),
            "student": profile,
            "courses": balance_rows,
            "transactions": transaction_rows,
        }

        temporary_path: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(
                dir=target.parent, prefix=f".{target.name}.", suffix=".tmp", delete=False
            ) as temporary:
                temporary_path = Path(temporary.name)
            with zipfile.ZipFile(temporary_path, "w", compression=zipfile.ZIP_DEFLATED) as bundle:
                bundle.writestr(
                    "student.json",
                    json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8"),
                )
                bundle.writestr(
                    "courses.csv",
                    _csv_bytes(
                        balance_rows,
                        [
                            "enrollment_id",
                            "course_name",
                            "enrolled_at",
                            "balance_minutes",
                            "balance_hours",
                        ],
                    ),
                )
                bundle.writestr(
                    "lesson_transactions.csv",
                    _csv_bytes(
                        transaction_rows,
                        [
                            "transaction_id",
                            "enrollment_id",
                            "course_name",
                            "kind",
                            "minutes_delta",
                            "hours_delta",
                            "occurred_on",
                            "note",
                            "created_at",
                        ],
                    ),
                )
                if photo_member is not None:
                    bundle.write(photo_path, photo_member)
            temporary_path.replace(target)
        except Exception:
            if temporary_path is not None:
                temporary_path.unlink(missing_ok=True)
            raise
        return target


def _csv_bytes(rows: list[dict[str, Any]], fields: list[str]) -> bytes:
    import io

    output = io.StringIO(newline="")
    writer = csv.DictWriter(output, fieldnames=fields, extrasaction="ignore")
    writer.writeheader()
    writer.writerows(rows)
    return output.getvalue().encode("utf-8-sig")


def _managed_photo_path(database: Database, relative_path: str) -> Path:
    root = (database.path.parent / "student_photos").resolve()
    photo = (database.path.parent / relative_path).resolve()
    if root not in photo.parents:
        raise ValueError("Student photo path is outside the managed photo directory.")
    return photo
