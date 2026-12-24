---
title: 给十年前的学习平板装上 Windows 10、Linux 和 Android 11
published: 2026-12-24
updated: 2026-12-24
description: 借助 AI 给十年前的 32 位学习平板解除限制，装上高版本安卓、Debian Linux 和 Windows 10。
tags: [折腾, Android, Linux, Windows, 嵌入式, AI]
category: 探索
image: "./assets/photo-11-woa-w3-desktop.jpg"
draft: false
---

:::warning
**声明**

1. 本文不涉及任何商业用途，隐去了具体品牌信息，下文统一称这台平板为 SA32。文章不会提供任何原厂固件、系统镜像、专有驱动、解限方法、测试签名文件或相关脚本工具；折腾结束后，本地相关临时镜像和专有文件都已清理删除。
2. 文中实拍照片经过 AI 脱敏处理，去除了背景、反光及可能暴露隐私的内容，但保留了屏幕上的所有原始细节信息。
3. 本次折腾中大量的代码编写、日志分析、驱动开发与问题排查由 AI 协助完成，文章也使用了 AI 辅助整理和校对，如果无法接受可退出。
:::

## 缘起

手头有一台大约十年前生产的 32 位学习平板，代号 SA32，2+32 GB 的配置，搭载一颗炬力 ATM7059A 处理器，出厂系统是带使用限制的 Android 5.1.1。

放在以前，遇到这种冷门处理器、厂商没有公开内核源码的老平板，我大概只会上网搜一下有没有现成的刷机包，找不到基本也就到此为止了。但现在已经是大 AI 时代，这段时间看到不少借助 AI 写底层驱动、给旧设备移植系统的案例，我也起了念头：既然网上没有现成的包，能不能让 AI 陪着我一步步试试看，这台十年前的 32 位学习平板到底能折腾到什么程度？

结果这一试就是四天，从解除限制、升级和降级安卓，一路折腾到了原生 Debian Linux，最后甚至在平板自带的内置存储上跑起了完整的 Windows 10 桌面。下面是这四天的折腾记录。

![SA32 硬件边界与全线多系统落地路线](./assets/diag-01-hardware-roadmap.png)

---

## 一、平板的配置与分区

在拿到实机前，我先花了一天时间研究这台平板的软硬件底子，搞清楚它支持什么、不支持什么。

### 1. 硬件配置

| 模块 | 规格 |
| :--- | :--- |
| SoC 与 CPU | Actions ATM7059A / S500，四核 Cortex-A9 ARMv7-A 32 位，最高 1.356 GHz |
| GPU 与显示 | PowerVR SGX544MP rev 115，OpenGL ES 2.0，1280×800 LVDS 屏幕 |
| 内存与存储 | 2 GB RAM，32 GB 内置 eMMC，其中内置用户存储区约 19 GB |
| 无线与外设 | Broadcom AP6255 5GHz Wi-Fi，Goodix GT9110 触屏，Bosch BMA222 重力计，Lite-On LTR-507ALS 光距传感器，ATC2603C 电源管理芯片 |
| 原厂内核 | Linux 3.10.37 闭源二进制 `uImage`，未开启 SELinux 强制模式 |

其中有几个物理上绕不过去的限制：

1. **不支持 64 位指令集**：只能跑 32 位 ARMv7 系统，现代 64 位系统如 Android 15 以上版本、Windows 10/11 ARM64 都不可能运行。
2. **GPU 止步 OpenGL ES 2.0**：不支持 Vulkan，也没有面向 Windows 的 WDDM 显卡驱动。
3. **Cortex-A9 既没有 ARM 虚拟化扩展，也没有 ARM Generic Timer**：不支持 KVM 硬件虚拟化，如果后面真要装 Windows，系统定时器也得自己想办法。

好在查原厂图形库时发现了一个有利条件：这套 PowerVR SGX544MP 的用户态动态库，包括 `libEGL_POWERVR_SGX544_115.so`、`libGLESv2_POWERVR_SGX544_115.so`、`gralloc.ATM705X.so` 和 `hwcomposer.ATM705X.so`，全栈都是纯 C 编译，不依赖 Android 上层的 C++ 运行库，只依赖最基础的几个纯 C 动态库。这几个库后来在更高版本的安卓和 Debian 12 上都派上了用场。

### 2. 如何在保留原系统的情况下折腾

虽然这台老平板已经没什么日常价值，但我还是不想把它刷成砖。所以除了提前做完整备份之外，我还希望全程保留原厂 Android 5.1.1，最好新系统折腾坏了重启一下就能退回来。

看了 SA32 的分区布局，事情正好有解。这块内置 eMMC 把常规开机和恢复模式拆在了两个独立的 VFAT 分区里：

