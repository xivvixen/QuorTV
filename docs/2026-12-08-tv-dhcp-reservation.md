# 2026-12-08 电视 DHCP 静态保留核查（iStoreOS 192.168.0.1）

## 结论

客厅 / 主卧 两台电视的静态保留**已经存在并且已生效**（配置文件 `/etc/config/dhcp` mtime = 12-07 18:43，`uci changes dhcp` 为空，说明已 commit），本次只做核查与取证，未改动任何配置。

| 主机名 | MAC（wlan0） | 保留 IP | 现值 | 状态 |
| --- | --- | --- | --- | --- |
| tv-ke-ting（客厅） | 84:3e:1d:a6:f4:11 | 192.168.0.166 | 192.168.0.166 | 一致 |
| tv-zhu-wo（主卧） | 84:3e:1d:90:16:d9 | 192.168.0.228 | 192.168.0.228 | 一致 |
| tv-ci-wo（次卧） | b8:ab:62:a0:f5:25 | 192.168.0.133 | 未上线 | 待核 |

## 取证

```
# 1) UCI 里确有 host 段
uci show dhcp | grep -A3 "host\[4\]\|host\[5\]"
dhcp.@host[4].name='tv-ke-ting'   dhcp.@host[4].mac='84:3e:1d:a6:f4:11'   dhcp.@host[4].ip='192.168.0.166'
dhcp.@host[5].name='tv-zhu-wo'    dhcp.@host[5].mac='84:3e:1d:90:16:d9'   dhcp.@host[5].ip='192.168.0.228'

# 2) 生成的 dnsmasq 配置里确实带上了
grep -E "84:3e:1d" /var/etc/dnsmasq.conf.*
dhcp-host=84:3e:1d:a6:f4:11,192.168.0.166,tv-ke-ting
dhcp-host=84:3e:1d:90:16:d9,192.168.0.228,tv-zhu-wo

# 3) 租约表按名字绑定到保留 IP
cat /tmp/dhcp.leases | grep 84:3e:1d
1796756670 84:3e:1d:a6:f4:11 192.168.0.166 tv-ke-ting 01:84:3e:1d:a6:f4:11
1796743631 84:3e:1d:90:16:d9 192.168.0.228 tv-zhu-wo  01:84:3e:1d:90:16:d9

# 4) 名字解析 + ARP 双向对齐
nslookup tv-ke-ting.lan 127.0.0.1  -> 192.168.0.166
nslookup tv-zhu-wo.lan  127.0.0.1  -> 192.168.0.228
ip neigh | grep 192.168.0.166 -> lladdr 84:3e:1d:a6:f4:11 REACHABLE
ip neigh | grep 192.168.0.228 -> lladdr 84:3e:1d:90:16:d9 REACHABLE

# 5) 没有第二个 v4 DHCP 抢答
uci get dhcp.odhcpd.maindhcp -> 0   （odhcpd 只做 RA/DHCPv6）
uci get dhcp.lan.dhcpv4      -> server
```

## 池范围与其它设备

- 动态池 `dhcp.lan.start=100` / `limit=150`（即 192.168.0.100–249），租期 12h；保留地址不会被动态池分配出去。
- 现有 host 条目共 9 条：4 台 Frigate 摄像头（.51–.54）、3 台电视（.166/.228/.133）、`phone-chenpenghui`（.181）等。

## 待办 / 已知缺口

1. **次卧电视 MAC 待核**：保留表里是 `b8:ab:62:a0:f5:25 → .133`，但租约表里出现同 OUI 的另一地址 `b8:ab:62:ab:fa:48 → .218`。次卧电视当前关机，无法确认两者是否同一台（若电视换过网卡/改过 MAC，则 .133 这条是旧记录）。开机后可执行 `adb shell ip link show wlan0` 对比。
2. **有线口未保留**：两台电视的 eth0 MAC（客厅 `2c:e0:32:7c:e5:66`、主卧 `2c:e0:32:7f:71:95`）没有单独保留。若以后插网线，会拿到池内随机地址。注意 dnsmasq 不允许两个 dhcp-host 指向同一 IP，所以不能简单复制一条；正确做法是插网线后改用 eth0 MAC 那一条。

## 变更与回退（本次未执行）

```bash
# 新增/修改保留（示例）
uci add dhcp host
uci set dhcp.@host[-1].name='tv-ke-ting'
uci set dhcp.@host[-1].mac='84:3e:1d:a6:f4:11'
uci set dhcp.@host[-1].ip='192.168.0.166'
uci commit dhcp && /etc/init.d/dnsmasq restart

# 删除第 N 条并回退
uci delete dhcp.@host[N] && uci commit dhcp && /etc/init.d/dnsmasq restart
```

回退风险：dnsmasq restart 会让全网 DHCP 短暂中断数秒，已在用设备不受影响（租约保留）。
