#!/bin/sh
# 应用交付脚本（在 Linux 服务器的应用根目录执行，需要 Docker Engine、Compose 和 Shell）
# 用法：sh scripts/deliver.sh <操作> --env <test|production> [选项]
# 操作：test 检查与测试；build 检查、构建并推送镜像；deploy 部署；rollback 应用回退；
#      status 查看容器；stop 停止本实例的 gateway 及两套前后端。
# 参数：
#   --env <环境>          所有操作必填，仅 test 或 production，不从 APP_ENV 推断。
#   --commit <完整哈希>    build 必填且须等于干净工作目录的 HEAD；deploy 可用于核对 release。
#   --release <文件>       deploy 必填，指定 build 生成的 release.json，生产需有匹配的测试验证。
#   --strategy <策略>      single 或 blue-green；优先于 DEPLOY_STRATEGY，生产必须为 blue-green。
#                         均未设置时，test 默认 single，production 默认 blue-green。
#   --slot <blue|green>    rollback 的目标槽位，缺省使用状态记录中的上一槽位。
#   --env-file <文件>      环境变量文件，默认为 .env；同名进程环境变量优先。
#   --url <HTTPS地址>      deploy/rollback 的外部验证地址，优先于 PUBLIC_URL，须为 HTTPS origin。
# 配置：变量及凭据参考 .env.example；配置、日志及状态目录通过 APP_CONFIG_DIR、LOG_DIR、
#       DEPLOY_STATE_DIR 指定，部署实例通过 DEPLOY_INSTANCE 指定，缺省与 --env 相同。
# 示例：sh scripts/deliver.sh build --env test --commit <完整哈希>
#      sh scripts/deliver.sh deploy --env test --release <release.json路径>
#      sh scripts/deliver.sh rollback --env production --strategy blue-green
# test/build 完成后退出；deploy/rollback 共用预检、启动、验证和切流流程。
# 持久文件写宿主机，工具容器执行完删除；共享 HTTPS 入口及 Registry 登录须提前准备。
set -eu
if [ "${1:-}" = --help ]; then
    printf '%s\n' \
      '用法: sh scripts/deliver.sh <test|build|deploy|rollback|stop|status> --env <test|production> [选项]' \
      '选项: --strategy single|blue-green --commit <完整哈希> --release <记录路径> --slot blue|green --url <HTTPS origin> --env-file <文件>' \
      '默认: 环境文件.env；test策略single、production策略blue-green；实例名采用环境名。' \
      '必填期限: DEPLOY_TIMEOUT_SECONDS、DRAIN_TIMEOUT_SECONDS，均为1..600秒，无代码默认值。' \
      '目录: APP_CONFIG_DIR=config、LOG_DIR=runtime-logs、DEPLOY_STATE_DIR=runtime-deployment。' \
      '入口: 宿主机Nginx转发127.0.0.1:8802到gateway:8080；所有业务容器使用项目实例网络，无需共享网络。' \
      '构建需REGISTRY_HOST/REGISTRY_NAMESPACE；部署需PUBLIC_URL和MIGRATION_PRIMARY_USER/PASSWORD；其余变量见.env.example。' \
      '工具镜像固定版本，不支持DELIVERY_NODE_IMAGE/DELIVERY_TEST_IMAGE覆盖。'
    exit 0
fi
umask 077

# 1. 准备固定版本的工具运行环境；不读取环境中的镜像覆盖。
node_image=node:22-bookworm-slim
command -v docker >/dev/null 2>&1 || { echo '需要 Docker' >&2; exit 2; }
docker compose version >/dev/null

# 2. 解析输入：代码目录按原绝对路径挂入，env -0 从 stdin 传宿主机环境。
# Node 读取 .env/package.json，合并参数，stdout 返回转义后的 export；本步不写配置副本。
# eval 加载项目/版本、凭据及目录供后续使用，不直接执行 .env 内容。
# 返回的 DEPLOY_STATE_DIR 已追加 <项目>-<实例>，后续将其视为完整实例目录。
settings=$(env -0 | docker run --rm -i --workdir "$(pwd)" --volume "$(pwd):$(pwd)" \
    "$node_image" node scripts/delivery-config.mjs settings "$@")
eval "$settings"

