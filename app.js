import { api, PRACTICE_TYPES, prefetchSharedQuestion, drawPracticeMockExam,
         getExamQuestions, getExamQuestionBlocks } from "./pages-api.js?v=mysql-exam-1"
import { initCloudAccount, readAccountEntries, canUseSite, recheckPracticeAccess,
         saveAccountRecord, refreshPracticeRecords,
         canManageBank, rememberedSubject, rememberSubject, bankConnection,
         resetSubjectRecords, readReplayHistory } from "./cloud-account.js?v=practice-navigation-1"
import { cachedSharedQuestions, refreshSharedQuestions } from "./shared-bank.js?v=mysql-exam-1"
const PSID = "2121133349609480192"
const practiceQuery = new URLSearchParams(location.search)
const requestedProblemId = practiceQuery.get("problemSetProblemId")
const $ = id => document.getElementById(id)

function toast(msg, ms = 2200) {
  const t = $("toast")
  t.textContent = msg
  t.hidden = false
  clearTimeout(t._h)
  t._h = setTimeout(() => { t.hidden = true }, ms)
}

function modal(title, html) {
  $("modal-title").textContent = title
  $("modal-body").innerHTML = html
  $("modal-body").scrollTop = 0
  $("modal").hidden = false
}

function closeModal() {
  if (!$("modal-close").disabled) $("modal").hidden = true
}

$("modal-close").onclick = closeModal
$("modal").addEventListener("click", e => { if (e.target.id === "modal") closeModal() })
$("modal").addEventListener("keydown", e => {
  if (e.key === "Escape" && !$("modal").hidden) closeModal()
})

// ---------------------------------------------------------------- 渲染
function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]))
}

function inlineBlankInput(index, expectedLength, name = "answer") {
  const size = Math.min(42, Math.max(10, (expectedLength || 12) + 2))
  return `<input class="inline-blank" type="text" name="${name}" size="${size}" ` +
    `placeholder="空 ${index + 1}" aria-label="第 ${index + 1} 空" autocomplete="off" spellcheck="false" required>`
}

function renderInlineBlanks(text, blanks, state, name = "answer") {
  return escapeHtml(text).replace(/【空\s*\d+】|_{2,}\s*\d+\s*_{2,}/g, () =>
    inlineBlankInput(state.index, (blanks[state.index++] || "").length, name))
}

function renderQuestionBlocks(blocks, blanks = null, name = "answer") {
  const state = { index: 0 }
  return blocks.map((block, index) => {
    if (block.kind === "code") return `<pre class="question-code">${blanks ? renderInlineBlanks(block.text, blanks, state, name) : escapeHtml(block.text)}</pre>`
    if (block.kind === "heading") return `<h3>${escapeHtml(block.text)}</h3>`
    if (block.kind === "image" && block.deferred) {
      return `<div data-exam-image="${index}"><button type="button" class="btn">加载题图</button></div>`
    }
    if (block.kind === "image" && /^(?:\/assets\/questions\/[0-9a-f]{24}\.(?:png|jpg)|data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+)$/.test(block.src)) {
      return `<img class="question-image" src="${block.src}" alt="${escapeHtml(block.alt || "题面配图")}" loading="lazy" decoding="async">`
    }
    return block.kind === "text" ? `<p class="question-text">${blanks ? renderInlineBlanks(block.text, blanks, state, name) : escapeHtml(block.text)}</p>` : ""
  }).join("")
}

function renderAnswerDetails(problem, hidden = false) {
  if (!problem.referenceAnswer && !problem.explanation && !problem.explanationBlocks?.length) return ""
  return `<details class="question-explanation"${hidden ? " hidden" : ""}>
    <summary>参考答案与解析</summary>
    ${problem.referenceAnswer ? `<p><strong>参考答案</strong> ${escapeHtml(problem.referenceAnswer)}</p>` : ""}
    ${problem.explanation ? `<p>${escapeHtml(problem.explanation)}</p>` : ""}
    ${problem.explanationBlocks?.length ? `<template>${renderQuestionBlocks(problem.explanationBlocks)}</template>` : ""}
  </details>`
}

function openExplanationBlocks(event) {
  if (event.target.open) {
    const template = event.target.querySelector(":scope > template")
    if (template) template.replaceWith(template.content)
  }
}

const practiceScope = practiceQuery.get("scope") || ""
const isReplay = practiceScope === "replay"
const practiceKeyword = practiceQuery.get("q") || ""
const requestedSubject = practiceQuery.get("subject") || ""
let activeSubject = ""
const chapterName = problem => problem.chapter || "未分类"
const subjectName = problem => problem.subject || "Java"
const subjectUrl = subject => "/?" + new URLSearchParams({ page: "subject", subject })
const subjectAnnouncements = new Map([
  ["Java", "本题集仅提供选择，判断，填空。编程题请自行前往PTA练习"],
  ["前端技术", "老师整理的期末复习题集已同步至刷题站，本科目题集答案以老师的复习题为正确答案"],
])

function updateSubjectAnnouncement(subject) {
  const message = subjectAnnouncements.get(subject)
  const currentPage = practiceQuery.get("page")
  const visible = Boolean(message) && (!currentPage || currentPage === "subject" || currentPage === "review")
  let announcement = $("subject-announcement")
  if (!visible) {
    if (announcement) announcement.hidden = true
    return
  }
  if (!announcement) {
    announcement = document.createElement("div")
    announcement.id = "subject-announcement"
    announcement.setAttribute("role", "note")
    announcement.style.cssText = "background:#fff3cd;color:#664d03;padding:10px 16px;margin-bottom:16px;border:1px solid #ffecb5;border-radius:8px;font-size:14px;line-height:1.5"
    const pageBody = $("page-body")
    pageBody.parentNode.insertBefore(announcement, pageBody)
  }
  announcement.textContent = "公告：" + message
  announcement.hidden = false
}

function showCurrentSubject(subject) {
   updateSubjectAnnouncement(subject)
  activeSubject = subject
  $("ps-name").textContent = subject
  $("current-subject").hidden = false
  for (const id of ["nav-home", "nav-records", "nav-favorites"]) $(id).hidden = false
  $("nav-problems").hidden = !canManageBank()
}

const searchKey = value => value.normalize("NFKC").toLowerCase().replace(/[‐‑‒–—−]/g, "-")
function searchProblems(problems, keyword) {
  const query = searchKey(keyword).trim()
  if (!query) return []
  const terms = query.split(/\s+/)
  const exact = [], matches = []
  for (const problem of problems) {
    if (problem.id === query || searchKey(problem.label) === query) {
      exact.push(problem)
    } else {
      const text = searchKey([problem.id, problem.label, problem.title, subjectName(problem),
        chapterName(problem), problem.searchable].join(" "))
      if (terms.every(term => text.includes(term))) matches.push(problem)
    }
  }
  return [...exact, ...matches]
}

function searchUrl(keyword) {
  const value = keyword.trim()
  return value ? "/?" + new URLSearchParams({ q: value }) : "/"
}

function practiceLink(problem, scope = practiceScope, keyword = practiceKeyword, subject = activeSubject) {
  const query = new URLSearchParams({ page: "review", problemSetProblemId: problem.id })
  if (scope) query.set("scope", scope)
  if (scope === "browse" && keyword.trim()) query.set("q", keyword.trim())
  if ((scope === "subject" || scope === "replay") && subject) query.set("subject", subject)
  return "/?" + query
}

function initSearch() {
  const open = $("search-open")
  const dialog = $("question-search")
  const input = $("search-keyword")
  const results = $("search-results")
  const status = $("search-status")
  const more = $("search-more")
  const home = !practiceQuery.has("page") && !requestedProblemId
  const pageSize = 12
  let questions
  let loadError = false
  let shown = pageSize

  function render() {
    const keyword = input.value.trim()
    const matches = searchProblems(questions || [], keyword)
    status.textContent = !keyword ? "" : loadError ? "题库加载失败，请稍后重试。"
      : !questions ? "正在读取题库…" : matches.length ? `找到 ${matches.length} 道题` : "没有匹配的题目"
    more.hidden = matches.length <= shown
    results.innerHTML = matches.slice(0, shown).map(problem => `<li>
      <a href="${escapeHtml(practiceLink(problem, "browse", keyword))}">
        <span class="practice-found-label">${escapeHtml(problem.label)}</span>
        <span class="search-result-copy"><strong>${escapeHtml(problem.title)}</strong>
          <small>${escapeHtml(subjectName(problem))} · ${escapeHtml(chapterName(problem))}</small></span>
      </a></li>`).join("")
  }

  async function loadQuestions() {
    loadError = false
    try {
      if (practiceQuery.get("page") === "mock-exam" && !cachedSharedQuestions().length) {
        await refreshSharedQuestions()
      }
      questions = (await getPracticeProblems()).filter(problem => subjectName(problem) === activeSubject)
    }
    catch { loadError = true }
    if (dialog.open) render()
  }

  function showSearch() {
    dialog.showModal()
    render()
    void loadQuestions()
  }

  open.hidden = false
  input.value = practiceKeyword
  open.onclick = showSearch
  $("search-close").onclick = () => dialog.close()
  dialog.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing) return
    event.preventDefault()
    dialog.close()
  })
  dialog.addEventListener("close", () => {
    if (home && new URLSearchParams(location.search).has("q")) history.replaceState(null, "", "/")
    open.focus()
  })
  input.addEventListener("input", () => {
    shown = pageSize
    dialog.querySelector(".search-scroll").scrollTop = 0
    if (home) history.replaceState(null, "", searchUrl(input.value))
    render()
    if (loadError) void loadQuestions()
  })
  $("search-form").onsubmit = event => {
    event.preventDefault()
    results.querySelector("a")?.click()
  }
  more.onclick = () => {
    const firstNew = shown
    shown += pageSize
    render()
    results.children[firstNew]?.querySelector("a").focus()
  }
  window.addEventListener("shared-bank-updated", () => { if (dialog.open) void loadQuestions() })
  if (home && practiceKeyword.trim()) showSearch()
}

