// WriteProtectSandboxProvider: confine() 结果的 argv 叠加语义.
// 不要求测试宿主存在真实 runner: internals 注入平台与探测结果,
// 全部走真实 confine() 路径. 官方 confine() 自 0.1.6 起是异步的,
// 因此这里所有调用都 await (同步读 `.argv` 正是曾经的沙箱挂掉原因).

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { SandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import { WriteProtectSandboxProvider } from '../src/provider.ts'
import { SEATBELT_BROKER_DENIALS } from '../src/seatbelt.ts'
import { wslHardenArgs } from '../src/wsl.ts'
import { projectTmpDir } from './fixture-root.ts'

/** argv 里一段连续参数的起始下标; 找不到为 -1. */
function indexOfSeq(argv: readonly string[], seq: readonly string[]): number {
  if (seq.length === 0) return -1
  outer: for (let i = 0; i <= argv.length - seq.length; i++) {
    for (let j = 0; j < seq.length; j++) {
      if (argv[i + j] !== seq[j]) continue outer
    }
    return i
  }
  return -1
}

type Internals = WriteProtectSandboxProvider['internals']

/** profile 末尾固定的 broker 加固尾巴: last-match-wins 要求它排在最后. */
const BROKER_TAIL = SEATBELT_BROKER_DENIALS.join(' ')

async function setup(config: Record<string, unknown> = {}, internals: Internals = {}) {
  const ctx = new Context()
  await ctx.plugin(WriteProtectSandboxProvider, config)
  const sandbox = ctx.sandbox as WriteProtectSandboxProvider
  sandbox.internals = internals
  return sandbox
}

function ww(
  workspaceRoot: string,
  readOnlyPaths: string[],
  writablePaths: string[] = [],
  writableOverrides: string[] = [],
): SandboxPolicy {
  return { mode: 'workspace-write', workspaceRoot, readOnlyPaths, writablePaths, writableOverrides }
}

const BWRAP_INTERNALS: Internals = { platform: 'linux', probeBwrap: () => true }
const WSL_INTERNALS: Internals = { platform: 'linux', probeBwrap: () => true, probeWsl: () => true }
const SEATBELT_INTERNALS: Internals = { platform: 'darwin' }
const LANDLOCK_INTERNALS: Internals = {
  platform: 'linux',
  probeBwrap: () => false,
  probeLandlock: () => 'full',
  landlockLauncher: '/bin/true',
}

// bwrap 的 ro-bind 要求 bind 源在宿主上真实存在, 需要插入断言的用例
// 使用这个真实的临时工作区 (含 gitdir).
const realWs = realpathSync(mkdtempSync(join(projectTmpDir(), 'dsh-wp-bwrap-')))
mkdirSync(join(realWs, 'gitdir'))
const realExtra = realpathSync(mkdtempSync(join(projectTmpDir(), 'dsh-wp-bwrap-extra-')))
afterAll(() => {
  rmSync(realWs, { recursive: true, force: true })
  rmSync(realExtra, { recursive: true, force: true })
})

describe('WriteProtectSandboxProvider.confine', () => {
  it('各根的保护和读拒绝进入命令策略, 只有主目录贡献额外写入授权', async () => {
    const local = join(realExtra, 'local')
    const secret = join(realExtra, 'secret')
    const extra = join(realExtra, 'unintended')
    for (const path of [local, secret, extra]) mkdirSync(path, { recursive: true })
    // 原生服务在首次调用后缓存后端, 每个平台独立挂载.
    const create = async (internals: Internals) => {
      const ctx = new Context()
      ctx.provide('sandboxPolicy', {
        materialize: async (root: string) => root === realExtra
          ? { readOnly: [local], readDeny: [secret], writable: [extra] }
          : { readOnly: [], readDeny: [], writable: [] },
      })
      await ctx.plugin(WriteProtectSandboxProvider, {})
      const sandbox = ctx.sandbox as WriteProtectSandboxProvider
      sandbox.internals = internals
      return sandbox
    }
    const policy = { ...ww(realWs, []), readOnlyPatterns: '', readDenyPatterns: '/secret', additionalWritableRoots: [realExtra],
      additionalProtectionRoots: [{ root: realExtra, patterns: '/local', rulesFile: join(realExtra, '.readonly') }] }
    const sandbox = await create(BWRAP_INTERNALS)
    const { argv } = await sandbox.confine(['true'], policy)
    expect(indexOfSeq(argv, ['--ro-bind', local, local])).toBeGreaterThan(0)
    expect(indexOfSeq(argv, ['--tmpfs', secret])).toBeGreaterThan(0)
    expect(argv).not.toContain(extra)
    const mac = await (await create(SEATBELT_INTERNALS)).confine(['true'], policy)
    const profile = mac.argv[mac.argv.indexOf('-p') + 1]!
    expect(profile).toContain(`(deny file-write* (subpath "${local}")`)
    expect(profile).toContain(`(deny file-read* (subpath "${secret}")`)
    expect(profile).not.toContain(extra)
  })

  it('confine 与官方一样是异步的: 返回 Promise 并保留官方的执法事实', async () => {
    const sandbox = await setup({}, BWRAP_INTERNALS)
    const pending = sandbox.confine(['true'], ww('/ws', []))
    expect(pending).toBeInstanceOf(Promise)
    const result = await pending
    expect(result.argv[0]).toBe('bwrap')
    expect(result.enforcement).toBe('full')
    expect(result.denialSignatures).toContain('read-only file system')
    expect(Array.isArray(result.runnerFailureRules)).toBe(true)
  })

  it('取消信号透传给官方 confine: 已中止的信号直接拒绝', async () => {
    const sandbox = await setup({}, BWRAP_INTERNALS)
    const controller = new AbortController()
    controller.abort()
    await expect(sandbox.confine(['true'], ww('/ws', []), controller.signal)).rejects.toThrow()
  })

  it('bwrap: 在 -- 之前插入 ro-bind 对, 位于可写 bind 之后', async () => {
    const sandbox = await setup({}, BWRAP_INTERNALS)
    const result = await sandbox.confine(['true'], ww(realWs, [join(realWs, 'gitdir')]))
    const separator = result.argv.indexOf('--')
    expect(separator).toBeGreaterThan(-1)
    // 插入点紧邻 -- 之前: 官方 profile 自带的 `--ro-bind / /` 在更早的位置,
    // 叠加的只读 bind 是最后一个 profile 参数.
    expect(result.argv.slice(separator - 3, separator)).toEqual(['--ro-bind', join(realWs, 'gitdir'), join(realWs, 'gitdir')])
    // 可写 bind 先出现, 只读 bind 叠加其后.
    const wsBind = result.argv.indexOf('--bind')
    expect(wsBind).toBeGreaterThan(-1)
    expect(wsBind).toBeLessThan(separator - 3)
    // 包装的命令保持原样.
    expect(result.argv.slice(separator + 1)).toEqual(['true'])
  })

  it('bwrap: 宿主上不存在的保护路径被跳过, argv 其余部分不变', async () => {
    const sandbox = await setup({}, BWRAP_INTERNALS)
    const baseline = await sandbox.confine(['true'], ww('/ws', []))
    const result = await sandbox.confine(['true'], ww('/ws', ['/definitely-missing-dsh-wp']))
    expect(result.argv).toEqual(baseline.argv)
  })

  it('Seatbelt: 在 -p profile 文本末尾追加 deny 形式, 官方形式保留', async () => {
    const sandbox = await setup({}, SEATBELT_INTERNALS)
    const result = await sandbox.confine(['true'], ww('/ws', ['/ws/gitdir']))
    expect(result.argv[0]).toBe('sandbox-exec')
    const profileIndex = result.argv.indexOf('-p')
    const profile = result.argv[profileIndex + 1]!
    expect(profile).toContain('(deny file-write* (subpath "/ws/gitdir"))')
    expect(profile.endsWith(BROKER_TAIL)).toBe(true)
    expect(profile).toContain('(version 1)')
    expect(profile).toContain('(allow default)')
    expect(profile).toContain('(deny file-write*)')
    expect(profile).toContain('(subpath "/ws")')
  })

  it('Seatbelt: 多个保护路径合并进同一条 deny 形式', async () => {
    const sandbox = await setup({}, SEATBELT_INTERNALS)
    const result = await sandbox.confine(['true'], ww('/ws', ['/ws/gitdir', '/ws/dist']))
    const profile = result.argv[result.argv.indexOf('-p') + 1]
    expect(profile).toContain('(subpath "/ws/gitdir") (subpath "/ws/dist")')
  })

  it('read-only 模式不叠加保护路径与额外可写根, 但同样追加 broker 加固', async () => {
    const sandbox = await setup({}, SEATBELT_INTERNALS)
    const baseline = await sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: '/ws' })
    const protectedOnly = await sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: '/ws', readOnlyPaths: ['/ws/gitdir'] })
    const withExtra = await sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: '/ws', writablePaths: ['/extra'] })
    expect(protectedOnly.argv).toEqual(baseline.argv)
    expect(withExtra.argv).toEqual(baseline.argv)
    const profile = baseline.argv[baseline.argv.indexOf('-p') + 1]!
    expect(profile.endsWith(BROKER_TAIL)).toBe(true)
    expect(profile).not.toContain('"/ws/gitdir"')
    expect(profile).not.toContain('"/extra"')
  })

  it('空保护列表直接短路', async () => {
    const sandbox = await setup({}, BWRAP_INTERNALS)
    const baseline = await sandbox.confine(['true'], ww('/ws', []))
    const result = await sandbox.confine(['true'], { mode: 'workspace-write', workspaceRoot: '/ws', readOnlyPaths: [] })
    expect(result.argv).toEqual(baseline.argv)
  })

  it('Landlock 无法表达子路径例外: argv 保持官方结果', async () => {
    const sandbox = await setup({}, LANDLOCK_INTERNALS)
    const baseline = await sandbox.confine(['true'], ww('/ws', []))
    const result = await sandbox.confine(['true'], ww('/ws', ['/ws/gitdir']))
    expect(result.argv).toEqual(baseline.argv)
  })

  it('runnerCommand 覆盖的 bwrap 兼容 runner 同样获得 ro-bind 叠加', async () => {
    const sandbox = await setup(
      { runnerCommand: ['my-bwrap-runner'], runnerFailureSignatures: ['my-bwrap-runner:'] },
      {},
    )
    const result = await sandbox.confine(['true'], ww(realWs, [join(realWs, 'gitdir')]))
    expect(result.argv[0]).toBe('my-bwrap-runner')
    const separator = result.argv.indexOf('--')
    expect(separator).toBeGreaterThan(-1)
    expect(result.argv).toContain('--ro-bind')
    expect(result.argv.indexOf('--ro-bind')).toBeLessThan(separator)
  })

  it('无配置时与官方 provider 行为一致 (内部探测照常)', async () => {
    const sandbox = await setup({}, BWRAP_INTERNALS)
    expect((await sandbox.confine(['true'], ww('/ws', []))).argv[0]).toBe('bwrap')
  })

  it('bwrap: 额外可写 bind 插在保护路径 ro-bind 之前', async () => {
    const sandbox = await setup({}, BWRAP_INTERNALS)
    const result = await sandbox.confine(['true'], ww(realWs, [join(realWs, 'gitdir')], [realExtra]))
    const separator = result.argv.indexOf('--')
    expect(result.argv.slice(separator - 3, separator)).toEqual(['--ro-bind', join(realWs, 'gitdir'), join(realWs, 'gitdir')])
    const extraBind = result.argv.lastIndexOf('--bind')
    expect(result.argv.slice(extraBind, extraBind + 3)).toEqual(['--bind', realExtra, realExtra])
    expect(extraBind).toBeLessThan(separator - 3)
  })

  it('bwrap: 宿主上不存在的额外可写根被跳过', async () => {
    const sandbox = await setup({}, BWRAP_INTERNALS)
    const baseline = await sandbox.confine(['true'], ww(realWs, []))
    const result = await sandbox.confine(['true'], ww(realWs, [], ['/definitely-missing-dsh-wp-extra']))
    expect(result.argv).toEqual(baseline.argv)
  })

  it('Seatbelt: 额外可写 allow 出现在保护 deny 之前', async () => {
    const sandbox = await setup({}, SEATBELT_INTERNALS)
    const result = await sandbox.confine(['true'], ww('/ws', ['/ws/gitdir'], ['/extra']))
    const profile = result.argv[result.argv.indexOf('-p') + 1]!
    expect(profile).toContain('(allow file-write* (subpath "/extra"))')
    expect(profile).toContain('(deny file-write* (subpath "/ws/gitdir"))')
    expect(profile.lastIndexOf('(allow file-write* (subpath "/extra"))')).toBeLessThan(profile.lastIndexOf('(deny file-write* (subpath "/ws/gitdir"))'))
    expect(profile.endsWith(BROKER_TAIL)).toBe(true)
  })

  it('Landlock: 额外可写根加 --rw, 保护路径仍不叠加', async () => {
    const sandbox = await setup({}, LANDLOCK_INTERNALS)
    const baseline = await sandbox.confine(['true'], ww(realWs, []))
    const protectedOnly = await sandbox.confine(['true'], ww(realWs, [join(realWs, 'gitdir')]))
    expect(protectedOnly.argv).toEqual(baseline.argv)
    const result = await sandbox.confine(['true'], ww(realWs, [join(realWs, 'gitdir')], [realExtra]))
    const separator = result.argv.indexOf('--')
    const extraAt = result.argv.indexOf(realExtra)
    expect(extraAt).toBeGreaterThan(-1)
    expect(extraAt).toBeLessThan(separator)
    expect(result.argv[extraAt - 1]).toBe('--rw')
  })

  it('非 Seatbelt runner 不追加 broker 加固', async () => {
    const bwrapSandbox = await setup({}, BWRAP_INTERNALS)
    expect((await bwrapSandbox.confine(['true'], ww(realWs, [join(realWs, 'gitdir')]))).argv.join(' ')).not.toContain('appleevent-send')
    const landlockSandbox = await setup({}, LANDLOCK_INTERNALS)
    expect((await landlockSandbox.confine(['true'], ww(realWs, [join(realWs, 'gitdir')]))).argv.join(' ')).not.toContain('appleevent-send')
  })

  it('Seatbelt: hardenBroker 为 false 时只跳过 broker 加固, 保护路径仍生效', async () => {
    const sandbox = await setup({}, SEATBELT_INTERNALS)
    const result = await sandbox.confine(['true'], { ...ww('/ws', ['/ws/gitdir']), hardenBroker: false })
    const profile = result.argv[result.argv.indexOf('-p') + 1]!
    expect(profile).toContain('(deny file-write* (subpath "/ws/gitdir"))')
    expect(profile).not.toContain('appleevent-send')
    expect(profile).not.toContain('com.apple.coreservices')
    expect(profile).not.toContain('mach-priv-task-port')
  })

  it('Seatbelt: hardenBroker 为 false 的 read-only profile 保持官方形态', async () => {
    const sandbox = await setup({}, SEATBELT_INTERNALS)
    const result = await sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: '/ws', hardenBroker: false })
    const profile = result.argv[result.argv.indexOf('-p') + 1]!
    expect(profile).toContain('(allow default)')
    expect(profile).toContain('(deny file-write*)')
    expect(profile).not.toContain('com.apple.coreservices')
    expect(profile).not.toContain('(deny appleevent-send)')
  })

  it('Seatbelt: hardenBroker 未声明时按开启处理', async () => {
    const sandbox = await setup({}, SEATBELT_INTERNALS)
    const argv = (await sandbox.confine(['true'], ww('/ws', []))).argv
    expect(argv[argv.indexOf('-p') + 1]).toContain('(deny appleevent-send)')
  })

  it('Seatbelt: 默认把信号限制在同一沙箱内, 且排在 broker 尾巴之前', async () => {
    const sandbox = await setup({}, SEATBELT_INTERNALS)
    const argv = (await sandbox.confine(['true'], ww('/ws', []))).argv
    const profile = argv[argv.indexOf('-p') + 1]!
    const denyAt = profile.lastIndexOf('(deny signal)')
    const allowAt = profile.lastIndexOf('(allow signal (target same-sandbox))')
    expect(denyAt).toBeGreaterThan(-1)
    // 只有 allow 排在 deny 之后, 沙箱内的 job control 才留得下来.
    expect(allowAt).toBeGreaterThan(denyAt)
    // broker 拒绝形式仍要留在 profile 末尾 (另有一组 last-match-wins 要求).
    expect(profile.endsWith(BROKER_TAIL)).toBe(true)
    expect(allowAt).toBeLessThan(profile.lastIndexOf('(deny appleevent-send)'))
  })

  it('Seatbelt: hardenSignals 为 false 时信号形式整组不出现, 其余加固照旧', async () => {
    const sandbox = await setup({}, SEATBELT_INTERNALS)
    const result = await sandbox.confine(['true'], { ...ww('/ws', ['/ws/gitdir']), hardenSignals: false })
    const profile = result.argv[result.argv.indexOf('-p') + 1]!
    expect(profile).not.toContain('(deny signal)')
    expect(profile).not.toContain('same-sandbox')
    expect(profile).toContain('(deny file-write* (subpath "/ws/gitdir"))')
    expect(profile.endsWith(BROKER_TAIL)).toBe(true)
  })

  it('Seatbelt: read-only 下同样限制信号', async () => {
    const sandbox = await setup({}, SEATBELT_INTERNALS)
    const argv = (await sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: '/ws' })).argv
    expect(argv[argv.indexOf('-p') + 1]).toContain('(allow signal (target same-sandbox))')
  })

  it('bwrap: 信号隔离由私有 PID 命名空间保证, 不追加 SBPL 形式', async () => {
    const sandbox = await setup({}, BWRAP_INTERNALS)
    const argv = (await sandbox.confine(['true'], ww(realWs, []))).argv
    expect(argv.join(' ')).not.toContain('same-sandbox')
    expect(argv).toContain('--unshare-pid')
    // --unshare-pid 必须留在 `--` 之前, 否则会变成被执行命令的参数.
    expect(argv.indexOf('--unshare-pid')).toBeLessThan(argv.indexOf('--'))
  })

  it('bwrap: hardenSignals 为 false 时不补 --unshare-pid (官方仍自带时保持原样)', async () => {
    const sandbox = await setup({}, BWRAP_INTERNALS)
    const on = (await sandbox.confine(['true'], ww(realWs, []))).argv
    const off = (await sandbox.confine(['true'], { ...ww(realWs, []), hardenSignals: false })).argv
    // 官方 profile 自带这条参数, 所以关掉开关后 argv 与开启时一致; 关键在于本插件
    // 不再主动补齐, 行为交回官方 profile.
    expect(off.filter(arg => arg === '--unshare-pid')).toHaveLength(1)
    expect(on.filter(arg => arg === '--unshare-pid')).toHaveLength(1)
  })

  it('Landlock: 无法表达信号隔离, argv 原样不动', async () => {
    const sandbox = await setup({}, LANDLOCK_INTERNALS)
    const baseline = await sandbox.confine(['true'], ww(realWs, []))
    const withSignals = await sandbox.confine(['true'], { ...ww(realWs, []), hardenSignals: true })
    expect(withSignals.argv).toEqual(baseline.argv)
    expect(withSignals.argv.join(' ')).not.toContain('--unshare-pid')
  })

  it('Seatbelt: 本会话旁路的 allow 排在保护 deny 之后', async () => {
    const sandbox = await setup({}, SEATBELT_INTERNALS)
    const result = await sandbox.confine(['true'], ww('/ws', ['/ws/granted'], [], ['/ws/granted/inner']))
    const profile = result.argv[result.argv.indexOf('-p') + 1]!
    const denyAt = profile.lastIndexOf('(deny file-write* (subpath "/ws/granted"))')
    const allowAt = profile.lastIndexOf('(allow file-write* (subpath "/ws/granted/inner"))')
    expect(denyAt).toBeGreaterThan(-1)
    expect(allowAt).toBeGreaterThan(denyAt)
    // broker 加固仍在最后: 它要盖过 `(allow default)`.
    expect(profile.endsWith(BROKER_TAIL)).toBe(true)
  })

  it('bwrap: 本会话旁路的可写 bind 排在保护 ro-bind 之后', async () => {
    const sandbox = await setup({}, BWRAP_INTERNALS)
    const granted = join(realWs, 'granted')
    const inner = join(granted, 'inner')
    mkdirSync(inner, { recursive: true })
    const result = await sandbox.confine(['true'], ww(realWs, [granted], [], [inner]))
    const separator = result.argv.indexOf('--')
    const roBind = result.argv.lastIndexOf('--ro-bind')
    const overrideBind = result.argv.indexOf(inner)
    expect(roBind).toBeGreaterThan(-1)
    expect(overrideBind).toBeGreaterThan(roBind)
    expect(result.argv[overrideBind - 1]).toBe('--bind')
    expect(result.argv.slice(separator + 1)).toEqual(['true'])
  })

  it('bwrap: 不存在的旁路路径跳过 (命令侧等它出现)', async () => {
    const sandbox = await setup({}, BWRAP_INTERNALS)
    const baseline = await sandbox.confine(['true'], ww(realWs, []))
    const result = await sandbox.confine(['true'], ww(realWs, [], [], ['/definitely-missing-dsh-wp-grant']))
    expect(result.argv).toEqual(baseline.argv)
  })

  it('Landlock: 旁路不叠加 (纯 allow-list 无法表达子路径例外)', async () => {
    const sandbox = await setup({}, LANDLOCK_INTERNALS)
    const baseline = await sandbox.confine(['true'], ww(realWs, []))
    const result = await sandbox.confine(['true'], ww(realWs, [join(realWs, 'gitdir')], [], [join(realWs, 'gitdir')]))
    expect(result.argv).toEqual(baseline.argv)
  })

  it('read-only 模式下旁路同样不叠加', async () => {
    const sandbox = await setup({}, SEATBELT_INTERNALS)
    const baseline = await sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: '/ws' })
    const withOverride = await sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: '/ws', writableOverrides: ['/ws/gitdir'] })
    expect(withOverride.argv).toEqual(baseline.argv)
  })

  it('Seatbelt: 字面保护条目按正则拒绝, 不依赖枚举清单', async () => {
    const sandbox = await setup({}, SEATBELT_INTERNALS)
    const result = await sandbox.confine(['true'], { ...ww('/ws', []), readOnlyPatterns: '.git' })
    const profile = result.argv[result.argv.indexOf('-p') + 1]!
    expect(profile).toContain('(deny file-write* (regex #"^/ws(/.*)?/\\.git(/.*)?$"))')
  })

  it('Seatbelt: 会话旁路的 allow 仍排在正则拒绝之后', async () => {
    const sandbox = await setup({}, SEATBELT_INTERNALS)
    const result = await sandbox.confine(['true'], {
      ...ww('/ws', [], [], ['/ws/.git/inner']),
      readOnlyPatterns: '.git',
    })
    const profile = result.argv[result.argv.indexOf('-p') + 1]!
    expect(profile.lastIndexOf('(regex #"^/ws(/.*)?/\\.git(/.*)?$")'))
      .toBeLessThan(profile.lastIndexOf('(allow file-write* (subpath "/ws/.git/inner"))'))
  })

  it('Seatbelt: 取反或通配的文本不生成正则拒绝 (退回枚举清单)', async () => {
    const sandbox = await setup({}, SEATBELT_INTERNALS)
    const negated = await sandbox.confine(['true'], {
      ...ww('/ws', []),
      readOnlyPatterns: 'secrets/\n!secrets/public.pem',
    })
    expect(negated.argv[negated.argv.indexOf('-p') + 1]).not.toContain('(regex')
    const glob = await sandbox.confine(['true'], { ...ww('/ws', []), readOnlyPatterns: 'build/*.log' })
    expect(glob.argv[glob.argv.indexOf('-p') + 1]).not.toContain('(regex')
  })

  it('非 Seatbelt runner 不加正则拒绝 (挂载模型表达不了任意层级)', async () => {
    const sandbox = await setup({}, BWRAP_INTERNALS)
    const result = await sandbox.confine(['true'], { ...ww(realWs, []), readOnlyPatterns: '.git' })
    expect(result.argv.join(' ')).not.toContain('(regex')
  })

  it('bwrap: probeWsl 为 true 时 WSL 加固排在额外 bind 与保护 ro-bind 之前', async () => {
    const sandbox = await setup({}, WSL_INTERNALS)
    const gitdir = join(realWs, 'gitdir')
    const result = await sandbox.confine(['true'], ww(realWs, [gitdir], [realExtra]))
    const harden = wslHardenArgs({ workspaceRoot: realWs, mode: 'workspace-write' })
    const extraAt = indexOfSeq(result.argv, ['--bind', realExtra, realExtra])
    const roAt = indexOfSeq(result.argv, ['--ro-bind', gitdir, gitdir])
    expect(extraAt).toBeGreaterThan(-1)
    expect(roAt).toBeGreaterThan(extraAt)
    if (harden.length > 0) {
      const hardenAt = indexOfSeq(result.argv, harden)
      expect(hardenAt).toBeGreaterThan(-1)
      expect(extraAt).toBeGreaterThan(hardenAt)
    }
  })

  it('bwrap: hardenWsl 为 false 时不叠加, 保护路径仍生效', async () => {
    const sandbox = await setup({}, WSL_INTERNALS)
    const gitdir = join(realWs, 'gitdir')
    const result = await sandbox.confine(['true'], { ...ww(realWs, [gitdir]), hardenWsl: false })
    expect(indexOfSeq(result.argv, ['--tmpfs', '/mnt'])).toBe(-1)
    expect(indexOfSeq(result.argv, ['--tmpfs', '/run/WSL'])).toBe(-1)
    expect(indexOfSeq(result.argv, ['--ro-bind', gitdir, gitdir])).toBeGreaterThan(-1)
  })

  it('bwrap: 未注入 probeWsl 时即使宿主是 WSL 也不叠加 (argv 单测不被真实探测打乱)', async () => {
    const sandbox = await setup({}, BWRAP_INTERNALS)
    const result = await sandbox.confine(['true'], ww(realWs, []))
    expect(indexOfSeq(result.argv, ['--tmpfs', '/mnt'])).toBe(-1)
    expect(indexOfSeq(result.argv, ['--tmpfs', '/run/WSL'])).toBe(-1)
  })

  it('bwrap: read-only 同样叠加 WSL 加固', async () => {
    const sandbox = await setup({}, WSL_INTERNALS)
    const result = await sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: realWs })
    const harden = wslHardenArgs({ workspaceRoot: realWs, mode: 'read-only' })
    if (harden.length === 0) {
      expect(indexOfSeq(result.argv, ['--tmpfs', '/mnt'])).toBe(-1)
      return
    }
    expect(indexOfSeq(result.argv, harden)).toBeGreaterThan(-1)
  })

  it('Landlock: WSL 加固不改 argv', async () => {
    const sandbox = await setup({}, { ...LANDLOCK_INTERNALS, probeWsl: () => true })
    const baseline = await sandbox.confine(['true'], { ...ww(realWs, []), hardenWsl: false })
    const result = await sandbox.confine(['true'], ww(realWs, []))
    expect(result.argv).toEqual(baseline.argv)
  })
})

