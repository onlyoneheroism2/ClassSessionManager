"""Shared validation and row-mapping helpers for domain services."""

import sqlite3
import uuid
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any

from .errors import InvalidDataError, NotFoundError
from .models import Enrollment, LessonTransaction, Student


def now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def new_id() -> str:
    return uuid.uuid4().hex


def hours_to_minutes(hours: Any, *, allow_negative: bool = False) -> int:
    try:
        amount = Decimal(str(hours))
    except (InvalidOperation, ValueError):
        raise InvalidDataError("Hours must be a valid number.") from None
    if not amount.is_finite():
        raise InvalidDataError("Hours must be finite.")
    minutes = amount * 60
    if minutes != minutes.to_integral_value():
        raise InvalidDataError("Hours must be in whole-minute increments.")
    result = int(minutes)
    if result == 0 or (result < 0 and not allow_negative):
        raise InvalidDataError("Hours must be greater than zero.")
    return result


def clean_text(value: Any, field: str, *, required: bool = False) -> str:
    if not isinstance(value, str):
        raise InvalidDataError(f"{field} must be text.")
    result = value.strip()
    if required and not result:
        raise InvalidDataError(f"{field} is required.")
    return result


def iso_date(value: date | str | None) -> str:
    if value is None:
        return date.today().isoformat()
    if isinstance(value, datetime):
        raise InvalidDataError("Date must use the ISO format YYYY-MM-DD.")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, str):
        try:
            parsed = date.fromisoformat(value)
        except ValueError:
            raise InvalidDataError("Date must use the ISO format YYYY-MM-DD.") from None
        if parsed.isoformat() != value:
            raise InvalidDataError("Date must use the ISO format YYYY-MM-DD.")
        return value
    raise InvalidDataError("Date must use the ISO format YYYY-MM-DD.")


def student_from_row(row: sqlite3.Row) -> Student:
    return Student(
        id=row["id"],
        name=row["name"],
        phone=row["phone"],
        guardian_name=row["guardian_name"],
        identity_number=row["identity_number"],
        gender=row["gender"],
        birth_date=row["birth_date"],
        address=row["address"],
        photo_path=row["photo_path"],
        notes=row["notes"],
        archived=bool(row["archived"]),
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def enrollment_from_row(row: sqlite3.Row) -> Enrollment:
    return Enrollment(
        id=row["id"],
        student_id=row["student_id"],
        student_name=row["student_name"],
        course_name=row["course_name"],
        created_at=row["created_at"],
        balance_minutes=row["balance_minutes"],
    )


def transaction_from_row(row: sqlite3.Row) -> LessonTransaction:
    return LessonTransaction(
        id=row["id"],
        enrollment_id=row["enrollment_id"],
        kind=row["kind"],
        minutes_delta=row["minutes_delta"],
        occurred_on=row["occurred_on"],
        note=row["note"],
        created_at=row["created_at"],
    )


def get_enrollment(connection: sqlite3.Connection, enrollment_id: str) -> sqlite3.Row:
    row = connection.execute(
        """
        SELECT e.id, e.student_id, s.name AS student_name, e.course_name, e.created_at,
               COALESCE(SUM(t.minutes_delta), 0) AS balance_minutes, s.archived
        FROM enrollments e
        JOIN students s ON s.id = e.student_id
        LEFT JOIN lesson_transactions t ON t.enrollment_id = e.id
        WHERE e.id = ?
        GROUP BY e.id
        """,
        (enrollment_id,),
    ).fetchone()
    if row is None:
        raise NotFoundError(f"Course enrollment not found: {enrollment_id}")
    return row
