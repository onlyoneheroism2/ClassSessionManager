"""Domain errors exposed by the service layer."""


class ClassManagerError(Exception):
    """Base class for expected domain and persistence errors."""


class InvalidDataError(ClassManagerError, ValueError):
    """Raised when a supplied value violates a domain rule."""


class NotFoundError(ClassManagerError):
    """Raised when a requested student or course enrollment does not exist."""


class DuplicateStudentError(ClassManagerError):
    """Legacy compatibility error; shared student contact details are now allowed."""


class InsufficientHoursError(ClassManagerError):
    """Legacy compatibility error; lesson consumption may now create a debt balance."""