- `/dev/block/acta` 是主启动分区，存放原厂 Android 5.1.1 的内核和引导内存盘，全程不改。
- `/dev/block/actc` 和 `/dev/block/acte` 分别是原厂系统分区和数据分区，正常按电源键永远从这里启动。
- `/dev/block/actb` 是独立的恢复启动分区，只有在执行 `reboot recovery` 时才会被引导器加载。
- `/dev/block/actk` 是约 19 GB 的内置 FAT32 用户存储区。

既然常规启动和恢复启动互不干扰，我把 `actb` 原来的引导文件备份为 `BOOT.ORG` 留在原地，后续要尝试的新系统——不管是其他版本的安卓还是 Debian Linux——都打包成独立的 ext4 镜像文件，放在 `actk` 用户区的子目录里。

每次切换系统，只需要替换 `actb` 里一个 1 到 2 MB 的轻量 `boot.img`。这个引导镜像里的 `preinit` 脚本启动后会挂载用户存储区，用 `losetup` 挂上目标系统的镜像文件，按需加载自编译的兼容内核模块，最后执行 `switch_root` 把根文件系统移交给目标系统的 `init`。

![双槽位分区布局与两段式 switch_root 引导原理](./assets/diag-02-zero-brick-slots.png)

这样一来，就算新系统卡在开机画面或者直接黑屏，长按电源键重启也能安全回到原厂 Android 5.1.1。后面几天调试的时候，这个退路用得相当频繁。

---

## 二、实机到手：备份、解除限制与系统清理

实机到手后，我先把各个关键分区完整备份到了电脑上。

这台学习平板出厂的 Android 5.1.1 带有一套面向当年学习场景的使用限制，锁定了常规桌面与应用安装，连恢复模式里的常规维护菜单也被裁掉了。不过年代久远，这套机制并不复杂。确认硬件状态正常、内存确实是完整 2 GB 后，我解除了使用限制，恢复了正常桌面与开发者调试能力，又停用了二十多个早年遗留的工厂测试和无用后台组件，配置好了局域网调试连接。

顺手也把原厂 3.5 MB 的开机动画换成了自己压制的轻量自定义开机动画，直接放在 `/data/local/bootanimation.zip`，不动 `/system` 分区，删掉文件就能还原。清理之后，原厂 5.1.1 的开机时间降到了 34 秒左右。

---

## 三、Android 四代共存：4.4.4、5.1.1、8.1 与 11

既然平板原本跑的就是安卓，最自然的第一步就是先试试在不换 2013 年 Linux 3.10.37 原厂内核的前提下，能把安卓版本升到多高。

### 1. Android 8.1

原本也想过直接上 Android 11，但考虑到 5.1 和 11 之间跨度太大，我决定先拿 LineageOS 15.1 也就是 Android 8.1 试试水。

Android 5.1 到 8.1 最大的变化是 Google 引入了 Project Treble 架构，原本单一的 `/dev/binder` 被拆成了 `binder`、`hwbinder` 和 `vndbinder` 三个独立通道，并新增了 Scatter-Gather 传输协议。原厂 3.10.37 内核只有最老的单一 Binder 驱动，直接启动 Android 8.1 时所有 HIDL 硬件服务都会报错退出。

虽然没有原厂内核源码，好在它支持动态加载外部内核模块。我让 AI 从原厂内核镜像中核对出精确的内核符号表、`vermagic` 字符串和结构体偏移，再用便携版 ARM GCC 交叉编译链从零编出了匹配原厂内核的 `hwbinder.ko` 和 `vndbinder.ko`。加载这两个模块后，之前报错的 HIDL 服务就能正常启动了。

内核通信修好之后，屏幕先是亮了背光但画面全黑。看日志定位到是原厂 5.1 的 `hwcomposer.ATM705X.so` 在 Android 8.1 的 HWC1 硬件叠加路径上行为异常。在 `/system/etc/powervr.ini` 里加上 `HALHWCForceGLES=1` 强制走 OpenGL ES 合成，完整的 Android 8.1 桌面立刻亮了出来。接着补齐 `/data/misc/wifi/WifiConfigStore.xml` 权限和传感器输入节点的属主，Wi-Fi、触屏、亮度调节、扬声器和重力感应都恢复了正常。

![SA32 实机运行 Android 8.1 LineageOS 15.1](./assets/photo-01-android81.jpg)

### 2. Android 4.4.4

装完 Android 8.1 之后，我又起了另一个念头：既然能升级，那能不能往下兼容一代？这台平板只有 2 GB 内存，硬件本身也是 2014 到 2016 年的规格，装个 Android 4.4.4 说不定比原厂 5.1.1 轻快不少。

我找来同样使用 PowerVR SGX544 的 CyanogenMod 11 平板镜像做基底，反向复用 SA32 原厂 5.1.1 的硬件库。本以为降级会省事一些，结果还是碰上了五个具体问题：

