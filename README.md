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

`docker compose up -d` alone keeps using an image that was built before, so add `--build`. Stop the app and copy both data folders first (on Windows, use Git Bash):

```bash
docker compose down
mkdir ../easy-dataset-backup
cp -r prisma local-db ../easy-dataset-backup/
git checkout -- prisma
git pull
docker compose up -d --build
```

`git checkout -- prisma` undoes changes that older images made to the program files there; your data stays. If you started the container with `docker run`, remove it with `docker rm -f easy-dataset` instead of `docker compose down`. If you changed `docker-compose.yml`, take over the line `build: .` in place of `image: ...`, and the `environment` part.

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

The token changes at every start, so use the last one in the log. To skip the setup page, start with `ADMIN_USERNAME` and `ADMIN_PASSWORD` (in PowerShell, set them with `$env:` first):

```bash
ADMIN_USERNAME=admin ADMIN_PASSWORD='choose your own' docker compose up -d
```

Both only count while there is no account. Afterwards, run `docker compose up -d` once more without them, so that the password does not stay in the container's settings. Do not write it to `.env`: git tracks that file.

### Accounts, Sharing and Keys

- **Accounts**: admins add and disable accounts and set new passwords under account menu > Manage users. They do not see the projects of other people.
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

To restore a backup in Docker, use its name in the third line:

```bash
docker compose stop
rm -f prisma/db.sqlite-wal prisma/db.sqlite-shm
cp -f prisma/db-backup-20260101-120000.sqlite prisma/db.sqlite
docker compose start
```

A backup from before the accounts leads to the setup page again. The first setup moved the Hugging Face and MinerU tokens out of `local-db`, so also restore your copy of that folder, or enter them again.

### Environment Variables

| Variable                           | Meaning                                                                                                                                                                                               |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                             | Port of `npm run start` and `npm run dev`, 1717 by default; `npm run electron-dev` needs 1717. With Docker Compose, change the first number under `ports` instead                                     |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | The first admin, see [First Start](#first-start)                                                                                                                                                      |
| `TRUST_PROXY`                      | `1` when the app is only reachable through a reverse proxy that adds `X-Forwarded-For` (addresses without a port) and `X-Forwarded-Proto`. Otherwise leave it out, or visitors can fake their address |
| `COOKIE_SECURE`                    | `true` or `false` sets whether the login only works over HTTPS. Without it, the app decides by the connection                                                                                         |

Set them in the shell, or write a value in `docker-compose.yml`, such as `- TRUST_PROXY=1`.

### Access from Other Computers

Others in your network open `http://<address of your computer>:1717`. Over plain HTTP, people on the same network can intercept passwords and logins, so use it only in a network you trust and leave `COOKIE_SECURE` unset. Do not open the port to the internet: put a reverse proxy with HTTPS in front of it.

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
