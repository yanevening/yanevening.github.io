import { bankConnection } from "./cloud-account.js?v=practice-navigation-1"

const table = "shared_practice_questions"
const questionId = /^\d{1,32}$/
const imageData = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/
const localQuestionImage = /^\/assets\/questions\/[0-9a-f]{24}\.(?:png|jpg)$/
const choiceTypes = new Set(["SINGLE_CHOICE", "MULTIPLE_CHOICE", "TRUE_FALSE"])
const types = new Set([...choiceTypes, "PROGRAM_FILL_IN", "COMPREHENSIVE", "IMPORTED_REVIEW"])
const programmingTypes = new Set(["programming", "编程题"])
export function isProgrammingQuestion(item) {
  return [item.type, item.typeLabel, item.sourceType].some(value =>
    typeof value === "string" && programmingTypes.has(value.trim().toLowerCase()))
}

let catalogRequest
let catalog

function cacheKey(userId) {
  return "pta-pages:catalog:" + userId
}

export function cachedSharedQuestions() {
  const { userId } = bankConnection()
  if (catalog) return catalog
  try {
    const rows = JSON.parse(localStorage.getItem(cacheKey(userId)))
    if (Array.isArray(rows)) return (catalog = rows)
  } catch {}
  return []
}

export function refreshSharedQuestions() {
  if (catalogRequest) return catalogRequest
  const { client, userId } = bankConnection()
  catalogRequest = (async () => {
    const summaries = []
    let cursor = ""
    while (true) {
      const query = client.from(table).select("id,summary").order("id").limit(100)
      if (cursor) query.gt("id", cursor)
      const { data, error } = await query
      if (error) throw new Error("共享题库暂时无法加载", { cause: error })
      summaries.push(...data.filter(({ summary }) => !isProgrammingQuestion(summary))
        .map(({ id, summary }) => ({ ...summary, id, shared: true })))
      if (data.length < 100) break
      cursor = data.at(-1).id
    }
    const serialized = JSON.stringify(summaries)
    if (serialized !== JSON.stringify(cachedSharedQuestions())) {
      catalog = summaries
      try { localStorage.setItem(cacheKey(userId), serialized) } catch {}
      window.dispatchEvent(new Event("shared-bank-updated"))
    }
    return summaries
  })().finally(() => { catalogRequest = undefined })
  return catalogRequest
}

export async function getSharedQuestions(ids) {
  const { client } = bankConnection()
  const { data, error } = await client.from(table).select("id,question").in("id", ids)
  if (error) throw new Error("共享题目暂时无法加载", { cause: error })
  return data.map(row => ({ ...row.question, id: row.id, shared: true }))
}

export async function getSharedQuestion(id) {
  const { client } = bankConnection()
  const { data, error } = await client.from(table).select("question").eq("id", id).maybeSingle()
  if (error) throw new Error("共享题目暂时无法加载", { cause: error })
  return data ? { ...data.question, id, shared: true } : null
}

function text(value, label, limit, required = true) {
  if (typeof value !== "string" || value.length > limit || (required && !value.trim())) {
    throw new Error(label + (required ? "不能为空，且" : "") + "最多 " + limit + " 个字符")
  }
  return value.trim()
}