let practiceAnswers = {}
let answerEntries = {}
let favoriteEntries = {}
function loadPracticeAnswers() {
  answerEntries = readAccountEntries("answer")
  practiceAnswers = Object.fromEntries(Object.entries(answerEntries).map(([id, entry]) => [id, entry.payload]))
  favoriteEntries = readAccountEntries("favorite")
}
function savePracticeAnswer(problem, answer, outcome) {
  const payload = { answer, outcome, title: problem.title, label: problem.label, subject: subjectName(problem) }
  try {
    answerEntries[problem.id] = saveAccountRecord("answer", problem.id, payload)
    practiceAnswers[problem.id] = payload
    return true
  } catch {
    toast("作答记录未保存，浏览器存储不可用")
    return false
  }
}
const isFavorite = id => favoriteEntries[id]?.payload?.saved === true

function setFavorite(id, saved, title, label) {
  try {
    favoriteEntries[id] = saveAccountRecord("favorite", id, { saved, title, label })
    return true
  } catch {
    toast("收藏状态未保存，浏览器存储不可用")
    return false
  }
}
const getPracticeProblems = async ({ includeHidden = false } = {}) => {
  const query = includeHidden ? "?includeHidden=1" : ""
  const { problems } = await api("GET", `/api/problem-sets/${PSID}/exam-problem-list${query}`)
  return problems
}
const replayKey = subject => "pta-replay:" + bankConnection().userId + ":" + subject

function readReplayAnswers(subject) {
  try { return JSON.parse(sessionStorage.getItem(replayKey(subject))) || {} }
  catch { return {} }
}

const practiceOutcome = (problem, answers = practiceAnswers) => {
  const saved = answers[problem.id]?.outcome
  return saved === "correct" || saved === "wrong" ? saved : ""
}
const practiceGroup = (problems, currentId) => {
  if (practiceScope === "browse" && practiceKeyword.trim()) {
    const matches = searchProblems(problems, practiceKeyword)
    if (matches.some(problem => problem.id === currentId)) return matches
    return problems.filter(problem => problem.id === currentId)
  }
  if (practiceScope === "wrong") return problems.filter(p => p.id === currentId || practiceOutcome(p) === "wrong")
  if (practiceScope === "favorites") return problems.filter(p => p.id === currentId || isFavorite(p.id))
  if (Object.hasOwn(PRACTICE_TYPES, practiceScope)) return problems.filter(p => p.type === practiceScope || p.id === currentId)
  return problems
}
const hasPracticeAnswer = (problem, answers = practiceAnswers) =>
  Boolean(practiceOutcome(problem, answers) || answers[problem.id]?.answer)
const practiceProgress = problems => {
  const correct = problems.filter(p => practiceOutcome(p) === "correct").length
  const wrong = problems.filter(p => practiceOutcome(p) === "wrong").length
  const done = problems.filter(p => hasPracticeAnswer(p)).length
  return { correct, wrong, done }
}
const percent = (n, total) => total ? Math.round(n / total * 100) : 0
const progressBar = (done, total) =>
  `<progress class="practice-progress" value="${done}" max="${total || 1}" aria-label="练习进度"></progress>`

function renderAnswerProgress(container, problems, index, reviewLink, answers = practiceAnswers) {
  if (!container || index < 0) return
  const completed = problems.filter(problem => hasPracticeAnswer(problem, answers)).length
  const menuWasOpen = !!container.querySelector("details[open]")
  const scrollTop = container.querySelector(".answer-progress-links")?.scrollTop || 0
  const links = problems.map((problem, offset) => {
    const status = practiceOutcome(problem, answers) === "wrong" ? "wrong"
      : hasPracticeAnswer(problem, answers) ? "completed" : "incomplete"
    const statusText = { completed: "已完成", incomplete: "未完成", wrong: "回答错误" }[status]
    const label = `第 ${offset + 1} 题 · ${statusText} · ${problem.label} ${problem.title}`
    return `<a class="${status}" data-review-id="${problem.id}" href="${reviewLink(problem)}" title="${escapeHtml(label)}"
      aria-label="${escapeHtml(label)}" ${index === offset ? 'aria-current="step"' : ""}>${offset + 1}</a>`
  }).join("")
  container.innerHTML = `<details class="answer-progress-menu" ${menuWasOpen ? "open" : ""}>
    <summary>答题进度</summary>
    <div class="answer-progress-grid">
      <div class="answer-progress-legend" aria-hidden="true">
        <span class="answer-progress-legend-item"><i class="current"></i>当前题</span>
        <span class="answer-progress-legend-item"><i class="completed"></i>已完成</span>
        <span class="answer-progress-legend-item"><i class="wrong"></i>错题</span>
        <span class="answer-progress-legend-item"><i></i>未作答</span>
      </div>
      <nav class="answer-progress-links" aria-label="题号导航">${links}</nav>
    </div>
  </details>
    <span class="answer-progress-pill">第 ${index + 1} / ${problems.length} 题</span>
    ${progressBar(completed, problems.length)}
    <span class="answer-progress-done">已作答 ${completed} / ${problems.length}</span>`
  if (menuWasOpen) container.querySelector(".answer-progress-links").scrollTop = scrollTop
}

document.addEventListener("click", event => {
  const menu = document.querySelector(".answer-progress-menu[open]")
  if (menu && !menu.contains(event.target)) menu.open = false
})
document.addEventListener("keydown", event => {
  if (event.key !== "Escape") return
  const menu = document.querySelector(".answer-progress-menu[open]")
  if (menu && $("modal").hidden) {
    menu.open = false
    menu.querySelector("summary").focus()
  }
})

async function loadSubjectPicker() {
  const body = $("page-body")
  if (!body.firstElementChild) $("page-status").textContent = "正在读取科目…"
  try {
    const subjects = new Map()
    for (const problem of await getPracticeProblems()) {
      const name = subjectName(problem)
      if (!subjects.has(name)) subjects.set(name, { total: 0, done: 0 })
      const subject = subjects.get(name)
      subject.total++
      if (hasPracticeAnswer(problem)) subject.done++
    }
    const focusedSubject = body.contains(document.activeElement) ? document.activeElement.value : ""
    const entering = !body.firstElementChild && subjects.size > 0
    $("page-status").textContent = subjects.size ? "" : "暂无可练习的科目。"
    body.innerHTML = `<form class="subject-collections${entering ? " is-entering" : ""}">${[...subjects].map(([name, { total, done }], index) => `
      <button class="subject-tile" type="submit" value="${escapeHtml(name)}" aria-label="进入${escapeHtml(name)}练习" aria-describedby="subject-meta-${index}">
        <span class="subject-tile-top">
          <span class="subject-tile-icon"><svg class="icon" aria-hidden="true"><use href="#pat-book"/></svg></span>
          ${name === activeSubject ? '<span class="subject-tile-current">当前科目</span>' : ""}
        </span>
        <strong class="subject-tile-name">${escapeHtml(name)}</strong>
        <span class="subject-tile-meta" id="subject-meta-${index}">${total} 道题 <span>已答 ${done} 道</span></span>
        <span class="subject-tile-track" aria-hidden="true"><span style="width:${percent(done, total)}%"></span></span>
        <span class="subject-tile-action">进入练习 <span aria-hidden="true">→</span></span>
      </button>`
    ).join("")}</form>`
    const form = body.firstElementChild
    if (focusedSubject) [...form.elements].find(button => button.value === focusedSubject)?.focus({ preventScroll: true })
    form.onsubmit = event => {
      event.preventDefault()
      const subject = event.submitter?.value
      if (!subjects.has(subject)) return
      rememberSubject(subject)
      location.assign("/")
    }
  } catch (error) {
    $("page-status").textContent = "读取科目失败：" + error.message
  }
}