describe('WriteProtectSandboxProvider 的读拒绝叠加', () => {
  /** 读拒绝用例的真实现场: 一个目录 + 一个文件 (bwrap 只能挂载真实存在的路径). */
  const denyDir = join(realWs, 'secret')
  const denyFile = join(realWs, 'token.txt')
  mkdirSync(denyDir, { recursive: true })
  writeFileSync(denyFile, 'shh\n')

  it('Seatbelt: 目录清单与字面条目的正则各走一条 file-read* 拒绝', async () => {
    const sandbox = await setup({}, SEATBELT_INTERNALS)
    const result = await sandbox.confine(['true'], {
      ...ww('/ws', ['/ws/protected']),
      readDenyPaths: ['/ws/secret'],
      readDenyPatterns: 'vault',
    })
    const profile = result.argv[result.argv.indexOf('-p') + 1]!
    expect(profile).toContain('(deny file-read* (subpath "/ws/secret"))')
    expect(profile).toContain('(deny file-read* (regex #"^/ws(/.*)?/vault(/.*)?$"))')
    // 写保护的 deny 与读拒绝的 deny 是两类形式, 互不覆盖; broker 加固仍在最后.
    expect(profile).toContain('(deny file-write* (subpath "/ws/protected"))')
    expect(profile.endsWith(BROKER_TAIL)).toBe(true)
  })

  it('Seatbelt: 会话授权的读放行必须排在读拒绝之后', async () => {
    const sandbox = await setup({}, SEATBELT_INTERNALS)
    const result = await sandbox.confine(['true'], {
      ...ww('/ws', []),
      readDenyPaths: ['/ws/secret'],
      sessionGrantPaths: ['/ws/secret/inner'],
    })
    const profile = result.argv[result.argv.indexOf('-p') + 1]!
    expect(profile.lastIndexOf('(deny file-read* (subpath "/ws/secret"))'))
      .toBeLessThan(profile.lastIndexOf('(allow file-read* (subpath "/ws/secret/inner"))'))
  })

  it('Seatbelt: 没有读拒绝可解时不追加无用的读放行', async () => {
    const sandbox = await setup({}, SEATBELT_INTERNALS)
    const result = await sandbox.confine(['true'], { ...ww('/ws', []), writableOverrides: ['/ws/gitdir'] })
    expect(result.argv[result.argv.indexOf('-p') + 1]).not.toContain('file-read*')
  })

  it('bwrap: 目录用 tmpfs 盖住, 文件用 /dev/null 盖住', async () => {
    const sandbox = await setup({}, BWRAP_INTERNALS)
    const result = await sandbox.confine(['true'], {
      ...ww(realWs, []),
      readDenyPaths: [denyDir, denyFile],
    })
    expect(indexOfSeq(result.argv, ['--tmpfs', denyDir])).toBeGreaterThan(-1)
    expect(indexOfSeq(result.argv, ['--ro-bind', '/dev/null', denyFile])).toBeGreaterThan(-1)
  })

  it('bwrap: 读拒绝排在保护 ro-bind 之后, 会话授权再挂回其后', async () => {
    const sandbox = await setup({}, BWRAP_INTERNALS)
    const result = await sandbox.confine(['true'], {
      ...ww(realWs, [denyDir]),
      readDenyPaths: [denyDir],
      sessionGrantPaths: [denyDir],
    })
    const roAt = indexOfSeq(result.argv, ['--ro-bind', denyDir, denyDir])
    const tmpfsAt = indexOfSeq(result.argv, ['--tmpfs', denyDir])
    const bindAt = indexOfSeq(result.argv, ['--bind', denyDir, denyDir])
    expect(roAt).toBeGreaterThan(-1)
    expect(tmpfsAt).toBeGreaterThan(roAt)
    expect(bindAt).toBeGreaterThan(tmpfsAt)
  })

  it('read-only 模式同样叠加读拒绝, 且授权只以只读方式挂回', async () => {
    const sandbox = await setup({}, BWRAP_INTERNALS)
    const result = await sandbox.confine(['true'], {
      mode: 'read-only',
      workspaceRoot: realWs,
      readDenyPaths: [denyDir],
      sessionGrantPaths: [denyDir],
      writableOverrides: [denyDir],
    })
    expect(indexOfSeq(result.argv, ['--tmpfs', denyDir])).toBeGreaterThan(-1)
    expect(indexOfSeq(result.argv, ['--ro-bind', denyDir, denyDir])).toBeGreaterThan(-1)
    expect(indexOfSeq(result.argv, ['--bind', denyDir, denyDir])).toBe(-1)
  })

  it('read-only 模式下没有读拒绝时, 授权不改 argv', async () => {
    const sandbox = await setup({}, SEATBELT_INTERNALS)
    const baseline = await sandbox.confine(['true'], { mode: 'read-only', workspaceRoot: '/ws' })
    const withGrant = await sandbox.confine(['true'], {
      mode: 'read-only',
      workspaceRoot: '/ws',
      sessionGrantPaths: ['/ws/gitdir'],
    })
    expect(withGrant.argv).toEqual(baseline.argv)
  })

  it('Landlock: 读拒绝无法表达, argv 保持官方结果并告警一次', async () => {
    const sandbox = await setup({}, LANDLOCK_INTERNALS)
    const warnings: string[] = []
    ;(sandbox as unknown as { ctx: { logger: { warn: (message: string) => void } } }).ctx.logger = {
      warn: (message: string) => { warnings.push(message) },
    }
    const baseline = await sandbox.confine(['true'], ww(realWs, []))
    const result = await sandbox.confine(['true'], { ...ww(realWs, []), readDenyPaths: [denyDir] })
    expect(result.argv).toEqual(baseline.argv)
    expect(warnings.filter(message => message.includes('read denial inside an allowed root'))).toHaveLength(1)
  })
})
