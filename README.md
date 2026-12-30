# AiFly Class Session Manager - domain core

This project contains an offline Python domain core and an Android mobile app. The Android app has no account system, network permission, telemetry, or cloud synchronization; its records are stored in that app's private WebView IndexedDB. Android Auto Backup is disabled for the app. Data has no time-based expiry and remains across ordinary app closes, device restarts, and in-place app updates; uninstalling, clearing app data, resetting the device, or device/storage failure can remove it. Export student records regularly to a location you control. The Python core uses local SQLite for desktop embedding/tests; it does not automatically share data with Android.

## Modules

- `Database`: local SQLite schema, transactions, and explicit backup/restore to a path chosen by the user.
- `StudentService`: create, search, update, and archive student records; store identity number, gender, birth date, address, and a locally managed student portrait.
- `CourseService`: create course enrollments and read each enrollment's available balance.
- `LessonService`: record package purchases, lesson consumption, and signed balance corrections in an append-only ledger.
- `ReportsService`: summary counts, total consumed/remaining minutes, and per-enrollment balances.
- `StudentExportService`: create an individual ZIP containing the student's JSON profile, course balances, full lesson ledger as CSV and JSON, and portrait when present.

The default database location is under the current user's local application-data directory. For tests or embedding, pass a database path explicitly:

```python
from aifly_class_session_manager import Database, StudentService

database = Database("class_manager.sqlite3")
students = StudentService(database)
student = students.create(
    "Lin",
    phone="13800000000",
    identity_number="identity number",
    gender="",
    birth_date="2012-03-04",
    address="",
)
```

Copy a selected portrait into managed local storage and export that student's profile and lesson history:

```python
from aifly_class_session_manager import StudentExportService

student = students.set_photo(student.id, "portrait.jpg")
StudentExportService(database).export(student.id, "Lin-records.zip")
```

The ZIP contains `student.json`, `courses.csv`, and `lesson_transactions.csv`, plus the portrait when one is present.

Hours are accepted as numbers or numeric strings and stored as integer minutes. Values finer than one minute are rejected. Lesson consumption may take a course balance below zero; the negative balance represents owed lessons and later purchases pay down that debt. The Android UI warns with the estimated owed lesson count before and after an overdraft, using the course's standard lesson duration set at course creation (or recovered from the latest purchase for older courses), not a one-off duration entered for a particular consumption. Courses with fewer than three full lessons remaining are flagged in the student list and course detail. Transaction warnings in the overview, student history, and full ledger reflect the student's balance immediately after each transaction, so historical rows show alerts only when the balance at that point was low or in debt. Historical transactions are never edited or deleted by the service API; use a signed adjustment to correct a balance. Archiving a student requires typing the exact confirmation phrase `确认归档`; it retains the student's history and prevents new enrollments or lesson transactions. A course can be deleted only if it has no transactions, and the app confirms that deletion before removing it.

Students may share a contact phone number and guardian name (for example, siblings in the same household); these fields are not unique identifiers.

Portraits are copied into the local `student_photos` data folder and the database stores only their relative path. JPEG, PNG, WebP, and HEIC images up to 10 MiB are accepted. Individual ZIP exports contain sensitive identity and attendance data; choose a protected destination and share them only when needed. The application does not send records or photos to a server. Data is not encrypted by this module, so device lock and local backup protection remain important.

The database automatically migrates version 1 records by adding the new optional identity and portrait fields without changing existing student, course, or lesson records.

## Android app

Run `.\build-apk.ps1` from this directory to install the Android SDK build components if missing, build the debug variant, verify its signature, and copy it to the current user's Desktop as a versioned `课时簿-Android-v<version>.apk`. Alternatively, open this directory in Android Studio and build the `app` debug variant. The app is a portrait-first local WebView shell with assets bundled in the APK; it needs Android SDK 35 and Android Gradle Plugin 8.6.1. Set each course's standard lesson duration when creating the course; it is shown on the course card and fixed for purchases. Consumption entries may use a different one-off duration, while debt estimates continue to use the course standard. Both transaction types calculate totals from duration and count and enforce minute precision. Existing courses recover the standard from their most recent purchase, falling back to one hour when no duration was saved. On Android, a student export is a ZIP created locally with the Storage Access Framework; no storage permission or network connection is requested. Browser fallback exports JSON and CSV separately.

The mobile visual direction references the public [frontend-design skill](https://github.com/Ilm-Alan/frontend-design): one restrained palette, deliberate type hierarchy, and real empty states rather than seeded demo records.

The overview consumption metric opens on the previous calendar month's lesson consumption. Tap it to switch to all-time consumption and tap again to return; totals are based on lesson-consumption transaction dates.

## Run tests

From this directory, run:

```powershell
python -m unittest discover -s tests -v
```
