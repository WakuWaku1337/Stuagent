# 生产发布与验收

生产只有一台机器，没有 staging。凡是写生产的操作，按本文件走，不要临时拼命令。

## 目标

| 项 | 值 |
| --- | --- |
| 入口 | `http://8.148.185.212:3000`（Nginx → `127.0.0.1:3001` → 容器 3000） |
| 容器 / 镜像 | `edu-agent` / `docker-edu-agent` |
| 源码 | `/opt/edu-agent`（无 git、无 `web/dist`） |
| compose | `/opt/edu-agent/docker/docker-compose.cloud.yml` |
| 数据卷 | `docker_app_data` → `/app/data/edu.db` |
| 备份 | `/opt/edu-agent-backups` |
| SSH | `ssh -i "C:\Users\13421\.ssh\aliyun_8.148.185.212.pem" root@8.148.185.212` |

生产未配 HTTPS：`window.isSecureContext=false`，依赖安全上下文的浏览器能力（系统通知等）必须走降级分支。

## 发布

1. 备份数据库（`VACUUM INTO`，拿到一致快照）：
   `docker exec -w /app/server edu-agent npm run backup`
   再把 `/app/data/backups/edu-<stamp>.db` 复制到宿主 `/opt/edu-agent-backups/`。
2. 标记回滚镜像：`docker tag <当前镜像ID> docker-edu-agent:rollback-<YYYYMMDD>-<slug>`。
3. 同步源码：Windows 上没有可用的 bash/rsync，用 `scp` **逐文件**覆盖。只传本次改动的文件；`.env`、`models`、`uploads`、`data` 一律不覆盖。
4. 重建：`cd /opt/edu-agent/docker && docker compose -f docker-compose.cloud.yml up -d --build`。
5. 核验：容器 `healthy`；`curl 127.0.0.1:3001/health`；`curl -o /dev/null -w '%{http_code}' 127.0.0.1:3000/`；新入口资源 200；需要时查表结构。

## 核验查询：传脚本，不要内联

远程内联 `node -e` 的引号会被 PowerShell 和远端 shell 各吃一遍，容易炸（本仓库踩过）。固定做法：

```powershell
scp -i <key> .scratch/<probe>.cjs root@8.148.185.212:/tmp/
ssh -i <key> root@8.148.185.212 "docker cp /tmp/<probe>.cjs edu-agent:/tmp/ && docker exec edu-agent node /tmp/<probe>.cjs"
```

查询用 `node:sqlite` 的 `DatabaseSync('/app/data/edu.db')`，只读库路径，不要写。

## 回滚

`docker tag docker-edu-agent:rollback-<stamp> docker-edu-agent:latest`，再 `up -d`（不要 `--build`）。回滚只换镜像，不动数据卷；新增的表会留在卷里，属空表，无迁移负担。

## 验收账号

生产 `REGISTRATION_OPEN=0`，只能建号：`docker exec -w /app/server -e USER_CREATE_NAME=<name> -e USER_CREATE_PASSWORD=<pwd> edu-agent npm run user:create`。首次登录强制改密。

清理只适用于**没产生任何资料**的验收账号。删除范围是这 5 张表：

```sql
DELETE FROM auth_events WHERE user_id = ?;
DELETE FROM sessions WHERE user_id = ?;
DELETE FROM focus_sessions WHERE learner_id = ?;
DELETE FROM focus_settings WHERE learner_id = ?;
DELETE FROM users WHERE user_id = ?;
```

有 `documents` / `learning_plans` / `conversations` 等数据的账号**不要**用这段 SQL：还有 27 张带 `learner_id` 的表、`uploads` 目录和向量库需要一起处理，目前没有删号脚本，需要单独设计。
