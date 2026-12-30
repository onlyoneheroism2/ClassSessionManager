"""Course enrollment and current balance queries."""

from .database import Database
from .errors import InvalidDataError, NotFoundError
from .models import Enrollment
from ._shared import clean_text, enrollment_from_row, get_enrollment, new_id, now


class CourseService:
    def __init__(self, database: Database):
        self.database = database

    def create_enrollment(self, student_id: str, course_name: str) -> Enrollment:
        enrollment_id = new_id()
        with self.database.transaction() as connection:
            student = connection.execute(
                "SELECT archived FROM students WHERE id = ?", (student_id,)
            ).fetchone()
            if student is None:
                raise NotFoundError(f"Student not found: {student_id}")
            if student["archived"]:
                raise InvalidDataError("Archived students cannot receive new course enrollments.")
            connection.execute(
                "INSERT INTO enrollments (id, student_id, course_name, created_at) VALUES (?, ?, ?, ?)",
                (enrollment_id, student_id, clean_text(course_name, "Course name", required=True), now()),
            )
            row = get_enrollment(connection, enrollment_id)
        return enrollment_from_row(row)

    def get(self, enrollment_id: str) -> Enrollment:
        with self.database.read() as connection:
            row = get_enrollment(connection, enrollment_id)
        return enrollment_from_row(row)

    def list_for_student(self, student_id: str) -> list[Enrollment]:
        with self.database.read() as connection:
            if connection.execute("SELECT 1 FROM students WHERE id = ?", (student_id,)).fetchone() is None:
                raise NotFoundError(f"Student not found: {student_id}")
            rows = connection.execute(
                """
                SELECT e.id, e.student_id, s.name AS student_name, e.course_name, e.created_at,
                       COALESCE(SUM(t.minutes_delta), 0) AS balance_minutes
                FROM enrollments e
                JOIN students s ON s.id = e.student_id
                LEFT JOIN lesson_transactions t ON t.enrollment_id = e.id
                WHERE e.student_id = ?
                GROUP BY e.id
                ORDER BY e.created_at, e.course_name COLLATE NOCASE
                """,
                (student_id,),
            ).fetchall()
        return [enrollment_from_row(row) for row in rows]
