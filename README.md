# framework-boot

面向 Codex 的 AI Native 产研项目脚手架，包含产品设计模板和多套独立的应用工程模板，提供配套的 AGENTS 指引与项目级 Skill。

## 1. 创建业务项目

以本仓库为模板创建业务项目后，向 Coding Agent 提供项目标识、用途及所选模板（Next.js + Node.js 或 Next.js + Go），并让它初始化项目。

## 2. 开始使用

在项目中与 Coding Agent 对话，参考以下示例。Coding Agent 执行流程见 [项目协作指引](AGENTS.md)。

### 产品设计与验证

- 产品设计与迭代规划：

    ```text
    开展产品设计与迭代规划。
    业务目标与用户：<要解决的问题及使用者>。
    本次范围：<希望交付的内容及暂不包含的内容>。
    已有资料与约束：<资料路径、现有能力及限制>。
    ```

- Demo 设计与验证：

    ```text
    基于 <产品设计文件路径> 制作 <Demo 名称>。
    验证目标与范围：<希望验证的流程、规则或体验>。
    ```

### 应用开发

- 创建开发提案：

    ```text
    创建 OpenSpec change 提案。
    产品迭代：<路线图中的迭代名称>。
    本次范围：<该迭代中要实现的功能范围>。
    ```

- 实施与应用验收：

    ```text
    按已确认的方案，实施并验收 <change 标识>。
    ```

- 归档变更：

    ```text
    归档已验收的 <change 标识>。
    ```

### 产品验收与反馈

```text
验收 <路线图中的迭代名称>。
访问与运行条件：<地址、环境及准备方式>。
```

## 3. 目录导航

```text
framework-boot/
├── README.md                    # 仓库介绍、目录导航与项目创建方式
├── AGENTS.md                    # 项目协作指引（产品设计、应用开发与产品验收的协作流程）
├── .agents/skills/              # 全仓库共用的项目级 Skill
├── .gitignore                   # 全仓库的 Git 忽略规则
├── product/                     # 产品定义与验证
│   ├── design.md                # 业务目标、产品范围、功能规则与体验设计
│   ├── roadmap.md               # 产品迭代、交付边界与验收目标
│   ├── references/              # 沟通记录、调研和参考资料
│   └── demos/                   # 产品原型及验证结论（按需创建）
├── app/                         # 业务项目的正式应用，初始化前为空
├── app_template_next_node/      # Next.js + Node.js 应用工程模板
│   ├── README.md                # 安装、配置、运行与部署
│   └── AGENTS.md                # 应用开发指引（应用开发流程与工程规范入口）
└── app_template_next_go/        # Next.js + Go 应用工程模板
    ├── README.md                # 安装、配置、运行与部署
    └── AGENTS.md                # 应用开发指引（应用开发流程与工程规范入口）
```

