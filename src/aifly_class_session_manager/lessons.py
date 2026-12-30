"""Append-only lesson-credit ledger operations."""

from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Any

from .database import Database
from .errors import InvalidDataError, NotFoundError
from .models import LessonTransaction
from ._shared import (
    clean_text,
    get_enrollment,
    hours_to_minutes,
    iso_date,
    new_id,
    now,
    transaction_from_row,
)


class LessonService:
    def __init__(self, database: Database):
        self.database = database

    def purchase(
        self,
        enrollment_id: str,
        hours: Any,
        *,
        occurred_on: date | str | None = None,
        note: str = "",
    ) -> LessonTransaction:
        return self._write(
            enrollment_id,
            kind="purchase",
            minutes_delta=hours_to_minutes(hours),
            occurred_on=occurred_on,
            note=note,
        )

    def consume(
        self,
        enrollment_id: str,
        hours: Any,
        *,
        occurred_on: date | str | None = None,
        note: str = "",
    ) -> LessonTransaction:
        return self._write(
            enrollment_id,
            kind="consume",
            minutes_delta=-hours_to_minutes(hours),
            occurred_on=occurred_on,
            note=note,
        )

    def adjust(
        self,
        enrollment_id: str,
        hours_delta: Any,
        *,
        occurred_on: date | str | None = None,
        note: str = "",
    ) -> LessonTransaction:
        try:
            amount = Decimal(str(hours_delta))
        except (InvalidOperation, ValueError):
            raise InvalidDataError("Hours adjustment must be a valid number.") from None
        if not amount.is_finite() or amount == 0:
            raise InvalidDataError("Hours adjustment must be finite and non-zero.")
        return self._write(
            enrollment_id,
            kind="adjustment",
            minutes_delta=hours_to_minutes(amount, allow_negative=True),
            occurred_on=occurred_on,
            note=note,
        )

    def _write(
        self,
        enrollment_id: str,
        *,
        kind: str,
        minutes_delta: int,
        occurred_on: date | str | None,
        note: str,
    ) -> LessonTransaction:
        transaction_id = new_id()
        event_date = iso_date(occurred_on)
        clean_note = clean_text(note, "Note")
        with self.database.transaction() as connection:
            enrollment = get_enrollment(connection, enrollment_id)
            if enrollment["archived"]:
                raise InvalidDataError("Archived students cannot have course transactions.")
            timestamp = now()
            connection.execute(
                """
                INSERT INTO lesson_transactions
                    (id, enrollment_id, kind, minutes_delta, occurred_on, note, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    transaction_id,
                    enrollment_id,
                    kind,
                    minutes_delta,
                    event_date,
                    clean_note,
                    timestamp,
                ),
            )
            row = connection.execute(
                "SELECT * FROM lesson_transactions WHERE id = ?", (transaction_id,)
            ).fetchone()
        return transaction_from_row(row)

    def history(
        self,
        enrollment_id: str,
        *,
        start_date: date | str | None = None,
        end_date: date | str | None = None,
    ) -> list[LessonTransaction]:
        start = iso_date(start_date) if start_date is not None else None
        end = iso_date(end_date) if end_date is not None else None
        if start is not None and end is not None and start > end:
            raise InvalidDataError("Start date must not be after end date.")
        with self.database.read() as connection:
            if connection.execute(
                "SELECT 1 FROM enrollments WHERE id = ?", (enrollment_id,)
            ).fetchone() is None:
                raise NotFoundError(f"Course enrollment not found: {enrollment_id}")
            conditions = ["enrollment_id = ?"]
            parameters: list[Any] = [enrollment_id]
            if start is not None:
                conditions.append("occurred_on >= ?")
                parameters.append(start)
            if end is not None:
                conditions.append("occurred_on <= ?")
                parameters.append(end)
            rows = connection.execute(
                f"""
                SELECT * FROM lesson_transactions
                WHERE {' AND '.join(conditions)}
                ORDER BY occurred_on DESC, created_at DESC
                """,
                parameters,
            ).fetchall()
        return [transaction_from_row(row) for row in rows]