async function loadPracticeHome() {
  if (!$("page-body").querySelector(".practice-dashboard")) $("page-status").textContent = "正在加载题库…"
  try {
    const problems = (await getPracticeProblems()).filter(problem => subjectName(problem) === activeSubject)
    if (!problems.length) {
      $("page-status").textContent = "当前科目暂无题目，可从导航重新选科。"
      $("page-body").replaceChildren()
      return
    }
    const all = practiceProgress(problems)
    const remain = Math.max(0, problems.length - all.done)
    const accuracy = percent(all.correct, all.correct + all.wrong)
    const overallProgress = percent(all.done, problems.length)
    const chapterCount = new Set(problems.map(chapterName)).size
    const wrong = problems.filter(p => practiceOutcome(p) === "wrong")
    const nextTodo = problems.find(p => !hasPracticeAnswer(p)) || problems[0]
    const stats = [
      [all.done, "已作答", "total"],
      [all.correct, "答对", "correct"],
      [all.wrong, "答错", "wrong"],
      [`${accuracy}%`, "正确率", "rate"],
      [remain, "未作答", "remain"],
    ]
    const otherDone = Math.max(0, all.done - all.correct - all.wrong)
    const pCorrect = problems.length ? (all.correct / problems.length * 100) : 0
    const pDone = problems.length ? ((all.correct + all.wrong + otherDone) / problems.length * 100) : 0
    const deckIcons = { "": "ALL", wrong: "!", TRUE_FALSE: "T/F", SINGLE_CHOICE: "A", MULTIPLE_CHOICE: "A+", PROGRAM_FILL_IN: "{}", COMPREHENSIVE: "综", IMPORTED_REVIEW: "?" }
    const deck = (title, items, scope, action) => {
      const { done } = practiceProgress(items)
      const first = scope === "wrong" ? items[0] : items.find(p => !hasPracticeAnswer(p)) || items[0]
      const rate = percent(done, items.length)
      const wrongCard = scope === "wrong" && items.length ? " is-wrong" : ""
      return `<section class="practice-card practice-deck${wrongCard}">
        <div class="practice-deck-head">
          <span class="practice-deck-icon" aria-hidden="true">${deckIcons[scope] || "#"}</span>
          <h3>${title}</h3>
          <span class="practice-deck-rate">${scope === "wrong" ? `${items.length} 题` : `${rate}%`}</span>
        </div>
        <p>${items.length} 道题 · ${scope === "wrong" ? "待复习重做" : `已答 ${done}`}</p>
        ${progressBar(done, items.length)}
        <div class="practice-deck-foot">
          ${first ? `<a class="practice-action" href="${practiceLink(first, scope)}">${action} →</a>` : '<span class="practice-muted">暂无题目</span>'}
        </div>
      </section>`
    }
    const groups = Object.entries(PRACTICE_TYPES).map(([type, title]) => {
      const group = problems.filter(p => p.type === type)
      return group.length ? deck(title, group, type, "开始练习") : ""
    }).join("")
    $("page-status").textContent = ""
    $("page-body").innerHTML = `
      <section class="practice-dashboard">
        <section class="practice-card practice-perf-card">
          <div class="practice-perf-head">
            <h1>${escapeHtml(activeSubject)} · 刷题表现</h1>
            <span class="practice-perf-sub">${chapterCount} 个章节 · ${problems.length} 题</span>
          </div>
          <div class="practice-perf-body">
            <div class="practice-donut" style="--p-correct:${pCorrect.toFixed(1)}%;--p-done:${pDone.toFixed(1)}%" role="img" aria-label="刷题总进度 ${overallProgress}%">
              <div class="practice-donut-hole">
                <strong>${overallProgress}%</strong>
                <span>总完成度</span>
              </div>
            </div>
            <div class="practice-perf-legend">
              <div class="practice-legend-row"><i class="is-correct" aria-hidden="true"></i><span>答对 / 已完成</span><strong>${all.correct + otherDone}</strong></div>
              <div class="practice-legend-row"><i class="is-wrong" aria-hidden="true"></i><span>待复习错题</span><strong>${all.wrong}</strong></div>
              <div class="practice-legend-row"><i class="is-remain" aria-hidden="true"></i><span>未作答</span><strong>${remain}</strong></div>
            </div>
          </div>
          <section class="practice-stats" aria-label="练习统计">${stats.map(([value, label, color]) => `
            <div class="practice-stat ${color}"><strong>${value}</strong><span>${label}</span></div>`).join("")}</section>
        </section>
        <section class="practice-card practice-featured-card">
          <div class="practice-featured-copy">
            <h2>${all.done ? "继续刷题" : "开始刷题"}</h2>
            <p>共 ${problems.length} 道题，已作答 ${all.done} 道</p>
            <div class="practice-featured-actions">
              <a class="practice-featured-btn" href="${practiceLink(nextTodo, "")}">${all.done ? "继续练习" : "立即开始"} →</a>
              ${Object.hasOwn(MOCK_EXAM_PLANS, activeSubject) ? `<a class="practice-featured-btn" href="${mockExamUrl(activeSubject)}">模拟试卷 →</a>` : ""}
            </div>
            <div class="practice-reset-actions">
              <button class="btn" type="button" data-reset-url="${escapeHtml(practiceLink(problems[0], "replay"))}">
                清空本科目记录并重刷
              </button>
              <a href="/?page=replay-history">重刷历史</a>
            </div>
          </div>
          <div class="practice-ring-badge" style="--p-total:${overallProgress}%" aria-hidden="true"><span>${overallProgress}%</span></div>
        </section>
      </section>
      <h2 class="practice-section-title">全部题目</h2>
      <div class="practice-decks">
        ${deck("整套题库", problems, "", "开始 / 继续练习")}
        ${deck("错题集", wrong, "wrong", "重做错题")}
      </div>
      ${groups ? `<h2 class="practice-section-title">按题型练习</h2><div class="practice-decks practice-decks-types">${groups}</div>` : ""}`
  } catch (e) {
    $("page-status").textContent = "读取题库失败：" + e.message
  }
}

const beijingTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
})

function questionCell(id, problem, payload, scope = "") {
  const parts = problem
    ? [problem.label, problem.title]
    : [payload?.label, payload?.title || `已隐藏或下架的题目 · ${id}`]
  const title = escapeHtml(parts.filter(Boolean).join(" · "))
  return problem ? `<a href="${escapeHtml(practiceLink(problem, scope))}">${title}</a>` : title
}

function recordTime(value) {
  const timestamp = Date.parse(value)
  return timestamp > 0 ? `<time datetime="${new Date(timestamp).toISOString()}">${beijingTime.format(timestamp)}</time>` : "未记录"
}

function recordResult(payload) {
  const outcome = payload.outcome || (payload.sampleWrong ? "wrong" : "")
  const label = outcome === "correct" ? "正确" : outcome === "wrong" ? "错误" : "已作答"
  const style = outcome === "correct" || outcome === "wrong" ? outcome : ""
  return `<span class="record-result ${style}">${label}</span>`
}

async function loadReplayHistory() {
  const size = 5
  const subject = activeSubject
  const body = $("page-body")
  body.innerHTML = `<div class="replay-history-list" id="replay-history-list"></div>
    <button class="btn" type="button" id="replay-history-more" hidden>加载更早记录</button>`
  const list = $("replay-history-list")
  const more = $("replay-history-more")
  let before
  async function load() {
    more.disabled = true
    $("page-status").textContent = "正在读取重刷历史…"
    try {
      const batches = await readReplayHistory(subject, before, size + 1)
      $("page-status").textContent = before || batches.length ? "" : "本科目还没有清空前的记录。"
      const displayed = batches.slice(0, size)
      for (const batch of displayed) {
        const rows = batch.snapshot
        const correct = rows.filter(row => row.payload.outcome === "correct").length
        const wrong = rows.filter(row => row.payload.outcome === "wrong").length
        list.insertAdjacentHTML("beforeend", `<details class="practice-card replay-history-batch">
          <summary><span>${recordTime(batch.reset_at)}（北京时间）</span>
            <span>${rows.length} 道记录 · 答对 ${correct} · 答错 ${wrong}</span></summary>
          ${rows.length ? `<div class="exam-table-wrap"><table class="exam-table records-table">
            <thead><tr><th scope="col">题目</th><th scope="col">作答</th><th scope="col">结果</th><th scope="col">更新时间（北京时间）</th></tr></thead>
            <tbody>${rows.map(({id, payload, edited_at}) => `<tr>
              <td>${questionCell(id, null, payload)}</td>
              <td>${escapeHtml(Array.isArray(payload.answer) ? payload.answer.join("、") : payload.answer ?? "—")}</td>
              <td>${recordResult(payload)}</td><td>${recordTime(edited_at)}</td></tr>`).join("")}</tbody>
          </table></div>` : '<p>清空前没有作答记录。</p>'}
        </details>`)
      }
      before = displayed.at(-1)?.reset_at ?? before
      more.hidden = batches.length <= size
      more.textContent = "加载更早记录"
    } catch (error) {
      $("page-status").textContent = error.message
      more.hidden = false
      more.textContent = "重试"
    } finally {
      more.disabled = false
    }
  }
  more.onclick = load
  await load()
}

async function loadRecords() {
  try {
    const rows = Object.values(readAccountEntries("exam"))
      .filter(entry => entry.payload?.total && (entry.payload.subject || "前端技术") === activeSubject)
      .sort((a, b) => (Date.parse(b.edited_at) || 0) - (Date.parse(a.edited_at) || 0))
    $("page-status").textContent = rows.length ? `${activeSubject}共 ${rows.length} 次考试` : `${activeSubject}暂无考试记录，完成一次模拟试卷后会显示在这里。`
    $("page-body").innerHTML = rows.length ? `<ul class="exam-record-list">${rows.map(entry => {
        const r = entry.payload
        const mins = Math.floor((r.usedSeconds || 0) / 60), secs = (r.usedSeconds || 0) % 60
        const score = Number.isFinite(r.maxScore)
          ? (r.subjectivePending ? `客观题 ${r.objectiveScore} / ${r.objectiveMax} 分` : `${r.score} / ${r.maxScore} 分`)
          : `${r.correct} / ${r.total}（${r.percent}%）`
        return `<li class="practice-card exam-record-card">
          <div class="exam-record-head"><strong>${escapeHtml(r.subject || "前端技术")} · 模拟试卷</strong>
            <span class="exam-record-score">${escapeHtml(score)}</span></div>
          <p class="exam-record-meta">${recordTime(entry.edited_at)} · 用时 ${mins} 分 ${secs} 秒 · 答错 ${r.wrong} · 未作答 ${r.unanswered}${r.subjectivePending ? " · 主观题待自评" : ""}</p>
          <p class="exam-record-sections">${(r.sections || []).map(sec =>
            `<span>${escapeHtml(sec.title)} ${Number.isFinite(sec.maxPoints) ? `${sec.points}/${sec.maxPoints} 分` : `${sec.correct}/${sec.total}`}</span>`).join("")}</p>
        </li>`
      }).join("")}</ul>` : ""
  } catch (error) {
    $("page-status").textContent = "读取考试记录失败：" + error.message
  }
}

async function loadFavorites() {
  try {
    const catalog = new Map((await getPracticeProblems().catch(() => [])).map(problem => [problem.id, problem]))
    const rows = Object.entries(favoriteEntries).filter(([id, entry]) => isFavorite(id) &&
        subjectName(catalog.get(id) || entry.payload || {}) === activeSubject)
      .sort(([, a], [, b]) => (Date.parse(b.edited_at) || 0) - (Date.parse(a.edited_at) || 0))
    $("page-status").textContent = rows.length ? `${activeSubject}已收藏 ${rows.length} 道题`
      : `${activeSubject}暂无收藏，可在答题页收藏题目。`
    $("page-body").innerHTML = `<ul class="favorite-list">${rows.map(([id, { payload }]) =>
      `<li class="practice-card"><span>${questionCell(id, catalog.get(id), payload, "favorites")}</span>
        <button class="btn" type="button" data-remove-favorite="${escapeHtml(id)}">取消收藏</button></li>`
    ).join("")}</ul>`
  } catch (error) {
    $("page-status").textContent = "读取收藏失败：" + error.message
  }
}

