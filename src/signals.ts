/**
 * 进程信号限制的跨平台形式生成.
 *
 * 目标只有一个: 沙箱内的命令只能给**同一沙箱内**的进程发信号. 沙箱外的进程
 * (用户自己的编辑器, 浏览器, adb server, 各类 daemon) 不受影响. 两个平台各自的
 * 实现机制不同:
 *
 * - macOS: 官方 Seatbelt profile 是 `(allow default)`, 信号全开, 沙箱内一条
 *   `pkill -f node` 就能终止宿主进程. 靠 SBPL 的 `(deny signal)` 加
 *   `(allow signal (target same-sandbox))` 收紧, 形式见 `seatbelt.ts`.
 * - Linux: bwrap 的 `--unshare-pid` 建立新的 PID namespace, 沙箱内进程的 PID
 *   只在那个命名空间里解析, 于是 `kill` / `pkill` 天然打不到宿主进程. 本模块
 *   负责保证这条参数确实在 argv 里, 不依赖官方 profile 当前的写法.
 *
 * Landlock runner 是纯文件系统 allow-list, 没有 PID 隔离, 也表达不了这类限制;
 * 那个 runner 上本模块给不出东西, 由 provider 告警一次.
 * @module dsh-write-protect/signals
 */

/**
 * bwrap 需要追加的信号隔离参数: 官方 profile 已经带 `--unshare-pid` 时返回空数组,
 * 缺失时补上它; 同时缺 `/proc` 挂载时一并补 `--proc /proc` —— 没有新的 procfs,
 * 沙箱内的 `ps` 仍会列出宿主进程的 PID (虽然 `kill` 打不到, 但列表本身也是信息
 * 泄露, 而且模型会误以为能操作它们).
 *
 * 这是幂等的: 参数已存在时原样返回空数组, 调用方据此决定是否改 argv.
 * @param argv - 官方 provider 给出的完整 bwrap argv.
 * @returns 要插到 `--` 分隔符之前的参数; 已经隔离时为空数组.
 */
export function bwrapSignalIsolationArgs(argv: readonly string[]): string[] {
  if (argv.includes('--unshare-pid')) return []
  const args = ['--unshare-pid']
  if (!argv.includes('--proc')) args.push('--proc', '/proc')
  return args
}