1. **5.1 动态库在 4.4 Bionic 上缺符号**：原厂 5.1 图形库用到了 `atof`、`rand`、`getpagesize`、`stpcpy` 等 Android 5.0 才加入 Bionic 的导出符号，以及 `libunwind.so`。我让 AI 写了一个零外部依赖的 `libshim_kk.so` 通过 `LD_PRELOAD` 全局注入，再配一个 `libunwind.so` 桩库，让原厂 19 个核心库没有缺失符号地装了进去。
2. **`ueventd` 软链死循环**：CM11 内存盘里的 `sbin/ueventd` 和 `sbin/watchdogd` 软链指向 `/init`，而我写的引导脚本刚好占了 `/init`，导致开机秒重启。把原版 `init` 重命名为 `/init.cm11` 并改好软链指向后解决。
3. **`/dev/nvhost-ctrl` 权限挡住普通应用**：Actions 平台的 PowerVR 驱动会创建 `/dev/nvhost-ctrl` 设备节点，默认权限 `0600`，导致 root 权限的 SurfaceFlinger 能亮屏，但开机动画和所有非 root 应用都报 `EGL_BAD_ALLOC`。把 GPU 与 ION 相关设备节点规则置顶写进 `ueventd.rc` 后问题消失。
4. **背光库缺失与音频配置语法不兼容**：从原厂 5.1 补入 `libbacklight.so` 修好亮度条；又把原厂 Audio HAL 3.0 嵌套写法的 `audio_policy.conf` 改成 4.4 HAL 2.0 要求的顶层 `global_configuration` 写法，扬声器立刻出声。
5. **Wi-Fi 固件路径被改写**：旧版 `libhardware_legacy.so` 会试图替换内核已加载好的 AP6255 固件路径，打一个 4 字节 Thumb 补丁让切换函数直接返回 0，保持内核原装固件即可正常连上 5GHz Wi-Fi。

Android 4.4.4 的流畅度有点出乎意料：它不需要像 8.1 那样强制 GLES 合成，可以直接走原生 HWC 1.3 硬件合成，开机稳定后可用内存还有 1.24 GB，滑动桌面比原厂 5.1.1 还要轻快。

![SA32 实机运行 Android 4.4.4 CyanogenMod 11](./assets/photo-02-android44.jpg)

### 3. Android 11

接下来继续往上试，目标是 LineageOS 18.1，也就是 Android 11 API 30。在几个安卓版本里，Android 11 是最费事的一个，因为 Linux 3.10.37 和 Android 11 之间差了好几代内核特性，前前后后一共处理了八个主要问题：

![Android 11 在 Linux 3.10.37 上的兼容层架构](./assets/diag-03-android11-compat.png)

1. **跳过一阶段挂载导致根目录只读**：由于 `switch_root` 直接切入了二阶段 `init`，Android 11 启动时尝试在只读根目录创建 `/mnt/user` 会报错重启。我在入口脚本里提前挂载 `/mnt` tmpfs 并建好 `/mnt/vendor`、`/mnt/product` 和 `/debug_ramdisk`。
2. **缺少 cgroup v2**：Linux 3.10.37 不支持 cgroup2、也没有 `cpuset` 和 `schedtune`，我直接精简了 `/system/etc/cgroups.json`，只保留内核真实支持的 `cpu`、`cpuacct`、`memory` 和 `freezer`。
3. **32 位与 64 位 Binder ABI 冲突**：LineageOS 18.1 用户态全部按 64 位 Binder ABI 也就是 Protocol v8 编译，而原厂 3.10 和前面给 8.1 编译的模块都是 32 位 Protocol v7，导致 `libhidlbase.so` 启动即崩溃。我重新编译了 `binder8.ko`、`hwbinder8.ko` 和 `vndbinder8.ko`，取消 32 位宏定义、修复 3.10 上游 `BC_DEAD_BINDER_DONE` 和缓冲区释放边界问题，并加上十一条编译期结构体偏移静态校验，开机后把 `/dev/binder` 等节点软链到新驱动。
4. **缺少 `PR_CAP_AMBIENT` 权能机制**：Linux 4.3 才加入 ambient capabilities，Android 11 的 `init` 解析 `.rc` 中的 `capabilities` 行时会把原有权限清掉，导致 `logd` 退出、`netd` 建路由报 `EPERM`。去掉几个关键系统服务 `.rc` 里的 `capabilities` 声明并以 `root` 拉起，同时对 `logd` 做最小化跳过，日志和网络栈恢复正常。
5. **旧版 HWC 1.1 与 Audio HAL 2.0 空指针**：Android 11 的 `libhwc2on1adapter.so` 和 `audio@6.0-impl.so` 会调用老版 HAL 未实现的空指针回调，直接段错误。定位反汇编跳过这两个空指针调用分支后，显示和音频服务稳了下来。有意思的是，Android 8.1 上解决黑屏的 `HALHWCForceGLES=1` 到了 Android 11 反而成了崩溃元凶，它会让 `HWC2On1Adapter` 把最大图层数读成 0。
6. **BoringSSL 强依赖 `getrandom` 系统调用**：启动到 `system_server` 时，`SettingsProvider` 调用 `SecureRandom` 每次都报 `SIGABRT`。查下来是因为 384 号系统调用 `getrandom` 到 Linux 3.17 才引入，而 Android 11 的 `libcrypto.so` 在 FIPS 完整性校验范围内，收到 `ENOSYS` 直接调用 `abort` 退出，改二进制文件又会破坏校验。最后我让 AI 写了一个 4 KB 的内核模块 `sa32_syscall_compat.ko`，在 `stop_machine` 保护下原子替换 ARM32 系统调用入口 `vector_swi` 尾部的未实现跳转指令，不动 `uImage` 和 `libcrypto.so`，直接在内核层补齐了 384 号 `sys_getrandom` 和 382 号 `sys_renameat2`。
7. **没有振动马达却死等振动服务**：这台平板根本没有振动马达，我删掉了振动服务的 `.rc`，却忘了同步删 `/vendor/etc/vintf/manifest.xml` 里的 `IVibrator` 声明。结果 Android 11 每次开机都在主线程死等振动马达 60 秒，等不到就触发看门狗重启。删掉这条声明后立刻正常了。
8. **Wi-Fi、背光与 FAT32 loop 死锁**：分别修掉了第三方 `libwifi-hal.so` 覆盖 AP6255 固件路径的问题，并将背光节点软链到 `backlight.2`。调试日志时还碰到一个隐蔽坑：在 FAT32 上通过 loop 挂载 `system.img` 时，后台不能高频调用全局 `sync`，否则开机 I/O 高峰期会直接导致存储线程集体进入 `D` 状态卡死。

