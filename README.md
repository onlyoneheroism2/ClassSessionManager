# AiFly Class Session Manager / 课时簿

Offline-first student profile and lesson management for tutoring centers. / 面向教培机构的离线学员档案与课时管理工具。

**License / 许可证:** Apache-2.0. See [LICENSE](./LICENSE).

## Overview / 项目简介

This project contains a Python domain core and an Android mobile app. The Android app has no account system, network permission, telemetry, or cloud synchronization; its records are stored in the app's private WebView IndexedDB. Android Auto Backup is disabled and data has no time-based expiry. Data persists across ordinary app closes, device restarts, and in-place app updates, but uninstalling the app, clearing its data, resetting the device, or device/storage failure can remove it. Export student records regularly to a location you control.

本项目包含 Python 业务核心模块和 Android 手机应用。Android 应用没有账户系统、网络权限、遥测或云同步功能；记录保存在应用私有的 WebView IndexedDB 中，并已关闭 Android 自动备份，数据不会按时间自动过期。正常关闭应用、重启设备或原位更新应用不会清除数据；卸载应用、清除应用数据、重置设备或设备/存储故障可能导致数据丢失。请定期将学员资料导出并保存到你自行管理的位置。

The Python core uses local SQLite for desktop embedding and tests; it does not automatically share data with the Android app.

Python 核心模块使用本地 SQLite，供桌面端集成和测试使用；它不会与 Android 应用自动共享数据。

## Features / 功能模块

- `Database`: local SQLite schema, transactions, and explicit backup/restore to a path chosen by the user. / 本地 SQLite 数据结构与事务，并支持备份或恢复到用户指定的位置。
- `StudentService`: create, search, update, and archive student records, including identity details and a locally managed portrait. / 创建、搜索、更新和归档学员档案，支持身份信息和本地管理的证件照。
- `CourseService`: create course enrollments and read each enrollment's available balance. / 创建学员课程报名并查询各报名的剩余课时。
- `LessonService`: record package purchases, lesson consumption, and signed balance corrections in an append-only ledger. / 以只追加的流水记录课时充值、课时消耗和正负课时调整。
- `ReportsService`: summary counts, total consumed/remaining minutes, and per-enrollment balances. / 提供汇总数量、已消耗/剩余总分钟数以及各课程报名的课时余额。
- `StudentExportService`: create an individual ZIP containing the student's JSON profile, course balances, full lesson ledger as CSV and JSON, and portrait when present. / 为单个学员生成 ZIP，包含 JSON 档案、课程余额、CSV 和 JSON 格式的完整课时流水，以及可选的证件照。

## Python core examples / Python 核心示例

The default database location is under the current user's local application-data directory. For tests or embedding, pass a database path explicitly.

默认数据库位于当前用户的本地应用数据目录下。测试或集成时，可以显式传入数据库路径。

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

Copy a selected portrait into managed local storage and export that student's profile and lesson history.

将选定的证件照复制到应用管理的本地存储，并导出该学员的档案和课时记录。

```python
from aifly_class_session_manager import StudentExportService

student = students.set_photo(student.id, "portrait.jpg")
StudentExportService(database).export(student.id, "Lin-records.zip")
```

The ZIP contains `student.json`, `courses.csv`, and `lesson_transactions.csv`, plus the portrait when one is present.

ZIP 文件包含 `student.json`、`courses.csv`、`lesson_transactions.csv`，以及学员已有的证件照。

## Data and behavior / 数据与业务规则

