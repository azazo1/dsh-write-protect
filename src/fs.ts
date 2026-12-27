/**
 * 替换 base 的 `fs-sandbox` 行: 官方模式围栏由本类接管 allow-list, 再叠加
 * 保护路径拒绝. 读取永远放行; `read-only` 仍全量拒绝 (额外可写根不打穿);
 * `workspace-write` 在官方 `writableRoots` 之外并入 `policy.writablePaths`;
 * `danger-full-access` 完全放行 —— 该模式是用户显式选定的"不设限", 保护路径与
 * 规则文件判定都不再介入.
 *
 * 保护判定走 `gitignore.ts` 的 `PatternSet.match`, 直接拿目标路径与模式原文匹配,
 * **不依赖**进程沙箱那条路上枚举出来的路径清单: 深层嵌套、乃至尚未存在的
 * `.git` 都能挡住, 而且每条写入只做几次正则, 没有遍历成本.
 *
 * 两条优先级在匹配之前: 工作区只读规则文件自身是硬保护 (它自己就是规则来源, 任何
 * 授权都不放行); 本会话经审批得到的保护旁路 (`policy.writableOverrides`) 则相反,
 * 它让受保护子树里的目标直接通过.
 * @module dsh-write-protect/fs
 */

import type { Context } from '@deepseek-ai/cordis'
import { LocalFileSystem, type Config } from '@deepseek-ai/dsh-fs-local'
import { FsError } from '@deepseek-ai/dsh-fs'
import type { FsDeleteOutcome, FsEditOutcome, FsEditRequest, FsMoveOutcome, FsTarget, FsVersion, FsWriteBytesOutcome, FsWriteIntent, FsWriteOutcome } from '@deepseek-ai/dsh-fs'
import { writableRoots } from '@deepseek-ai/dsh-sandbox'
import type { SandboxExecutionPolicy, SandboxMode } from '@deepseek-ai/dsh-sandbox'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import { isPathUnder } from './containment.ts'
import { protectionRoots, rulesFiles } from './protection-roots.ts'
import { REQUEST_WRITABLE_PATH_TOOL } from './constants.ts'
import { compileGitignore, type PatternSet } from './gitignore.ts'

export const name = 'dsh-write-protect-fs'
export class WriteProtectFileSystem extends LocalFileSystem {
  static inject = ['sandboxPolicy']
  private readonly defaultMode: SandboxMode

  constructor(ctx: Context, config: Config) {
    super(ctx, config)
    this.defaultMode = ctx.sandboxPolicy.defaultMode
  }

  override get sandboxMode(): SandboxMode { return this.defaultMode }

  /** 按配置文本缓存的匹配器: 文本是唯一输入, 设置改动换文本即自动失效. */
  private compiledPatterns: { text: string, set: PatternSet } | undefined