async function loadSubject() {
  try {
    const subject = requestedSubject || activeSubject
    const questions = (await getPracticeProblems()).filter(problem => subjectName(problem) === subject)
    if (questions.length && subject !== activeSubject) {
      rememberSubject(subject)
      showCurrentSubject(subject)
      if ($("search-open").hidden) initSearch()
    }
    const { done } = practiceProgress(questions)
    const chapters = new Map()
    for (const question of questions) {
      const chapter = chapterName(question)
      if (!chapters.has(chapter)) chapters.set(chapter, [])
      chapters.get(chapter).push(question)
    }
    $("page-status").textContent = questions.length ? `已答 ${done} / ${questions.length} 题` : "这个学科暂无题目。"
    $("page-body").innerHTML = `<div class="subject-chapters">${[...chapters].map(([chapter, items]) =>
      `<section class="practice-card subject-chapter">
        <h2>${escapeHtml(chapter)}</h2>
        <ul class="practice-found">${items.map(problem => `<li><a href="${escapeHtml(practiceLink(problem, "subject", "", subject))}">
          <span class="practice-found-label">${escapeHtml(problem.label)}</span><strong>${escapeHtml(problem.title)}</strong></a></li>`
        ).join("")}</ul>
      </section>`
    ).join("")}</div>`
  } catch (error) {
    $("page-status").textContent = "读取学科题目失败：" + error.message
  }
}

async function loadProblems() {
  $("page-status").textContent = "正在加载题目…"
  try {
    const problems = await getPracticeProblems()
    $("page-status").innerHTML = problems.length ? `共 <strong>${problems.length}</strong> 道题` : "暂无题目。"
       const groups = []
    const bySubject = new Map()
    for (const problem of problems) {
      const subject = subjectName(problem)
      if (!bySubject.has(subject)) {
        const group = { subject, problems: [] }
        bySubject.set(subject, group)
        groups.push(group)
      }
      bySubject.get(subject).problems.push(problem)
    }
    $("page-body").innerHTML = groups.map(group => `<section class="bank-subject-group"><h2 class="bank-subject-title">${escapeHtml(group.subject)} · ${group.problems.length} 题</h2><ul class="exam-problems">${group.problems.map(problem => {

      const outcome = practiceOutcome(problem)
      const href = practiceLink(problem, "")
      const displayStatus = PRACTICE_TYPES[problem.type] || "查看题面"
      const dotClass = outcome === "correct" ? "pass" : outcome === "wrong" ? "fail" : ""
      return `<li class="exam-problem-row"><a class="exam-problem" href="${href}">
        <span class="exam-problem-label">${escapeHtml(problem.label)}</span>
        <strong>${escapeHtml(problem.title)} <small>${escapeHtml(subjectName(problem))} · ${escapeHtml(chapterName(problem))}</small></strong>
        <span class="exam-problem-score">${problem.score == null ? "" : escapeHtml(problem.score) + " 分"}</span>
        <span class="exam-problem-status"><i class="${dotClass}" aria-hidden="true"></i>${displayStatus}</span>
      </a><button class="btn problem-delete" data-delete-problem="${escapeHtml(problem.id)}"
        aria-label="在本机隐藏 ${escapeHtml(problem.label)} ${escapeHtml(problem.title)}">隐藏</button></li>`
    }).join("")}</ul></section>`).join("")

  } catch (e) {
    $("page-status").textContent = "读取题目列表失败：" + e.message
  }
}



$("page-body").addEventListener("click", event => {
  const resetButton = event.target.closest("[data-reset-url]")
  if (resetButton) {
    confirmSubjectReset(activeSubject, resetButton.dataset.resetUrl)
    return
  }
  const favoriteButton = event.target.closest("[data-remove-favorite]")
  if (favoriteButton) {
    const id = favoriteButton.dataset.removeFavorite
    const saved = favoriteEntries[id]?.payload
    if (saved && setFavorite(id, false, saved.title, saved.label)) void loadFavorites()
    return
  }
  const button = event.target.closest("[data-delete-problem]")
  if (!button) return
  const row = button.closest(".exam-problem-row")
  const label = row.querySelector(".exam-problem-label").textContent
  const title = row.querySelector("strong").textContent
  modal("在本机隐藏题目？", `
    <p>${escapeHtml(label)} · ${escapeHtml(title)}</p>
    <p>确认后，此题将在当前浏览器的题库中隐藏。</p>
    <p id="delete-problem-error" role="alert" hidden></p>
    <div class="modal-actions">
      <button class="btn" id="btn-cancel-delete">取消</button>
      <button class="btn btn-danger-solid" id="btn-confirm-delete">确认隐藏</button>
    </div>`)
  const cancel = $("btn-cancel-delete")
  const confirm = $("btn-confirm-delete")
  const error = $("delete-problem-error")
  cancel.focus()
  cancel.onclick = () => {
    $("modal").hidden = true
    button.focus()
  }
  confirm.onclick = async () => {
    confirm.disabled = true
    cancel.disabled = true
    error.hidden = true
    try {
      await api("DELETE", `/api/problem-sets/${PSID}/exam-problems/${encodeURIComponent(button.dataset.deleteProblem)}`)
      if (confirm.isConnected) $("modal").hidden = true
      await loadProblems()
      toast("题目已删除")
    } catch (e) {
      error.textContent = e.status === 501
        ? "当前页面连接的是旧版 mock 服务。请打开新版预览，或重启当前 mock 服务后刷新页面。"
        : "删除失败：" + e.message
      error.hidden = false
    } finally {
      confirm.disabled = false
      cancel.disabled = false
    }
  }
})

function confirmSubjectReset(subject, replayUrl) {
  const operationId = crypto.randomUUID()
  modal("清空本科目记录并重刷？", `
    <p>「${escapeHtml(subject)}」的作答和错题记录会存入「重刷历史」，当前进度将归零。</p>
    <p>收藏及其他科目的记录会保留。</p>
    <p id="reset-subject-error" role="alert" hidden></p>
    <div class="modal-actions">
      <button id="reset-subject-cancel" class="btn" type="button">取消</button>
      <button id="reset-subject-confirm" class="btn btn-danger-solid" type="button">确认清空并重刷</button>
    </div>`)
  const confirm = $("reset-subject-confirm")
  const cancel = $("reset-subject-cancel")
  const close = $("modal-close")
  const error = $("reset-subject-error")
  cancel.onclick = closeModal
  cancel.focus()
  confirm.onclick = async () => {
    for (const control of [confirm, cancel, close]) control.disabled = true
    error.hidden = true
    confirm.textContent = "正在归档并清空…"
    try {
      const questions = (await getPracticeProblems({ includeHidden: true }))
        .filter(problem => subjectName(problem) === subject)
        .map(({ id, title, label }) => ({ id, title, label }))
      await resetSubjectRecords(subject, questions, operationId)
      try { sessionStorage.removeItem(replayKey(subject)) } catch {}
      location.assign(replayUrl)
    } catch (failure) {
      error.textContent = failure.message
      error.hidden = false
      confirm.textContent = "重试清空并重刷"
      for (const control of [confirm, cancel, close]) control.disabled = false
    }
  }
}

function openBankImport(shared) {
  modal(shared ? "发布共享题目" : "导入到本机", `
    <form id="import-problems-form" class="import-form">
      <label for="import-problems-files">选择题库 JSON</label>
      <input id="import-problems-files" type="file" accept=".json,application/json" multiple required>
      <label>默认学科<input name="subject" maxlength="60" placeholder="如 数据库"></label>
      <label>默认章节<input name="chapter" maxlength="100" placeholder="如 SQL 查询"></label>
      <p>支持 PTA 导出或含 <code>questions</code> 数组的 JSON。题目未指定学科和章节时，使用此处填写的值。${shared ? "发布后所有启用账号可见。" : "本机题库只在当前浏览器显示。"}</p>
      <p id="import-problems-error" role="alert" hidden></p>
      <div class="modal-actions">
        <button class="btn primary" id="btn-import-confirm" type="submit">${shared ? "发布" : "导入"}</button>
      </div>
    </form>`)
  const form = $("import-problems-form")
  const input = $("import-problems-files")
  const confirm = $("btn-import-confirm")
  const error = $("import-problems-error")
  input.focus()
  form.onsubmit = async event => {
    event.preventDefault()
    confirm.disabled = true
    input.disabled = true
    error.hidden = true
    try {
      const files = [...input.files]
      if (files.reduce((total, file) => total + file.size, 0) > 5 * 1024 * 1024) {
        throw new Error("所选文件合计不能超过 5 MiB")
      }
      const items = []
      for (const file of files) {
        let parsed
        try {
          const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())
          parsed = JSON.parse(text)
        } catch {
          throw new Error(`${file.name} 无法读取为 JSON`)
        }
        if (Array.isArray(parsed?.questions)) {
          if (!parsed.questions.length) throw new Error(`${file.name} 没有题目`)
          items.push(...parsed.questions)
          continue
        }
        if (!parsed?.meta || typeof parsed.meta !== "object" || Array.isArray(parsed.meta)
            || !Number.isInteger(parsed.count) || !Array.isArray(parsed.items)) {
          throw new Error(`${file.name} 需要使用 PTA 导出格式（meta、count、items）`)
        }
        if (parsed.count !== parsed.items.length) {
          throw new Error(`${file.name} 的 count 与 items 中的题目数不一致`)
        }
        if (!parsed.items.length || parsed.items.some(item =>
          typeof item?.pid !== "string" || typeof item.stem !== "string"
        )) {
          throw new Error(`${file.name} 须包含带 pid 和 stem 的题目`)
        }
        if (items.length + parsed.items.length > 100) {
          throw new Error("每批最多导入 100 道题")
        }
        const sourceType = typeof parsed.meta.title === "string"
          ? parsed.meta.title.split(" - ", 1)[0] : ""
        for (const item of parsed.items) items.push({ ...item, sourceType })
      }
      if (!items.length || items.length > 100) throw new Error("每批须有 1–100 道题")
      const defaults = {
        subject: form.elements.namedItem("subject").value.trim(),
        chapter: form.elements.namedItem("chapter").value.trim(),
      }
      const { imported, total } = await api("POST", `/api/problem-sets/${PSID}/${shared ? "publish-problems" : "import-problems"}`, { items, defaults })
      if (form.isConnected) $("modal").hidden = true
      await loadProblems()
      toast(shared ? `已发布 ${imported} 道共享题` : `已导入 ${imported} 道题，题库共 ${total} 道`, 4500)
    } catch (e) {
      error.textContent = e.message
      error.hidden = false
    } finally {
      confirm.disabled = false
      input.disabled = false
    }
  }
}
$("btn-import-problems").onclick = () => openBankImport(false)
$("btn-publish-problems").onclick = () => openBankImport(true)

