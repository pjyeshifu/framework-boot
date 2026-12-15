#!/bin/sh
# 网关容器入口与切流脚本（由容器启动或交付脚本调用）
# 用法：gateway-entrypoint [switch <blue|green>|read-slot|drained <秒数>|finalize]
# 宿主机示例：docker compose -f deploy/compose.yaml -p <Compose项目名> exec -T \
#               gateway gateway-entrypoint read-slot
# 无参数：首次生成路由后以前台模式启动 Nginx。
# switch <槽位>：校验新路由并平滑 reload，记录旧 worker 和活动槽位。
# read-slot：输出活动槽位；drained <秒数>：按显式期限等待旧 worker 退出。
# finalize：删除切流备份和旧 worker 记录，由交付流程在验证及排空后调用。
# 配置：运行目录固定 /etc/nginx/runtime；管理操作以该目录为工作目录。
# 路径在 gateway 容器内解析，路由及槽位记录写入挂载的运行目录。
set -eu

# 1. 确定持久运行目录及路由文件位置。
case "${1:-}" in switch|read-slot|drained|finalize) runtime_dir=. ;; *) runtime_dir=/etc/nginx/runtime ;; esac
upstreams_file="$runtime_dir/upstreams.conf"

# 2. 根据目标槽位生成临时 upstream 配置，使用 Docker DNS 解析对应服务。
write_upstreams() {
    slot=$1
    case "$slot" in
        blue|green) ;;
        *) echo "invalid slot: $slot" >&2; exit 2 ;;
    esac
    cat >"$upstreams_file.tmp" <<EOF
upstream active_frontend {
    zone frontend 64k;
    resolver 127.0.0.11 valid=10s ipv6=off;
    server frontend_${slot}:8080 resolve;
}

upstream active_backend {
    zone backend 64k;
    resolver 127.0.0.11 valid=10s ipv6=off;
    server backend_${slot}:3100 resolve;
}
EOF
}

# 3. 切换路由时保留旧配置，校验或 reload 失败时尝试恢复。
switch_slot() {
    write_upstreams "$1"
    backup_file="$upstreams_file.previous"
    if [ -f "$upstreams_file" ]; then
        cp "$upstreams_file" "$backup_file"
    fi
    mv "$upstreams_file.tmp" "$upstreams_file"
    if ! nginx -t; then
        if [ -f "$backup_file" ]; then
            mv "$backup_file" "$upstreams_file"
        else
            rm -f "$upstreams_file"
        fi
        exit 1
    fi
    # 3.1 在 reload 前保存旧 worker PID，供交付流程等待连接排空。
    ps -o pid,args | awk '/nginx: worker process/ && !/awk/ { print $1 }' >"$runtime_dir/draining.tmp"
    if ! nginx -s reload; then
        if [ -f "$backup_file" ]; then
            mv "$backup_file" "$upstreams_file"
            nginx -s reload || true
        fi
        exit 1
    fi
    # 3.2 reload 成功后发布排空记录及活动槽位，再由外部流程验证实际流量。
    mv "$runtime_dir/draining.tmp" "$runtime_dir/draining"
    printf '%s\n' "$1" >"$runtime_dir/active-slot.tmp"
    mv "$runtime_dir/active-slot.tmp" "$runtime_dir/active-slot"
}

# 4. 执行容器内管理命令，完成后退出，不再启动第二个 Nginx 主进程。
case "${1:-}" in
    switch)
        [ "$#" -eq 2 ] || exit 2
        switch_slot "$2"
        exit 0
        ;;
    read-slot)
        cat "$runtime_dir/active-slot"
        exit 0
        ;;
    drained)
        # 4.1 逐秒检查已记录的旧 worker，全部退出才成功，超过期限返回失败。
        limit=${2:?缺少排空期限}
        case "$limit" in ''|*[!0-9]*) exit 2 ;; esac
        [ "$limit" -ge 1 ] && [ "$limit" -le 600 ] || exit 2
        elapsed=0
        while [ -f "$runtime_dir/draining" ]; do
            pending=0
            while read -r worker; do
                if kill -0 "$worker" 2>/dev/null; then pending=1; fi
            done <"$runtime_dir/draining"
            [ "$pending" -eq 0 ] && exit 0
            [ "$elapsed" -lt "$limit" ] || { echo '旧 Nginx worker 尚未排空' >&2; exit 1; }
            sleep 1
            elapsed=$((elapsed + 1))
        done
        exit 0
        ;;
    finalize)
        # 4.2 清理本次切流的辅助文件，保留路由和活动槽位记录。
        rm -f "$runtime_dir/draining" "$upstreams_file.previous"
        exit 0
        ;;
esac

# 5. 容器启动时仅在没有有效路由文件时生成初始配置，重启沿用已有路由。
case "${DRAIN_TIMEOUT_SECONDS:-}" in ''|*[!0-9]*) echo '缺少有效 DRAIN_TIMEOUT_SECONDS' >&2; exit 2 ;; esac
[ "$DRAIN_TIMEOUT_SECONDS" -ge 1 ] && [ "$DRAIN_TIMEOUT_SECONDS" -le 600 ] || exit 2
printf 'worker_shutdown_timeout %ss;\n' "$DRAIN_TIMEOUT_SECONDS" >"$runtime_dir/shutdown.conf"
if [ ! -s "$upstreams_file" ]; then
    write_upstreams "${ACTIVE_SLOT:-blue}"
    mv "$upstreams_file.tmp" "$upstreams_file"
    printf '%s\n' "${ACTIVE_SLOT:-blue}" >"$runtime_dir/active-slot"
fi

# 6. 用 Nginx 替换入口进程，接收容器生命周期信号。
exec nginx -g 'daemon off;'
