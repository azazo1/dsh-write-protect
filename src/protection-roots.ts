import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import type { ProtectionRoot } from './constants.ts'
import { isPathUnder } from './containment.ts'

/** 只消费策略已解析的根, 不把系统临时目录或插件授权当作工作区. */
export function protectionRoots(policy: SandboxExecutionPolicy): readonly ProtectionRoot[] {
  return [
    { root: policy.workspaceRoot, patterns: policy.readOnlyPatterns ?? '', rulesFile: policy.rulesFilePath },
    ...policy.additionalProtectionRoots ?? [],
  ]
}

export function rulesFiles(policy: SandboxExecutionPolicy): string[] {
  return protectionRoots(policy).flatMap(({ rulesFile }) => rulesFile === undefined ? [] : [rulesFile])
}

/** 面板和模型申请使用同一个判定, 副目录的保护旁路不能变成额外可写根. */
export async function withinWorkspace(policy: SandboxExecutionPolicy, target: string): Promise<boolean> {
  for (const { root } of protectionRoots(policy)) {
    if (await isPathUnder(target, root)) return true
  }
  return false
}