let reviewRequest = 0
let reviewListeners
let extraPrefetch = Promise.resolve()

function prefetchReviewQuestions([next, ...later], stillCurrent) {
  const nextReady = next?.shared ? prefetchSharedQuestion(next.id) : true
  const sharedLater = later.filter(question => question.shared)
  if (!sharedLater.length) return

  extraPrefetch = extraPrefetch.then(async () => {
    if (!stillCurrent() || !(await nextReady)) return
    for (const question of sharedLater) {
      await new Promise(resolve => {
        if (window.requestIdleCallback) window.requestIdleCallback(resolve, { timeout: 1000 })
        else window.setTimeout(resolve, 120)
      })
      const connection = navigator.connection
      if (!stillCurrent() || document.hidden || connection?.saveData ||
          ["slow-2g", "2g"].includes(connection?.effectiveType)) return
      await prefetchSharedQuestion(question.id)
    }
  })
}

function initReviewNavigation() {
  const body = $("page-body")
  body.addEventListener("click", event => {
    const link = event.target.closest("a[data-review-id]")
    if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey ||
        event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    if (link.getAttribute("aria-current") === "step") return
    void loadReviewProblem(link.dataset.reviewId, { href: link.href })
  })
  window.addEventListener("popstate", () => {
    const id = new URLSearchParams(location.search).get("problemSetProblemId")
    void loadReviewProblem(id, { historyChanged: true })
  })
  window.setInterval(() => { void recheckPracticeAccess() }, 30000)
  document.addEventListener("visibilitychange", () => { void recheckPracticeAccess() })
  return loadReviewProblem(requestedProblemId)
}

async function loadReviewProblem(id, { href, historyChanged } = {}) {
  const request = ++reviewRequest
  $("exam-app").classList.add("practice-quiz")
  $("page-status").textContent = "正在加载题目…"
  try {
    if (!/^[0-9]{1,32}$/.test(id)) throw Object.assign(new Error("无效题目编号"), { status: 404 })
    const catalog = cachedSharedQuestions().length ? getPracticeProblems()
      : refreshSharedQuestions().catch(() => {}).then(() => getPracticeProblems())
    const [{ problemSetProblem: problem }, allProblems] = await Promise.all([
      api("GET", `/api/problem-sets/${PSID}/exam-problems/${id}`),
      catalog,
    ])
    if (request !== reviewRequest || !canUseSite()) return
    reviewListeners?.abort()
    reviewListeners = new AbortController()
    const { signal } = reviewListeners
    const subject = subjectName(problem)
    if (subject !== activeSubject) {
      rememberSubject(subject)
      showCurrentSubject(subject)
      if ($("search-open").hidden) initSearch()
    }
    const reviewLink = item => practiceLink(item, practiceScope, practiceKeyword, subject)
    const isMultiple = problem.type === "MULTIPLE_CHOICE"
    const isChoice = ["SINGLE_CHOICE", "TRUE_FALSE", "MULTIPLE_CHOICE"].includes(problem.type)
    const isSubjective = problem.type === "COMPREHENSIVE"
    const submitLabel = isSubjective ? "保存作答" : "确认"
    const blanks = problem.blankAnswers || []
    const blankCount = blanks.length || (problem.type === "PROGRAM_FILL_IN" ? problem.blankCount || 0 : 0)
    const canAnswer = isSubjective || isChoice || blankCount > 0
    const blankMarkerCount = ((problem.blocks?.map(b => b.text || "").join("\n")) || problem.content || "")
      .match(/【空\s*\d+】|_{2,}\s*\d+\s*_{2,}/g)?.length || 0
    const inlineFill = !isChoice && blankCount > 0 && blankMarkerCount === blankCount
    const typeLabel = PRACTICE_TYPES[problem.type] || problem.typeLabel || "题目"
    const back = practiceScope === "subject" ? [subjectUrl(subject), "返回学科题集"]
      : practiceScope === "favorites" ? ["/?page=favorites", "返回收藏"]
      : practiceScope === "browse" ? [searchUrl(practiceKeyword), "返回搜索"] : ["/", "返回首页"]
    $("page-title").textContent = `${problem.label} ${typeLabel}`
    document.title = $("page-title").textContent + " · PTA 刷题"
    $("page-status").textContent = ""
    $("page-body").innerHTML = `<section id="review-answer-progress" class="answer-progress" aria-live="polite"></section>
    <section class="practice-card review-card">
      <header class="practice-question-meta"><strong id="review-position"></strong>
        ${isReplay ? '<span class="practice-chip type">重刷</span>' : ""}
        <span class="practice-chip type">${escapeHtml(typeLabel)}</span>
        ${problem.score == null ? "" : `<span class="practice-score-pill">${escapeHtml(problem.score)} 分</span>`}
        <span class="practice-label-pill">${escapeHtml(problem.label)}</span>
        ${problem.chapter ? `<span class="practice-chapter-pill">${escapeHtml(subjectName(problem))} · ${escapeHtml(problem.chapter)}</span>` : ""}
        <button id="toggle-favorite" class="btn favorite-toggle" type="button" aria-pressed="false">收藏题目</button>
      </header>
      ${canAnswer ? `<form id="review-answer">` : ""}
      ${problem.blocks?.length ? `<div class="review-stem">${renderQuestionBlocks(problem.blocks, inlineFill ? blanks : null)}</div>`
        : inlineFill ? `<div class="review-stem"><pre class="question-code">${renderInlineBlanks(problem.content, blanks, { index: 0 })}</pre></div>`
        : `<p class="review-stem">${escapeHtml(problem.content)}</p>`}
      ${canAnswer ? `
        ${isChoice ? `<fieldset><legend class="visually-hidden">${isMultiple ? "可选择多项" : "请选择一项"}</legend>
          ${problem.options.map(({ value, text }) => `<label class="practice-option">
            <input type="${isMultiple ? "checkbox" : "radio"}" name="answer" value="${escapeHtml(value)}" ${isMultiple ? "" : "required"}>
            <b>${escapeHtml(value)}</b><span>${escapeHtml(text)}</span>
          </label>`).join("")}
        </fieldset>` : isSubjective ? `<label class="written-answer">我的作答
          <textarea name="answer" rows="6" placeholder="填写答案或分析过程" required></textarea>
        </label>` : inlineFill ? "" : `<div class="fill-practice-inputs">${Array.from({ length: blankCount }, (_, i) => `<label>
          第 ${i + 1} 空 <input type="text" name="answer" autocomplete="off" spellcheck="false" required>
        </label>`).join("")}</div>`}
        <button class="btn primary review-inline-submit" type="submit">${submitLabel}</button>
        <p id="review-result" class="practice-feedback" role="status" hidden></p>
      </form>` : `
        ${problem.options?.length ? `<ul>${problem.options.map(({ value, text }) =>
          `<li>${escapeHtml(value)}. ${escapeHtml(text)}</li>`).join("")}</ul>` : ""}
        <p class="review-note">此题可查看导出的题面与选项。</p>`}
      ${renderAnswerDetails(problem)}
    </section>
    <nav id="review-navigation" class="practice-card review-nav" aria-label="答题操作"></nav>`

    const progress = $("review-answer-progress")
    const replayAnswers = isReplay ? readReplayAnswers(subject) : undefined
    let questionList, problems, index
    let navigationVersion = 0
    const showProgress = () => renderAnswerProgress(progress, problems, index, reviewLink, replayAnswers)
    function setNavigation(list) {
      questionList = list
      const inSubject = list.filter(item => subjectName(item) === subject)
      if (!inSubject.some(item => item.id === id)) inSubject.push(problem)
      problems = practiceGroup(inSubject, id)
      index = problems.findIndex(item => item.id === id)
      const previous = problems[index - 1]
      const next = problems[index + 1]
      const nextControl = next ? `<a class="btn primary review-nav-next" data-review-id="${next.id}" href="${reviewLink(next)}">下一题 →</a>`
        : isReplay ? '<a class="btn review-nav-next" href="/">结束重刷</a>'
        : '<button class="btn review-nav-next" type="button" disabled>下一题 →</button>'
      $("review-position").textContent = `第 ${index + 1} 题`
      $("review-navigation").innerHTML = `
        <a class="btn review-nav-home" href="${escapeHtml(back[0])}">${back[1]}</a>
        <div class="review-controls">
          ${previous ? `<a class="btn review-nav-prev" data-review-id="${previous.id}" href="${reviewLink(previous)}">← 上一题</a>` : '<button class="btn review-nav-prev" type="button" disabled>← 上一题</button>'}
          ${canAnswer ? `<button class="btn primary review-mobile-submit" type="submit" form="review-answer">${submitLabel}</button>` : ""}
          ${nextControl}
        </div>`
      showProgress()
      const version = ++navigationVersion
      if (request === reviewRequest) {
        prefetchReviewQuestions(problems.slice(index + 1, index + 6),
          () => request === reviewRequest && version === navigationVersion && !signal.aborted)
      }
    }
    setNavigation(allProblems)
    window.addEventListener("shared-bank-updated", async () => {
      try {
        const updated = await getPracticeProblems()
        if (!signal.aborted) setNavigation(updated)
      } catch {}
    }, { signal })
    const favoriteButton = $("toggle-favorite")
    function updateFavoriteButton() {
      const saved = isFavorite(problem.id)
      favoriteButton.setAttribute("aria-pressed", String(saved))
      favoriteButton.textContent = saved ? "★ 已收藏" : "☆ 收藏题目"
    }
    updateFavoriteButton()
    favoriteButton.onclick = () => {
      const saved = !isFavorite(problem.id)
      if (setFavorite(problem.id, saved, problem.title, problem.label)) {
        updateFavoriteButton()
        toast(saved ? "已收藏题目" : "已取消收藏")
      }
    }
    window.addEventListener("practice-records-updated", ({ detail }) => {
      if (detail.includes("favorite:" + problem.id)) updateFavoriteButton()
      const answersChanged = detail.some(key => key.startsWith("answer:"))
      if ((practiceScope === "wrong" && answersChanged) ||
          (practiceScope === "favorites" && detail.some(key => key.startsWith("favorite:")))) {
        setNavigation(questionList)
      } else if (!isReplay && answersChanged) showProgress()
    }, { signal })
    const explanation = $("page-body").querySelector(".question-explanation")
    explanation?.addEventListener("toggle", openExplanationBlocks, { signal })
    if (canAnswer) {
      const form = $("review-answer")
      const expected = isSubjective ? [] : isChoice ? problem.answerKeys || (problem.correctAnswer ? [problem.correctAnswer] : []) : blanks
      const written = isSubjective ? form.elements.namedItem("answer") : null
      const inputs = [...form.querySelectorAll("input")]
      const markAnswer = answer => {
        const values = Array.isArray(answer) ? answer : [answer]
        const result = $("review-result")
        result.hidden = false
        if (written) {
          written.value = values[0]
          result.textContent = explanation ? "已保存作答，可对照参考答案与解析。" : "已保存作答。"
          return ""
        }
        const normalizeBlank = value => value.replace(/\s+/g, "")
        const match = isChoice ? values.length === expected.length && values.every(value => expected.includes(value))
          : expected.every((value, i) => normalizeBlank(value) === normalizeBlank(values[i] || ""))
        const outcome = !expected.length ? "" : match ? "correct" : "wrong"
        inputs.forEach((input, i) => {
          const label = input.closest("label")
          if (isChoice) {
            input.checked = values.includes(input.value)
            label.classList.toggle("correct", expected.includes(input.value))
            label.classList.toggle("wrong", !!outcome && input.checked && !expected.includes(input.value))
          } else {
            input.value = values[i] || ""
            const blankMatches = !!outcome && normalizeBlank(expected[i]) === normalizeBlank(input.value)
            ;(label || input).classList.toggle("correct", blankMatches)
            ;(label || input).classList.toggle("wrong", !!outcome && !blankMatches)
          }
        })
        result.className = `practice-feedback ${outcome}`
        result.textContent = !expected.length ? (problem.referenceAnswer ? "请查看参考答案与解析。" : "原导出没有提供参考答案。")
          : outcome === "correct" ? "回答正确" : `回答错误，参考答案为 ${expected.join("、")}。`
        return outcome
      }
      const restoreAnswer = isSubjective || (practiceScope !== "wrong" && practiceScope !== "favorites")
      const previousAnswer = (replayAnswers ?? practiceAnswers)[problem.id]?.answer
      if (previousAnswer && restoreAnswer) markAnswer(previousAnswer)
      let edited = false
      form.addEventListener("input", () => {
        edited = true
        if (written) $("review-result").hidden = true
      })
      window.addEventListener("practice-records-updated", ({ detail }) => {
        const saved = practiceAnswers[problem.id]?.answer
        if (!isReplay && saved && !edited && restoreAnswer && detail.includes("answer:" + problem.id)) markAnswer(saved)
      }, { signal })
      form.onsubmit = event => {
        event.preventDefault()
        const values = new FormData(form).getAll("answer")
        if (!values.length) {
          toast("请至少选择一项")
          return
        }
        const answer = written ? written.value : isChoice && !isMultiple ? values[0] : values
        if (written && !answer.trim()) {
          toast("请输入作答内容")
          written.focus()
          return
        }
        if (written && !savePracticeAnswer(problem, answer, "")) return
        const outcome = markAnswer(answer)
        if (explanation) explanation.open = true
        if (!written) savePracticeAnswer(problem, answer, outcome)
        if (replayAnswers) {
          replayAnswers[problem.id] = { answer, outcome }
          try { sessionStorage.setItem(replayKey(subject), JSON.stringify(replayAnswers)) }
          catch { toast("本轮进度无法保存在此浏览器") }
        }
        showProgress()
        if (matchMedia("(max-width: 640px)").matches) $("review-result").scrollIntoView({ block: "nearest" })
      }
    }
    if (href) history.pushState(null, "", href)
    if (href || historyChanged) {
      const heading = $("page-title")
      heading.tabIndex = -1
      heading.focus({ preventScroll: true })
      $("page-view").scrollTop = 0
      window.scrollTo({ top: 0, behavior: "instant" })
    }
  } catch (e) {
    if (request !== reviewRequest) return
    if (historyChanged) {
      reviewListeners?.abort()
      $("page-title").textContent = "练习"
      document.title = "练习 · PTA 刷题"
      $("page-body").replaceChildren()
    }
    $("page-status").textContent = "读取题目失败：" + (e.status === 404 ? "题目已下架或不存在" : e.message)
  }
}