这八个问题全部处理完后，Android 11 顺利进入了桌面，GPU 硬件加速、5GHz Wi-Fi、触屏、扬声器、亮度条、重力与光距传感器都能正常工作。

![SA32 实机运行 Android 11 LineageOS 18.1 截屏](./assets/screen-android11.png)

这样一来，这台平板上就同时有了 Android 4.4.4、5.1.1、8.1 和 11 四个版本的安卓系统。镜像全部留在用户区，切换系统时替换 `actb/boot.img` 只需约三秒，再重启即可进入对应版本。其中滑动最轻快的是 Android 4.4.4，应用兼容性最好的自然是 Android 11。

---

## 四、安装原生 Debian 12 与开启 GPU 硬件加速

安卓本身用的就是 Linux 内核，既然四个版本的安卓都跑起来了，那能不能直接装个 Debian 呢？

沿用同样的隔离方案，因为用户存储分区 `actk` 是 FAT32，单个文件不能超过 4 GiB，我给 Debian 12 bookworm armhf 分配了一个 3.8 GB 的 `rootfs.img` 镜像，由 `actb` 里的轻量 `initramfs` 挂载并 `switch_root` 启动。

### 1. 启动 Debian 12

Debian 倒是很快启动进了命令行，但拿 2013 年的安卓定制版 3.10.37 内核去带 2023 年的 Debian 12，马上碰到了四个问题：

| 现象 | 原因 | 解决办法 |
| :--- | :--- | :--- |
| 普通用户跑 `apt` 或浏览器全部断网，报 `EACCES` | 原厂内核开启了安卓特有的 `CONFIG_ANDROID_PARANOID_NETWORK` | 创建 `aid_inet` 组号 3003 与 `aid_net_raw` 组号 3004，把系统与日常用户全加进去 |
| 开机后 `/dev` 几乎为空，缺块设备、声卡和输入节点 | 原厂内核关闭了 `CONFIG_DEVTMPFS` | 写开机脚本扫描 `/sys`，动态 `mknod` 补全设备节点 |
| `systemd` 无法作为 PID 1 启动 | 缺少 4.x 以上内核的 cgroup 与新系统调用 | 锁定 `sysvinit-core`，装包一律带 `--no-install-recommends` |
| OpenSSH 9.2 连上去立刻断连 | 新版权限隔离与老内核 seccomp 冲突 | 22 端口替换为轻量的 `dropbear` 配合 ED25519 公钥登录 |

### 2. XFCE4 桌面

考虑到平板只有 2 GB 内存，我先装了比较轻量的 Xorg 加 XFCE4，再配一个 Onboard 屏幕键盘。

