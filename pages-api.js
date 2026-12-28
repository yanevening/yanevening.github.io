import { bankConnection, canUseSite, canManageBank } from "./cloud-account.js?v=practice-navigation-1"
import { cachedSharedQuestions, getSharedQuestion, getSharedQuestions, normalizeSharedQuestion,
         publishSharedQuestions, isProgrammingQuestion } from "./shared-bank.js?v=mysql-exam-1"

const bankRoutes = "/api/problem-sets/2121133349609480192"
const storagePrefix = "pta-pages:"
const compareLabels = new Intl.Collator("zh-CN", { numeric: true })
export const PRACTICE_TYPES = {
  TRUE_FALSE: "判断题", SINGLE_CHOICE: "单选题", MULTIPLE_CHOICE: "多选题",
  PROGRAM_FILL_IN: "填空题", COMPREHENSIVE: "综合题", IMPORTED_REVIEW: "其他题目",
}
const typeOrder = new Map(Object.keys(PRACTICE_TYPES).map((type, order) => [type, order]))
const detailCache = new Map()
function questionDetail(id) {
  const key = bankConnection().userId + ":" + id
  let entry = detailCache.get(key)
  if (!entry || entry.expires <= Date.now()) {
    entry = { expires: Infinity, promise: getSharedQuestion(id).then(problem => {
      entry.expires = Date.now() + 300000
      if (!problem && detailCache.get(key) === entry) detailCache.delete(key)
      return problem
    }).catch(error => {
      if (detailCache.get(key) === entry) detailCache.delete(key)
      throw error
    }) }
  }
  detailCache.delete(key)
  detailCache.set(key, entry)
  if (detailCache.size > 16) detailCache.delete(detailCache.keys().next().value)
  return entry.promise
}

export async function prefetchSharedQuestion(id) {
  if (!canUseSite()) return false
  try { return Boolean(await questionDetail(id)) }
  catch { return false }
}

function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem(storagePrefix + key)) ?? fallback }
  catch { return fallback }
}

function write(key, value) {
  try { localStorage.setItem(storagePrefix + key, JSON.stringify(value)) }
  catch { throw new Error("浏览器存储空间不足或已禁用") }
}


async function questions(includeHidden = false) {
  const { added, deleted } = read("questions", { added: [], deleted: [] })
  const excluded = new Set(includeHidden ? [] : deleted)
  const byId = new Map(added.map(question => [question.id, { ...question, subject: question.subject || "本机题库" }]))
  for (const question of cachedSharedQuestions()) byId.set(question.id, question)
  return [...byId.values()]
    .filter(question => !excluded.has(question.id) && !isProgrammingQuestion(question))
    .sort((a, b) =>
      (typeOrder.get(a.type) ?? typeOrder.size) - (typeOrder.get(b.type) ?? typeOrder.size)
      || (a.bankOrder ?? 0) - (b.bankOrder ?? 0)
      || compareLabels.compare(a.label, b.label))
}

function summary({ id, label, title, type, score, subject, chapter, content, blocks, shared, searchable, bankOrder }) {
  searchable ??= [content || "", ...(blocks ?? []).map(block => block.text || block.alt || "")].join(" ")
  return { id, label, title, type, score, subject, chapter, shared, searchable, bankOrder }
}

function importedQuestion(item, defaults) {
  if (!item || typeof item !== "object") throw new Error("题目必须为 JSON 对象")
  if (item.id != null) return normalizeSharedQuestion(item, defaults)
  if (isProgrammingQuestion(item)) throw new Error("编程题已下架，无法导入")
  if (!/^\d{1,32}$/.test(item.pid)) throw new Error("pid 必须是数字字符串")
  const content = item.stem.trim()
  if (!content) throw new Error("题面不能为空")
  if (!Number.isInteger(item.score) || item.score <= 0) throw new Error("分数必须是正整数")
  const options = item.options ?? []
  if (!Array.isArray(options) || options.some(option =>
    typeof option?.value !== "string" || !option.value || typeof option.text !== "string"
  ) || new Set(options.map(option => option.value)).size !== options.length) {
    throw new Error("选项格式无效，或选项编号重复")
  }
  const correctAnswer = typeof item.correctAnswer === "string" ? item.correctAnswer.trim() : ""
  let type = "IMPORTED_REVIEW"
  if ([item.typeLabel, item.sourceType].some(label => label === "填空题" || label === "程序填空题")) type = "PROGRAM_FILL_IN"
  else if ((item.type === "single" || item.typeLabel === "单选题") && options.length &&
           (!correctAnswer || options.some(option => option.value === correctAnswer))) type = "SINGLE_CHOICE"
  return {
    id: item.pid, label: ["string", "number"].includes(typeof item.qno) ? String(item.qno).trim().slice(0, 64) || "未编号" : "未编号",
    type, title: content.split(/\r?\n/, 1)[0].slice(0, 100), content,
    subject: typeof item.subject === "string" && item.subject.trim() ? item.subject.trim().slice(0, 60) : defaults.subject,
    chapter: typeof item.chapter === "string" && item.chapter.trim() ? item.chapter.trim().slice(0, 100) : defaults.chapter,
    score: item.score, options, correctAnswer,
    typeLabel: typeof item.typeLabel === "string" ? item.typeLabel : "",
  }
}

