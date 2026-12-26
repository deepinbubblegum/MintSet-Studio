<div align="center">

![](./public//imgs/bg2.png)

<img alt="GitHub Repo stars" src="https://img.shields.io/github/stars/ConardLi/easy-dataset">
<img alt="GitHub Downloads (all assets, all releases)" src="https://img.shields.io/github/downloads/ConardLi/easy-dataset/total">
<img alt="GitHub Release" src="https://img.shields.io/github/v/release/ConardLi/easy-dataset">
<img src="https://img.shields.io/badge/license-AGPL--3.0-green.svg" alt="AGPL 3.0 License"/>
<img alt="GitHub contributors" src="https://img.shields.io/github/contributors/ConardLi/easy-dataset">
<img alt="GitHub last commit" src="https://img.shields.io/github/last-commit/ConardLi/easy-dataset">
<a href="https://arxiv.org/abs/2507.04009v1" target="_blank">
  <img src="https://img.shields.io/badge/arXiv-2507.04009-b31b1b.svg" alt="arXiv:2507.04009">
</a>

<a href="https://trendshift.io/repositories/13944" target="_blank"><img src="https://trendshift.io/api/badge/repositories/13944" alt="ConardLi%2Feasy-dataset | Trendshift" style="width: 250px; height: 55px;" width="250" height="55"/></a>

**一个强大的大型语言模型微调数据集创建工具**

[简体中文](./README.zh-CN.md) | [English](./README.md) | [Türkçe](./README.tr.md)

[功能特点](#功能特点) • [快速开始](#本地运行) • [使用文档](https://docs.easy-dataset.com/) • [贡献](#贡献) • [许可证](#许可证)

如果喜欢本项目，请给本项目留下 Star⭐️，或者请作者喝杯咖啡呀 => [打赏作者](./public/imgs/aw.jpg) ❤️！

</div>

## 概述

Easy Dataset 是一个专为创建大型语言模型数据集而设计的应用程序。它提供了直观的界面，内置了强大的文档解析工具、智能分割算法、数据清洗和数据增强能力，可以将各种格式的领域文献转化为高质量结构化数据集，可用于模型微调、RAG、模型效果评估等场景。

![Easy Dataset 产品架构图](./public/imgs/arc3.png)

## 新闻

🎉🎉 Easy Dataset 1.7.0 版本上线全新的评估能力，你可以轻松将领域文献转换为评估数据集（测试集），并且可以自动执行多维度评估任务，另外还配备人工盲测系统，可以轻松助你完成垂直领域模型评估、模型微调后效果评估、RAG 召回率评估等需求，使用教程： [https://www.bilibili.com/video/BV1CRrVB7Eb4/](https://www.bilibili.com/video/BV1CRrVB7Eb4/)

## 功能特点

### 📄 文档处理与数据生成

- **智能文档处理**：支持 PDF、Markdown、DOCX、TXT、EPUB 等多种格式智能识别和处理
- **智能文本分割**：支持多种智能文本分割算法（Markdown 结构、递归分隔符、固定长度、代码智能分块等），支持自定义可视化分段
- **智能问题生成**：从每个文本片段中自动提取相关问题，支持问题模板和批量生成
- **领域标签树**：基于文档目录智能构建全局领域标签树，具备全局理解和自动打标能力
- **答案生成**：使用 LLM API 为每个问题生成全面的答案和思维链（COT），支持 AI 智能优化
- **数据清洗**：智能清洗文本块内容，去除噪音数据，提升数据质量

### 🔄 多种数据集类型

- **单轮问答数据集**：标准的问答对格式，适合基础微调
- **多轮对话数据集**：支持自定义角色和场景的多轮对话格式
- **图片问答数据集**：基于图片生成视觉问答数据，支持多种导入方式（目录、PDF、压缩包）
- **数据蒸馏**：无需上传文档，直接从领域主题自动生成标签树和问题

### 📊 模型评估体系

- **评估数据集**：支持生成判断题、单选题、多选题、简答题、开放题等多种题型的评估测试集
- **模型自动评估**：使用教师模型（Judge Model）自动评估模型回答质量，支持自定义评分规则
- **人工盲测 (Arena)**：双盲对比两个模型的回答质量，消除偏见进行公正评判
- **AI 质量评估**：对生成的数据集进行自动质量评分和筛选

### 🛠️ 高级功能

- **自定义提示词**：项目级自定义各类提示词模板（问题生成、答案生成、数据清洗等）
- **GA 组合生成**：文体-受众对生成，丰富数据多样性
- **任务管理中心**：后台批量任务处理，支持任务监控和中断
- **资源监控看板**：Token 消耗统计、调用次数追踪、模型性能分析
- **模型测试 Playground**：支持最多 3 个模型同时对比测试

### 📤 导出与集成

- **多种导出格式**：支持 Alpaca、ShareGPT、Multilingual-Thinking 等格式，JSON/JSONL 文件类型
- **平衡导出**：按标签配置导出数量，实现数据集均衡
- **LLaMA Factory 集成**：一键生成 LLaMA Factory 配置文件
- **Hugging Face 上传**：直接将数据集上传至 Hugging Face Hub

### 🤖 模型支持

- **广泛的模型兼容**：兼容所有遵循 OpenAI 格式的 LLM API
- **多提供商支持**：OpenAI、MiniMax、Ollama（本地模型）、智谱 AI、阿里百炼、OpenRouter 等
- **视觉模型**：支持 Gemini、Claude 等视觉模型用于 PDF 解析和图片问答

### 🌐 用户体验

- **用户友好界面**：为技术和非技术用户设计的现代化直观 UI
- **多语言支持**：完整的中英文界面支持
- **数据集广场**：发现和探索各种公开数据集资源
- **桌面客户端**：提供 Windows、macOS、Linux 桌面应用

## 快速演示

https://github.com/user-attachments/assets/6ddb1225-3d1b-4695-90cd-aa4cb01376a8

## 本地运行

### 下载客户端

<table style="width: 100%">
  <tr>
    <td width="20%" align="center">
      <b>Windows</b>
    </td>
    <td width="30%" align="center" colspan="2">
      <b>MacOS</b>
    </td>
    <td width="20%" align="center">
      <b>Linux</b>
    </td>
  </tr>
  <tr style="text-align: center">
    <td align="center" valign="middle">
      <a href='https://github.com/ConardLi/easy-dataset/releases/latest'>
        <img src='./public/imgs/windows.png' style="height:24px; width: 24px" />
        <br />
        <b>Setup.exe</b>
      </a>
    </td>
    <td align="center" valign="middle">
      <a href='https://github.com/ConardLi/easy-dataset/releases/latest'>
        <img src='./public/imgs/mac.png' style="height:24px; width: 24px" />
        <br />
        <b>Intel</b>
      </a>
    </td>
    <td align="center" valign="middle">
      <a href='https://github.com/ConardLi/easy-dataset/releases/latest'>
        <img src='./public/imgs/mac.png' style="height:24px; width: 24px" />
        <br />
        <b>M</b>
      </a>
    </td>
    <td align="center" valign="middle">
      <a href='https://github.com/ConardLi/easy-dataset/releases/latest'>
        <img src='./public/imgs/linux.png' style="height:24px; width: 24px" />
        <br />
        <b>AppImage</b>
      </a>
    </td>
  </tr>
</table>

### 使用 NPM 安装

1. 克隆仓库：

```bash
   git clone https://github.com/ConardLi/easy-dataset.git
   cd easy-dataset
```

2. 安装依赖（需要 Node.js 20.12 或更高版本）：

```bash
   npm install
```

3. 构建并启动应用：

```bash
   npm run build

   npm run start
```

4. 打开浏览器并访问 `http://localhost:1717`，[首次启动](#首次启动)时需要填写终端中显示的设置码

**更新**：先停止应用，然后逐步执行，确认没有报错后再进行下一步。每次更新请使用新的文件夹名。

1. `mkdir ../easy-dataset-2026-12-26`
2. `cp -r prisma ../easy-dataset-2026-12-26`
3. `cp -r local-db ../easy-dataset-2026-12-26`
4. `git stash`：暂存对程序文件的修改，您的数据不受影响。
5. `git pull`
6. 如果第 4 步暂存了修改，请重新进行这些修改；`git stash show -p` 会显示修改内容。`.env` 也包括在内：缺少您自己的 `DATABASE_URL` 时，应用会打开默认数据库。
7. `npm install`
8. `npm run build`
9. `npm run start`

### 使用 Docker Compose

`docker-compose.yml` 使用当前目录中的代码构建应用。

> **注意：** 在项目发布新版本之前，现成的镜像 `ghcr.io/conardli/easy-dataset` 和发布页面上的安装包都没有登录功能，任何能访问该应用的人都可以使用它。

1. 克隆仓库：

```bash
git clone https://github.com/ConardLi/easy-dataset.git
cd easy-dataset
```

2. 构建并启动应用，首次构建需要几分钟：

```bash
docker compose up -d
```

> **注意：** 数据保存在 `local-db` 和 `prisma` 文件夹中，与 NPM 启动时使用的文件夹相同。数据库文件会在首次启动时自动创建，无需手动执行 `npm run db:push`。在 Linux 上，容器创建的文件属于 root：通过 NPM 启动前请运行 `sudo chown -R "$USER" prisma local-db`。

3. 打开浏览器并访问 `http://localhost:1717`。[首次启动](#首次启动)时需要填写设置码，可在日志中查看：

```bash
docker logs easy-dataset
```

**更新（包括从现成的镜像更新）**

请逐步执行，确认没有报错后再进行下一步。这些命令适用于 PowerShell 以及 Linux 和 macOS 的 shell。每次更新请使用新的文件夹名，例如当天的日期。如果 `docker ps` 显示的容器名不是 `easy-dataset`，请使用实际的名称。

1. 停止应用：`docker stop easy-dataset`
2. 新建文件夹，用于保存数据副本：`mkdir ../easy-dataset-2026-12-26`
3. 复制数据库：`docker cp easy-dataset:/app/prisma ../easy-dataset-2026-12-26`
4. 复制文件：`docker cp easy-dataset:/app/local-db ../easy-dataset-2026-12-26`
5. 查看哪些文件夹保存在容器之外：`docker inspect -f "{{range .Mounts}}{{.Source}} -> {{.Destination}}; {{end}}" easy-dataset`。结果必须同时包含 `/app/prisma` 和 `/app/local-db`，并且它们前面显示的必须是当前代码目录中的 `prisma` 和 `local-db` 文件夹。如果缺少其中一个，或者来自其他文件夹，新容器启动后将没有这些数据：请先按照[数据只在容器中](#数据只在容器中)处理，再继续。
6. 暂存对程序文件的修改，否则下一步会失败：`git stash`。您的数据不受影响。
7. 获取新版本：`git pull`
8. 如果您修改过 `docker-compose.yml`，请重新进行这些修改；`git stash show -p` 会显示修改内容。请保留 `build: .` 和 `environment` 部分，不要恢复 `image:`。
9. 仅当容器是用 `docker run` 启动时：`docker rename easy-dataset easy-dataset-old`。确认一切正常后再删除它。
10. 构建并启动：`docker compose up -d --build`。不加 `--build` 会继续使用之前构建的镜像。
11. 在浏览器的无痕窗口中打开 `http://localhost:1717`，页面必须要求填写设置码或登录。如果直接显示项目，说明运行的是旧版本：请运行 `docker compose stop` 并检查第 8 步。

#### 数据只在容器中

请使用第 3、4 步的副本，其中也包含从其他文件夹挂载的数据。如果 Linux 拒绝执行 `mv` 或 `cp`，请在前面加上 `sudo`。

如果缺少 `/app/prisma`，或者它来自其他文件夹，请先移走旧的数据库文件（如果有），再复制：

- `mkdir ../easy-dataset-replaced-2026-12-26`
- `mv prisma/db.sqlite* ../easy-dataset-replaced-2026-12-26`
- `cp ../easy-dataset-2026-12-26/prisma/db.sqlite* prisma`

如果缺少 `/app/local-db`，或者它来自其他文件夹，请先移走旧文件夹（如果有），再复制：

- `mv local-db ../easy-dataset-replaced-local-db-2026-12-26`
- `cp -r ../easy-dataset-2026-12-26/local-db local-db`

### 使用本地 Dockerfile 构建

如果你想自行构建镜像，可以使用项目根目录中的 Dockerfile：

1. 克隆仓库：

```bash
git clone https://github.com/ConardLi/easy-dataset.git
cd easy-dataset
```

2. 构建 Docker 镜像：

```bash
docker build -t easy-dataset .
```

3. 运行容器：

```bash
docker run -d \
  -p 1717:1717 \
  -v ./local-db:/app/local-db \
  -v ./prisma:/app/prisma \
  --name easy-dataset \
  easy-dataset
```

> **注意：** 建议直接使用当前代码仓库目录下的 `local-db` 和 `prisma` 文件夹作为挂载路径，这样可以和 NPM 启动时的数据库路径保持一致。

> **注意：** 数据库文件会在首次启动时自动初始化，无需手动执行 `npm run db:push`。

4. 打开浏览器，访问 `http://localhost:1717`，[首次启动](#首次启动)时需要填写 `docker logs easy-dataset` 中显示的设置码

## 账号与共享

每个人使用自己的账号登录，只能看到自己的项目和与自己共享的项目。

### 首次启动

还没有账号时，所有页面都会跳转到设置页面。请填写设置码，并为第一位管理员设置用户名和密码。

- **Docker**：运行 `docker logs easy-dataset` 查看设置码。
- **NPM**：设置码显示在终端中。
- **桌面客户端**：设置码已自动填写。

每次启动都会生成新的设置码，请使用日志中的最后一个。

如需跳过设置页面，可在启动时指定第一位管理员。请将 `<pass>` 换成 8 到 128 个字符的密码；应用会拒绝 `<pass>` 本身：

```bash
# Linux、macOS、Git Bash
ADMIN_USERNAME=admin ADMIN_PASSWORD='<pass>' docker compose up -d
```

```powershell
# PowerShell；最后一行会从当前窗口中移除这些值
$env:ADMIN_USERNAME = 'admin'
$env:ADMIN_PASSWORD = '<pass>'
docker compose up -d
Remove-Item Env:ADMIN_USERNAME, Env:ADMIN_PASSWORD
```

这两个变量只在还没有账号时有效。能够登录后，请不带这两个变量再运行一次 `docker compose up -d`，避免密码留在容器配置中。请勿将密码写入 `.env`，该文件由 git 跟踪。

### 账号、共享与密钥

- **账号**：管理员在账号菜单 > 管理用户中添加、停用账号或设置新密码。应用不会向管理员显示其他人的项目，但管理员可以为他人设置密码并以其身份登录。能够使用这台电脑的人可以读取整个数据库。
- **密码泄露**：设置新密码会让该账号在所有设备上退出登录，但不会停止正在运行的任务。如果密码已被他人知道，请同时停止这些任务或停用该账号。
- **共享**：项目所有者打开项目卡片上的菜单，点击“共享”并输入准确的用户名。成员可以修改项目中的所有内容，但只有所有者可以共享或删除项目。
- **密钥**：每个人在每个项目的设置中填写自己的 API 密钥和令牌。AI 任务始终使用启动者自己的密钥。已保存的密钥不会再次显示。

有账号的人可以让服务器访问其所在网络中的地址（Ollama 等本地模型需要此功能），因此请只为信任的人创建账号。

### 忘记密码

管理员可以为其他人设置新密码。如果所有管理员都无法登录，请使用对应的命令。命令会显示新密码，并让该账号在所有设备上退出登录：

```bash
# Docker
docker exec easy-dataset npm run reset-password -- <用户名>

# NPM，在项目目录中运行
npm run reset-password -- <用户名>
```

在桌面客户端中，请使用菜单 More > Reset Admin Password。

### 升级、备份与恢复

旧数据库会在下次启动时升级（NPM 方式为下次运行 `npm run build` 或 `npm run dev` 时），升级前会自动保存为 `db-backup-<日期>-<时间>.sqlite`。备份位于数据库所在的 `prisma` 文件夹，桌面客户端则位于 More > Open Data Directory 所打开文件夹旁边的 `db-backups` 文件夹。如果升级失败，应用不会启动，并会显示原因。

现有的所有项目及其密钥和令牌都将归第一位管理员所有。未完成的任务会停止，需要重新启动。

自动备份只包含数据库，不包含 `local-db` 中的文件，并且只在升级前生成。如需完整备份，请在应用停止后复制 `prisma` 和 `local-db` 两个文件夹。应用不会删除备份；备份中含有 API 密钥，请像数据库一样妥善保管。

#### 恢复备份

请逐步执行，确认没有报错后再进行下一步。这些命令适用于 PowerShell 以及 Linux 和 macOS 的 shell。每次请使用新的文件夹名。如果 Linux 拒绝执行 `mv` 或 `cp`，请在前面加上 `sudo`。

1. 停止应用。Docker：`docker stop easy-dataset`。NPM：Ctrl+C。
2. `mkdir ../easy-dataset-replaced-2026-12-26`
3. `mv prisma/db.sqlite* ../easy-dataset-replaced-2026-12-26`。请勿遗留任何一个这样的文件：旧的 `db.sqlite-journal` 或 `db.sqlite-wal` 会损坏恢复的数据库。这样也能保留当前数据，以防选错备份。
4. `cp prisma/db-backup-20260101-120000.sqlite prisma/db.sqlite`，请换成实际的备份文件名
5. 启动应用。Docker：`docker start easy-dataset`。NPM：先运行 `npm run build`，再运行 `npm run start`。

如需恢复更新前制作的副本，请在第 4 步使用 `cp ../easy-dataset-2026-12-26/prisma/db.sqlite* prisma`。

**桌面客户端**：通过 More > Open Data Directory 打开数据文件夹，然后退出应用（在 macOS 上请按 Cmd+Q，仅关闭窗口时应用仍在运行）。将所有以 `db.sqlite` 开头的文件移到新的文件夹。从数据文件夹旁边的 `db-backups` 中将备份复制到数据文件夹，重命名为 `db.sqlite`，再打开应用。

恢复没有账号的旧备份后，会再次进入设置页面。首次设置时，Hugging Face 和 MinerU 令牌已从 `local-db` 中移出，因此请同时恢复该文件夹的副本，或重新填写令牌。

### 环境变量

| 变量                               | 说明                                                                                                                                        |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                             | `npm run start` 和 `npm run dev` 的端口，默认 1717；`npm run electron-dev` 需要 1717。使用 Docker Compose 时，请修改 `ports` 中的第一个数字 |
| `ADMIN_USERNAME`、`ADMIN_PASSWORD` | 第一位管理员，参见[首次启动](#首次启动)                                                                                                     |
| `TRUST_PROXY`                      | 仅当任何人都只能通过您的反向代理访问应用时才设为 `1`，参见[从其他电脑访问](#从其他电脑访问)。否则访问者可以伪造地址                         |
| `COOKIE_SECURE`                    | 设为 `true` 或 `false`，决定登录是否只能通过 HTTPS 使用。不设置时由应用根据连接判断                                                         |

可以在 shell 中设置，也可以在 `docker-compose.yml` 中写入值，例如 `- TRUST_PROXY=1`。

### 从其他电脑访问

同一网络中的其他人可以访问 `http://<您电脑的地址>:1717`。使用 HTTP 时，同一网络中的人可能截获密码和登录信息，因此请只在信任的网络中使用，并且不要设置 `COOKIE_SECURE`。

应用基于 Next.js 15，该版本的安全修复只提供到 2027 年 1 月 31 日，参见[支持政策](https://nextjs.org/support-policy)。请及时更新应用，并只在自己的电脑或信任的网络中使用。

请勿将 1717 端口开放到互联网。如仍需从外部访问，请在同一台电脑上使用支持 HTTPS 的反向代理，并修改 `docker-compose.yml` 中的两行，使任何人都无法绕过代理：

```yml
ports:
  - '127.0.0.1:1717:1717'
environment:
  - TRUST_PROXY=1
```

然后运行 `docker compose up -d`；仅重启容器不会应用修改。`docker port easy-dataset` 必须只显示 `127.0.0.1:1717`。

代理必须将访问者的地址（不含端口）添加到 `X-Forwarded-For`，并设置 `X-Forwarded-Proto`。如果不设置 `TRUST_PROXY=1`，所有访问者会被视为同一个地址，一个人多次输错密码就可能让所有人无法登录，而且登录 cookie 不会限定为 HTTPS。通过 NPM 启动时，应用会监听所有地址：请在防火墙中阻止 1717 端口。

## 文档

- 有关所有功能和 API 的详细文档，请访问我们的 [文档站点](https://docs.easy-dataset.com/)
- 查看本项目的演示视频：[Easy Dataset 演示视频](https://www.bilibili.com/video/BV1y8QpYGE57/)
- 查看本项目的论文：[Easy Dataset: A Unified and Extensible Framework for Synthesizing LLM Fine-Tuning Data from Unstructured Documents](https://arxiv.org/abs/2507.04009v1)

## 社区教程

- [使用 Easy Dataset 完成测试集生成和模型评估](https://www.bilibili.com/video/BV1CRrVB7Eb4/)
- [Easy Dataset × LLaMA Factory: 让大模型高效学习领域知识](https://buaa-act.feishu.cn/wiki/KY9xwTGs1iqHrRkjXBwcZP9WnL9)
- [Easy Dataset 使用实战: 如何构建高质量数据集？](https://www.bilibili.com/video/BV1MRMnz1EGW)
- [Easy Dataset 1.4 重点功能更新解读](https://www.bilibili.com/video/BV1fyJhzHEb7/)
- [Easy Dataset 1.6 重点功能更新解读](https://www.bilibili.com/video/BV1Rq1hBtEJa/)
- [大模型微调数据集: 基础知识科普](https://docs.easy-dataset.com/zhi-shi-ke-pu)
- [实战案例1：生成汽车图片识别数据集](https://docs.easy-dataset.com/bo-ke/shi-zhan-an-li/an-li-1-sheng-cheng-qi-che-tu-pian-shi-bie-shu-ju-ji)
- [实战案例2：评论情感分类数据集](https://docs.easy-dataset.com/bo-ke/shi-zhan-an-li/an-li-2-ping-lun-qing-gan-fen-lei-shu-ju-ji)
- [实战案例3：物理学多轮对话数据集](https://docs.easy-dataset.com/bo-ke/shi-zhan-an-li/an-li-3-wu-li-xue-duo-lun-dui-hua-shu-ju-ji)
- [实战案例4：AI 智能体安全数据集](https://docs.easy-dataset.com/bo-ke/shi-zhan-an-li/an-li-4ai-zhi-neng-ti-an-quan-shu-ju-ji)
- [实战案例5：从图文 PPT 中提取数据集](https://docs.easy-dataset.com/bo-ke/shi-zhan-an-li/an-li-5-cong-tu-wen-ppt-zhong-ti-qu-shu-ju-ji)

## 贡献

我们欢迎社区的贡献！如果您想为 Easy Dataset 做出贡献，请按照以下步骤操作：

1. Fork 仓库
2. 创建新分支（`git checkout -b feature/amazing-feature`）
3. 进行更改
4. 提交更改（`git commit -m '添加一些惊人的功能'`）
5. 推送到分支（`git push origin feature/amazing-feature`）
6. 打开 Pull Request（提交至 DEV 分支）

请确保适当更新测试并遵守现有的编码风格。

`npm test` 和 `npm run test:e2e` 需要 Node 22.15 或更高版本。后者会构建应用并在临时数据库上测试，但会替换 `.next` 文件夹，请先停止正在运行的应用。

## 加交流群 & 联系作者

https://docs.easy-dataset.com/geng-duo/lian-xi-wo-men

## 许可证

本项目采用 AGPL 3.0 许可证 - 有关详细信息，请参阅 [LICENSE](LICENSE) 文件。

## 引用

如果您觉得此项目有帮助，请考虑以下列格式引用

```bibtex
@misc{miao2025easydataset,
  title={Easy Dataset: A Unified and Extensible Framework for Synthesizing LLM Fine-Tuning Data from Unstructured Documents},
  author={Ziyang Miao and Qiyu Sun and Jingyuan Wang and Yuchen Gong and Yaowei Zheng and Shiqi Li and Richong Zhang},
  year={2025},
  eprint={2507.04009},
  archivePrefix={arXiv},
  primaryClass={cs.CL},
  url={https://arxiv.org/abs/2507.04009}
}
```

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=ConardLi/easy-dataset&type=Date)](https://www.star-history.com/#ConardLi/easy-dataset&Date)

<div align="center">
  <sub>由 <a href="https://github.com/ConardLi">ConardLi</a> 用 ❤️ 构建 • 关注我：<a href="./public/imgs/weichat.jpg">公众号</a>｜<a href="https://space.bilibili.com/474921808">B站</a>｜<a href="https://juejin.cn/user/3949101466785709">掘金</a>｜<a href="https://www.zhihu.com/people/wen-ti-chao-ji-duo-de-xiao-qi">知乎</a>｜<a href="https://www.youtube.com/@garden-conard">Youtube</a></sub>
</div>