装好桌面以后，Wi-Fi、扬声器和触摸屏都还有问题。无线通过加载原厂 5GHz Wi-Fi 模块解决；声卡从原厂安卓 5.1.1 采样导出 `/etc/asound.state`，开机执行 `alsactl restore` 恢复扬声器路由；触摸屏则是因为原厂 `ctp_goodix_touch.ko` 没有上报 `BTN_TOUCH`，Xorg 的 `evdev` 驱动把它误判成了鼠标，在 `xorg.conf` 里关闭相对坐标轴、保留绝对坐标轴后就可以正常触控了。顺手还把电源键默认的关机动作改成了背光开关，防止误按直接关机。

![SA32 实机运行 Debian 12 XFCE4 与 Onboard 触控键盘](./assets/photo-03-linux-xfce.jpg)

### 3. 给 Debian 开启硬件加速

XFCE4 跑的是纯 CPU 帧缓冲软渲染，拖窗口能感觉到卡顿。前面提到的那几个原厂纯 C 图形库，这时候就派上了用场。通过 `libhybris` 桥接层，可以在标准 Debian glibc 环境里直接调用 Android 5.1.1 的闭源 PowerVR 驱动，让现代 Wayland 桌面用上 SGX544MP 硬件加速。

启动时直接把原厂 `/dev/block/actc` 以只读方式挂载到 `/android/system`，这样就不用再复制一份驱动文件，也不会改写原厂分区。加载 `pvrsrvkm.ko` 与 `dc_owl.ko` 后运行 `pvrsrvctl --start --no-module`，内核日志直接确认用户态与内核态 DDK 版本 `3052601` 匹配。

![Debian 12 硬件加速 Wayland 图形栈](./assets/diag-04-linux-wayland-stack.png)

接着从源码逐层编译整套 Wayland 图形栈：

1. **编译 `libhybris`**：用 `halium-5.1` 头文件和 `droidian/libhybris` 源码编译，开启 Wayland、GLVND 与 hwcomposer 后端，注释掉 5.1 头文件缺失的两个无关 Vulkan 符号。编完跑原生 glibc OpenGL ES 探针，输出 `GL_RENDERER: PowerVR SGX 544MP` 与 `OpenGL ES 2.0 build 1.12@3052601`，说明 Debian 里已经可以调用这颗 GPU 了。
2. **修改 `wlroots` 的 HWC 1.3 后端**：这一步最麻烦。上游 `droidian/wlroots` 主要面向更新的 HWC 2.0 设备，在 SA32 的 HWC 1.3 上需要改四处：用条件编译屏蔽 5.1 头文件不存在的 HWC 2.0 路径；修复 `backend.c` 里一处错误码判断写反的上游逻辑，去掉多余的 24 位深度与 8 位模板缓冲约束并将 `visual_id` 置 0，解决找不到合法 EGL 配置的问题；补全空壳的 HWC 1.3 回调注册函数，触发热插拔并加上 1280×800 默认分辨率回退；在 `output.c` 里对下一帧时间戳做范围钳位，消除 `timerfd_settime` 报 `EINVAL`，输出刷新率稳定在 60 Hz。
3. **调通 `phoc`、`Phosh` 与 `Squeekboard`**：`wlroots` 直接会话模式需要控制终端且怕 `SIGHUP`，我用一个小守护脚本通过 `setsid` 与 `TIOCSCTTY` 绑定 `tty1` 并屏蔽挂断信号拉起合成器；如果设置了 `WLR_LIBINPUT_NO_DEVICES=1`，合成器不会创建 `wl_seat` 导致触摸屏不可用，所以必须起 `systemd-udevd` 配一条 udev 规则把 Goodix 触屏标进 `seat0` 让 `libinput` 接管；同时改用独立 runtime 路径避开 PAM 清理目录并修正 `dconf` 属主，补装 `gnome-settings-daemon-common` 防止缺 schema 崩溃。
4. **Phosh 启动从 50 秒降到 1.3 秒**：一开始启动 Phosh 每次都要黑屏等足足 50 秒，而且次次都是整整 50 秒。翻 D-Bus 日志才发现，它一直在等电源管理服务响应，超时时间 25 秒，一共等了两次。把 `/usr/libexec/upowerd` 拉起来对接 SA32 的电池和充电器节点后，Phosh 桌面启动直接降到了 1.3 秒，Squeekboard 宽屏软键盘也能正常弹出。合着之前将近 49 秒都在等一个根本没启动的服务。

XFCE4 和硬件加速的 Phosh 装在同一个 3.8 GB 的镜像里，桌面放了一个切换图标，点一下就能相互切换。体验上 XFCE4 更贴近传统电脑桌面，但拖窗口靠 CPU 软渲略卡；Phosh 则是触控优先的移动端布局，有 GPU 硬件加速后滑动顺畅不少。

![SA32 实机运行 Debian 12 硬件加速 Wayland Phosh 桌面](./assets/screen-linux-phosh.png)

---

## 五、冲击 Windows 10

