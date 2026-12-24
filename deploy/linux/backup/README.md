# 夜间备份观察模式

## 服务边界

- 保留现有 dsh-sales-backup.timer 和主单元。覆盖文件位于 /etc/systemd/system/dsh-sales-backup.service.d/observe-1223.conf，唯一入口为 /usr/local/lib/dsh-sales-backup/observe-1223/backup_observe.py。脚本由 root 管理，Python 3.11 以上，依赖 rsync。发布销售程序时不要覆盖或删除该配置。
- 先验证 /var/lib/dsh-sales 与 /backup 是不同的挂载卷。观察模式只写新目录、校验清单和报告，不自动清理旧快照、未完成目录、演练目录或发布资料。只允许有一个备份入口。观察满七个正常夜间运行日后复核，未获确认不启用到期删除。
- 上线前先在隔离的 Linux 环境执行 `python3 -B tests/backup_observe_test.py -v`，并用已有快照的独立副本验证连续两次生成和恢复。实际部署仅替换备份任务的 ExecStart、重载 systemd 管理器，不重启销售及网关。核查 `systemctl show dsh-sales-backup.service -p ExecStart -p DropInPaths` 和定时器下次触发时间。
- 每份新快照含 data、etc、core.service.d、BACKUP.json 和 SHA256SUMS。分别备份 SQLite，再逐库 quick_check，并回读文件清单。录音在不同备份点之间可共享硬链接。不要在原快照打开可写数据库或原地编辑附件。
- 仅对脚本 STATIC 中的五个固定路径进行归档。首次将静态材料存到同一备份盘上的 sales-static-1223-v1/data，逐文件核对并复核其 SQLite。正常日备由 STATIC.json 引用该归档。静态材料发生变化或无法核验时，程序尝试全量备份并在报告中标记 included-in-full。检查原因，不要强制替换已被引用的归档。
- 备份成功后，/backup/sales-observation/<时间>.json 记录快照、文件字节数、数据库数量和仅按日期筛选的 age_review_only。文件字节数并非扣除硬链接后的实际用量。最近 15 个不同快照日和 14 天内的快照受保护。历史目录有清单不代表已经完成恢复验证。失败时检查服务结果、日志和临时目录，不得直接清空残留。

## 恢复与退出观察

1. 在隔离卷保持 `dsh-sales/<时间>` 和 `sales-static-1223-v1` 的相对层级，复制选定快照。如存在 STATIC.json，必须同时复制其指定的独立归档。保留所有者、权限及时间，先校验两套 SHA256SUMS 和引用的清单摘要。可在隔离环境导入本模块并调用 `verify_set(快照的绝对Path对象)`，不要把备份程序当作校验命令直接启动。
2. 复制 data 到独立恢复目录。需要完整历史布局时，将已核对的静态归档 data 按原层级补入空缺路径，不覆盖已有文件。恢复配置与 Core 单元前复核现行授权、密钥和名单。仅为历史恢复保留采集器安装材料，不启动已下线的采集功能。
3. 在恢复副本检查数据库完整性、客户权限、M1 进线水位、飞书回执、截图和录音。禁止重发或用旧快照覆盖线上增量。逐库备份不代表多库事务快照，部署切换仍需专门恢复点。
4. 观察程序异常时先保留既有备份、核对磁盘和日志。必要时在下次触发前按审批切到无清理的全量备份入口，核对唯一 ExecStart 和下一次触发时间。直接撤销覆盖文件会恢复旧脚本的两处删除行为。未经确认禁止这样操作。
