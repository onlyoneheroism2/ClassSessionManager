import json
import sqlite3
import sys
import tempfile
import unittest
import zipfile
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from aifly_class_session_manager import (
    CourseService,
    Database,
    InvalidDataError,
    LessonService,
    NotFoundError,
    ReportsService,
    StudentExportService,
    StudentService,
)


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.database = Database(Path(self.temp_dir.name) / "data.sqlite3")
        self.students = StudentService(self.database)
        self.courses = CourseService(self.database)
        self.lessons = LessonService(self.database)
        self.reports = ReportsService(self.database)
        self.exports = StudentExportService(self.database)

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_student_search_update_archive_and_shared_contact_details(self):
        student = self.students.create("  Lin  ", phone="13800000000", guardian_name="Parent")
        sibling = self.students.create(
            "Another", phone="13800000000", guardian_name="Parent"
        )
        self.assertEqual(sibling.phone, student.phone)
        self.assertEqual(sibling.guardian_name, student.guardian_name)
        updated_sibling = self.students.update(
            sibling.id, phone=student.phone, guardian_name=student.guardian_name
        )
        self.assertEqual(updated_sibling.phone, student.phone)
        self.assertEqual(updated_sibling.guardian_name, student.guardian_name)
        self.assertEqual(self.students.list(query="lin"), [student])
        updated = self.students.update(student.id, name="Lin Mei", notes="Prefers weekends")
        self.assertEqual(updated.name, "Lin Mei")
        archived = self.students.archive(student.id)
        self.assertTrue(archived.archived)
        self.assertEqual(self.students.list(), [updated_sibling])
        self.assertEqual(
            self.students.list(include_archived=True), [updated_sibling, archived]
        )

    def test_existing_unique_phone_index_is_removed_during_initialization(self):
        with self.database.transaction() as connection:
            connection.execute(
                "CREATE UNIQUE INDEX idx_students_phone ON students(phone) WHERE phone <> ''"
            )
        Database(self.database.path)
        first = self.students.create("First", phone="13800000000")
        second = self.students.create("Second", phone="13800000000")
        self.assertEqual(first.phone, second.phone)

    def test_purchase_consumption_and_append_only_correction(self):
        student = self.students.create("Chen")
        enrollment = self.courses.create_enrollment(student.id, "Math")
        self.lessons.purchase(enrollment.id, "10.5", occurred_on="2026-12-01", note="Winter package")
        consumed = self.lessons.consume(enrollment.id, 1.25, occurred_on=date(2026, 12, 2))
        self.assertEqual(consumed.hours_delta, -1.25)
        self.lessons.adjust(enrollment.id, "0.25", occurred_on="2026-12-01", note="Correction")
        self.assertEqual(self.courses.get(enrollment.id).remaining_hours, 9.5)
        self.assertEqual(len(self.lessons.history(enrollment.id)), 3)
        self.assertEqual(len(self.lessons.history(enrollment.id, start_date="2026-12-02")), 1)

    def test_consumption_can_overdraw_and_later_purchase_clears_debt(self):
        student = self.students.create("Overdraw")
        enrollment = self.courses.create_enrollment(student.id, "Math")
        consumed = self.lessons.consume(enrollment.id, "2.5")
        self.assertEqual(consumed.hours_delta, -2.5)
        self.assertEqual(self.courses.get(enrollment.id).remaining_hours, -2.5)
        self.lessons.purchase(enrollment.id, 1)
        self.assertEqual(self.courses.get(enrollment.id).remaining_hours, -1.5)
        self.lessons.purchase(enrollment.id, 1.5)
        self.assertEqual(self.courses.get(enrollment.id).remaining_hours, 0)

    def test_rejects_invalid_precision_and_archived_write(self):
        student = self.students.create("Wu")
        enrollment = self.courses.create_enrollment(student.id, "English")
        with self.assertRaises(InvalidDataError):
            self.lessons.purchase(enrollment.id, "0.001")
        self.lessons.purchase(enrollment.id, 1)
        self.students.archive(student.id)
        with self.assertRaises(InvalidDataError):
            self.lessons.consume(enrollment.id, 0.5)
        with self.assertRaises(InvalidDataError):
            self.courses.create_enrollment(student.id, "Physics")

    def test_reports_and_local_database_backup_restore(self):
        student = self.students.create("Zhao")
        enrollment = self.courses.create_enrollment(student.id, "Art")
        self.lessons.purchase(enrollment.id, 3)
        self.lessons.consume(enrollment.id, 1)
        self.assertEqual(self.reports.dashboard()["remaining_minutes"], 120)
        backup = Path(self.temp_dir.name) / "backup.sqlite3"
        self.database.backup_to(backup)

        self.lessons.consume(enrollment.id, 1)
        self.database.restore_from(backup)
        self.assertEqual(self.courses.get(enrollment.id).remaining_hours, 2)

    def test_unknown_entities_raise_not_found(self):
        with self.assertRaises(NotFoundError):
            self.students.get("missing")
        with self.assertRaises(NotFoundError):
            self.courses.list_for_student("missing")

    def test_identity_fields_photo_and_single_student_export(self):
        student = self.students.create(
            "Han",
            phone="13900000000",
            identity_number="ID-123456",
            gender="女",
            birth_date="2012-03-04",
            address="Local address",
        )
        enrollment = self.courses.create_enrollment(student.id, "Science")
        self.lessons.purchase(enrollment.id, 12, occurred_on="2026-01-01")
        self.lessons.consume(enrollment.id, 1.5, occurred_on="2026-01-10", note="Lesson 1")
        photo = Path(self.temp_dir.name) / "portrait.png"
        photo.write_bytes(b"\x89PNG\r\n\x1a\n" + b"test-image")

        updated = self.students.set_photo(student.id, photo)
        self.assertEqual(updated.identity_number, "ID-123456")
        self.assertTrue((self.database.path.parent / updated.photo_path).is_file())
        archive = Path(self.temp_dir.name) / "student-export.zip"
        self.assertEqual(self.exports.export(student.id, archive), archive)
        with zipfile.ZipFile(archive) as bundle:
            payload = json.loads(bundle.read("student.json"))
            self.assertEqual(payload["student"]["identity_number"], "ID-123456")
            self.assertEqual(payload["courses"][0]["balance_minutes"], 630)
            self.assertEqual(len(payload["transactions"]), 2)
            self.assertIn(payload["student"]["photo_path"], bundle.namelist())
            self.assertIn("lesson_transactions.csv", bundle.namelist())

        removed = self.students.remove_photo(student.id)
        self.assertEqual(removed.photo_path, "")

    def test_invalid_portrait_and_export_missing_student_fail_explicitly(self):
        student = self.students.create("Sun")
        invalid_photo = Path(self.temp_dir.name) / "not-image.bin"
        invalid_photo.write_bytes(b"not an image")
        with self.assertRaises(ValueError):
            self.students.set_photo(student.id, invalid_photo)
        with self.assertRaises(NotFoundError):
            self.exports.export("missing", Path(self.temp_dir.name) / "missing.zip")

    def test_existing_version_one_database_migrates_without_losing_students(self):
        legacy_path = Path(self.temp_dir.name) / "legacy.sqlite3"
        connection = sqlite3.connect(legacy_path)
        try:
            connection.executescript(
                """
                CREATE TABLE students (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    phone TEXT NOT NULL DEFAULT '',
                    guardian_name TEXT NOT NULL DEFAULT '',
                    notes TEXT NOT NULL DEFAULT '',
                    archived INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                INSERT INTO students
                    (id, name, created_at, updated_at)
                VALUES ('legacy-id', 'Existing student', '2025-01-01', '2025-01-01');
                PRAGMA user_version = 1;
                """
            )
        finally:
            connection.close()

        migrated_database = Database(legacy_path)
        student = StudentService(migrated_database).get("legacy-id")
        self.assertEqual(student.name, "Existing student")
        self.assertEqual(student.identity_number, "")
        self.assertEqual(student.photo_path, "")


if __name__ == "__main__":
    unittest.main()