安卓和 Linux 都跑起来了，接下来就到了我个人最感兴趣的部分：在这台原本只有传统 U-Boot、没有 UEFI、没有 ACPI 的 32 位安卓平板上，能不能装上 Windows 10？

### 1. Windows 版本的选择

先看硬件给出的现实约束：

- **没有显卡驱动**：PowerVR SGX544MP 在 Windows 下没有适配炬力 ATM7059A 的 WDDM 驱动，也不能像 Linux 那样通过 `libhybris` 借用安卓库，所以显示只能走 UEFI GOP 的 CPU 软渲染。
- **只能找 ARM32 版本**：处理器不支持 64 位，微软官方为 ARMv7 发布的最高内核版本是 Windows 10 IoT Core 1809 Build 17763，但默认没有传统桌面；社区历史上流传的带完整 `explorer.exe` 桌面的最高 ARM32 版本则是 Windows 10 Build 15035。
- **驱动全得自己写**：平板没有原生 UEFI 与 ACPI，进入 Windows 后定时器、内置存储和触摸屏也全都没有现成驱动。我不太想拖着一堆 OTG 转接线、U 盘和键鼠去用，所以还是得想办法让 Windows 自己识别内置 eMMC 和触摸屏，同时继续不改原厂安卓分区。

### 2. 从安卓启动裸机程序

要从原厂 Android 5.1.1 不改 U-Boot 切入 Windows，我让 AI 写了一个 Linux 3.10.37 内核模块 `sa32_chainload.ko` 做运行时链式跳转。它会关闭显示控制器的 MMU，把 1280×800 屏幕帧缓冲锁在物理地址 `0x24A3C000`，将提前准备好的载荷搬运进物理内存 `0x08000000`，随后关闭 CPU 的 MMU 和各级缓存，直接跳转到物理地址。从这里开始，后续程序就不再依赖原来的 Linux 内核了。

先写了一段简单的裸机探针程序做测试。执行跳转后，屏幕上输出了一整页蓝底白字的寄存器读数，底部的 Cortex-A9 全局定时器进度条持续向右推进，说明已经脱离 Linux 接管了显存和硬件时钟，而且长按电源键 8 秒就能正常重启回 Android 5.1.1。

![裸机探针验证：脱离 Linux 接管显存与硬件定时器](./assets/photo-04-woa-w0-baremetal.jpg)

### 3. 给平板做一套 UEFI

裸机跳转通了之后，下一步是把一套标准的 UEFI 塞进这 1 MB 载荷里。基于 Tianocore EDK2 源码，我让 AI 为 SA32 裁剪编译了一套 ARM32 UEFI 2.70 固件 `SA32_UEFI.fd`：

- 接管物理地址 `0x24A3C000` 的帧缓冲，向 Windows 暴露标准 1280×800 BGRX 的 UEFI GOP 图形输出协议。
- 初始化 GICv1 中断控制器和纯内存模拟 RTC 时钟，把 SA32 的硬件资源写成标准 ACPI 5.1 表，包括 `DSDT`、`FADT`、`MADT` 和声明自定义定时器的 `CSRT` 表。
- 编写块设备驱动挂载 ESP 引导分区，并把控制权移交给 Windows Boot Manager。

没想到有一天还能在这台老学习平板上看到 Tianocore EDK2 的蓝色启动画面，屏幕上打印出 `LoadImage = Success`，说明已经可以正常加载微软引导程序了。

![SA32 实机运行自编 Tianocore EDK2 ARM32 UEFI 2.70](./assets/photo-05-woa-edk2-uefi.jpg)

### 4. 启动 Windows PE

UEFI 交棒之后，平板黑屏了几秒，正中央亮出了天蓝色的 Windows 10 启动图标。在一台十年前的绿色边框学习平板上看到这个画面，还是挺有意思的。

![Windows 10 启动图标首次在 SA32 上点亮](./assets/photo-06-woa-blueflag.jpg)

然后就蓝屏了。

![Windows 10 ARM32 调试阶段触发系统蓝屏](./assets/photo-07-woa-bsod.jpg)

报错代码是 `SYSTEM THREAD EXCEPTION NOT HANDLED`。排查后发现果然是定时器的问题：ARM32 Windows 内核默认依赖标准 ARM Generic Timer，而这颗 Cortex-A9 根本没有这个外设。为此又写了一个 Windows HAL 定时器扩展驱动 `HalExtSa32Timer.dll`，通过 ACPI `CSRT` 表注册为系统时钟源，直接驱动芯片自带的定时器寄存器。另外在测试环境下处理好测试签名与启动校验问题后重新引导，黑色的 `cmd.exe` 窗口弹了出来，`wpeinit` 顺利执行完毕。

![Windows 10 1809 Build 17763 ARM32 WinPE 命令行跑通](./assets/photo-08-woa-w1-winpe.jpg)

成功进入了 Windows 10 1809 Build 17763 ARM32 的 WinPE。

