# 官网 HTTPS 续期

生产环境为 Ubuntu 24.04。部署用户的 crontab 每天 03:17（上海时间）运行
`scripts/platform/renew-eliangai-certificate.sh`，日志在 `.config/eliangai-cert-renew.log`。
脚本在宿主机执行 lego，分开管理以下两组证书。每组包括裸域和 www。

| 域名 | Nginx 证书链 | 私钥 |
| --- | --- | --- |
| eliangai.com | ssl/eliangai.com/fullchain.pem | ssl/eliangai.com/privkey.pem |
| scivisualizer.com | ssl/scivisualizer.com.crt | ssl/scivisualizer.com.key |

## 日常检查

在服务器项目根目录以 deploy 用户执行。

```bash
bash scripts/platform/renew-eliangai-certificate.sh --dry-run
bash scripts/platform/renew-eliangai-certificate.sh
```

第一条命令仅向 Let's Encrypt 测试环境申请。测试账户、证书和日志位于
`.config/acme-host/staging/`，不会覆盖生产文件或重载 Nginx。
第二条命令使用 `.config/acme-host/production/`，在剩余有效期约 30 天时续证。
检查各站的两个域名、有效期、证书链和公私钥匹配情况，验证通过才发布。
证书无变化时检查本机两个 SNI 地址，已加载正确证书时直接结束。
某站出错时另一个站继续执行，命令最终返回非零状态。各站最近一次
lego 运行记录在相应目录的 `域名.log`。私有状态和备份不能提交到 Git。

更新时以 Linux renameat2 交换同一文件系统上的待发布文件和现有文件。
原文件保留在 `.config/acme-host/backups/` 本次生成的子目录。
向现有 Nginx 主进程发送 HUP，然后校验各个 SNI 的实际证书与签发结果一致。
发布失败时换回原文件并重新加载。无需创建容器、进入容器或重启平台。
如需人工恢复，先暂停续证任务，确认备份证书有效且可与密钥匹配，
成对恢复相应站点的证书和密钥，向 frontend 发送 HUP 并核对公网 TLS 后再恢复任务。
原 Certbot 的账户和归档保留在 `ssl/letsencrypt/`，不能与现行脚本并行部署。

## 主机迁移

优先从安全备份恢复项目下 `.config/acme-host/`（deploy 所有，目录权限 0700）
及 `ssl/`。保留 `ssl/acme-webroot/.well-known/acme-challenge/` 的 Nginx 读取权限。
四个域名必须在公网 80 端口不跳转地返回验证文件。
使用 Ubuntu 官方软件源的 lego。初次安装使用 4.9.1-2ubuntu0.24.04.3。

```bash
base="$PWD/.config/acme-host"
mkdir -p -m 700 "$base" "$base"/{bin,staging,production}
pkg=$(mktemp -d "$base/pkg.XXXXXXXX")
(cd "$pkg" && apt-get download lego && dpkg-deb -x lego_*.deb extracted)
install -m 700 "$pkg/extracted/usr/bin/lego" "$base/bin/lego"
```

仅当生产签发记录缺失且确需重新签发时，先跑测试环境，再对缺失的站点执行一次以下命令。
确认域名、联系地址及 CA 条款与当前部署一致。日常任务不会自动重复首签。

```bash
domain=scivisualizer.com  # 另一组使用 eliangai.com
test ! -e "$base/production/certificates/$domain.crt" && (
    umask 022
    "$base/bin/lego" --path "$base/production" --server https://acme-v02.api.letsencrypt.org/directory \
      --accept-tos --email support@eliangai.com --key-type ec256 --http \
      --http.webroot "$PWD/ssl/acme-webroot" -d "$domain" -d "www.$domain" run
)
```

执行日常检查命令并核对四个公网地址。确认 cron 为 active 且部署用户只有一条续期记录。