# 3. 建立实例锁；已有锁立即退出。phase 用于事件，以下标志用于退出时判断恢复边界。
# CURRENT_SLOT 来自历史状态，TARGET_SLOT 是本次目标；export 后可传给辅助容器。
mkdir -p "$DEPLOY_STATE_DIR"
lock="$DEPLOY_STATE_DIR/lock"
mkdir "$lock" 2>/dev/null || { echo '该实例已有交付操作，核实上次操作后再处理锁目录' >&2; exit 1; }
phase=preflight
CURRENT_SLOT=
TARGET_SLOT=
export CURRENT_SLOT TARGET_SLOT
switched=0
committed=0
succeeded=0
candidate_started=0

# 数据辅助调用：helper <操作> [参数]，每次使用新的 Node 容器，以宿主机 UID/GID 运行。
# 挂载：代码/实例状态/日志目录 -> 同一绝对路径(读写)，配置目录 -> 同路径(只读)。
# 显式环境为下列控制变量；代码挂载内的 .env 仍可见，不代表工具无法读取凭据。
# state/release/slot/preflight 返回 export；record/image-record/commit-state 写文件且无变量返回。
helper() {
    # --release 在代码和状态目录外时，额外挂载其父目录，允许读取及测试验证结果回写。
    # 无需额外挂载时用 /dev/null 占位，/delivery-release 不存放交付数据。
    extra_mount="/dev/null"
    extra_target=/delivery-release
    if [ -n "$RELEASE_FILE" ]; then
        release_mount=$(dirname "$RELEASE_FILE")
        case "$release_mount/" in "$(pwd)/"*|"$DEPLOY_STATE_DIR/"*) ;; *) extra_mount=$release_mount; extra_target=$release_mount ;; esac
    fi
    docker run --rm --user "$(id -u):$(id -g)" --workdir "$(pwd)" --volume "$(pwd):$(pwd)" \
        --volume "$extra_mount:$extra_target" \
        --volume "$DEPLOY_STATE_DIR:$DEPLOY_STATE_DIR" \
        --env DEPLOY_STATE_DIR --env PROJECT_ID --env DEPLOY_INSTANCE --env APP_ENV \
        --env DEPLOY_OPERATION --env DEPLOY_STRATEGY --env BUILD_COMMIT --env BUILD_VERSION \
        --env RELEASE_FILE --env APP_CONFIG_DIR --env LOG_DIR --env CONFIG_CHECKSUM \
        --env PUBLIC_URL \
        --env DEPLOY_SLOT --env CURRENT_SLOT --env TARGET_SLOT \
        --env GATEWAY_IMAGE --env FRONTEND_IMAGE --env BACKEND_IMAGE \
        --volume "$APP_CONFIG_DIR:$APP_CONFIG_DIR:ro" --volume "$LOG_DIR:$LOG_DIR" \
        "$node_image" node scripts/delivery-config.mjs "$@"
}
# 统一调用宿主机 Compose：固定应用根目录、业务模板和 <项目>-<实例> 项目名。
# ENV_FILE 存在才显式指定；模板变量用于插值，容器仅接收模板 environment 或 -e 列出的值。
compose() {
    if [ -f "$ENV_FILE" ]; then
        docker compose --project-directory "$(pwd)" --env-file "$ENV_FILE" \
            -f deploy/compose.yaml -p "$COMPOSE_PROJECT_NAME" "$@"
    else
        docker compose --project-directory "$(pwd)" -f deploy/compose.yaml \
            -p "$COMPOSE_PROJECT_NAME" "$@"
    fi
}
# 追加 <实例状态目录>/events.jsonl：阶段、结果、退出码、版本、镜像及配置散列。
# 此记录不包含完整 Docker/npm 输出或迁移明细；stdout/stderr 仍由终端接收。
record() { helper record "$phase" "$1" "${2:-}"; }
# 退出恢复：保留原退出码，先记失败；切流后且状态未提交时尝试切回 CURRENT_SLOT。
# 确认路由恢复并排空后才停候选；首次失败保留资源；committed 后失败不自动切回。
# single 原地替换没有独立旧槽位保护。本函数不回退数据库，最后释放实例锁。
finish() {
    code=$?
    trap - EXIT INT TERM
    if [ "$succeeded" -ne 1 ]; then
        record failed "$code" || echo '交付失败记录写入失败' >&2
        recovered=0
        if [ "$switched" -eq 0 ]; then recovered=1; fi
        if [ "$switched" -eq 1 ] && [ "$committed" -ne 1 ] && [ -n "$CURRENT_SLOT" ]; then
            if compose exec -T gateway gateway-entrypoint switch "$CURRENT_SLOT"; then
                if compose exec -T gateway gateway-entrypoint drained "$DRAIN_TIMEOUT_SECONDS"; then
                    if compose exec -T gateway gateway-entrypoint finalize; then
                        phase=recovered
                        recovered=1
                        record succeeded || true
                    fi
                fi
            else
                echo '恢复原路由失败，保留两个槽位，需核对实际流量' >&2
            fi
        fi
        if [ "$recovered" -eq 1 ] && [ "$candidate_started" -eq 1 ] && [ -n "$CURRENT_SLOT" ] && [ "$TARGET_SLOT" != "$CURRENT_SLOT" ] && [ "$committed" -ne 1 ]; then
            compose stop -t 30 "frontend_$TARGET_SLOT" "backend_$TARGET_SLOT" || echo '候选槽位停止失败' >&2
        fi
        if [ -z "$CURRENT_SLOT" ] && [ "$committed" -ne 1 ] && [ -n "$TARGET_SLOT" ]; then
            echo '首次部署失败，候选资源保留供检查；重试前核对路由和状态' >&2
        fi
    fi
    rmdir "$lock" || true
    exit "$code"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# stage 写 started；load 捕获 helper stdout 并加载变量，写文件操作成功时输出可为空。
stage() { phase=$1; record started; }
load() { settings=$(helper "$@"); eval "$settings"; }

# 4. 读取 state.json，返回 CURRENT_SLOT、CURRENT_GATEWAY_IMAGE、PREVIOUS_SLOT 和当前三镜像。
# 首次无文件时返回空值；路由已存在却无确认状态时阻断，避免覆盖中断发布留下的资源。
mkdir -p "$APP_CONFIG_DIR" "$LOG_DIR"
load state
if [ -z "$CURRENT_SLOT" ] && [ -f "$DEPLOY_STATE_DIR/gateway/upstreams.conf" ]; then
    echo '已有路由但缺少已确认状态，先核对中断发布结果' >&2
    exit 1
fi
# 4.1 status 只打印本实例容器列表；stop 停 gateway 和两套前后端，保留状态、日志及镜像。
if [ "$DEPLOY_OPERATION" = status ]; then
    compose ps
    succeeded=1
    exit 0
fi
if [ "$DEPLOY_OPERATION" = stop ]; then
    stage stop
    compose --profile blue --profile green stop
    record succeeded
    succeeded=1
    exit 0
fi
# 5. test/build 的公共检查。宿主机代码目录 -> /workspace(读写)，生成物会写回宿主机。
# /dev/null -> /workspace/.env(只读) 遮盖业务环境文件，仅显式传入 TEST_ 环境变量。
# npm 输出在终端；依赖、覆盖率和报告在代码目录；退出码非零阻断，成功写 checks 事件。
run_checks() {
    stage checks
    set --
    for name in $(env | sed -n 's/^\(TEST_[A-Z0-9_]*\)=.*/\1/p'); do set -- "$@" --env "$name"; done
    docker run --rm "$@" --volume "$(pwd):/workspace" --workdir /workspace \
        --volume /dev/null:/workspace/.env:ro \
        mcr.microsoft.com/playwright:v1.65.1-noble \
        sh -c 'npm ci && npm run check && npm test -- --coverage && npm run test:e2e'
    record succeeded
}
if [ "$DEPLOY_OPERATION" = test ]; then run_checks; succeeded=1; exit 0; fi
# 6. build：核对完整 commit/干净工作区，测试通过后按 gateway/frontend/backend 构建推送。
# 镜像 tag = <registry>/<namespace>/<项目>-<组件>:<版本>-sha-<commit>。
# Dockerfile 通过构建上下文 COPY 源码，不挂载宿主机 dist；镜像保存于 Docker/Registry。
if [ "$DEPLOY_OPERATION" = build ]; then
    git_commit=$(git rev-parse HEAD)
    [ "$BUILD_COMMIT" = "$git_commit" ] || { echo '构建 commit 必须匹配工作目录 HEAD' >&2; exit 2; }
    [ -z "$(git status --porcelain --untracked-files=normal)" ] || { echo '构建工作目录必须干净' >&2; exit 2; }
    : "${REGISTRY_HOST:?缺少 REGISTRY_HOST}" "${REGISTRY_NAMESPACE:?缺少 REGISTRY_NAMESPACE}"
    run_checks
    for component in gateway frontend backend; do
        stage "build-$component"
        image="$REGISTRY_HOST/$REGISTRY_NAMESPACE/$PROJECT_ID-$component:$BUILD_VERSION-sha-$BUILD_COMMIT"
        if docker manifest inspect "$image" >/dev/null 2>&1; then echo '镜像 tag 已存在，拒绝覆盖' >&2; exit 1; fi
        docker build --build-arg "BUILD_COMMIT=$BUILD_COMMIT" --build-arg "BUILD_VERSION=$BUILD_VERSION" \
            -f "deploy/$component.Dockerfile" -t "$image" .
        docker push "$image"
        docker pull "$image"
        # inspect 的 stdout -> digest -> helper 参数；逐项写 release.json 的 commit/version/images。
        # 中途失败可能留下不完整记录，deploy 会检查三项齐全；本步不会自动启动部署。
        digest=$(docker image inspect --format '{{index .RepoDigests 0}}' "$image")
        helper image-record "$component" "$digest"
        record succeeded
    done
    succeeded=1
    exit 0
fi

# 7. 以下仅 deploy/rollback：取得目标版本和槽位，不覆盖 CURRENT_SLOT 所代表的旧状态。
# rollback 从 state.json 的指定槽位或 previous_slot 返回目标槽位、版本、commit 和镜像。
if [ "$DEPLOY_OPERATION" = rollback ]; then
    load slot
    [ "$TARGET_SLOT" != "$CURRENT_SLOT" ] || { echo '回退目标已经是活动槽位' >&2; exit 2; }
else
    # release 返回 BUILD_COMMIT/BUILD_VERSION 和三镜像 digest，供拉取、启动及外部版本验证。
    # 生产额外要求记录中的测试验证与这组 commit/digest 匹配；本步只读不写。
    : "${RELEASE_FILE:?部署需提供 --release 发布记录}"
    load release
    # 首次选 blue；blue-green 选备用槽位；single 更新当前槽位，发布期间可能中断。
    TARGET_SLOT=blue
    if [ -n "$CURRENT_SLOT" ]; then
        TARGET_SLOT=$CURRENT_SLOT
        if [ "$DEPLOY_STRATEGY" = blue-green ]; then
            [ "$CURRENT_SLOT" = blue ] && TARGET_SLOT=green || TARGET_SLOT=blue
        fi
    fi
fi
export TARGET_SLOT
# 8. preflight 创建两槽位日志、gateway/assets 目录，返回原始 YAML 的 CONFIG_CHECKSUM。
# 写权限先按工具用户检查，后面还会以 backend 用户检查；散列用于状态及事件追溯。
stage preflight
load preflight
if [ -n "$CURRENT_SLOT" ]; then
    # ps 返回容器 ID；read-slot 返回挂载目录里的活动槽位，必须与历史 CURRENT_SLOT 一致。
    gateway_id=$(compose ps -q gateway)
    [ -n "$gateway_id" ] || { echo '活动状态存在但 gateway 缺失，先核对恢复' >&2; exit 1; }
    running_slot=$(compose exec -T gateway gateway-entrypoint read-slot)
    [ "$running_slot" = "$CURRENT_SLOT" ] || { echo '状态记录与 gateway 路由不一致' >&2; exit 1; }
    running_drain=$(compose exec -T gateway printenv DRAIN_TIMEOUT_SECONDS)
    [ "$running_drain" = "$DRAIN_TIMEOUT_SECONDS" ] || { echo '排空期限变化需要先维护重建 gateway，本次保留活动入口' >&2; exit 1; }
fi

# 普通发布保持 gateway 容器和 digest；入口镜像变化须安排维护升级，迁移前即阻断。
if [ -n "${CURRENT_GATEWAY_IMAGE:-}" ] && [ "$GATEWAY_IMAGE" != "$CURRENT_GATEWAY_IMAGE" ]; then
    echo 'gateway 镜像变化需要独立维护升级，本次保留活动入口' >&2
    exit 1
fi
# 9. 按 digest 拉取三镜像；deploy 的前后端 OCI revision -> label，必须匹配 BUILD_COMMIT。
# Docker 输出留在终端，后续仅以退出码判断；gateway 不检查应用 revision。
stage images
for component in FRONTEND_IMAGE BACKEND_IMAGE GATEWAY_IMAGE; do
    eval 'reference=$'"$component"
    docker pull "$reference"
    if [ "$DEPLOY_OPERATION" = deploy ] && [ "$component" != GATEWAY_IMAGE ]; then
        label=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$reference")
        [ "$label" = "$BUILD_COMMIT" ] || { echo '镜像 commit 与发布记录不符' >&2; exit 1; }
    fi
done
# 供 Compose 插值；虽然两组变量都设置，后面仅 up TARGET_SLOT，不自动替换另一个槽位。
export FRONTEND_BLUE_IMAGE="$FRONTEND_IMAGE" BACKEND_BLUE_IMAGE="$BACKEND_IMAGE"
export FRONTEND_GREEN_IMAGE="$FRONTEND_IMAGE" BACKEND_GREEN_IMAGE="$BACKEND_IMAGE"
# 10. 解析 Compose 后用一次性 backend 容器检查配置和写权限，命令成功无变量返回。
# 挂载：APP_CONFIG_DIR/<env>.yaml -> /app/config/<env>.yaml(只读)；
# LOG_DIR/<项目>/<实例>/<目标槽位> -> /app/logs(读写)。失败不会启动候选服务。
phase=configuration
compose config --quiet
compose run --rm --no-deps --entrypoint node "backend_$TARGET_SLOT" -e \
    'const fs=require("fs"), y=require("yaml"); const c=y.parse(fs.readFileSync("/app/config/"+process.env.APP_ENV+".yaml","utf8")); if(c.server.host!=="0.0.0.0" || c.server.port!==3100 || c.logging.directory!=="logs" || 2*c.server.shutdownTimeoutMs+5000>=30000) throw Error("容器配置需监听0.0.0.0:3100、日志目录logs，HTTP及日志退出预算加5秒须小于30秒"); fs.accessSync("/app/logs",fs.constants.W_OK);'
if [ "$DEPLOY_OPERATION" = deploy ]; then
    # 11. deploy 显式迁移；rollback 跳过。使用同一 backend digest 和上一步相同挂载。
    # 仅本次命令将迁移账号替换进 POSTGRES_PRIMARY_USER/PASSWORD；正式服务仍用业务账号。
    # main.js 读取 primary 配置及镜像内 sql/primary，修改数据库并登记版本。
    # JSON 明细只输出终端，脚本不解析/落盘；仅退出码为 0 才写成功事件并继续。
    stage migration
    : "${MIGRATION_PRIMARY_USER:?缺少迁移账号}" "${MIGRATION_PRIMARY_PASSWORD:?缺少迁移凭据}"
    POSTGRES_PRIMARY_USER="$MIGRATION_PRIMARY_USER" POSTGRES_PRIMARY_PASSWORD="$MIGRATION_PRIMARY_PASSWORD" \
    compose run --rm --no-deps -e POSTGRES_PRIMARY_USER -e POSTGRES_PRIMARY_PASSWORD \
        --entrypoint node "backend_$TARGET_SLOT" dist/backend/db/migrations/main.js up \
        --source primary --config /app/config --env "$APP_ENV"
    record succeeded
fi
# 12. 启动目标槽位并等健康检查，超时由 DEPLOY_TIMEOUT_SECONDS 控制。
# backend 挂载同第10步，应用日志写宿主机；frontend 页面来自镜像，assets -> /archive(读写)。
# candidate_started 在调用前置位，使部分启动后失败也能进入候选清理判断。
stage candidate
candidate_started=1
compose --profile "$TARGET_SLOT" up -d --wait --wait-timeout "$DEPLOY_TIMEOUT_SECONDS" \
    "frontend_$TARGET_SLOT" "backend_$TARGET_SLOT"
network="$COMPOSE_PROJECT_NAME-internal"
# 一次性 frontend 将镜像内 _next/static 复制到 /archive/_next/static，即宿主机状态目录/assets。
# 保留旧散列资源，支持旧页面延迟加载；无变量返回，以退出码判断是否继续。
compose run --rm --no-deps --entrypoint sh "frontend_$TARGET_SLOT" -c \
    'mkdir -p /archive/_next/static; cp -R /usr/share/nginx/html/_next/static/. /archive/_next/static/'
if [ -z "$CURRENT_SLOT" ]; then
    # 首次启动 gateway，ACTIVE_SLOT 决定初始路由；已有入口不重新 up。
    # 状态目录/gateway -> /etc/nginx/runtime(读写)，assets -> /archive(只读)。
    export ACTIVE_SLOT="$TARGET_SLOT"
    compose up -d gateway
fi
# 临时探测容器无文件挂载，通过内部网络直接访问候选页面和后端 live。
# 响应体丢弃，两个 wget 均成功才写 candidate 成功；不检查数据库可达或页面交互。
docker run --rm --network "$network" --entrypoint sh "$GATEWAY_IMAGE" -c \
    "wget -qO- --timeout=10 http://frontend_$TARGET_SLOT:8080/ >/dev/null && wget -qO- --timeout=10 http://backend_$TARGET_SLOT:3100/api/health/live >/dev/null"
record succeeded

# 13. 蓝绿切流：在现有 gateway 执行 switch，写 upstream/备份/旧 worker PID/active-slot。
# gateway 内先 nginx -t 再 reload；退出码成功后仍需外部验证，此时尚未提交 state.json。
# switched 提前置位，使切流命令本身失败也尝试恢复原槽位。
stage activation
if [ "$TARGET_SLOT" != "$CURRENT_SLOT" ] && [ -n "$CURRENT_SLOT" ]; then
    switched=1
    compose exec -T gateway gateway-entrypoint switch "$TARGET_SLOT"
fi
# 14. 临时容器加入实例网络，经宿主机 HTTPS 入口验证 live 和 deployment-version.json。
# DEPLOY_CA_FILE -> /tmp/deploy-ca(只读)，未配置则挂 /dev/null；保持证书校验。
# live 响应丢弃，版本响应匹配 BUILD_COMMIT 后打印终端；不返回变量，以退出码决定继续。
stage probe-public
docker run --rm --network "$network" --entrypoint sh \
    --volume "${DEPLOY_CA_FILE:-/dev/null}:/tmp/deploy-ca:ro" "$GATEWAY_IMAGE" -c \
    "wget -qO- --timeout=10 ${DEPLOY_CA_FILE:+--ca-certificate=/tmp/deploy-ca} '$PUBLIC_URL/api/health/live' >/dev/null && wget -qO- --timeout=10 ${DEPLOY_CA_FILE:+--ca-certificate=/tmp/deploy-ca} '$PUBLIC_URL/deployment-version.json' | grep -F '$BUILD_COMMIT'" probe-public
record succeeded
# 15. drained 读取 gateway 挂载目录中的旧 worker PID，等待其退出，超时则失败恢复。
stage drain
compose exec -T gateway gateway-entrypoint drained "$DRAIN_TIMEOUT_SECONDS"
# 16. commit-state 无变量返回：写 state.json 的活动/上一槽位、镜像、版本和配置散列。
# test 且有 RELEASE_FILE 时回写匹配的 verification；写入失败尝试恢复旧状态并抛错。
# 此时尚未停止旧槽位；committed=1 后的清理失败不会自动切回或撤销验证标记。
load commit-state
committed=1
# 17. 删除 gateway 切流备份/PID文件，再给旧前后端30秒停止；保留日志、容器及历史镜像。
compose exec -T gateway gateway-entrypoint finalize
if [ -n "$CURRENT_SLOT" ] && [ "$TARGET_SLOT" != "$CURRENT_SLOT" ]; then
    compose stop -t 30 "frontend_$CURRENT_SLOT" "backend_$CURRENT_SLOT"
fi
# 完成事件使用新的 CURRENT_SLOT；下次命令从 state.json 读取，不依赖本进程内存。
# succeeded=1 后退出处理仅释放锁；完整终端输出不会自动归档到 events.jsonl。
CURRENT_SLOT="$TARGET_SLOT"
export CURRENT_SLOT
phase=completed
record succeeded
succeeded=1