export async function api(method, url, body) {
  if (!canUseSite()) throw new Error("请先登录已启用的账号")
  const path = url.split("?", 1)[0]
  if (path === bankRoutes + "/exams") {
    const name = "Java程序设计基础题库"
    return { problemSet: { name } }
  }
  if (path === bankRoutes + "/exam-problem-list") {
    const query = new URLSearchParams(url.split("?", 2)[1])
    const problems = (await questions(query.get("includeHidden") === "1")).map(summary)
    return { total: problems.length, problems }
  }
  if (path === bankRoutes + "/publish-problems" && method === "POST") {
    if (!canManageBank()) throw new Error("只有管理员可以发布共享题目")
    const ids = new Set()
    if (!Array.isArray(body?.items) || !body.items.length || body.items.length > 100) {
      throw new Error("每批须有 1–100 道题")
    }
    const rows = body.items.map((item, index) => {
      try {
        const question = normalizeSharedQuestion(item, { ...body.defaults, sourceType: item?.sourceType })
        if (ids.has(question.id)) throw new Error("题目 ID 在本批重复")
        ids.add(question.id)
        return question
      } catch (error) { throw new Error(`第 ${index + 1} 题：${error.message}`) }
    })
    return publishSharedQuestions(rows)
  }
  if (path === bankRoutes + "/import-problems" && method === "POST") {
    if (!canManageBank()) throw Object.assign(new Error("只有管理员可以导入题目"), { status: 403 })
    if (!Array.isArray(body?.items) || !body.items.length || body.items.length > 100) {
      throw new Error("每批须有 1–100 道题")
    }
    const all = await questions()
    const state = read("questions", { added: [], deleted: [] })
    const ids = new Set(all.map(problem => problem.id))
    const added = body.items.map((item, index) => {
      try {
        const problem = importedQuestion(item, {
          subject: body.defaults?.subject || "本机题库",
          chapter: body.defaults?.chapter || "未分类",
        })
        if (ids.has(problem.id)) throw new Error("题目 ID 已存在")
        ids.add(problem.id)
        return problem
      } catch (error) { throw new Error(`第 ${index + 1} 题：${error.message}`) }
    })
    const restoredIds = new Set(added.map(problem => problem.id))
    state.deleted = state.deleted.filter(id => !restoredIds.has(id))
    state.added.push(...added)
    write("questions", state)
    return { imported: added.length, total: all.length + added.length }
  }
  if (path.startsWith(bankRoutes + "/exam-problems/")) {
    if (method === "DELETE" && !canManageBank()) {
      throw Object.assign(new Error("只有管理员可以管理题目"), { status: 403 })
    }
    const id = path.split("/").at(-1)
    const all = await questions()
    const listed = all.find(item => item.id === id)
    if (method === "DELETE") {
      if (!listed) throw new Error("题目不存在")
      const state = read("questions", { added: [], deleted: [] })
      const added = state.added.filter(item => item.id !== id)
      if (added.length === state.added.length) state.deleted.push(id)
      write("questions", { ...state, added })
      return {}
    }
    const hidden = read("questions", { added: [], deleted: [] }).deleted.includes(id)
    const problem = listed && !listed.shared ? listed : hidden ? null : await questionDetail(id)
    if (!problem || isProgrammingQuestion(problem)) throw Object.assign(new Error("题目不存在"), { status: 404 })
    return { problemSetProblem: problem }
  }
  throw new Error("此操作在公开刷题版尚不可用")
}

export async function getExamQuestions(ids) {
  const found = new Map()
  const missing = []
  for (const id of ids) {
    let stored = null
    try { stored = JSON.parse(sessionStorage.getItem("pta-pages:detail:" + id)) } catch { stored = null }
    if (stored) found.set(id, stored)
    else missing.push(id)
  }
  if (missing.length) {
    for (const problem of await getSharedQuestions(missing)) {
      found.set(problem.id, problem)
      try { sessionStorage.setItem("pta-pages:detail:" + problem.id, JSON.stringify(problem)) } catch {}
    }
  }
  return ids.map(id => found.get(id)).filter(Boolean)
}

export async function drawPracticeMockExam(subject) {
  const { client } = bankConnection()
  const { deleted = [] } = read("questions", {})
  const excluded_ids = Array.isArray(deleted) ? deleted.filter(id => typeof id === "string") : []
  const { data, error } = await client.rpc("draw_practice_mock_exam", { exam_subject: subject, excluded_ids })
  if (error?.code === "PGRST202") return null
  if (error) throw new Error("模拟试卷暂时无法加载", { cause: error })
  return data.map(({ question }) => question)
}

export async function getExamQuestionBlocks(id) {
  return (await getSharedQuestion(id))?.blocks || []
}
