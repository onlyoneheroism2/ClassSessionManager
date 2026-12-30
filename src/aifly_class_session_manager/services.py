"""Compatibility imports for the individual domain service modules."""

from .courses import CourseService
from .lessons import LessonService
from .reports import ReportsService
from .students import StudentService

__all__ = ["CourseService", "LessonService", "ReportsService", "StudentService"]