### 5. 触摸屏和存储驱动

不过停在只能看黑框命令行、靠内存盘运行的 WinPE 里，既不能用手操作，也读不到平板内置存储，干不了什么事。接下来需要补齐触摸屏和内置 eMMC 两块驱动。

先写触摸屏驱动 `Sa32Touch.sys`。对照 Linux 下的 Goodix GT9110 协议，驱动直接操作芯片的 Owl I2C1 控制器，以 83 Hz 频率轮询触摸坐标，通过 `mouclass.sys` 上报为鼠标指针和点击事件。为了测试触摸屏，我先在 1809 WinPE 里套了一个简单的图形界面，点开系统信息窗口，系统版本、CPU、EDK2 GOP、自定义 HAL 时钟和触摸驱动都能正常识别，手指点按响应准确。

![Windows 10 1809 自研触摸驱动与实时系统信息测试](./assets/photo-08b-woa-w2-sysinfo.jpg)

相比之下，内置 eMMC 驱动 `Sa32Mmc.sys` 就不太敢随便试了。因为 32 GB eMMC 的前半段放着原厂 U-Boot 和全部安卓分区，只要算错一个扇区偏移把 NTFS 分区写歪了，机器直接就砖了。

我的想法是，既然前面几个安卓和 Linux 系统都能装在用户区的镜像文件里，那 Windows 能不能也这么干？这里有个比较尴尬的地方：Windows 本身装不进一个 4 GB 的文件里，偏偏平板的用户存储分区 `actk` 是 FAT32，单文件上限正好是 4 GiB。

![Windows 10 ARM32 裸机链式引导与物理 LBA 隔离结构](./assets/diag-05-woa-chainload-sandbox.png)

解决办法是在 `actk` 里预先建两个各 3 GB 的文件 `win15035_p0.img` 和 `win15035_p1.img`，拼成一块 6 GB 的虚拟硬盘。每次启动 Windows 前，先运行 `sa32_mkmap` 通过 `FIBMAP` 算出这两个文件在 eMMC 上的全部物理块区段表，加上实机验证无误差的物理起始偏移量 `20,643,840`，写进固定非缓存共享内存页 `0x25201000`。后面的 UEFI 驱动 `Sa32MmcDxe` 和 Windows 里的 Virtual StorPort 驱动 `Sa32Mmc.sys`，都由驱动软件严格检查目标扇区，只允许读写这两个镜像文件对应的白名单区段，超出范围指向原厂安卓分区的写请求全部直接拒绝。

写 `Sa32Mmc.sys` 时卡了两个 ARM32 底层坑。一是 Cortex-A9 不支持硬件整数除法指令，编译时必须禁止生成 `sdiv` 和 `udiv`；二是 ARM32 的 Virtual StorPort 结构体字段要求很严，`VirtualDevice`、`ScatterGather`、`Master` 等偏移都得严丝合缝。最开始 C 盘已经在资源管理器里认出来了，我还以为成功了，结果一点进去就报 `I/O device error`。查了半天才发现是 `MapBuffers` 这个参数不对，把 2 改成 3 就好了。改完之后，记事本的打开对话框里顺利挂出了内置 eMMC 上的 `Local Disk C:`，读写全部正常。

![Windows 内核识别内置 eMMC 虚拟盘 C 盘](./assets/photo-09-woa-w2-emmc.jpg)

### 6. 安装完整版 Windows 10

前面准备工作齐了以后，开始往内置 eMMC 这块 6 GB 虚拟盘里安装完整版的 Windows 10 Enterprise ARM32 Build 15035。

部署之前，先离线精简了 65 个原本面向 Surface RT 与 Tegra 平台的无关 OEM 驱动以及高内存占用后台服务，保留完整 `explorer.exe`、开始菜单、DWM 和 `TabletInputService` 触摸键盘服务。接着直接在 SA32 本机的 WinPE 里，用微软自带的 `DISM /Apply-Image /Compact` 把系统镜像展开到 5.93 GB 的 NTFS 分区，并用 `bcdboot` 写好 64 MB 的 FAT32 ESP 引导区。

第一次启动又蓝屏了，停机代码 `0xCE`，紧接着还碰上了 `INACCESSIBLE_BOOT_DEVICE`。排查发现，Windows PnP 管理器在启动时会卸载重枚举未正式入库的驱动，而旧版 `Sa32Touch.sys` 在卸载回调里没等 83 Hz 轮询线程退出就释放了映射内存，直接触发蓝屏。我在 `IRP_MN_REMOVE_DEVICE` 里补齐了加锁停线程并等待线程彻底退出的逻辑，又写了标准 ARM32 `NTarm` 格式的 `.inf` 文件，通过 `DISM /Add-Driver` 把 `Sa32Mmc.sys` 和 `Sa32Touch.sys` 正式注册进了 Windows 的 `DriverStore`。同时离线跳过了无网环境下容易卡死的 OOBE 首次设置，配置好自动登录。