const MOCK_EXAM_PLANS = {
  MySQL: [
    ["TRUE_FALSE", "判断题", 10, 1],
    ["SINGLE_CHOICE", "单项选择题", 10, 2],
    ["PROGRAM_FILL_IN", "填空题", 2, 5],
    ["COMPREHENSIVE", "主观题", 3],
  ],
  Java: [
    ["TRUE_FALSE", "判断题", 20],
    ["SINGLE_CHOICE", "单项选择题", 20],
    ["PROGRAM_FILL_IN", "程序填空题", 2],
  ],
  "前端技术": [
    ["SINGLE_CHOICE", "单项选择题", 30],
    ["MULTIPLE_CHOICE", "多项选择题", 20],
    ["TRUE_FALSE", "判断题", 20],
    ["PROGRAM_FILL_IN", "程序填空题", 3],
  ],
}
const mysqlSubjectivePoints = { "er-model": 10, transaction: 5, cascade: 5 }
const mysqlTopicNames = { procedure: "存储过程", trigger: "触发器", "er-model": "E-R 图与逻辑模型", transaction: "事务", cascade: "级联" }
const mockExamUrl = subject => "/?" + new URLSearchParams({ page: "mock-exam", subject })
const shuffle = items => {
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}
const examAnswerValid = problem => problem.type === "PROGRAM_FILL_IN"
  ? (problem.blankAnswers || []).length > 0
  : (problem.answerKeys || []).length > 0

async function drawExamSections(subject, plan) {
  const drawn = await drawPracticeMockExam(subject)
  if (drawn) {
    const matching = drawn.filter(problem => problem.subject === subject)
    if (subject === "MySQL") {
      const topics = ["procedure", "trigger", "er-model", "transaction", "cascade"]
      if (topics.some(topic => matching.filter(problem => problem.examTopic === topic).length !== 1)) {
        throw new Error("MySQL 模拟卷的专题题库不足")
      }
    }
    return plan.map(([type]) => matching.filter(problem => problem.type === type))
  }
  if (subject === "MySQL") throw new Error("MySQL 模拟卷暂时无法组卷")

  // Older databases can still assemble a paper through the shared catalog.
  try {
    await refreshSharedQuestions()
  } catch (error) {
    if (!cachedSharedQuestions().some(problem => problem.subject === subject)) throw error
  }
  const catalog = (await getPracticeProblems()).filter(problem => subjectName(problem) === subject)
  return Promise.all(plan.map(async ([type, , count]) => {
    const pool = shuffle(catalog.filter(problem => problem.type === type))
    const picked = []
    let cursor = 0
    while (picked.length < count && cursor < pool.length) {
      const batch = pool.slice(cursor, cursor + (count - picked.length) + 5)
      cursor += batch.length
      const details = await getExamQuestions(batch.map(problem => problem.id))
      picked.push(...details.filter(examAnswerValid).slice(0, count - picked.length))
    }
    return picked
  }))
}

function loadExamImages(form) {
  const cards = [...form.querySelectorAll("[data-exam-id]")].filter(card => card.querySelector("[data-exam-image]"))
  if (!cards.length) return
  const observer = typeof IntersectionObserver === "function"
    ? new IntersectionObserver(items => {
      for (const { isIntersecting, target } of items) {
        if (!isIntersecting) continue
        observer.unobserve(target)
        target.querySelector("[data-exam-image] button")?.click()
      }
    }, { root: $("page-view"), rootMargin: "240px" }) : null
  for (const card of cards) {
    const slots = [...card.querySelectorAll("[data-exam-image]")]
    const load = async () => {
      observer?.unobserve(card)
      const buttons = slots.map(slot => slot.querySelector("button")).filter(Boolean)
      if (!buttons.length || buttons.some(button => button.disabled)) return
      for (const button of buttons) {
        button.disabled = true
        button.textContent = "正在加载题图…"
      }
      try {
        const blocks = await getExamQuestionBlocks(card.dataset.examId)
        for (const slot of slots) {
          if (!slot.querySelector("button")) continue
          const image = blocks[Number(slot.dataset.examImage)]
          if (image?.kind !== "image" || image.deferred) throw new Error("题图不可用")
          const markup = renderQuestionBlocks([image])
          if (!markup) throw new Error("题图不可用")
          slot.innerHTML = markup
        }
      } catch {
        for (const button of buttons) {
          button.disabled = false
          button.textContent = "重试加载题图"
        }
      }
    }
    for (const slot of slots) slot.querySelector("button").onclick = load
    observer?.observe(card)
  }
}