- Hours may be entered as numbers or numeric strings and are stored as integer minutes; precision finer than one minute is rejected. / 课时可输入数字或数字字符串，并以整数分钟存储；精度小于一分钟的数值会被拒绝。
- Lesson consumption may take a course balance below zero. The negative balance represents owed lessons, and later purchases pay down that debt. The Android UI warns about estimated debt using the course's standard lesson duration. / 课时消耗可以使课程余额低于零；负余额表示欠课，后续充值会抵扣欠课。Android 界面根据课程标准时长提示预计欠课数量。
- Each course's standard lesson duration is set at creation, or recovered from its latest purchase for older courses. A one-off consumption duration does not change the standard duration used for debt estimates. Courses with fewer than three full lessons remaining are flagged in the student list and course detail. / 创建课程时设置标准课时长度；旧课程可从最近一次充值记录恢复。单次消耗时长不会改变用于欠课估算的标准时长。剩余不足三整课时的课程会在学员列表和课程详情中提示。
- Transaction warnings in the overview, student history, and full ledger reflect the balance immediately after each transaction. Historical transactions are never edited or deleted by the service API; use a signed adjustment to correct a balance. / 总览、学员历史和完整流水中的提醒依据每笔交易后的余额计算。服务 API 不会编辑或删除历史流水；请使用正负课时调整来更正余额。
- Archiving a student requires typing the exact confirmation phrase `确认归档`. It retains the student's history and prevents new enrollments or lesson transactions. A course can be deleted only if it has no transactions, and the app confirms before deletion. / 归档学员必须准确输入“确认归档”，归档后保留历史记录并禁止新增报名或课时交易。只有没有任何交易记录的课程才可删除，删除前应用会要求确认。
- Students may share a contact phone number and guardian name, such as siblings in the same household; these fields are not unique identifiers. / 同一家庭的兄弟姐妹等学员可以共用联系电话和监护人姓名；这些字段不作为唯一标识。
- Portraits are copied into the local `student_photos` data folder; the database stores only their relative path. JPEG, PNG, WebP, and HEIC images up to 10 MiB are accepted. Individual ZIP exports contain sensitive identity and attendance data, so choose a protected destination and share them only when needed. Data is not encrypted by this module; device lock and local backup protection remain important. / 证件照会复制到本地 `student_photos` 数据目录，数据库只保存相对路径。支持最大 10 MiB 的 JPEG、PNG、WebP 和 HEIC 图片。单学员 ZIP 导出包含敏感身份和出勤数据，请选择受保护的位置保存，并仅在必要时分享。本模块不会加密数据，因此请妥善设置设备锁并保护本地备份。
- The database automatically migrates version 1 records by adding optional identity and portrait fields without changing existing student, course, or lesson records. / 数据库会自动迁移版本 1 的记录，添加可选身份信息和证件照字段，不会改动既有学员、课程或课时记录。

## Android app / Android 应用

Run `.\build-apk.ps1` from this directory to install missing Android SDK build components, build the debug variant, verify its signature, and copy a versioned `课时簿-Android-v<version>.apk` to the current user's Desktop. Alternatively, open this directory in Android Studio and build the `app` debug variant. The app is a portrait-first local WebView shell with bundled assets; it requires Android SDK 35 and Android Gradle Plugin 8.6.1.

在此目录运行 `.\build-apk.ps1`，脚本会安装缺失的 Android SDK 构建组件、构建 debug 版本、验证签名，并将带版本号的 `课时簿-Android-v<version>.apk` 复制到当前用户桌面。也可以在 Android Studio 中打开此目录并构建 `app` 的 debug 变体。应用采用竖屏优先的本地 WebView 外壳，资源随 APK 一同打包；构建需要 Android SDK 35 和 Android Gradle Plugin 8.6.1。

Set each course's standard lesson duration when creating the course. Purchases use that duration; a consumption entry may use a different one-off duration, while debt estimates continue to use the course standard. Both transaction types calculate totals from duration and count and enforce minute precision. On Android, a student ZIP export is created locally with the Storage Access Framework; no storage permission or network connection is requested. Browser fallback exports JSON and CSV separately.

创建课程时设置标准课时长度，充值使用该标准时长；单次消耗可以使用不同的时长，但欠课估算仍以课程标准时长为准。充值和消耗均根据时长与次数计算总量，并保证分钟精度。在 Android 上，学员 ZIP 文件通过 Storage Access Framework 在本地生成，不申请存储权限，也不需要网络连接。浏览器回退模式会分别导出 JSON 和 CSV。

The mobile visual direction references the public [frontend-design skill](https://github.com/Ilm-Alan/frontend-design): one restrained palette, deliberate type hierarchy, and real empty states rather than seeded demo records.

移动端视觉设计参考公开的 [frontend-design skill](https://github.com/Ilm-Alan/frontend-design)：使用克制统一的配色、清晰的字体层级和真实的空状态，而非预置演示数据。

The overview consumption metric opens on the previous calendar month's lesson consumption. Tap it to switch to all-time consumption and tap again to return; totals are based on lesson-consumption transaction dates.

总览中的课时消耗指标默认显示上一个自然月的消耗。点击可切换为累计消耗，再次点击返回；统计依据课时消耗交易的日期计算。

## Tests / 测试

Run the Python tests from this directory.

在此目录运行 Python 测试：

```powershell
python -m unittest discover -s tests -v
```