  /** 六种变更统一执行本地策略, 原子操作和锁由 LocalFileSystem 持有. */
  override async writeText(
    target: FsTarget,
    content: string,
    expected?: FsWriteIntent,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsWriteOutcome> {
    const gated = await this.gateMutation(target, sandboxPolicy)
    return super.writeText(gated, content, expected, signal)
  }

  /** 先做本插件的 allow-list 与保护路径检查, 再委托 LocalFileSystem 的原子编辑. */
  override async editText(
    target: FsTarget,
    edit: FsEditRequest,
    expected?: { version: FsVersion },
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsEditOutcome> {
    const gated = await this.gateMutation(target, sandboxPolicy)
    return super.editText(gated, edit, expected, signal)
  }

  override async writeBytes(
    target: FsTarget, data: Uint8Array, expected?: FsWriteIntent, signal?: AbortSignal, sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsWriteBytesOutcome> {
    const gated = await this.gateMutation(target, sandboxPolicy)
    return super.writeBytes(gated, data, expected, signal)
  }

  override async patchText(
    target: FsTarget, hunks: Parameters<LocalFileSystem['patchText']>[1], expected?: { version: FsVersion },
    signal?: AbortSignal, sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsEditOutcome> {
    const gated = await this.gateMutation(target, sandboxPolicy)
    return super.patchText(gated, hunks, expected, signal)
  }

  override async deleteFile(
    target: FsTarget, expected?: { version: FsVersion }, signal?: AbortSignal, sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsDeleteOutcome> {
    const gated = await this.gateMutation(target, sandboxPolicy)
    return super.deleteFile(gated, expected, signal)
  }

  override async moveFile(
    source: FsTarget, destination: FsTarget, options: Parameters<LocalFileSystem['moveFile']>[2],
    signal?: AbortSignal, sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsMoveOutcome> {
    // 移动会删除源并写入目标, 两端必须使用同一份策略且都通过检查.
    const policy = sandboxPolicy ?? this.ctx.sandboxPolicy.resolve()
    const from = await this.gateMutation(source, policy)
    const to = await this.gateMutation(destination, policy)
    return super.moveFile(from, to, options, signal)
  }

  /**
   * 按官方模式语义围栏, 再拒绝保护路径. `read-only` 全拒; `workspace-write`
   * 要求目标落在 `writableRoots ∪ writablePaths` 之下, 并检查保护路径;
   * `danger-full-access` 完全放行 (既跳过 allow-list, 也不应用保护路径与规则
   * 文件判定) —— 该模式是用户显式选择的"不设限", 沙箱本来就不介入. 返回给底层
   * 写入的目标在 workspace-write 下是重新 canonical 化的 fresh target, 与官方
   * checkedTarget 一致.
   */
  private async gateMutation(target: FsTarget, sandboxPolicy?: SandboxExecutionPolicy): Promise<FsTarget> {
    const policy = sandboxPolicy ?? this.ctx.sandboxPolicy.resolve()
    if (policy.mode === 'read-only') {
      throw new FsError(`cannot write "${target.displayPath}": file access denied under read-only mode`, 'FS_SANDBOX_DENIED')
    }
    if (policy.mode === 'danger-full-access') return target
    const fresh = await this.resolve(target.displayPath)
    const roots = [...writableRoots(policy), ...(policy.writablePaths ?? [])]
    let contained = false
    for (const root of roots) {
      if (await isPathUnder(fresh.targetKey, root)) {
        contained = true
        break
      }
    }
    if (!contained) {
      throw new FsError(`cannot write "${target.displayPath}": file access denied under workspace-write mode`, 'FS_SANDBOX_DENIED')
    }
    await this.denyIfProtected(target.displayPath, fresh.targetKey, policy)
    return fresh
  }

  /**
   * 目标落在保护路径之下时拒绝. 规则文件本身先挡 (硬保护), 再看本会话的保护
   * 旁路, 最后按生效的保护路径**原文**逐路径匹配目标: 命中的可以是目标自身, 也
   * 可以是它的某个祖先目录 —— 这正是"被保护的目录连同其后代一起挡"的前缀围栏
   * 语义, 而且不依赖任何扫盘结果.
   *
   * 执行 policy 没有带模式原文时 (不是本插件的 policy service 生成的) 退回按
   * 枚举出来的路径做前缀比较. 拒绝沿用官方围栏的 `FS_SANDBOX_DENIED` 码, 工具层
   * 的拒绝标记与升级引导保持一致, message 中说明是本插件实施的拒绝, 指出命中的
   * 是哪条模式, 并告诉模型可以申请本会话授权.
   */
  private async denyIfProtected(displayPath: string, targetKey: string, policy: SandboxExecutionPolicy): Promise<void> {
    for (const rulesFile of rulesFiles(policy)) {
      if (!await isPathUnder(targetKey, rulesFile)) continue
      throw new FsError(
        `cannot write "${displayPath}": the workspace write-protect rules file is read-only by design; change the "readonlyFileName" setting or edit that file outside DSH`,
        'FS_SANDBOX_DENIED',
      )
    }
    for (const override of policy.writableOverrides ?? []) {
      if (await isPathUnder(targetKey, override)) return
    }
    if (typeof policy.readOnlyPatterns === 'string') {
      for (const { patterns, root } of protectionRoots(policy)) {
        if (!patterns.trim()) continue
        const hit = this.patternSetFor(patterns).match(targetKey, root, false)
        if (!hit) continue
        throw new FsError(
          `cannot write "${displayPath}": the path is write-protected by dsh-write-protect (matches "${hit.entry.source}"; the fence is ${hit.path}). Call ${REQUEST_WRITABLE_PATH_TOOL} once for that directory to ask the user for a session grant; one grant covers everything under it.`,
          'FS_SANDBOX_DENIED',
        )
      }
      return
    }
    // 回退: 执行 policy 没有带模式原文, 只能按枚举出来的路径做前缀比较.
    const paths = policy.readOnlyPaths ?? []
    if (paths.length === 0) return
    for (const root of paths) {
      if (await isPathUnder(targetKey, root)) {
        throw new FsError(
          `cannot write "${displayPath}": the path is write-protected by dsh-write-protect (beneath ${root}). Call ${REQUEST_WRITABLE_PATH_TOOL} once for that directory to ask the user for a session grant; one grant covers everything under it.`,
          'FS_SANDBOX_DENIED',
        )
      }
    }
  }

  /** 按文本取编译结果, 同一文本只编译一次. */
  private patternSetFor(text: string): PatternSet {
    if (this.compiledPatterns?.text === text) return this.compiledPatterns.set
    const set = compileGitignore(text)
    this.compiledPatterns = { text, set }
    return set
  }
}

export default WriteProtectFileSystem