function renderMockExamQuestion(problem, number, points) {
  const blanks = problem.blankAnswers || []
  const markerCount = (problem.blocks?.map(block => block.text || "").join("\n") || problem.content || "")
    .match(/【空\s*\d+】|_{2,}\s*\d+\s*_{2,}/g)?.length || 0
  const isFill = problem.type === "PROGRAM_FILL_IN"
  const isSubjective = problem.type === "COMPREHENSIVE"
  const stemText = text => isSubjective && points ? text.replace(/[（(]\s*\d+\s*分\s*[）)]/g, "") : text
  const stemBlocks = problem.blocks?.map(block => block.kind === "text" ? { ...block, text: stemText(block.text) } : block)
  const inlineFill = isFill && markerCount === blanks.length
  const name = "q-" + problem.id
  return `<section class="practice-card mock-exam-question" id="exam-question-${problem.id}" data-exam-id="${problem.id}">
    <header class="mock-exam-question-top">
      <h3 tabindex="-1">第 ${number} 题</h3>
      ${problem.chapter ? `<span class="mock-exam-question-chapter">${escapeHtml(mysqlTopicNames[problem.examTopic] || problem.chapter)}${points ? ` · ${points} 分` : ""}</span>` : ""}
      <span class="mock-exam-question-state" hidden></span>
    </header>
    ${stemBlocks?.length ? `<div class="review-stem">${renderQuestionBlocks(stemBlocks, inlineFill ? blanks : null, name)}</div>`
      : inlineFill ? `<div class="review-stem"><pre class="question-code">${renderInlineBlanks(problem.content, blanks, { index: 0 }, name)}</pre></div>`
      : `<p class="review-stem">${escapeHtml(stemText(problem.content))}</p>`}
    ${isSubjective ? `<label class="written-answer">作答<textarea name="${name}" rows="5" placeholder="填写答案或分析过程"></textarea></label>` : isFill
      ? (inlineFill ? "" : `<div class="fill-practice-inputs">${blanks.map((_, i) => `<label>第 ${i + 1} 空 <input type="text" name="${name}" autocomplete="off" spellcheck="false"></label>`).join("")}</div>`)
      : `<fieldset><legend class="visually-hidden">${problem.type === "MULTIPLE_CHOICE" ? "可选择多项" : "请选择一项"}</legend>
        ${problem.options.map(({ value, text }) => `<label class="mock-exam-option">
          <input type="${problem.type === "MULTIPLE_CHOICE" ? "checkbox" : "radio"}" name="${name}" value="${escapeHtml(value)}">
          <b>${escapeHtml(value)}</b><span>${escapeHtml(text)}</span></label>`).join("")}
        </fieldset>`}
    <p class="mock-exam-reference" hidden></p>
    ${renderAnswerDetails(problem, true)}
  </section>`
}

