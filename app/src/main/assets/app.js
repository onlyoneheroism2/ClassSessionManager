(() => {
  "use strict";

  const DB_NAME = "class-notes-local";
  const DB_VERSION = 1;
  const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
  const $ = (selector, root = document) => root.querySelector(selector);
  const view = $("#view");
  const modalRoot = $("#modal-root");
  const state = { tab: "home", studentId: null, search: "", pendingPhoto: null, consumptionView: "month" };
  let database;

  function openDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("students")) {
          db.createObjectStore("students", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("courses")) {
          const store = db.createObjectStore("courses", { keyPath: "id" });
          store.createIndex("studentId", "studentId", { unique: false });
        }
        if (!db.objectStoreNames.contains("transactions")) {
          const store = db.createObjectStore("transactions", { keyPath: "id" });
          store.createIndex("courseId", "courseId", { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function all(storeName) {
    return new Promise((resolve, reject) => {
      const request = database.transaction(storeName, "readonly").objectStore(storeName).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function get(storeName, id) {
    return new Promise((resolve, reject) => {
      const request = database.transaction(storeName, "readonly").objectStore(storeName).get(id);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  }

  function put(storeName, record) {
    return new Promise((resolve, reject) => {
      const tx = database.transaction(storeName, "readwrite");
      tx.objectStore(storeName).put(record);
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("本地保存失败"));
    });
  }

  function removeUnusedCourse(courseId) {
    return new Promise((resolve, reject) => {
      const tx = database.transaction(["courses", "transactions"], "readwrite");
      let settled = false;
      const fail = (error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      tx.oncomplete = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      tx.onerror = () => fail(tx.error || new Error("删除课程失败"));
      tx.onabort = () => fail(tx.error || new Error("删除课程失败"));

      const transactionsRequest = tx.objectStore("transactions").getAll();
      transactionsRequest.onsuccess = () => {
        if (transactionsRequest.result.some((transaction) => transaction.courseId === courseId)) {
          fail(new Error("该课程已有课时流水，不能删除"));
          tx.abort();
          return;
        }
        const courseRequest = tx.objectStore("courses").get(courseId);
        courseRequest.onsuccess = () => {
          if (!courseRequest.result) {
            fail(new Error("找不到要删除的课程"));
            tx.abort();
            return;
          }
          tx.objectStore("courses").delete(courseId);
        };
        courseRequest.onerror = () => fail(courseRequest.error || new Error("读取课程失败"));
      };
      transactionsRequest.onerror = () => fail(transactionsRequest.error || new Error("读取课时流水失败"));
    });
  }

  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[char]);
  }

  function formatHours(minutes) {
    const hours = Number(minutes || 0) / 60;
    return Number.isInteger(hours) ? String(hours) : hours.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
  }

  function parseLessonMinutes(value) {
    const hours = Number(value);
    const minutes = Math.round(hours * 60);
    if (!Number.isFinite(minutes) || minutes <= 0) throw new Error("请填写大于零的单次课时");
    if (Math.abs(hours * 60 - minutes) > 1e-8) throw new Error("单次课时精确到分钟，请调整填写值");
    return minutes;
  }

  function formatDate(value) {
    if (!value) return "未填写";
    const date = new Date(`${value}T00:00:00`);
    return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("zh-CN").format(date);
  }

  function localDate() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  }

  function avatar(student, extraClass = "") {
    const photo = student.photoData ? `<img alt="" src="${esc(student.photoData)}">` : esc((student.name || "学").slice(0, 1));
    return `<span class="avatar ${extraClass}">${photo}</span>`;
  }

  async function dataSnapshot() {
    const [students, courses, transactions] = await Promise.all([
      all("students"), all("courses"), all("transactions")
    ]);
    const balances = new Map(courses.map((course) => [course.id, 0]));
    let consumed = 0;
    for (const transaction of transactions) {
      balances.set(transaction.courseId, (balances.get(transaction.courseId) || 0) + transaction.minutes);
      if (transaction.kind === "consume") consumed += -transaction.minutes;
    }
    const courseHealth = new Map(courses.map((course) => [
      course.id,
      getCourseHealth(course, balances.get(course.id) || 0, transactions)
    ]));
    const courseById = new Map(courses.map((course) => [course.id, course]));
    const studentAlerts = new Map();
    for (const student of students) {
      if (student.archived) continue;
      const alert = getStudentAlert(
        courses.filter((course) => course.studentId === student.id),
        balances,
        transactions
      );
      if (alert) studentAlerts.set(student.id, alert);
    }
    const transactionAlerts = getTransactionAlerts(students, courses, transactions);
    return {
      students, courses, transactions, balances, consumed, courseHealth,
      studentAlerts, transactionAlerts
    };
  }

  function getStudentAlert(studentCourses, balances, transactions) {
    const health = studentCourses.map((course) =>
      getCourseHealth(course, balances.get(course.id) || 0, transactions));
    return getAlertFromHealth(health);
  }

  function getAlertFromHealth(health) {
    const debtSessions = health.reduce((sum, item) => sum + item.debtSessions, 0);
    if (debtSessions) return `欠课${debtSessions}次`;
    if (health.some((item) => item.warning)) return "课时不足3次";
    return "";
  }

  function getTransactionAlerts(students, courses, transactions) {
    const activeStudentIds = new Set(students.filter((student) => !student.archived).map((student) => student.id));
    const coursesByStudent = new Map();
    const courseById = new Map(courses.map((course) => [course.id, course]));
    for (const course of courses) {
      if (!coursesByStudent.has(course.studentId)) coursesByStudent.set(course.studentId, []);
      coursesByStudent.get(course.studentId).push(course);
    }

    const balances = new Map();
    const purchasedCourses = new Set();
    const lessonMinutesByCourse = new Map(courses.map((course) => [
      course.id,
      Number.isSafeInteger(course.defaultLessonMinutes) && course.defaultLessonMinutes > 0
        ? course.defaultLessonMinutes
        : 60
    ]));
    const alerts = new Map();
    const chronological = [...transactions].sort((a, b) =>
      a.occurredOn.localeCompare(b.occurredOn) || a.createdAt.localeCompare(b.createdAt));
    for (const transaction of chronological) {
      const course = courseById.get(transaction.courseId);
      if (!course) continue;

      balances.set(course.id, (balances.get(course.id) || 0) + transaction.minutes);
      if (transaction.kind === "purchase") {
        purchasedCourses.add(course.id);
        if (Number.isSafeInteger(transaction.unitMinutes) && transaction.unitMinutes > 0) {
          lessonMinutesByCourse.set(course.id, transaction.unitMinutes);
        }
      }

      if (!activeStudentIds.has(course.studentId)) continue;
      const health = (coursesByStudent.get(course.studentId) || []).map((studentCourse) => {
        const balanceMinutes = balances.get(studentCourse.id) || 0;
        const lessonMinutes = lessonMinutesByCourse.get(studentCourse.id) || 60;
        const debtSessions = balanceMinutes < 0 ? Math.ceil(-balanceMinutes / lessonMinutes) : 0;
        const low = purchasedCourses.has(studentCourse.id) &&
          balanceMinutes >= 0 && balanceMinutes < lessonMinutes * 3;
        return {
          debtSessions,
          warning: debtSessions ? `欠课${debtSessions}次` : low ? "剩余不足3次课" : ""
        };
      });
      const warning = getAlertFromHealth(health);
      if (warning) alerts.set(transaction.id, warning);
    }
    return alerts;
  }

  function getCourseHealth(course, balanceMinutes, transactions) {
    const courseTransactions = transactions.filter((transaction) => transaction.courseId === course.id);
    const lessonMinutes = getCourseLessonMinutes(course, courseTransactions);
    const debtSessions = balanceMinutes < 0 ? Math.ceil(-balanceMinutes / lessonMinutes) : 0;
    const low = courseTransactions.some((transaction) => transaction.kind === "purchase") &&
      balanceMinutes >= 0 && balanceMinutes < lessonMinutes * 3;
    return {
      balanceMinutes,
      lessonMinutes,
      debtSessions,
      warning: debtSessions ? `欠课${debtSessions}次` : low ? "剩余不足3次课" : ""
    };
  }

  function getCourseLessonMinutes(course, courseTransactions) {
    const latestPurchase = courseTransactions
      .filter((transaction) => transaction.kind === "purchase" &&
        Number.isSafeInteger(transaction.unitMinutes) && transaction.unitMinutes > 0)
      .sort((a, b) => b.occurredOn.localeCompare(a.occurredOn) || b.createdAt.localeCompare(a.createdAt))[0];
    return latestPurchase?.unitMinutes ||
      (Number.isSafeInteger(course.defaultLessonMinutes) && course.defaultLessonMinutes > 0
        ? course.defaultLessonMinutes
        : 60);
  }

  function empty(title, message, actionLabel = "", action = "") {
    return `<div class="empty"><div class="empty-mark">○</div><strong>${esc(title)}</strong><p>${esc(message)}</p>${actionLabel ? `<div class="sheet-spacer"></div><button class="primary-button" data-action="${esc(action)}">${esc(actionLabel)}</button>` : ""}</div>`;
  }

  async function render() {
    document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.tab === state.tab));
    if (state.tab === "home") return renderHome();
    if (state.tab === "students") return state.studentId ? renderStudentDetail() : renderStudents();
    return renderRecords();
  }

  async function renderHome() {
    const data = await dataSnapshot();
    const activeCourses = data.courses.filter((course) => !data.students.find((student) => student.id === course.studentId)?.archived);
    const activeStudentIds = new Set(data.students.filter((student) => !student.archived).map((student) => student.id));
    const remaining = activeCourses.reduce((sum, course) => sum + (data.balances.get(course.id) || 0), 0);
    const now = new Date();
    const previousMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const previousMonthKey = `${previousMonth.getFullYear()}-${String(previousMonth.getMonth() + 1).padStart(2, "0")}`;
    const previousMonthLabel = `${previousMonth.getFullYear()}年${previousMonth.getMonth() + 1}月`;
    const previousMonthConsumed = data.transactions.reduce((sum, transaction) =>
      transaction.kind === "consume" && transaction.occurredOn?.startsWith(previousMonthKey)
        ? sum - transaction.minutes
        : sum, 0);
    const showingMonthlyConsumption = state.consumptionView === "month";
    const consumption = showingMonthlyConsumption ? previousMonthConsumed : data.consumed;
    const consumptionLabel = showingMonthlyConsumption ? "上月消耗" : "累计消耗";
    const consumptionHint = showingMonthlyConsumption
      ? `${previousMonthLabel} · 点击查看累计`
      : "全部记录 · 点击查看上月";
    const recent = [...data.transactions].sort((a, b) => b.occurredOn.localeCompare(a.occurredOn) || b.createdAt.localeCompare(a.createdAt)).slice(0, 3);
    const studentById = new Map(data.students.map((student) => [student.id, student]));
    const courseById = new Map(data.courses.map((course) => [course.id, course]));
    view.innerHTML = `
      <section class="hero">
        <span class="eyebrow">YOUR LOCAL CLASSROOM</span>
        <h1>把每一堂课，<br>都记得清清楚楚。</h1>
        <p>学员资料与课时账本只保存在这台设备，不上传云端。</p>
      </section>
      <section class="metric-grid" aria-label="本机数据概览">
        <article class="metric"><div class="metric-label">在读学员</div><div class="metric-value">${activeStudentIds.size}<small>位</small></div></article>
        <article class="metric"><div class="metric-label">课时余额</div><div class="metric-value">${formatHours(remaining)}<small>小时</small></div></article>
        <article class="metric"><div class="metric-label">课程班次</div><div class="metric-value">${activeCourses.length}<small>个</small></div></article>
        <button class="metric metric-toggle" type="button" data-action="toggle-consumption" aria-label="${consumptionLabel} ${formatHours(consumption)} 小时，${consumptionHint}">
          <span class="metric-label">${consumptionLabel}</span>
          <span class="metric-value">${formatHours(consumption)}<small>小时</small></span>
          <span class="metric-toggle-hint">${consumptionHint}</span>
        </button>
      </section>
      <div class="toolbar"><button class="primary-button" data-action="new-student">＋ 录入学员</button><button class="secondary-button" data-tab="students">查看学员名单</button></div>
      <div class="section-heading"><h2>最近课时记录</h2><button class="text-button" data-tab="records">全部记录 →</button></div>
      ${recent.length ? `<div class="record-list">${recent.map((item) => {
        const student = studentById.get(courseById.get(item.courseId)?.studentId);
        const warning = data.transactionAlerts.get(item.id) || "";
        return recordCard(item, courseById.get(item.courseId), student, warning);
      }).join("")}</div>` : empty("这里还没有课时记录", "录入学员并添加课程后，就可以开始记录课时。", "录入第一位学员", "new-student")}
      <p class="privacy-note">🔒 仅保存在本机浏览器存储中。请定期从学员档案导出记录，妥善保管备份文件。</p>`;
  }

  async function renderStudents() {
    const data = await dataSnapshot();
    const search = state.search.trim().toLocaleLowerCase();
    const rows = data.students.filter((student) => !student.archived && (!search ||
      [student.name, student.phone, student.guardianName, student.identityNumber].join(" ").toLocaleLowerCase().includes(search)));
    const balanceByStudent = new Map();
    for (const course of data.courses) balanceByStudent.set(course.studentId, (balanceByStudent.get(course.studentId) || 0) + (data.balances.get(course.id) || 0));
    view.innerHTML = `
      <span class="eyebrow">STUDENT DIRECTORY</span>
      <div class="section-heading"><h1>学员档案</h1><button class="primary-button" data-action="new-student">＋ 新增</button></div>
      <p class="subhead">身份信息、联系方式与在读课程，集中保存在本机。</p>
      <div class="searchbar"><input id="student-search" type="search" placeholder="搜索姓名、电话或证件号" value="${esc(state.search)}" autocomplete="off"></div>
      ${rows.length ? `<div class="student-list">${rows.map((student) => `<button class="student-card" data-action="open-student" data-id="${esc(student.id)}">
        ${avatar(student)}<span class="student-main"><span class="student-name">${esc(student.name)}</span><span class="student-meta">${esc(student.phone || student.guardianName || "尚未填写联系方式")}</span></span>
        ${data.studentAlerts.has(student.id) ? `<span class="student-alert">${esc(data.studentAlerts.get(student.id))}</span>` : ""}
        <span class="balance ${(balanceByStudent.get(student.id) || 0) < 0 ? "overdue" : ""}">${formatHours(Math.abs(balanceByStudent.get(student.id) || 0))}<small>${(balanceByStudent.get(student.id) || 0) < 0 ? "小时欠课" : "剩余课时"}</small></span></button>`).join("")}</div>` :
        empty(search ? "没有找到学员" : "还没有学员档案", search ? "试试姓名、手机号或证件号的其他写法。" : "先录入学员资料，再添加课程与课时。", search ? "" : "录入学员", search ? "" : "new-student")}`;
    const input = $("#student-search");
    input.addEventListener("input", () => {
      state.search = input.value;
      const start = input.selectionStart;
      renderStudents().then(() => {
        const replacement = $("#student-search");
        replacement.focus();
        replacement.setSelectionRange(start, start);
      });
    });
  }

  async function renderStudentDetail() {
    const student = await get("students", state.studentId);
    if (!student) { state.studentId = null; return renderStudents(); }
    const [courses, transactions] = await Promise.all([all("courses"), all("transactions")]);
    const studentCourses = courses.filter((course) => course.studentId === student.id);
    const courseMap = new Map(studentCourses.map((course) => [course.id, course]));
    const history = transactions.filter((item) => courseMap.has(item.courseId))
      .sort((a, b) => b.occurredOn.localeCompare(a.occurredOn) || b.createdAt.localeCompare(a.createdAt));
    const balances = new Map(studentCourses.map((course) => [course.id, 0]));
    for (const transaction of history) balances.set(transaction.courseId, (balances.get(transaction.courseId) || 0) + transaction.minutes);
    const transactionAlerts = getTransactionAlerts([student], studentCourses, history);
    const info = [
      ["联系电话", student.phone], ["监护人", student.guardianName], ["证件号码", student.identityNumber],
      ["性别", student.gender], ["出生日期", student.birthDate ? formatDate(student.birthDate) : ""], ["家庭住址", student.address]
    ];
    view.innerHTML = `
      <button class="text-button" data-action="back-students">← 返回学员名单</button>
      <div class="detail-header">${avatar(student)}<div><h1>${esc(student.name)}</h1><span class="pill">${student.archived ? "已归档" : "在读学员"}</span>
        <div class="detail-actions"><button class="secondary-button" data-action="edit-student" data-id="${esc(student.id)}">编辑档案</button><button class="secondary-button" data-action="export-student" data-id="${esc(student.id)}">导出档案</button>${student.archived ? "" : `<button class="danger-button" data-action="archive-student" data-id="${esc(student.id)}">归档</button>`}</div></div></div>
      <div class="info-grid">${info.map(([label, value]) => `<div class="info-item"><small>${esc(label)}</small><span>${esc(value || "未填写")}</span></div>`).join("")}</div>
      ${student.notes ? `<div class="info-item"><small>备注</small><span>${esc(student.notes)}</span></div>` : ""}
      <div class="section-heading"><h2>课程与课时</h2><button class="text-button" data-action="new-course" data-id="${esc(student.id)}">＋ 添加课程</button></div>
      ${studentCourses.length ? `<div class="student-list">${studentCourses.map((course) => {
        const health = getCourseHealth(course, balances.get(course.id), transactions);
        const hasTransactions = transactions.some((transaction) => transaction.courseId === course.id);
        return `<article class="course-card">
        <div class="course-info"><div class="course-title">${esc(course.name)}</div><div class="course-date">建档于 ${esc(formatDate(course.createdAt.slice(0, 10)))} · 单节课时 ${formatHours(health.lessonMinutes)} 小时</div>
          ${health.warning ? `<span class="student-alert course-alert">${esc(health.warning)}</span>` : ""}</div>
        <div class="course-balance ${balances.get(course.id) < 0 ? "overdue" : ""}">${formatHours(Math.abs(balances.get(course.id)))}<small>${balances.get(course.id) < 0 ? "小时欠课" : "小时剩余"}</small></div>
        <div class="course-buttons"><button class="secondary-button" data-action="purchase" data-id="${esc(course.id)}">＋ 充值课时</button><button class="secondary-button" data-action="consume" data-id="${esc(course.id)}">− 登记消耗</button>
          ${hasTransactions ? "" : `<button class="danger-button delete-course-button" data-action="delete-course" data-id="${esc(course.id)}">删除课程</button>`}</div>
      </article>`;
      }).join("")}</div>` : empty("还没有课程", "添加课程后，可以充值课时并逐次记录消耗。", "添加课程", `new-course:${student.id}`)}
      <div class="section-heading"><h2>课时流水</h2><span class="subhead">${history.length} 条</span></div>
      ${history.length ? `<div class="record-list">${history.slice(0, 30).map((item) =>
        recordCard(item, courseMap.get(item.courseId), student, transactionAlerts.get(item.id) || "")
      ).join("")}</div>` : empty("暂无消耗记录", "充值和消耗的每一笔课时都会留存在这里。")}
      <p class="privacy-note">证件号属于敏感信息。导出的档案包含完整个人资料，请谨慎保存与分享。</p>`;
  }

  async function renderRecords() {
    const data = await dataSnapshot();
    const studentMap = new Map(data.students.map((student) => [student.id, student]));
    const courseMap = new Map(data.courses.map((course) => [course.id, course]));
    const rows = [...data.transactions].sort((a, b) => b.occurredOn.localeCompare(a.occurredOn) || b.createdAt.localeCompare(a.createdAt));
    view.innerHTML = `
      <span class="eyebrow">LESSON LEDGER</span><h1>课时流水</h1>
      <p class="subhead">每次充值、上课消耗与余额调整都留有记录。</p>
      ${rows.length ? `<div class="record-list">${rows.map((item) => {
        const course = courseMap.get(item.courseId);
        const student = studentMap.get(course?.studentId);
        const warning = data.transactionAlerts.get(item.id) || "";
        return recordCard(item, course, student, warning);
      }).join("")}</div>` :       empty("还没有课时流水", "从某位学员的课程卡片中充值或登记消耗。", "查看学员", "go-students")}`;
  }

  function recordCard(transaction, course, student, warning = "") {
    const labels = { purchase: "课时充值", consume: "上课消耗", adjustment: "余额调整" };
    const amount = Number(transaction.minutes) / 60;
    const positive = amount > 0;
    const lessonDetail = transaction.unitMinutes && transaction.lessonCount
      ? ` · ${formatHours(transaction.unitMinutes)} 小时/次 × ${transaction.lessonCount} 次`
      : "";
    return `<article class="transaction"><div class="transaction-title">${esc(labels[transaction.kind] || "课时记录")} · ${esc(student?.name || "学员")}</div>
      <div class="transaction-note">${esc(course?.name || "课程")}${lessonDetail}${transaction.note ? ` · ${esc(transaction.note)}` : ""}</div>
      ${warning ? `<div class="transaction-alert">${esc(warning)}</div>` : ""}
      <div class="transaction-date">${esc(formatDate(transaction.occurredOn))}</div>
      <div class="transaction-amount ${positive ? "positive" : "negative"}">${positive ? "+" : "−"}${formatHours(Math.abs(transaction.minutes))} 小时</div></article>`;
  }

  function openStudentForm(student = null) {
    state.pendingPhoto = student?.photoData || null;
    const preview = student?.photoData ? `<img src="${esc(student.photoData)}" alt="">` : esc((student?.name || "照").slice(0, 1));
    modalRoot.innerHTML = `<div class="modal-backdrop" data-action="backdrop-close"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="student-form-title">
      <div class="modal-header"><h2 id="student-form-title">${student ? "编辑学员档案" : "录入新学员"}</h2><button class="close-button" data-action="close-modal" aria-label="关闭">×</button></div>
      <form id="student-form" data-id="${esc(student?.id || "")}">
        <div class="photo-field"><span id="photo-preview" class="avatar">${preview}</span><div><strong>学员证件照</strong><p class="student-meta">仅保存在本机，最大 10 MiB</p><button class="text-button" type="button" data-action="choose-photo">选择照片</button></div></div>
        <div class="sheet-spacer"></div><div class="form-grid">
          ${field("姓名 *", "name", student?.name, "text", true)}
          ${field("联系电话", "phone", student?.phone, "tel")}
          ${field("证件号码", "identityNumber", student?.identityNumber)}
          ${field("性别", "gender", student?.gender)}
          ${field("出生日期", "birthDate", student?.birthDate, "date")}
          ${field("监护人姓名", "guardianName", student?.guardianName)}
          ${field("家庭住址", "address", student?.address, "text", false, true)}
          <label class="field full">备注<textarea name="notes">${esc(student?.notes || "")}</textarea></label>
        </div><div class="sheet-spacer"></div><button class="primary-button full-width" type="submit">保存学员资料</button>
      </form></section></div>`;
  }

  function field(label, name, value = "", type = "text", required = false, full = false) {
    return `<label class="field ${full ? "full" : ""}">${esc(label)}<input name="${name}" type="${type}" value="${esc(value || "")}" ${required ? "required" : ""} ${name === "identityNumber" ? 'autocomplete="off"' : ""}></label>`;
  }

  function openCourseForm(studentId) {
    modalRoot.innerHTML = `<div class="modal-backdrop" data-action="backdrop-close"><section class="modal" role="dialog" aria-modal="true">
      <div class="modal-header"><h2>添加课程</h2><button class="close-button" data-action="close-modal">×</button></div>
      <form id="course-form" data-student-id="${esc(studentId)}"><div class="form-grid">
      <label class="field full">课程名称 *<input name="name" required maxlength="60" placeholder="例如：小学数学"></label>
      <label class="field full">每节课用时（小时）*<input name="lessonHours" type="number" min="0.016666667" step="any" value="1" required inputmode="decimal" placeholder="精确到分钟"><small class="field-hint">作为课程标准课时，之后充值时固定使用</small></label>
      </div>
      <div class="sheet-spacer"></div><button class="primary-button full-width" type="submit">创建课程</button></form></section></div>`;
  }

  function openArchiveConfirmation(studentId) {
    modalRoot.innerHTML = `<div class="modal-backdrop" data-action="backdrop-close"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="archive-title">
      <div class="modal-header"><h2 id="archive-title">确认归档学员</h2><button class="close-button" data-action="close-modal" aria-label="关闭">×</button></div>
      <form id="archive-form" data-student-id="${esc(studentId)}">
        <p class="danger-notice">归档后，学员将从在读名单中移除，不能继续新增课程和课时记录；现有档案及流水会保留。此操作目前无法在应用内撤销。</p>
        <label class="field full">请输入“确认归档”以继续<input name="confirmation" type="text" autocomplete="off" spellcheck="false" placeholder="确认归档" required></label>
        <div class="modal-actions"><button class="secondary-button" type="button" data-action="close-modal">取消</button><button class="danger-button" type="submit" disabled>确认归档</button></div>
      </form></section></div>`;
    const form = $("#archive-form", modalRoot);
    const confirmation = form.elements.confirmation;
    const submit = form.querySelector('button[type="submit"]');
    form.addEventListener("input", () => { submit.disabled = confirmation.value !== "确认归档"; });
  }

  function openCourseDeleteConfirmation(courseId) {
    modalRoot.innerHTML = `<div class="modal-backdrop" data-action="backdrop-close"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="delete-course-title">
      <div class="modal-header"><h2 id="delete-course-title">删除课程</h2><button class="close-button" data-action="close-modal" aria-label="关闭">×</button></div>
      <form id="delete-course-form" data-course-id="${esc(courseId)}">
        <p class="danger-notice">删除后无法恢复。只有从未产生充值、消耗或调整流水的课程可以删除；已有关联流水的课程会保留，以保护账本记录。</p>
        <div class="modal-actions"><button class="secondary-button" type="button" data-action="close-modal">取消</button><button class="danger-button" type="submit">确认删除课程</button></div>
      </form></section></div>`;
  }

  async function openTransactionForm(courseId, kind) {
    const purchase = kind === "purchase";
    let course;
    let defaultLessonMinutes;
    let courseTransactions = [];
    try {
      course = await get("courses", courseId);
      if (course) {
        courseTransactions = (await all("transactions")).filter((transaction) => transaction.courseId === courseId);
        defaultLessonMinutes = getCourseLessonMinutes(course, courseTransactions);
      }
    } catch (error) {
      toast(error.message || "读取课程信息失败");
      return;
    }
    if (!course) {
      toast("找不到对应课程");
      return;
    }
    defaultLessonMinutes = defaultLessonMinutes || 60;
    const defaultLessonHours = formatHours(defaultLessonMinutes);
    const currentBalance = courseTransactions.reduce((sum, transaction) => sum + transaction.minutes, 0);
    const lessonDurationField = purchase
      ? `<div class="field"><span>每节课用时（小时）</span><div class="readonly-field">${defaultLessonHours}</div><small class="field-hint">课程创建时设定，充值时固定使用</small></div>`
      : `<label class="field"><span>每节课用时（小时）*</span><input name="lessonHours" type="number" min="0.016666667" step="any" value="${defaultLessonHours}" required inputmode="decimal" placeholder="精确到分钟"><small class="field-hint">本次消耗可调整；欠课次数按课程标准课时折算</small></label>`;
    modalRoot.innerHTML = `<div class="modal-backdrop" data-action="backdrop-close"><section class="modal" role="dialog" aria-modal="true">
      <div class="modal-header"><h2>${purchase ? "充值课时" : "登记上课消耗"}</h2><button class="close-button" data-action="close-modal">×</button></div>
      <form id="transaction-form" data-course-id="${esc(courseId)}" data-kind="${kind}" data-reference-lesson-minutes="${defaultLessonMinutes}">
        <div class="form-grid">
        ${lessonDurationField}
        <label class="field"><span>课程次数*</span><input name="lessonCount" type="number" min="1" step="1" value="1" required inputmode="numeric" placeholder="请输入次数"></label>
        <output class="calculation-note full" id="transaction-total" aria-live="polite">本次${purchase ? "充值" : "消耗"}：1 小时</output>
        ${purchase ? "" : '<output class="debt-warning full" id="transaction-warning" aria-live="assertive" hidden></output>'}
        <label class="field full">发生日期<input name="occurredOn" type="date" value="${localDate()}" required></label>
        <label class="field full">备注<textarea name="note" placeholder="${purchase ? "可记录课包或付款说明" : "可记录上课内容或老师"}"></textarea></label></div>
        <p class="privacy-note">按每节课时长 × 课程次数${purchase ? "计算充值总课时。" : "自动计算消耗总课时。余额不足仍可登记，系统会提示欠课次数。"}</p>
        <button class="primary-button full-width" type="submit">${purchase ? "确认充值" : "保存消耗记录"}</button>
      </form></section></div>`;
    const form = $("#transaction-form", modalRoot);
    const updateTotal = () => {
      const unitHours = purchase
        ? Number(form.dataset.referenceLessonMinutes) / 60
        : Number(form.elements.lessonHours.value);
      const lessonCount = Number(form.elements.lessonCount.value);
      const total = unitHours * lessonCount;
      const output = $("#transaction-total", form);
      const valid = Number.isFinite(total) && unitHours > 0 && Number.isInteger(lessonCount) && lessonCount > 0;
      output.textContent = valid
        ? `本次${purchase ? "充值" : "消耗"}：${formatHours(Math.round(total * 60))} 小时`
        : "请输入有效的课时和次数";
      if (!purchase) {
        const warning = $("#transaction-warning", form);
        const projectedBalance = currentBalance - Math.round(total * 60);
        if (valid && projectedBalance < 0) {
          const owedSessions = Math.ceil(-projectedBalance / Number(form.dataset.referenceLessonMinutes));
          warning.textContent = `提醒：本次登记后预计欠课 ${owedSessions} 次（${formatHours(-projectedBalance)} 小时）。仍会保存消耗记录，请及时安排补课或充值。`;
          warning.hidden = false;
        } else {
          warning.textContent = "";
          warning.hidden = true;
        }
      }
    };
    form.addEventListener("input", updateTotal);
    updateTotal();
  }

  function closeModal() {
    modalRoot.innerHTML = "";
    state.pendingPhoto = null;
  }

  function toast(message) {
    document.querySelector(".toast")?.remove();
    const node = document.createElement("div");
    node.className = "toast";
    node.textContent = message;
    document.body.append(node);
    setTimeout(() => node.remove(), 2600);
  }

  async function exportStudent(studentId) {
    const student = await get("students", studentId);
    if (!student) throw new Error("找不到这位学员");
    const [courses, transactions] = await Promise.all([all("courses"), all("transactions")]);
    const ownCourses = courses.filter((course) => course.studentId === studentId);
    const ownCourseIds = new Set(ownCourses.map((course) => course.id));
    const ownTransactions = transactions.filter((item) => ownCourseIds.has(item.courseId))
      .sort((a, b) => a.occurredOn.localeCompare(b.occurredOn) || a.createdAt.localeCompare(b.createdAt));
    const balances = new Map(ownCourses.map((course) => [course.id, 0]));
    for (const tx of ownTransactions) balances.set(tx.courseId, (balances.get(tx.courseId) || 0) + tx.minutes);
    const payload = {
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      student: { ...student },
      courses: ownCourses.map((course) => ({
        ...course,
        balanceMinutes: balances.get(course.id),
        balanceHours: formatHours(balances.get(course.id))
      })),
      transactions: ownTransactions
    };
    const csvRows = [["流水编号", "课程", "类型", "课时变化(小时)", "发生日期", "备注", "单次课时(小时)", "课程次数", "记录时间"]];
    const kinds = { purchase: "课时充值", consume: "上课消耗", adjustment: "余额调整" };
    for (const tx of ownTransactions) {
      const course = ownCourses.find((item) => item.id === tx.courseId);
      csvRows.push([tx.id, course?.name || "", kinds[tx.kind] || tx.kind, (tx.minutes / 60).toFixed(2), tx.occurredOn, tx.note || "",
        tx.unitMinutes == null ? "" : (tx.unitMinutes / 60).toFixed(2), tx.lessonCount ?? "", tx.createdAt]);
    }
    const csv = csvRows.map((row) => row.map(csvCell).join(",")).join("\r\n");
    const fileName = `${safeFileName(student.name)}-学员档案.zip`;
    const jsonText = JSON.stringify(payload, null, 2);
    if (window.AndroidBridge?.exportStudentBundle) {
      window.AndroidBridge.exportStudentBundle(fileName, jsonText, csv);
      toast("请选择保存位置，正在准备学员档案");
      return;
    }
    if (window.AndroidBridge?.saveTextFile) {
      window.AndroidBridge.saveTextFile(`${safeFileName(student.name)}-学员档案.json`, jsonText);
      toast("请选择保存位置");
      return;
    }
    downloadText(`${safeFileName(student.name)}-学员档案.json`, jsonText, "application/json");
    downloadText(`${safeFileName(student.name)}-课时流水.csv`, `\uFEFF${csv}`, "text/csv;charset=utf-8");
    toast("已导出学员档案 JSON 与课时流水 CSV");
  }

  function csvCell(value) {
    return `"${String(value ?? "").replace(/"/g, '""')}"`;
  }
  function safeFileName(name) {
    return String(name || "学员").replace(/[\\/:*?"<>|]/g, "_").slice(0, 40);
  }
  function downloadText(name, text, type) {
    const link = document.createElement("a");
    const url = URL.createObjectURL(new Blob([text], { type }));
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  async function saveTransaction(form) {
    const kind = form.dataset.kind;
    const unitMinutes = kind === "purchase"
      ? Number(form.dataset.referenceLessonMinutes)
      : parseLessonMinutes(form.elements.lessonHours.value);
    const lessonCount = Number(form.elements.lessonCount.value);
    if (!Number.isSafeInteger(unitMinutes) || unitMinutes <= 0) throw new Error("课程标准课时无效，请检查课程设置");
    if (!Number.isSafeInteger(lessonCount) || lessonCount <= 0) throw new Error("课程次数必须是大于零的整数");
    const minutes = unitMinutes * lessonCount;
    if (!Number.isSafeInteger(minutes)) throw new Error("课时总数过大，请调整填写值");
    const course = await get("courses", form.dataset.courseId);
    if (!course) throw new Error("找不到对应课程");
    const courseTransactions = (await all("transactions")).filter((tx) => tx.courseId === course.id);
    const current = courseTransactions.reduce((sum, tx) => sum + tx.minutes, 0);
    const lessonMinutes = getCourseLessonMinutes(course, courseTransactions);
    const delta = kind === "purchase" ? minutes : -minutes;
    const transaction = {
      id: uuid(), courseId: course.id, kind, minutes: delta,
      unitMinutes, lessonCount,
      occurredOn: form.elements.occurredOn.value, note: form.elements.note.value.trim(),
      createdAt: new Date().toISOString()
    };
    const tx = database.transaction(["courses", "transactions"], "readwrite");
    tx.objectStore("transactions").put(transaction);
    if (kind === "purchase") {
      tx.objectStore("courses").put({ ...course, defaultLessonMinutes: unitMinutes });
    }
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error("课时记录保存失败"));
      tx.onabort = () => reject(tx.error || new Error("课时记录保存失败"));
    });
    return {
      balanceMinutes: current + delta,
      lessonMinutes,
      debtSessions: current + delta < 0 ? Math.ceil(-(current + delta) / lessonMinutes) : 0
    };
  }

  async function handleClick(event) {
    const tab = event.target.closest("[data-tab]");
    if (tab && tab.dataset.tab) {
      state.tab = tab.dataset.tab;
      state.studentId = null;
      return render();
    }
    const control = event.target.closest("[data-action]");
    if (!control) return;
    const rawAction = control.dataset.action;
    const action = rawAction.startsWith("new-course:") ? "new-course" : rawAction;
    if (action === "toggle-consumption") {
      state.consumptionView = state.consumptionView === "month" ? "all" : "month";
      return render();
    }
    if (action === "backdrop-close" && event.target === control) return closeModal();
    if (action === "close-modal") return closeModal();
    if (action === "new-student") return openStudentForm();
    if (action === "open-student") { state.studentId = control.dataset.id; state.tab = "students"; return render(); }
    if (action === "back-students") { state.studentId = null; return render(); }
    if (action === "go-students") { state.tab = "students"; state.studentId = null; return render(); }
    if (action === "edit-student") return openStudentForm(await get("students", control.dataset.id));
    if (action === "choose-photo") { $("#portrait-picker").click(); return; }
    if (action === "new-course") {
      const id = rawAction.startsWith("new-course:") ? rawAction.slice("new-course:".length) : control.dataset.id;
      return openCourseForm(id);
    }
    if (action === "purchase" || action === "consume") return openTransactionForm(control.dataset.id, action);
    if (action === "export-student") {
      try { await exportStudent(control.dataset.id); } catch (error) { toast(error.message || "导出失败"); }
      return;
    }
    if (action === "settings") return showPrivacyInfo();
    if (action === "archive-student") {
      return openArchiveConfirmation(control.dataset.id);
    }
    if (action === "delete-course") return openCourseDeleteConfirmation(control.dataset.id);
  }

  function showPrivacyInfo() {
    modalRoot.innerHTML = `<div class="modal-backdrop" data-action="backdrop-close"><section class="modal" role="dialog" aria-modal="true"><div class="modal-header"><h2>本地隐私说明</h2><button class="close-button" data-action="close-modal">×</button></div>
      <p class="subhead">课时簿不需要账号，也没有云同步或网络上传。学员资料、课时账本和证件照只保存在本机应用数据中，不会按固定天数自动过期。</p>
      <div class="info-item"><small>数据位置</small><span>本机应用私有存储；正常关闭、重启或升级应用不会主动清除资料。</span></div><div class="sheet-spacer"></div>
      <div class="info-item"><small>保存期限</small><span>没有设定自动删除时间，资料会保留至你清除应用数据、卸载应用或设备存储被重置。应用未启用 Android 云端自动备份。</span></div><div class="sheet-spacer"></div>
      <div class="info-item"><small>导出提醒</small><span>单学员导出含证件号码与课时流水，请保存到可信任的位置。</span></div>
      <div class="sheet-spacer"></div><p class="privacy-note">本机保存不等于永久备份。设备故障、恢复出厂设置、卸载应用或清除应用数据都可能导致资料无法恢复。请定期导出各学员档案，并将导出文件保存到安全位置。</p></section></div>`;
  }

  $("#settings-button").addEventListener("click", showPrivacyInfo);
  document.querySelector(".bottom-nav").addEventListener("click", handleClick);
  view.addEventListener("click", handleClick);
  modalRoot.addEventListener("click", handleClick);
  modalRoot.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.target;
    try {
      if (form.id === "student-form") {
        const studentId = form.dataset.id || uuid();
        const existing = form.dataset.id ? await get("students", studentId) : null;
        const phone = form.elements.phone.value.trim();
        const student = {
          id: studentId,
          name: form.elements.name.value.trim(),
          phone,
          identityNumber: form.elements.identityNumber.value.trim(),
          gender: form.elements.gender.value.trim(),
          birthDate: form.elements.birthDate.value,
          guardianName: form.elements.guardianName.value.trim(),
          address: form.elements.address.value.trim(),
          notes: form.elements.notes.value.trim(),
          photoData: state.pendingPhoto,
          archived: existing?.archived || false,
          createdAt: existing?.createdAt || new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        await put("students", student);
        state.studentId = student.id;
        state.search = "";
        closeModal();
        await render();
        toast(existing ? "学员资料已更新" : "学员档案已保存到本机");
      } else if (form.id === "course-form") {
        const name = form.elements.name.value.trim();
        if (!name) throw new Error("请填写课程名称");
        const defaultLessonMinutes = parseLessonMinutes(form.elements.lessonHours.value);
        await put("courses", {
          id: uuid(), studentId: form.dataset.studentId, name, defaultLessonMinutes,
          createdAt: new Date().toISOString()
        });
        closeModal();
        await render();
        toast("课程已添加");
      } else if (form.id === "archive-form") {
        if (form.elements.confirmation.value !== "确认归档") throw new Error("请输入“确认归档”以继续");
        const student = await get("students", form.dataset.studentId);
        if (!student) throw new Error("找不到要归档的学员");
        student.archived = true;
        student.updatedAt = new Date().toISOString();
        await put("students", student);
        state.studentId = null;
        closeModal();
        await render();
        toast("学员已归档，历史资料仍保留");
      } else if (form.id === "delete-course-form") {
        await removeUnusedCourse(form.dataset.courseId);
        closeModal();
        await render();
        toast("课程已删除");
      } else if (form.id === "transaction-form") {
        const result = await saveTransaction(form);
        closeModal();
        await render();
        toast(form.dataset.kind === "purchase"
          ? "课时充值已记账"
          : result.debtSessions
            ? `课时消耗已记账，当前欠课 ${result.debtSessions} 次`
            : "课时消耗已记账");
      }
    } catch (error) {
      toast(error.message || "保存失败，请重试");
    }
  });

  $("#portrait-picker").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > MAX_PHOTO_BYTES) return toast("照片不能大于 10 MiB");
    if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type)) return toast("请选择 JPEG、PNG、WebP 或 HEIC 图片");
    const reader = new FileReader();
    reader.onload = () => {
      state.pendingPhoto = reader.result;
      const preview = $("#photo-preview");
      if (preview) preview.innerHTML = `<img alt="" src="${esc(reader.result)}">`;
    };
    reader.onerror = () => toast("读取照片失败");
    reader.readAsDataURL(file);
  });

  openDatabase().then((db) => {
    database = db;
    return render();
  }).catch((error) => {
    console.error("Local database could not be opened", error);
    view.innerHTML = empty("本机存储暂不可用", "无法打开本机数据库。请检查设备存储空间并重新启动应用。");
  });
})();
