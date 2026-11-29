# 宿主机 Nginx 统一入口

生产服务器 `8.148.185.212` 使用宿主机 Nginx 监听公网端口，容器只绑定回环：

| 公网端口 | 后端容器 |
| --- | --- |
| 80 | `127.0.0.1:8081` ecom-store-front |
| 3000 | `127.0.0.1:3001` edu-agent |
| 8008 | `127.0.0.1:8009` ecom-agent-gate |
| 8100 | `127.0.0.1:8101` ecom-web-admin |

## 安装

```bash
sudo cp *.conf /etc/nginx/conf.d/
sudo rm -f /etc/nginx/conf.d/default.conf
sudo nginx -t && sudo systemctl enable --now nginx
```

RHEL / Alibaba Cloud Linux 还需要注释掉 `/etc/nginx/nginx.conf` 中默认的
`server { listen 80; ... }` 块，避免与 `ecom-store.conf` 的 `default_server` 冲突。

## 后续 HTTPS

域名解析和证书就绪后，在对应 server 块增加 `listen 443 ssl`、证书路径，
并把 80 端口改为跳转即可；容器内部端口不需要再调整。