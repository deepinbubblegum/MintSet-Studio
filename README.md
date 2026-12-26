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

**A powerful tool for creating fine-tuning datasets for Large Language Models**

[简体中文](./README.zh-CN.md) | [English](./README.md) | [Türkçe](./README.tr.md)

[Features](#features) • [Quick Start](#local-run) • [Documentation](https://docs.easy-dataset.com/ed/en) • [Contributing](#contributing) • [License](#license)

If you like this project, please give it a Star⭐️, or buy the author a coffee => [Donate](./public/imgs/aw.jpg) ❤️!

</div>

## Overview

Easy Dataset is an application specifically designed for building large language model (LLM) datasets. It features an intuitive interface, along with built-in powerful document parsing tools, intelligent segmentation algorithms, data cleaning and augmentation capabilities. The application can convert domain-specific documents in various formats into high-quality structured datasets, which are applicable to scenarios such as model fine-tuning, retrieval-augmented generation (RAG), and model performance evaluation.

![](./public/imgs/arc3.png)

## News

🎉🎉 Easy Dataset Version 1.7.0 launches brand-new evaluation capabilities! You can effortlessly convert domain-specific documents into evaluation datasets (test sets) and automatically run multi-dimensional evaluation tasks. Additionally, it comes with a human blind test system, enabling you to easily meet needs such as vertical domain model evaluation, post-fine-tuning model performance assessment, and RAG recall rate evaluation. Tutorial: [https://www.bilibili.com/video/BV1CRrVB7Eb4/](https://www.bilibili.com/video/BV1CRrVB7Eb4/)

## Features

### 📄 Document Processing & Data Generation

- **Intelligent Document Processing**: Supports PDF, Markdown, DOCX, TXT, EPUB and more formats with intelligent recognition
- **Intelligent Text Splitting**: Multiple splitting algorithms (Markdown structure, recursive separators, fixed length, code-aware chunking), with customizable visual segmentation
- **Intelligent Question Generation**: Auto-extract relevant questions from text segments, with question templates and batch generation
- **Domain Label Tree**: Intelligently builds global domain label trees based on document structure, with auto-tagging capabilities
- **Answer Generation**: Uses LLM API to generate comprehensive answers and Chain of Thought (COT), with AI optimization
- **Data Cleaning**: Intelligent text cleaning to remove noise and improve data quality

### 🔄 Multiple Dataset Types

- **Single-Turn QA Datasets**: Standard question-answer pairs for basic fine-tuning
- **Multi-Turn Dialogue Datasets**: Customizable roles and scenarios for conversational format
- **Image QA Datasets**: Generate visual QA data from images, with multiple import methods (directory, PDF, ZIP)
- **Data Distillation**: Generate label trees and questions directly from domain topics without uploading documents

### 📊 Model Evaluation System

- **Evaluation Datasets**: Generate true/false, single-choice, multiple-choice, short-answer, and open-ended questions
- **Automated Model Evaluation**: Use Judge Model to automatically evaluate model answer quality with customizable scoring rules
- **Human Blind Test (Arena)**: Double-blind comparison of two models' answers for unbiased evaluation
- **AI Quality Assessment**: Automatic quality scoring and filtering of generated datasets

### 🛠️ Advanced Features

- **Custom Prompts**: Project-level customization of all prompt templates (question generation, answer generation, data cleaning, etc.)
- **GA Pair Generation**: Genre-Audience pair generation to enrich data diversity
- **Task Management Center**: Background batch task processing with monitoring and interruption support
- **Resource Monitoring Dashboard**: Token consumption statistics, API call tracking, model performance analysis
- **Model Testing Playground**: Compare up to 3 models simultaneously

### 📤 Export & Integration

- **Multiple Export Formats**: Alpaca, ShareGPT, Multilingual-Thinking formats with JSON/JSONL file types
- **Balanced Export**: Configure export counts per tag for dataset balancing
- **LLaMA Factory Integration**: One-click LLaMA Factory configuration file generation
- **Hugging Face Upload**: Direct upload datasets to Hugging Face Hub

### 🤖 Model Support

- **Wide Model Compatibility**: Compatible with all LLM APIs that follow the OpenAI format
- **Multi-Provider Support**: OpenAI, MiniMax, Ollama (local models), Zhipu AI, Alibaba Bailian, OpenRouter, and more
- **Vision Models**: Support Gemini, Claude, etc. for PDF parsing and image QA

### 🌐 User Experience

- **User-Friendly Interface**: Modern, intuitive UI designed for both technical and non-technical users
- **Multi-Language Support**: Complete Chinese, English, Turkish and Portuguese language support 🇹🇷
- **Dataset Square**: Discover and explore public dataset resources
- **Desktop Clients**: Available for Windows, macOS, and Linux

## Quick Demo

https://github.com/user-attachments/assets/6ddb1225-3d1b-4695-90cd-aa4cb01376a8

## Local Run

### Download Client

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

### Install with NPM

1. Clone the repository:

```bash
   git clone https://github.com/ConardLi/easy-dataset.git
   cd easy-dataset
```

2. Install dependencies (Node.js 20.12 or later):

```bash
   npm install
```

3. Build and start the app:

```bash
   npm run build

   npm run start
```

4. Open your browser and visit `http://localhost:1717`. The [first start](#first-start) asks for the setup token that the terminal shows

**Updating**: stop the app, then do one step at a time, and go on only when it shows no error. Use a new folder name for every update.

1. `mkdir ../easy-dataset-2026-12-26`
2. `cp -r prisma ../easy-dataset-2026-12-26`
3. `cp -r local-db ../easy-dataset-2026-12-26`
4. `git stash` sets aside changes to the program's files. Your data stays.
5. `git pull`
6. If step 4 set something aside, make those changes again; `git stash show -p` shows them. This includes `.env`: without your own `DATABASE_URL`, the app opens the default database.
7. `npm install`
8. `npm run build`
9. `npm run start`

### Using Docker Compose

`docker-compose.yml` builds the app from the code in this folder.

> **Note:** The ready-made image `ghcr.io/conardli/easy-dataset` and the installers on the releases page have no login until the project publishes a new version. Until then, everyone who can reach such an app can use it.

1. Clone the repository:

```bash
git clone https://github.com/ConardLi/easy-dataset.git
cd easy-dataset
```

2. Build and start the app. The first build takes several minutes:

```bash
docker compose up -d
```

> **Note:** The data stays in the `local-db` and `prisma` folders, the same ones that starting via NPM uses. The database file is created on first startup, no need to manually run `npm run db:push`. On Linux, files that the container makes belong to root: run `sudo chown -R "$USER" prisma local-db` before you start via NPM.

3. Open a browser and visit `http://localhost:1717`. The [first start](#first-start) asks for a setup token, which is in the log:

```bash
docker logs easy-dataset
```

**Updating, also from the ready-made image**

Do one step at a time, and go on only when it shows no error. The commands work in PowerShell and in Linux and macOS shells. Use a new folder name for every update, for example with today's date. If `docker ps` shows another container name than `easy-dataset`, use that one.

1. Stop the app: `docker stop easy-dataset`
2. Make a folder for a copy of your data: `mkdir ../easy-dataset-2026-12-26`
3. Copy the database: `docker cp easy-dataset:/app/prisma ../easy-dataset-2026-12-26`
4. Copy the files: `docker cp easy-dataset:/app/local-db ../easy-dataset-2026-12-26`
5. See which folders are outside the container: `docker inspect -f "{{range .Mounts}}{{.Source}} -> {{.Destination}}; {{end}}" easy-dataset`. This must show both `/app/prisma` and `/app/local-db`, and in front of them the `prisma` and `local-db` folders of this checkout. If one is missing or comes from another folder, the new container would start without that data: follow [Data Only in the Container](#data-only-in-the-container) before you go on.
6. Set aside changes to the program's files, which would stop the next step: `git stash`. Your data stays.
7. Get the new version: `git pull`
8. If you had changed `docker-compose.yml`, make those changes again; `git stash show -p` shows them. Keep `build: .` and the `environment` part, and do not bring back `image:`.
9. Only if you started the container with `docker run`: `docker rename easy-dataset easy-dataset-old`. Delete it once everything works.
10. Build and start: `docker compose up -d --build`. Without `--build`, the image built before stays in use.
11. Open `http://localhost:1717` in a private window. It must ask for a setup token or a login. If it shows projects instead, the old version is running: run `docker compose stop` and check step 8.

#### Data Only in the Container

Take the data from the copy of steps 3 and 4, which also holds what was mounted from another folder. If Linux refuses `mv` or `cp`, put `sudo` in front.

If `/app/prisma` was missing or came from another folder, first move old database files out of the way, if there are any, then copy:

- `mkdir ../easy-dataset-replaced-2026-12-26`
- `mv prisma/db.sqlite* ../easy-dataset-replaced-2026-12-26`
- `cp ../easy-dataset-2026-12-26/prisma/db.sqlite* prisma`

If `/app/local-db` was missing or came from another folder, first move the old folder out of the way, if there is one, then copy:

- `mv local-db ../easy-dataset-replaced-local-db-2026-12-26`
- `cp -r ../easy-dataset-2026-12-26/local-db local-db`

### Building with a Local Dockerfile

If you want to build the image yourself, use the Dockerfile in the project root directory:

1. Clone the repository:

```bash
git clone https://github.com/ConardLi/easy-dataset.git
cd easy-dataset
```

2. Build the Docker image:

```bash
docker build -t easy-dataset .
```

3. Run the container:

```bash
docker run -d \
  -p 1717:1717 \
  -v ./local-db:/app/local-db \
  -v ./prisma:/app/prisma \
  --name easy-dataset \
  easy-dataset
```

> **Note:** It is recommended to use the `local-db` and `prisma` folders in the current code repository directory as mount paths to maintain consistency with the database paths when starting via NPM.

> **Note:** The database file will be automatically initialized on first startup, no need to manually run `npm run db:push`.

4. Open a browser and visit `http://localhost:1717`. The [first start](#first-start) asks for the setup token from `docker logs easy-dataset`

## Accounts and Sharing

Everyone logs in with their own account and sees only their own projects and those shared with them.

### First Start

While there is no account, every page leads to the setup page. Enter the setup token and choose a username and password for the first admin.

- **Docker**: `docker logs easy-dataset` shows the token.
- **NPM**: the terminal shows the token.
- **Desktop client**: the token is already filled in.

The token changes at every start, so use the last one in the log.

To skip the setup page, give the first admin when you start the app. Replace `<pass>` with a password of 8 to 128 characters; the app refuses `<pass>` itself:

```bash
# Linux, macOS, Git Bash
ADMIN_USERNAME=admin ADMIN_PASSWORD='<pass>' docker compose up -d
```

```powershell
# PowerShell; the last line removes the values from this window
$env:ADMIN_USERNAME = 'admin'
$env:ADMIN_PASSWORD = '<pass>'
docker compose up -d
Remove-Item Env:ADMIN_USERNAME, Env:ADMIN_PASSWORD
```

Both only count while there is no account. Once you can log in, run `docker compose up -d` again without them, so that the password does not stay in the container's settings. Do not write it to `.env`: git tracks that file.

### Accounts, Sharing and Keys

- **Accounts**: admins add and disable accounts and set new passwords under account menu > Manage users. The app does not show them other people's projects, but they can set someone's password and log in as that person. Whoever has access to the computer can read the whole database.
- **Leaked password**: a new password logs the account out everywhere but does not stop its running tasks. If someone else knew the password, also stop the tasks or disable the account.
- **Sharing**: the owner of a project opens the menu on its card, clicks Share and enters the exact username. Members can change everything in the project, but only the owner can share or delete it.
- **Keys**: everyone enters their own API keys and tokens in the settings of each project. AI work always uses the key of the person who starts it. Saved keys are never shown again.

Anyone with an account can let the server call addresses in its network, which local models such as Ollama need. Give accounts only to people you trust.

### Forgotten Password

An admin can set a new one. If no admin can log in, use the command for your setup. It prints a new password and logs that account out everywhere:

```bash
# Docker
docker exec easy-dataset npm run reset-password -- <username>

# NPM, in the project folder
npm run reset-password -- <username>
```

In the desktop client, use the menu More > Reset Admin Password.

### Upgrading, Backup and Restore

An older database is upgraded at the next start (NPM: at the next `npm run build` or `npm run dev`), and saved as `db-backup-<date>-<time>.sqlite` before that. The backup is beside the database in `prisma`, or for the desktop client in `db-backups`, next to the folder that More > Open Data Directory opens. If the upgrade fails, the app does not start and says why.

The first admin becomes the owner of all projects that are already there, with their keys and tokens. Unfinished tasks are stopped and have to be started again.

The automatic backup holds only the database, not the files in `local-db`, and is made only before an upgrade. Copy both `prisma` and `local-db` for a complete backup, while the app is stopped. Backups are never deleted by the app and contain API keys, so protect them like the database.

#### Restoring a Backup

Do one step at a time, and go on only when it shows no error. The commands work in PowerShell and in Linux and macOS shells. Use a new folder name each time. If Linux refuses `mv` or `cp`, put `sudo` in front.

1. Stop the app. Docker: `docker stop easy-dataset`. NPM: Ctrl+C.
2. `mkdir ../easy-dataset-replaced-2026-12-26`
3. `mv prisma/db.sqlite* ../easy-dataset-replaced-2026-12-26`. Leave none of these files behind: an old `db.sqlite-journal` or `db.sqlite-wal` damages the restored database. This also keeps your current data, in case you choose the wrong backup.
4. `cp prisma/db-backup-20260101-120000.sqlite prisma/db.sqlite`, with the name of your backup
5. Start the app. Docker: `docker start easy-dataset`. NPM: `npm run build`, then `npm run start`.

To go back to the copy that you made before an update, use `cp ../easy-dataset-2026-12-26/prisma/db.sqlite* prisma` in step 4.

**Desktop client**: open the data folder with More > Open Data Directory and quit the app (Cmd+Q on macOS, where closing the window leaves it running). Move every file whose name starts with `db.sqlite` to a new folder. Copy the backup from `db-backups`, next to the data folder, into the data folder, rename it to `db.sqlite` and open the app.

A backup from before the accounts leads to the setup page again. The first setup moved the Hugging Face and MinerU tokens out of `local-db`, so also restore your copy of that folder, or enter them again.

### Environment Variables

| Variable                           | Meaning                                                                                                                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                             | Port of `npm run start` and `npm run dev`, 1717 by default; `npm run electron-dev` needs 1717. With Docker Compose, change the first number under `ports` instead                           |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | The first admin, see [First Start](#first-start)                                                                                                                                            |
| `TRUST_PROXY`                      | `1` only when nobody can reach the app without going through your reverse proxy, see [Access from Other Computers](#access-from-other-computers). Otherwise visitors can fake their address |
| `COOKIE_SECURE`                    | `true` or `false` sets whether the login only works over HTTPS. Without it, the app decides by the connection                                                                               |

Set them in the shell, or write a value in `docker-compose.yml`, such as `- TRUST_PROXY=1`.

### Access from Other Computers

Others in your network open `http://<address of your computer>:1717`. Over plain HTTP, people on the same network can intercept passwords and logins, so use it only in a network you trust and leave `COOKIE_SECURE` unset.

The app runs on Next.js 15, which gets security fixes only until January 31, 2027, see the [support policy](https://nextjs.org/support-policy). Update the app when a new version is out, and keep it on your own computer or in a network you trust.

Do not open port 1717 to the internet. If you need access from outside anyway, put a reverse proxy with HTTPS on the same computer, and change two lines in `docker-compose.yml`, so that nobody can go around it:

```yml
ports:
  - '127.0.0.1:1717:1717'
environment:
  - TRUST_PROXY=1
```

Then run `docker compose up -d`; a restart does not apply the change. `docker port easy-dataset` must show `127.0.0.1:1717` and no other address.

The proxy must add the visitor's address to `X-Forwarded-For`, without a port, and set `X-Forwarded-Proto`. Without `TRUST_PROXY=1`, all visitors count as one address, so wrong passwords from one person can block the login for everyone, and the login cookie is not limited to HTTPS. Started via NPM, the app listens on all addresses: block port 1717 in the firewall.

## Documentation

- View the demo video of this project: [Easy Dataset Demo Video](https://www.bilibili.com/video/BV1y8QpYGE57/)
- For detailed documentation on all features and APIs, visit our [Documentation Site](https://docs.easy-dataset.com/ed/en)
- View the paper of this project: [Easy Dataset: A Unified and Extensible Framework for Synthesizing LLM Fine-Tuning Data from Unstructured Documents](https://arxiv.org/abs/2507.04009v1)

## Community Practice

- [Complete test set generation and model evaluation with Easy Dataset](https://www.bilibili.com/video/BV1CRrVB7Eb4/)
- [Easy Dataset × LLaMA Factory: Enabling LLMs to Efficiently Learn Domain Knowledge](https://buaa-act.feishu.cn/wiki/GVzlwYcRFiR8OLkHbL6cQpYin7g)
- [Easy Dataset Practical Guide: How to Build High-Quality Datasets?](https://www.bilibili.com/video/BV1MRMnz1EGW)
- [Interpretation of Key Feature Updates in Easy Dataset](https://www.bilibili.com/video/BV1fyJhzHEb7/)
- [Foundation Models Fine-tuning Datasets: Basic Knowledge Popularization](https://docs.easy-dataset.com/zhi-shi-ke-pu)

## Contributing

We welcome contributions from the community! If you'd like to contribute to Easy Dataset, please follow these steps:

1. Fork the repository
2. Create a new branch (`git checkout -b feature/amazing-feature`)
3. Make your changes
4. Commit your changes (`git commit -m 'Add some amazing feature'`)
5. Push to the branch (`git push origin feature/amazing-feature`)
6. Open a Pull Request (submit to the DEV branch)

Please ensure that tests are appropriately updated and adhere to the existing coding style.

`npm test` and `npm run test:e2e` need Node 22.15 or later. The second one builds the app and tries it on a throwaway database, but replaces the `.next` folder, so stop a running app first.

## Join Discussion Group & Contact the Author

https://docs.easy-dataset.com/geng-duo/lian-xi-wo-men

## License

This project is licensed under the AGPL 3.0 License - see the [LICENSE](LICENSE) file for details.

## Citation

If this work is helpful, please kindly cite as:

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
  <sub>Built with ❤️ by <a href="https://github.com/ConardLi">ConardLi</a> • Follow me: <a href="./public/imgs/weichat.jpg">WeChat Official Account</a>｜<a href="https://space.bilibili.com/474921808">Bilibili</a>｜<a href="https://juejin.cn/user/3949101466785709">Juejin</a>｜<a href="https://www.zhihu.com/people/wen-ti-chao-ji-duo-de-xiao-qi">Zhihu</a>｜<a href="https://www.youtube.com/@garden-conard">Youtube</a></sub>
</div>
