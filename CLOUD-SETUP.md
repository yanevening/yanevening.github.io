# 开通刷题账号

1. 创建一个 Supabase Free 项目。在 SQL Editor 中执行 [数据库迁移](supabase/migrations/20261124000000_practice_records.sql)。迁移启用行级安全策略，每个账号只可读取和更新自己的记录。
2. 在 Authentication 中启用 Email 登录，保留邮箱验证。把 Site URL 设置为 `https://yanevening.github.io/`，并把同一地址加入 Redirect URLs。
3. 当前使用管理员创建的邮箱账号。在 Authentication → Sign In / Providers 关闭 **Allow new users to sign up**。在 Authentication → Users → Add user → Create new user 中填写邮箱和初始密码，确认用户身份后勾选 **Auto confirm user**。该操作不发送邮件。
4. 把项目 URL 和 Publishable key 填入 [cloud-config.js](cloud-config.js)。GitHub Pages 会公开这个配置文件，请使用 `sb_publishable_*` 公钥。
5. 用两个不同账号验收。在第一个账号完成一道题，再用另一浏览器登录同一账号，检查答题进度是否同步。切换到第二个账号，检查其记录是否独立。

账号同步涵盖客观题答案和错题状态。访客原有答题数据保留在本机，登录后可在账号菜单里导入，已有的账号记录优先。自行导入的题库和题目隐藏设置仍保存在当前浏览器。

账号角色使用 [权限迁移](supabase/migrations/20261126000000_account_roles.sql)。普通用户同步自己的练习记录。管理员在账号中心管理其他账号的角色和启用状态。新账号默认是普通用户，停用账号的云端读写会被数据库拒绝。管理员自己的角色和状态由数据库保护，可由其他管理员调整。

迁移仅在已有账号恰好为一个时把它设为初始管理员。多个已有账号时，需要项目所有者在 SQL Editor 指定管理员。

登录界面位于 `/?page=login`，点站点右上角的「登录」即可进入。新增用户仍通过 Supabase Authentication 创建，角色调整在刷题站账号中心完成。停用会阻止账号访问云端记录，未登录和停用账号进入登录页，只有启用账号可进入刷题界面。

以后若开放自助登录，需先在 Supabase 重新允许注册。接入 GitHub OAuth 后可开启 `githubLogin`。接入自定义 SMTP 后可开启 `emailRegistration`，并确认普通访客能收到验证邮件。

[Supabase GitHub 登录](https://supabase.com/docs/guides/auth/social-login/auth-github) · [Supabase 邮件配置](https://supabase.com/docs/guides/auth/auth-smtp) · [Supabase 公钥](https://supabase.com/docs/guides/getting-started/api-keys)

所有刷题页面均要求登录。退出后返回登录页，旧版本访客记录可在登录后导入。GitHub Pages 的静态文件和公开源码仍可直接访问，题库保密需要受认证保护的服务端存储。

[收藏迁移](supabase/migrations/20261215000001_favorite_practice_records.sql) 允许账号同步个人收藏。登录后先选择科目，之后可从导航切换。普通用户可以按科目答题、查看自己的记录和收藏。题库管理仅向管理员开放，包括导入本机题库和发布共享题目。管理员也可管理其他账号的角色和启用状态。刷题记录显示每道题的最近一次结果，更新时间按北京时间显示。

[重刷历史迁移](supabase/migrations/20261217000000_practice_replay_history.sql) 支持清空本科目记录前先归档。确认后会清空本人在该科目的作答和错题状态，收藏和其他科目的记录会保留。历史页按当前科目显示每次归档。

## 发布共享题库

各科目统一按判断题、单选题、多选题、程序填空题、综合题的顺序练习，其他题目排在最后。导入文件中的行序不影响题型顺序。

1. 在 SQL Editor 执行 [共享题库迁移](supabase/migrations/20261215000000_shared_practice_bank.sql)，再部署站点文件。
2. 使用已启用的管理员账号打开「题库管理 → 发布共享题目」。每批可选多个 UTF-8 JSON 文件，合计 1–100 道题、最多 5 MiB。
3. 采用下列格式，或使用带有 `meta`、`count` 和 `items` 的 PTA 导出文件。PTA 的 `pid` 沿用为题目 ID，导入时可在表单里指定整批默认学科和章节。已有本机题库需重新选择源文件才会发布。

```json
{
  "questions": [
    {
      "id": "600000000000000001",
      "subject": "数据库",
      "chapter": "SQL 查询",
      "label": "SQL-1",
      "title": "查询数据",
      "type": "SINGLE_CHOICE",
      "content": "哪条语句用于查询数据？",
      "options": [
        { "value": "A", "text": "SELECT" },
        { "value": "B", "text": "UPDATE" }
      ],
      "answerKeys": ["A"],
      "explanation": "SELECT 从表或视图读取数据。"
    }
  ]
}
```

- `id` 采用 1–32 位数字字符串。题号 `label` 和标题用于展示。学科或章节变动时，原题的 ID 始终保留，答题记录通过 ID 关联。内置题和已下架题的 ID 均已预留，一个 ID 冲突会拒绝整批写入。
- 题型可填 `SINGLE_CHOICE`、`MULTIPLE_CHOICE`、`TRUE_FALSE`、`PROGRAM_FILL_IN`、`COMPREHENSIVE` 或 `IMPORTED_REVIEW`。填空答案使用 `blankAnswers` 字符串数组。只提供 `blankCount` 时，显示对应数量的输入框，提交后可查看解析。
- 图文题可提供 `blocks` 数组。文字、代码和小标题使用 `{ "kind": "text", "text": "…" }`，其中 `kind` 也可为 `code` 或 `heading`。图片用 `{ "kind": "image", "src": "data:image/png;base64,…", "alt": "图示说明" }`，支持 PNG 和 JPEG。单张图编码后最多 1,800,000 字符，单题在数据库中的正文最多 2 MiB。首页只下载共享题摘要，打开一道题才读取其正文和配图。
