"""Immutable records returned by the domain services."""

from dataclasses import dataclass
from decimal import Decimal


@dataclass(frozen=True)
class Student:
    id: str
    name: str
    phone: str
    guardian_name: str
    identity_number: str
    gender: str
    birth_date: str
    address: str
    photo_path: str
    notes: str
    archived: bool
    created_at: str
    updated_at: str


@dataclass(frozen=True)
class Enrollment:
    id: str
    student_id: str
    student_name: str
    course_name: str
    created_at: str
    balance_minutes: int

    @property
    def remaining_hours(self) -> Decimal:
        return Decimal(self.balance_minutes) / Decimal(60)


@dataclass(frozen=True)
class LessonTransaction:
    id: str
    enrollment_id: str
    kind: str
    minutes_delta: int
    occurred_on: str
    note: str
    created_at: str

    @property
    def hours_delta(self) -> Decimal:
        return Decimal(self.minutes_delta) / Decimal(60)
