"""Dashboard totals and balance reports."""

from .database import Database
from .models import Enrollment
from ._shared import enrollment_from_row


class ReportsService:
    def __init__(self, database: Database):
        self.database = database

    def dashboard(self) -> dict[str, int]:
        with self.database.read() as connection:
            student_counts = connection.execute(
                "SELECT COUNT(*) AS total, SUM(CASE WHEN archived = 0 THEN 1 ELSE 0 END) AS active "
                "FROM students"
            ).fetchone()
            totals = connection.execute(
                """
                SELECT
                    COUNT(DISTINCT e.id) AS enrollment_count,
                    COALESCE(SUM(t.minutes_delta), 0) AS remaining_minutes,
                    COALESCE(SUM(CASE WHEN t.kind = 'consume' THEN -t.minutes_delta ELSE 0 END), 0)
                        AS consumed_minutes
                FROM enrollments e
                LEFT JOIN lesson_transactions t ON t.enrollment_id = e.id
                JOIN students s ON s.id = e.student_id
                WHERE s.archived = 0
                """
            ).fetchone()
        return {
            "active_students": int(student_counts["active"] or 0),
            "archived_students": int(student_counts["total"] or 0) - int(student_counts["active"] or 0),
            "active_enrollments": int(totals["enrollment_count"]),
            "remaining_minutes": int(totals["remaining_minutes"]),
            "consumed_minutes": int(totals["consumed_minutes"]),
        }

    def balances(self, *, include_archived: bool = False) -> list[Enrollment]:
        archive_filter = "" if include_archived else "WHERE s.archived = 0"
        with self.database.read() as connection:
            rows = connection.execute(
                f"""
                SELECT e.id, e.student_id, s.name AS student_name, e.course_name, e.created_at,
                       COALESCE(SUM(t.minutes_delta), 0) AS balance_minutes
                FROM enrollments e
                JOIN students s ON s.id = e.student_id
                LEFT JOIN lesson_transactions t ON t.enrollment_id = e.id
                {archive_filter}
                GROUP BY e.id
                ORDER BY s.name COLLATE NOCASE, e.course_name COLLATE NOCASE
                """
            ).fetchall()
        return [enrollment_from_row(row) for row in rows]
