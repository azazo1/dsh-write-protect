// signals.ts: bwrap 侧信号隔离参数的补齐语义.
// macOS 侧的 SBPL 形式见 seatbelt.spec.ts, 这里只管 Linux 的 PID 命名空间前提.

import { describe, expect, it } from 'vitest'
import { bwrapSignalIsolationArgs } from '../src/signals.ts'

describe('bwrapSignalIsolationArgs', () => {
  it('官方 profile 已带 --unshare-pid 时不改 argv', () => {
    const argv = ['bwrap', '--ro-bind', '/', '/', '--unshare-pid', '--proc', '/proc', '--', 'true']
    expect(bwrapSignalIsolationArgs(argv)).toEqual([])
  })

  it('缺 --unshare-pid 时补上它', () => {
    const argv = ['bwrap', '--ro-bind', '/', '/', '--proc', '/proc', '--', 'true']
    expect(bwrapSignalIsolationArgs(argv)).toEqual(['--unshare-pid'])
  })

  it('缺 procfs 挂载时一并补 --proc /proc: 否则沙箱内的 ps 仍列出宿主进程', () => {
    const argv = ['bwrap', '--ro-bind', '/', '/', '--', 'true']
    expect(bwrapSignalIsolationArgs(argv)).toEqual(['--unshare-pid', '--proc', '/proc'])
  })

  it('补齐是幂等的: 补过之后再算一次不再追加', () => {
    const argv = ['bwrap', '--ro-bind', '/', '/', '--', 'true']
    const withArgs = [...argv.slice(0, -2), ...bwrapSignalIsolationArgs(argv), ...argv.slice(-2)]
    expect(bwrapSignalIsolationArgs(withArgs)).toEqual([])
  })
})