export function normalizeSharedQuestion(item, defaults = {}) {
  if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("题目必须为 JSON 对象")
  if (isProgrammingQuestion(item)) throw new Error("编程题已下架，无法发布")
  const id = item.id ?? item.pid
  if (typeof id !== "string" || !questionId.test(id)) throw new Error("题目 ID 必须是 1–32 位数字字符串")
  const subject = text(item.subject === "" || item.subject == null ? defaults.subject : item.subject, "学科", 60)
  const chapter = text(item.chapter === "" || item.chapter == null ? defaults.chapter : item.chapter, "章节", 100)
  const content = text(item.content ?? item.stem ?? "", "题面", 40000, false)
  const title = text(item.title ?? (content.split(/\r?\n/, 1)[0].slice(0, 100) || ""), "标题", 160)
  const label = text(String(item.label ?? item.qno ?? id), "题号", 64)
  const fillIn = [item.typeLabel, item.sourceType, defaults.sourceType].some(label => label === "填空题" || label === "程序填空题")
  const type = item.type === "single" || item.typeLabel === "单选题"
    ? "SINGLE_CHOICE" : types.has(item.type) ? item.type
    : fillIn ? "PROGRAM_FILL_IN" : "IMPORTED_REVIEW"
  const options = (item.options ?? []).map(option => ({
    value: text(option.value, "选项编号", 32),
    text: text(option.text, "选项内容", 8000),
  }))
  const optionKeys = new Set(options.map(option => option.value))
  if (options.length > 30 || optionKeys.size !== options.length || (choiceTypes.has(type) && options.length < 2)) {
    throw new Error("选项数量不合适或编号重复")
  }
  const answerKeys = item.answerKeys ?? (item.correctAnswer ? [item.correctAnswer] : [])
  if (!Array.isArray(answerKeys) || answerKeys.some(key => typeof key !== "string" || (choiceTypes.has(type) && !optionKeys.has(key))) ||
      new Set(answerKeys).size !== answerKeys.length || (choiceTypes.has(type) && type !== "MULTIPLE_CHOICE" && answerKeys.length > 1)) {
    throw new Error("答案必须由有效且不重复的选项编号组成")
  }
  const normalizeBlocks = list => (list ?? []).map(block => {
    if (block.kind === "image") {
      if (typeof block.src !== "string" || block.src.length > 1800000 ||
          !(imageData.test(block.src) || localQuestionImage.test(block.src))) {
        throw new Error("共享配图须为受支持的站内图片或 PNG、JPEG Base64 图片")
      }
      return { kind: "image", src: block.src, alt: text(block.alt ?? "", "图片说明", 200, false) }
    }
    if (!["text", "code", "heading"].includes(block.kind)) throw new Error("未知的题面内容类型")
    return { kind: block.kind, text: text(block.text, "题面内容", 40000) }
  })
  const blocks = normalizeBlocks(item.blocks)
  const explanationBlocks = normalizeBlocks(item.explanationBlocks)
  if (!content && !blocks.length) throw new Error("题面不能为空")
  const question = { id, subject, chapter, title, label, type, content, options, answerKeys }
  if (blocks.length) question.blocks = blocks
  if (explanationBlocks.length) question.explanationBlocks = explanationBlocks
  for (const key of ["referenceAnswer", "explanation"]) {
    if (item[key] != null) question[key] = text(item[key], key === "explanation" ? "解析" : "参考答案", 16000, false)
  }
  if (item.score != null) {
    if (!Number.isInteger(item.score) || item.score <= 0) throw new Error("分值必须是正整数")
    question.score = item.score
  }
  if (type === "PROGRAM_FILL_IN") {
    question.blankAnswers = (item.blankAnswers ?? []).map(answer => text(answer, "填空答案", 2000))
    if (item.blankCount != null) {
      if (!Number.isInteger(item.blankCount) || item.blankCount < 1 || item.blankCount > 60 ||
          (question.blankAnswers.length && question.blankAnswers.length !== item.blankCount)) {
        throw new Error("填空数量必须为 1–60，且与已提供的答案数量一致")
      }
      question.blankCount = item.blankCount
    }
  }
  return question
}

export async function publishSharedQuestions(entries) {
  const { client } = bankConnection()
  const rows = entries.map(({ id, subject, chapter, title, label, type, score, ...detail }) => ({
    id,
    summary: { subject, chapter, title, label, type, score,
      searchable: [detail.content, ...(detail.blocks ?? []).map(block => block.text || block.alt || "")].join(" ").slice(0, 12000) },
    question: { id, subject, chapter, title, label, type, score, ...detail },
  }))
  const { error } = await client.from(table).insert(rows)
  if (error?.code === "23505") throw new Error("有题目 ID 已发布或与内置题目重复。本批未写入，请检查题目 ID。")
  if (error?.code === "42501") throw new Error("只有已启用的管理员可以发布共享题目。")
  if (error) throw new Error("未能确认发布结果。请刷新题库并按 ID 核对后再重试。", { cause: error })
  // A new connection can already see the committed batch even if reloading the list fails.
  try {
    if (catalogRequest) await catalogRequest.catch(() => {})
    await refreshSharedQuestions()
  } catch {}
  return { imported: rows.length }
}
