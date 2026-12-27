import { l as REQUEST_WRITABLE_PATH_TOOL } from "./constants-CIW5BtJR.mjs";
import { c as protectionRoots, f as isPathUnder, l as rulesFiles, n as compileGitignore } from "./gitignore-Qa2jpr9F.mjs";
import { writableRoots } from "@deepseek-ai/dsh-sandbox";
import { LocalFileSystem } from "@deepseek-ai/dsh-fs-local";
import { FsError } from "@deepseek-ai/dsh-fs";
//#region src/fs.ts
const name = "dsh-write-protect-fs";
var WriteProtectFileSystem = class extends LocalFileSystem {
	static inject = ["sandboxPolicy"];
	defaultMode;
	constructor(ctx, config) {
		super(ctx, config);
		this.defaultMode = ctx.sandboxPolicy.defaultMode;
	}
	get sandboxMode() {
		return this.defaultMode;
	}
	/** 按配置文本缓存的匹配器: 文本是唯一输入, 设置改动换文本即自动失效. */
	compiledPatterns;
	/** 六种变更统一执行本地策略, 原子操作和锁由 LocalFileSystem 持有. */
	async writeText(target, content, expected, signal, sandboxPolicy) {
		const gated = await this.gateMutation(target, sandboxPolicy);
		return super.writeText(gated, content, expected, signal);
	}
	/** 先做本插件的 allow-list 与保护路径检查, 再委托 LocalFileSystem 的原子编辑. */
	async editText(target, edit, expected, signal, sandboxPolicy) {
		const gated = await this.gateMutation(target, sandboxPolicy);
		return super.editText(gated, edit, expected, signal);
	}
	async writeBytes(target, data, expected, signal, sandboxPolicy) {
		const gated = await this.gateMutation(target, sandboxPolicy);
		return super.writeBytes(gated, data, expected, signal);
	}
	async patchText(target, hunks, expected, signal, sandboxPolicy) {
		const gated = await this.gateMutation(target, sandboxPolicy);
		return super.patchText(gated, hunks, expected, signal);
	}
	async deleteFile(target, expected, signal, sandboxPolicy) {
		const gated = await this.gateMutation(target, sandboxPolicy);
		return super.deleteFile(gated, expected, signal);
	}
	async moveFile(source, destination, options, signal, sandboxPolicy) {
		const policy = sandboxPolicy ?? this.ctx.sandboxPolicy.resolve();
		const from = await this.gateMutation(source, policy);
		const to = await this.gateMutation(destination, policy);
		return super.moveFile(from, to, options, signal);
	}
	/**
	* 按官方模式语义围栏, 再拒绝保护路径. `read-only` 全拒; `workspace-write`
	* 要求目标落在 `writableRoots ∪ writablePaths` 之下, 并检查保护路径;
	* `danger-full-access` 完全放行 (既跳过 allow-list, 也不应用保护路径与规则
	* 文件判定) —— 该模式是用户显式选择的"不设限", 沙箱本来就不介入. 返回给底层
	* 写入的目标在 workspace-write 下是重新 canonical 化的 fresh target, 与官方
	* checkedTarget 一致.
	*/
	async gateMutation(target, sandboxPolicy) {
		const policy = sandboxPolicy ?? this.ctx.sandboxPolicy.resolve();
		if (policy.mode === "read-only") throw new FsError(`cannot write "${target.displayPath}": file access denied under read-only mode`, "FS_SANDBOX_DENIED");
		if (policy.mode === "danger-full-access") return target;
		const fresh = await this.resolve(target.displayPath);
		const roots = [...writableRoots(policy), ...policy.writablePaths ?? []];
		let contained = false;
		for (const root of roots) if (await isPathUnder(fresh.targetKey, root)) {
			contained = true;
			break;
		}
		if (!contained) throw new FsError(`cannot write "${target.displayPath}": file access denied under workspace-write mode`, "FS_SANDBOX_DENIED");
		await this.denyIfProtected(target.displayPath, fresh.targetKey, policy);
		return fresh;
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
	async denyIfProtected(displayPath, targetKey, policy) {
		for (const rulesFile of rulesFiles(policy)) {
			if (!await isPathUnder(targetKey, rulesFile)) continue;
			throw new FsError(`cannot write "${displayPath}": the workspace write-protect rules file is read-only by design; change the "readonlyFileName" setting or edit that file outside DSH`, "FS_SANDBOX_DENIED");
		}
		for (const override of policy.writableOverrides ?? []) if (await isPathUnder(targetKey, override)) return;
		if (typeof policy.readOnlyPatterns === "string") {
			for (const { patterns, root } of protectionRoots(policy)) {
				if (!patterns.trim()) continue;
				const hit = this.patternSetFor(patterns).match(targetKey, root, false);
				if (!hit) continue;
				throw new FsError(`cannot write "${displayPath}": the path is write-protected by dsh-write-protect (matches "${hit.entry.source}"; the fence is ${hit.path}). Call ${REQUEST_WRITABLE_PATH_TOOL} once for that directory to ask the user for a session grant; one grant covers everything under it.`, "FS_SANDBOX_DENIED");
			}
			return;
		}
		const paths = policy.readOnlyPaths ?? [];
		if (paths.length === 0) return;
		for (const root of paths) if (await isPathUnder(targetKey, root)) throw new FsError(`cannot write "${displayPath}": the path is write-protected by dsh-write-protect (beneath ${root}). Call ${REQUEST_WRITABLE_PATH_TOOL} once for that directory to ask the user for a session grant; one grant covers everything under it.`, "FS_SANDBOX_DENIED");
	}
	/** 按文本取编译结果, 同一文本只编译一次. */
	patternSetFor(text) {
		if (this.compiledPatterns?.text === text) return this.compiledPatterns.set;
		const set = compileGitignore(text);
		this.compiledPatterns = {
			text,
			set
		};
		return set;
	}
};
//#endregion
export { WriteProtectFileSystem, WriteProtectFileSystem as default, name };

//# sourceMappingURL=fs.mjs.map