async function loadMockExam(subject) {
  const body = $("page-body")
  const status = $("page-status")
  status.textContent = "正在加载题库并组卷…"
  body.replaceChildren()
  try {
    const plan = MOCK_EXAM_PLANS[subject]
    const drawn = await drawExamSections(subject, plan)
    if (!canUseSite()) return
    const weighted = subject === "MySQL"
    let number = 0
    const sections = plan.map(([, title, count, fixedPoints], i) => {
      const problems = drawn[i]
      if (problems.length !== count) throw new Error(`${title}需要 ${count} 道题，实际抽到 ${problems.length} 道`)
      const picked = problems.map(problem => ({
        problem, number: ++number, points: weighted ? fixedPoints ?? mysqlSubjectivePoints[problem.examTopic] : 1,
      }))
      return { title, picked, maxPoints: picked.reduce((sum, item) => sum + item.points, 0) }
    })
    const total = number
    const maxScore = sections.reduce((sum, section) => sum + section.maxPoints, 0)
    status.textContent = ""
    body.innerHTML = `
      <form id="mock-exam" class="mock-exam-layout" novalidate>
        <header class="practice-card mock-exam-head">
          <h2>${escapeHtml(subject)}</h2>
          <ul class="mock-exam-types">
            ${sections.map(({ title, picked, maxPoints }) => `<li>${title} <strong>${picked.length} 题${weighted ? ` · ${maxPoints} 分` : ""}</strong></li>`).join("")}
          </ul>
          <section id="mock-exam-result" class="mock-exam-result" tabindex="-1" aria-labelledby="mock-exam-result-title" hidden></section>
        </header>
        <aside class="practice-card mock-exam-sidebar" aria-label="试卷进度">
          <div class="mock-exam-bar">
            <div class="mock-exam-progress">
              <span id="mock-exam-progress">已答 0 / ${total}</span>
              <progress id="mock-exam-progress-bar" aria-labelledby="mock-exam-progress" value="0" max="${total}"></progress>
            </div>
            <div class="mock-exam-clock"><span>用时</span><time id="mock-exam-timer">00:00</time></div>
            <button class="btn primary" type="submit">交卷</button>
          </div>
          <details id="mock-exam-map" class="mock-exam-map" ${matchMedia("(min-width: 1080px)").matches ? "open" : ""}>
            <summary>题号导航</summary>
            <div id="mock-exam-legend" class="mock-exam-legend">
              <span data-state="complete">已作答</span><span data-state="partial">部分作答</span><span data-state="empty">未作答</span>
            </div>
            <div class="mock-exam-map-sections">
              ${sections.map(({ title, picked }) => `<div class="mock-exam-map-group">
                <h3>${title}</h3>
                <div class="mock-exam-map-grid">${picked.map(({ problem, number }) =>
                  `<button type="button" data-exam-jump="${problem.id}" data-state="empty" aria-label="第 ${number} 题，未作答">${number}</button>`).join("")}</div>
              </div>`).join("")}
            </div>
          </details>
        </aside>
        <div class="mock-exam-main">
          ${sections.map(({ title, picked, maxPoints }) => `<section class="mock-exam-section">
            <h2>${title}<span>${picked.length} 题${weighted ? ` · ${maxPoints} 分` : ""}</span></h2>
            ${picked.map(({ problem, number, points }) => renderMockExamQuestion(problem, number, weighted ? points : 0)).join("")}
          </section>`).join("")}
          <footer class="practice-card mock-exam-foot">
            <button class="btn primary" type="submit">交卷</button>
            <a class="btn" href="${mockExamUrl(subject)}">重新组卷</a>
            <a class="btn" href="/">返回首页</a>
          </footer>
        </div>
      </form>`
    const form = $("mock-exam")
    loadExamImages(form)
    form.querySelectorAll(".question-explanation").forEach(details => details.addEventListener("toggle", openExplanationBlocks))
    const entries = new Map(sections.flatMap(section => section.picked.map(({ problem, number, points }) => {
      const card = $("exam-question-" + problem.id)
      return [problem.id, {
        problem, number, points, card,
        marker: form.querySelector(`[data-exam-jump="${problem.id}"]`),
        inputs: [...card.querySelectorAll("input, textarea")],
        isFill: problem.type === "PROGRAM_FILL_IN",
        isSubjective: problem.type === "COMPREHENSIVE",
      }]
    })))
    const startedAt = Date.now()
    function updateTimer() {
      const seconds = Math.floor((Date.now() - startedAt) / 1000)
      $("mock-exam-timer").textContent = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`
    }
    const timer = setInterval(updateTimer, 1000)
    const stateLabels = { empty: "未作答", partial: "部分作答", complete: "已作答", correct: "答对", wrong: "答错", review: "待自评", reviewed: "已自评" }
    function markQuestion(entry, state) {
      entry.marker.dataset.state = state
      entry.marker.setAttribute("aria-label", `第 ${entry.number} 题，${stateLabels[state]}`)
    }
    function readAnswer(entry) {
      const values = entry.inputs.filter(input => entry.isFill || entry.isSubjective || input.checked).map(input => input.value)
      const attempted = values.some(value => value.trim())
      const complete = attempted && (!entry.isFill || values.every(value => value.trim()))
      return { values, attempted, complete }
    }
    let completed = 0
    form.addEventListener("input", event => {
      const id = event.target.closest("[data-exam-id]")?.dataset.examId
      const entry = entries.get(id)
      if (!entry) return
      const { attempted, complete } = readAnswer(entry)
      completed += Number(complete) - Number(entry.marker.dataset.state === "complete")
      markQuestion(entry, complete ? "complete" : attempted ? "partial" : "empty")
      $("mock-exam-progress").textContent = `已答 ${completed} / ${total}`
      $("mock-exam-progress-bar").value = completed
    })
    $("mock-exam-map").addEventListener("click", event => {
      const id = event.target.closest("[data-exam-jump]")?.dataset.examJump
      if (!id) return
      if (!matchMedia("(min-width: 1080px)").matches) $("mock-exam-map").open = false
      const { card } = entries.get(id)
      card.querySelector("h3").focus({ preventScroll: true })
      card.scrollIntoView({ block: "start" })
    })
    let submitted = false
    form.onsubmit = event => {
      event.preventDefault()
      if (submitted) return
      const answers = new Map([...entries].map(([id, entry]) => [id, readAnswer(entry)]))
      const unfinished = [...answers.values()].filter(answer => !answer.complete).length
      if (unfinished && !confirm(`还有 ${unfinished} 题未填完整，确定交卷吗？`)) return
      submitted = true
      clearInterval(timer)
      updateTimer()

      const normalizeBlank = value => value.replace(/\s+/g, "")
      let correctTotal = 0
      let wrongTotal = 0
      let unanswered = 0
      const pending = []
      const sectionScores = sections.map(({ title, picked, maxPoints }) => {
        let correct = 0
        let points = 0
        for (const { problem, number, points: questionPoints } of picked) {
          const entry = entries.get(problem.id)
          const { card, inputs, isFill, isSubjective } = entry
          const { values, attempted } = answers.get(problem.id)
          if (!attempted) unanswered++
          if (isSubjective) {
            const outcome = attempted ? "review" : "empty"
            if (attempted) pending.push({ problem, number, points: questionPoints })
            card.dataset.state = outcome
            markQuestion(entry, outcome)
            const badge = card.querySelector(".mock-exam-question-state")
            badge.textContent = stateLabels[outcome]
            badge.hidden = false
            card.querySelector(".question-explanation").hidden = false
            inputs.forEach(input => { input.readOnly = true })
            continue
          }
          const expected = isFill ? problem.blankAnswers : problem.answerKeys
          const matches = isFill
            ? expected.every((value, i) => normalizeBlank(value) === normalizeBlank(values[i] || ""))
            : values.length === expected.length && values.every(value => expected.includes(value))
          const outcome = !attempted ? "empty" : matches ? "correct" : "wrong"
          if (outcome === "correct") {
            correct++
            points += questionPoints
          }
          if (outcome === "wrong") wrongTotal++
          card.dataset.state = outcome
          markQuestion(entry, outcome)
          const badge = card.querySelector(".mock-exam-question-state")
          badge.textContent = stateLabels[outcome]
          badge.hidden = false
          if (outcome !== "correct") {
            const reference = card.querySelector(".mock-exam-reference")
            reference.textContent = `参考答案　${expected.join("、")}`
            reference.hidden = false
          }
          const explanation = card.querySelector(".question-explanation")
          if (explanation) explanation.hidden = false
          inputs.forEach((input, index) => {
            if (isFill && attempted) {
              const highlight = input.closest("label") || input
              const filled = Boolean(input.value.trim())
              const correctBlank = filled && normalizeBlank(expected[index] || "") === normalizeBlank(input.value)
              highlight.classList.toggle("correct", correctBlank)
              highlight.classList.toggle("wrong", filled && !correctBlank)
              highlight.classList.toggle("mock-exam-blank-empty", !filled)
            } else if (attempted) {
              const label = input.closest("label")
              const correctOption = expected.includes(input.value)
              label.classList.toggle("correct", correctOption)
              label.classList.toggle("wrong", input.checked && !correctOption)
            }
            input.disabled = true
          })
          if (attempted) {
            const answer = isFill || problem.type === "MULTIPLE_CHOICE" ? values : values[0]
            savePracticeAnswer(problem, answer, outcome)
          }
        }
        correctTotal += correct
        return weighted ? { title, correct, total: picked.length, points, maxPoints } : { title, correct, total: picked.length }
      })
      const examId = String(Date.now())
      const record = {
        subject, correct: correctTotal, wrong: wrongTotal, unanswered, total,
        percent: percent(correctTotal, total), sections: sectionScores,
        usedSeconds: Math.floor((Date.now() - startedAt) / 1000),
      }
      if (weighted) {
        record.objectiveScore = sectionScores.reduce((sum, section) => sum + section.points, 0)
        record.objectiveMax = maxScore - sectionScores.at(-1).maxPoints
        record.maxScore = maxScore
        record.score = record.objectiveScore
        record.subjectivePending = pending.length > 0
      }
      const persist = () => {
        try {
          saveAccountRecord("exam", examId, record)
          return true
        } catch {
          toast("考试记录未保存，浏览器存储不可用")
          return false
        }
      }
      persist()
      const result = $("mock-exam-result")
      result.innerHTML = `
        <h3 id="mock-exam-result-title">交卷完成</h3>
        ${weighted ? `<div class="mock-exam-score">
          <strong>${record.objectiveScore}<span> / ${record.objectiveMax} 分</span></strong><span>客观题</span>
        </div>
        <p id="mock-exam-final-score" role="status">${pending.length ? "主观题待自评" : `总分 ${record.score} / ${maxScore} 分`}</p>` : `<div class="mock-exam-score">
          <strong>${correctTotal}<span> / ${total}</span></strong>
          <span>答对 ${percent(correctTotal, total)}%</span>
        </div>`}
        <p>答错 ${wrongTotal} 题 · 未作答 ${unanswered} 题 · 用时 ${$("mock-exam-timer").textContent}</p>
        <ul class="mock-exam-types">${sectionScores.map(section =>
          `<li>${section.title} <strong>${weighted
            ? section === sectionScores.at(-1) && pending.length ? "待自评" : `${section.points}/${section.maxPoints} 分`
            : `${section.correct}/${section.total}`}</strong></li>`).join("")}</ul>
        ${pending.length ? `<fieldset class="mock-exam-self-score">
          <legend>主观题自评</legend>
          ${pending.map(({ problem, number, points }) => `<label>
            <a href="#exam-question-${problem.id}">第 ${number} 题 · ${mysqlTopicNames[problem.examTopic]}</a>
            <input type="number" min="0" max="${points}" step="1" required aria-label="第 ${number} 题自评分">
            <span>/ ${points} 分</span>
          </label>`).join("")}
          <button id="mock-exam-save-score" type="button" class="btn">保存自评分</button>
        </fieldset>` : ""}`
      if (pending.length) {
        const selfScore = result.querySelector(".mock-exam-self-score")
        const scores = [...selfScore.querySelectorAll("input")]
        $("mock-exam-save-score").onclick = () => {
          const invalid = scores.find(input => !input.checkValidity())
          if (invalid) {
            invalid.reportValidity()
            return
          }
          const points = scores.reduce((sum, input) => sum + input.valueAsNumber, 0)
          sectionScores.at(-1).points = points
          record.score = record.objectiveScore + points
          record.subjectivePending = false
          if (!persist()) return
          $("mock-exam-final-score").textContent = `总分 ${record.score} / ${maxScore} 分（主观题自评 ${points} / ${sectionScores.at(-1).maxPoints} 分）`
          result.querySelector(".mock-exam-types li:last-child strong").textContent = `${points}/${sectionScores.at(-1).maxPoints} 分`
          for (const [index, { problem, points }] of pending.entries()) {
            const entry = entries.get(problem.id)
            entry.card.dataset.state = "reviewed"
            entry.card.querySelector(".mock-exam-question-state").textContent = `自评 ${scores[index].valueAsNumber} / ${points} 分`
            markQuestion(entry, "reviewed")
          }
          const legend = $("mock-exam-legend").querySelector('[data-state="review"]')
          if (legend) {
            legend.dataset.state = "reviewed"
            legend.textContent = "已自评"
          }
        }
      }
      result.hidden = false
      form.querySelectorAll("button[type=submit]").forEach(button => { button.disabled = true })
      $("mock-exam-progress").textContent = "已交卷"
      $("mock-exam-legend").innerHTML = '<span data-state="correct">答对</span><span data-state="wrong">答错</span><span data-state="empty">未作答</span>' +
        (pending.length ? '<span data-state="review">待自评</span>' : "")
      result.focus({ preventScroll: true })
      $("page-view").scrollTop = 0
      window.scrollTo(0, 0)
    }
  } catch (error) {
    status.textContent = "组卷失败 · " + error.message
    const retry = document.createElement("button")
    retry.type = "button"
    retry.className = "btn"
    retry.textContent = "重试组卷"
    retry.onclick = () => { void loadMockExam(subject) }
    body.replaceChildren(retry)
  }
}

async function bootExamPage(title, navId, load) {
  $("page-view").hidden = false
  $(navId).classList.add("active")
  $(navId).setAttribute("aria-current", "page")
  $("page-title").textContent = title
  document.title = title
  await load()
}

const accessReady = await initCloudAccount()
const page = practiceQuery.get("page")
if (accessReady) {
  activeSubject = rememberedSubject()
  loadPracticeAnswers()
  const refreshLists = () => {
    if (!page && activeSubject && !requestedProblemId) void loadPracticeHome()
    if (page === "problems" && activeSubject && canManageBank()) void loadProblems()
    if (page === "records") void loadRecords()
    if (page === "favorites") void loadFavorites()
    if (page === "subject") void loadSubject()
  }
  window.addEventListener("practice-records-updated", () => {
    loadPracticeAnswers()
    if (page === "subjects") void loadSubjectPicker()
    else refreshLists()
  })
  window.addEventListener("shared-bank-updated", () => {
    if (page === "subjects") void loadSubjectPicker()
    else refreshLists()
  })
}
if (!accessReady || page === "login") {
  document.title = "登录 · PTA 刷题"
} else {
  const directPractice = page === "review" || page === "mock-exam" ||
    (!page && requestedProblemId) || (page === "subject" && requestedSubject)
  if (page !== "subjects" && !activeSubject && !directPractice) {
    location.replace("/?page=subjects")
  } else {
    if (activeSubject) {
      showCurrentSubject(activeSubject)
      if (page !== "subjects") initSearch()
    }
    if (page === "subjects") {
      $("exam-app").classList.add("subject-picker")
      $("exam-app").classList.toggle("subject-picker-first", !activeSubject)
      void bootExamPage("选择科目", "nav-subjects", loadSubjectPicker)
    } else if (page === "problems" && !canManageBank()) {
      location.replace("/")
    } else if (page === "review" || (!page && requestedProblemId)) {
      void bootExamPage("练习", "nav-home", initReviewNavigation)
    } else if (page === "problems") {
      $("btn-import-problems").hidden = false
      $("btn-publish-problems").hidden = false
      void bootExamPage("题库管理", "nav-problems", loadProblems)
    } else if (page === "records") {
      void bootExamPage("考试记录", "nav-records", loadRecords)
    } else if (page === "replay-history") {
      void bootExamPage(`${activeSubject} · 重刷历史`, "nav-records", loadReplayHistory)
    } else if (page === "favorites") {
      void bootExamPage("收藏题目", "nav-favorites", loadFavorites)
    } else if (page === "subject") {
      void bootExamPage(requestedSubject || activeSubject, "nav-home", loadSubject)
    } else if (page === "mock-exam") {
      const subject = requestedSubject || "前端技术"
      if (Object.hasOwn(MOCK_EXAM_PLANS, subject)) {
        if (activeSubject !== subject) {
          rememberSubject(subject)
          showCurrentSubject(subject)
          if ($("search-open").hidden) initSearch()
        }
        void bootExamPage("模拟试卷", "nav-home", () => loadMockExam(subject))
          .finally(() => { void refreshPracticeRecords() })
      } else {
        location.replace("/?page=subjects")
      }
    } else if (page === "rankings") {
      location.replace("/")
    } else {
      $("exam-app").classList.add("practice-home")
      void bootExamPage("PTA 刷题", "nav-home", loadPracticeHome)
    }
  }
  if (page !== "mock-exam") {
    const refreshBank = () => { void refreshSharedQuestions().catch(() => {}) }
    void refreshPracticeRecords()
    refreshBank()
    window.addEventListener("online", refreshBank)
  }
}