再次通过装载脚本从原厂 Android 5.1.1 跳入 UEFI，等进度圈转过之后，终于看到了熟悉的 Windows 10 洞穴海滩登录界面，中央显示着 `SA32` 和 `Preparing Windows`。

![Windows 10 Build 15035 在 SA32 上进入经典登录界面](./assets/photo-10-woa-w3-login.jpg)

初始化完成后进入桌面。打开系统属性，可以看到系统是 `Windows 10 Enterprise Insider Preview`，32 位 ARM 处理器，识别到了 1.53 GB 内存，少掉的那部分主要被固定的屏幕帧缓冲、UEFI 与 ACPI 预留区以及 DMA 缓冲区占走了。点击任务栏按钮，底部可以正常弹出 Windows 原生触摸键盘。

![SA32 实机运行完整 Windows 10 Enterprise ARM32 Build 15035 桌面](./assets/photo-11-woa-w3-desktop.jpg)

简单来说，Windows 认为自己装在了一块 6 GB 的硬盘上，实际上这块硬盘只是原厂安卓存储空间里的两个 3 GB 文件。整个过程装在平板自带的 32 GB 存储里，不需要外接 U 盘和键鼠。不过也要说明白，虽然界面和平时电脑上的 Windows 10 看起来一样，但这是 ARM32 版本，普通电脑上下载的 x86 `.exe` 软件并不能直接运行，实际能用的只有系统自带的文件资源管理器、记事本、控制面板、命令行以及少量 ARM32 编译的程序。

测试完之后，长按电源键大约 8 秒，机器就能正常重启回到原厂 Android 5.1.1。

---

## 六、实际使用体验与总结

简单对比一下这几天在 SA32 上跑起来的各个系统：

| 系统 | 硬件支持情况 | 使用体验 |
| :--- | :--- | :--- |
| Android 4.4.4 | GPU 硬件加速、5GHz Wi-Fi、触屏、音频、亮度、传感器全支持 | 开机剩余 1.24 GB 内存，原生 HWC 1.3 合成，全部系统里最流畅 |
| 原厂 Android 5.1.1 | 原厂全硬件 | 清理后开机约 34 秒，主要用来作为保底系统和启动其他系统的跳板 |
| Android 8.1 与 11 | 全硬件可用，含 5GHz Wi-Fi 与 SGX544MP 硬件加速 | Android 11 可以安装不少原系统已经不支持的 32 位安卓应用 |
| Debian 12 Linux | 5GHz Wi-Fi、触屏、声卡、亮度、Phosh 支持 GPU 硬件加速 | Phosh 桌面启动约 1.3 秒，可与 XFCE4 一键切换，适合当便携 Linux 终端折腾 |
| Windows 10 Build 15035 | 纯内置 eMMC、触屏、GOP 软渲染桌面，无 Wi-Fi 与 3D 加速 | 桌面滑动流畅度超出预期，但没有网络且 ARM32 软件太少，基本没什么实用价值 |

现在回过头看，提前保留原厂系统还是很有必要的，毕竟这几天光是黑屏、蓝屏就不知道遇到了多少次，每次长按电源键都能退回来，才敢一直往下试。

至于这次折腾里最让我有感触的，其实还是 AI 的参与程度。这四天里我基本是把平板连着电脑，让 AI 直接读现场日志、写内核模块、编译驱动并定位报错，到了后期我自己主要做的事情，很多时候就是定下大方向、在平板黑屏或蓝屏时拍张照长按电源键重启，再把屏幕上发生的事告诉 AI。如果让我自己从头去学怎么给一颗十年前的冷门 ARM 处理器写 Linux 3.10 内核模块、改 `wlroots` 合成器、写 Windows HAL 定时器和 StorPort 磁盘驱动，别说四天，恐怕连开发环境都还没搭明白。

当然 AI 也没少走弯路，比如前面提到的 Android 8.1 解决黑屏的 `powervr.ini` 配置，到了 Android 11 上直接照搬反而成了导致显示服务崩溃的原因，还有几次对着黑屏猜错了方向，最后还是得靠把现场日志和报错信息老老实实抓出来才能定位。

翻了一下自己去年三月写的《Gemini 2.5 音视频识别实测，震撼》，当时还在惊讶 AI 居然能直接看视频、做字幕。一年多过去，现在已经能借助 AI 给一台十年前的 32 位学习平板装上高版本安卓、硬件加速 Linux 和完整的 Windows 10 桌面了。

至于花四天时间给一台老学习平板装一个连 Wi-Fi 都没有的 Windows 10 到底有什么用？好像确实没什么用，但能亲眼看到它跑起来，本身就已经挺有意思了。
