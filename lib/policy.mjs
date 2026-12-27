import { a as DEFAULT_WATCH_TTL_MIN_MS, c as PREVIEW_PATH, i as DEFAULT_WATCH_TTL_MAX_MS, l as REQUEST_WRITABLE_PATH_TOOL, n as DEFAULT_READ_DENY_PATHS, o as DEFAULT_WRITABLE_PATHS, r as DEFAULT_READ_ONLY_PATHS, s as GRANTS_PATH, t as DEFAULT_READONLY_FILE_NAME, u as isValidReadonlyFileName } from "./constants-CIW5BtJR.mjs";
import { a as parsePatternLines, c as protectionRoots, d as isLexicallyUnder, f as isPathUnder, i as lastMatchKeeps, l as rulesFiles, n as compileGitignore, o as stripTrailingSpaces, r as isLiteralSegment, s as toPosix, t as compileEntry, u as withinWorkspace } from "./gitignore-Qa2jpr9F.mjs";
import { t as isWslHost } from "./wsl-Do9evsHp.mjs";
import z from "@deepseek-ai/schemastery";
import { canonicalPath, workspaceWritableRoots, writableRoots } from "@deepseek-ai/dsh-sandbox";
import { closeSync, existsSync, fstatSync, lstatSync, openSync, readFileSync, watch } from "node:fs";
import { posix, resolve, win32 } from "node:path";
import { SandboxPolicyService } from "@deepseek-ai/dsh-sandbox-policy";
import { lstat, readdir } from "node:fs/promises";
import { boundContextSummary, createUserMessage } from "@deepseek-ai/dsh-llm";
import { homedir } from "node:os";
import { defineTool } from "@deepseek-ai/dsh-tools";
//#region src/prompt.ts
/**
* 模型可见的文案: 系统提示词里的沙箱策略说明, 以及 `request_writable_path` 的
* 工具描述.
*
* **纯拼接**: 不碰文件系统, 也不探测平台；平台由调用方传入, 因此在非 Windows
* 机器上也能覆盖 Windows 分支.
*
* 为什么要分支: Windows 上官方沙箱只能把整个工作区设成可写或不可写, 子路径的
* 写保护, 额外可写根与会话授权只有 write / edit 围栏能落实, bash / pwsh 拿不到.
* 提示词若照搬其他平台的措辞, 模型会把"命令跑通了"当成"模式没命中", 在 Windows
* 上放心删受保护的路径.
* @module dsh-write-protect/prompt
*/
/** Windows 上命令侧没有围栏, 必须把这件事直说. */
const WINDOWS_NARROWING = "On Windows the sandbox can only make the whole workspace writable or read-only, so the entries above bind only the write and edit tools: sandboxed commands (bash / pwsh) neither deny protected paths nor receive additional writable roots or session grants, and they can still read read-denied paths. A command that succeeded is not evidence that a path was checked.";
/**
* 拼出系统提示词里的策略说明. 没有任何可说的条目时返回空数组 (调用方 join 成
* 空串, 不改动官方提示词).
* @param input - 生效值与平台.
* @returns 每项一句话, 顺序固定.
*/
function writeProtectPromptLines(input) {
	const windows = input.platform === "win32";
	const parts = [];
	const patterns = input.patterns.trim();
	const readDeny = input.readDeny.trim();
	if (patterns.length > 0) parts.push(`Write-protected patterns (gitignore semantics; in read-only and workspace-write mode every DSH-enforced operation denies writes beneath matching paths, reads stay allowed; danger-full-access is unrestricted): ${JSON.stringify(patterns)}.`);
	if (input.readonlyFileName.length > 0) parts.push(`The workspace read-only rules file "${input.readonlyFileName}" contributes to those patterns; it is read from the session workspace root and cannot be modified by any tool or command.`);
	if (windows && (patterns.length > 0 || readDeny.length > 0 || input.writable.length > 0 || input.overrides.length > 0)) parts.push(WINDOWS_NARROWING);
	if (readDeny.length > 0) parts.push(windows ? `Read-denied patterns (same gitignore semantics; the read tools refuse to read these paths, and grep / glob results never contain them; sandboxed commands can still read them on Windows; danger-full-access is unrestricted): ${JSON.stringify(input.readDeny)}.` : `Read-denied patterns (same gitignore semantics; the read tools and every sandboxed command refuse to read these paths, and grep / glob results never contain them; danger-full-access is unrestricted): ${JSON.stringify(input.readDeny)}.`);
	if (input.writable.length > 0) parts.push(windows ? `Additional writable roots under workspace-write (the write and edit tools may write here; write-protected paths still win; does not apply in read-only): ${JSON.stringify(input.writable)}.` : `Additional writable roots under workspace-write (sandboxed commands and write/edit tools may write here; write-protected paths still win; does not apply in read-only): ${JSON.stringify(input.writable)}.`);
	if (input.overrides.length > 0) parts.push(windows ? `Session grants that bypass write protection for the write and edit tools: ${JSON.stringify(input.overrides)}.` : `Session grants that bypass write protection for the write/edit tools and for sandboxed commands: ${JSON.stringify(input.overrides)}.`);
	if (input.sessionGrants.length > 0 && readDeny.length > 0) parts.push(windows ? `A session grant also unlocks reading its path and everything under it for the read tools: ${JSON.stringify(input.sessionGrants)}.` : `A session grant also unlocks reading its path and everything under it: ${JSON.stringify(input.sessionGrants)}.`);
	if (input.allowWritableRequests) parts.push(`Extra write access is not granted by default. Call ${JSON.stringify(REQUEST_WRITABLE_PATH_TOOL)} when the task will keep writing the same protected path or area (a directory of files to generate, a build output tree, a path outside the workspace that several writes depend on); a single file is written with the ordinary write/edit tools, and if that write is denied, leave it at that. The same grant is what unlocks a read-denied path, so use it there too. The user decides in an approval prompt, and the grant lasts only for this session. The user can also withdraw a grant at any time from the session's write-access panel; a withdrawn grant disappears from the lists above and you receive a notice naming the path.`);
	else parts.push("Extra write access is not granted by this deployment: do not ask for it.");
	if (input.hardenWsl) parts.push("WSL interop hardening is active for sandboxed commands: the Windows drives under /mnt and the /run/WSL interop sockets are hidden, so Windows executables (cmd.exe and the like) cannot be launched from inside the sandbox. This is the Linux analog of the macOS broker hardening. Turn off WSL interop hardening in plugin settings if a task must use Windows interop from inside the sandbox.");
	if (input.hardenSignals) parts.push("Signal hardening is active for sandboxed commands: a command can signal only processes inside its own sandbox, so kill and pkill cannot stop anything that runs outside it (the user's apps, other sessions, host daemons). Those attempts fail with \"Operation not permitted\" rather than being silently ignored, and this is a kernel-level boundary, not a check on the command text. Signals to the command's own children still work, so job control and cleanup are unaffected. Turn off signal hardening in plugin settings if a task must manage a host process from inside the sandbox.");
	return parts;
}
/**
* `request_writable_path` 的工具描述. Windows 上补一句授权只到 write / edit,
* 免得模型以为批过之后命令也能写.
* @param platform - 宿主平台, 缺省取 `process.platform`.
* @returns 工具描述全文.
*/
function requestWritableDescription(platform = process.platform) {
	const base = "Ask the user to grant access to one path for this session, for work that will keep writing the same protected path or area (a directory of files to generate, a build output tree, a path outside the workspace that several writes depend on), or that genuinely needs to read a read-denied path. A single file is written with the ordinary write/edit tools. The user decides in an approval prompt, and a granted path stays writable and readable only until the session ends.";
	return platform === "win32" ? `${base} On Windows a granted path reaches only the write and edit tools; sandboxed commands are not extended.` : base;
}
//#endregion
//#region src/grant-notice.ts
/**
* 从 host 上下文取 `agents` 服务 (可能缺席, 例如极简组合或单测).
*
* 取用形状刻意收窄到 `get()` + `inject()`: 本模块只需要"按会话 id 投一条消息",
* 不引入 agent 包的完整类型.
* @param ctx - Host 上下文.
* @returns 可用的 agents 端口, 组合里没有该服务时为 undefined.
*/
function agentsPortOf(ctx) {
	return ctx.get("agents");
}
/** 两类授权被撤回之后各自要说明的后果. */
const CONSEQUENCE = {
	override: "It had overridden write protection inside the session workspace; that protection applies again, so the write/edit tools and sandboxed commands deny writes beneath it.",
	"extra-root": "It had made that path writable while it is outside the session workspace; writes beneath it are denied again."
};
/**
* 撤回通知的正文 (模型可见).
* @param grant - 被撤回的授权.
* @returns 一段纯文本.
*/
function grantRevokedText(grant) {
	return [
		`The user withdrew the session write grant on "${grant.path}" from the session's write-access panel.`,
		CONSEQUENCE[grant.kind],
		"Do not retry those writes while it stays withdrawn; if the work truly needs access again, ask the user with request_writable_path."
	].join(" ");
}
/** 撤回通知在轨迹里的一行说明. */
function grantRevokedSummary(grant) {
	return boundContextSummary(`撤回写入授权: ${grant.path}`);
}
/**
* 把一条撤回通知投进会话.
* @param agents - agents 服务端口; 缺省表示该组合没有这个服务.
* @param sessionId - 目标会话 id.
* @param grant - 被撤回的授权.
* @returns 投递结果.
*/
function notifyGrantRevoked(agents, sessionId, grant) {
	const agent = agents?.get(sessionId);
	if (agent === void 0) return "no-session";
	agent.inject(createUserMessage({
		content: [{
			type: "text",
			text: grantRevokedText(grant)
		}],
		source: {
			kind: "write-protect",
			form: "notice",
			summary: grantRevokedSummary(grant)
		}
	}));
	return "queued";
}
//#endregion
//#region src/path-expand.ts
/**
* 额外可写根的 `~` 与环境变量展开, 以及模式列表 (保护路径 / 读拒绝路径) 的同一套
* 展开. 两者规则一致: 先展开行首 `~` / `~/...` 为当前用户家目录, 再展开
* `$NAME` / `${NAME}`. `~user` 不支持. 未设置或空值的变量整行失败, 由调用方
* 告警跳过, 避免空串把路径拼成文件系统根.
*
* 平台差异: `\` 只在不把反斜杠当路径分隔符的平台 (POSIX) 上作转义符; Windows
* 上它是分隔符, 一律按字面保留 —— 否则 `C:\Users\me\caches` 会被吃成
* `C:Usermecaches`, 从盘符绝对路径变成落点取决于进程当前目录的盘符相对路径.
* Windows 上 `~\...` 与 `~/...` 同样展开为家目录.
*
* 模式列表走 {@link expandPatternLine} / {@link expandPatternText}: 产物仍是
* gitignore 模式, 因此行首替换出来的绝对路径写成 `//` 形态, 替换进去的值按字面
* 转义, 用户自己写的通配与转义原样保留.
* @module dsh-write-protect/path-expand
*/
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*/;
const TILDE_ERROR = "only ~ and ~/... expand to the current user home (~\\... is accepted on Windows)";
/** 平台路径 API: Windows 用 win32 语义, 其余用 POSIX 语义. */
function pathApiOf(platform = process.platform) {
	return platform === "win32" ? win32 : posix;
}
/** 该平台是否把 `\` 当转义符 (Windows 上它是路径分隔符). */
function escapesWithBackslash(platform = process.platform) {
	return platform !== "win32";
}
/**
* 展开一行额外可写配置: 行首 `~`, 然后 `$NAME` / `${NAME}`.
* POSIX 上 `\` 转义下一字符 (`\$` 保留字面 `$`, `\~` 保留字面 `~`);
* Windows 上 `\` 是分隔符, 不做转义.
*/
function expandTildeAndEnv(line, options = {}) {
	const platform = options.platform ?? process.platform;
	const withTilde = expandLeadingTilde(line, pathApiOf(platform), options.home ?? homedir());
	if ("error" in withTilde) return withTilde;
	return expandEnvVars(withTilde.ok, escapesWithBackslash(platform));
}
/** 只认当前用户: 裸 `~` 与 `~/...` (Windows 上还有 `~\...`); `~user` 拒绝. */
function expandLeadingTilde(line, api, home) {
	if (!line.startsWith("~")) return { ok: line };
	if (home.length === 0) return { error: "current user home directory is empty" };
	if (line === "~") return { ok: home };
	const rest = line.slice(1);
	if (rest.startsWith("/") || api.sep === "\\" && rest.startsWith("\\")) return { ok: api.join(home, rest.slice(1)) };
	return { error: TILDE_ERROR };
}
/** 展开 `$NAME` 与 `${NAME}`; 名字必须是 POSIX 标识符. */
function expandEnvVars(input, backslashEscapes) {
	let out = "";
	let index = 0;
	while (index < input.length) {
		const ch = input[index];
		if (backslashEscapes && ch === "\\" && index + 1 < input.length) {
			out += input[index + 1];
			index += 2;
			continue;
		}
		if (ch === "$") {
			const ref = readEnvName(input, index + 1);
			if (ref === void 0) return { error: "has an invalid environment variable reference" };
			const value = process.env[ref.name];
			if (value === void 0 || value.length === 0) return { error: `references unset or empty environment variable "${ref.name}"` };
			out += value;
			index = ref.next;
			continue;
		}
		out += ch;
		index += 1;
	}
	return { ok: out };
}
function readEnvName(input, start) {
	if (input[start] === "{") {
		const end = input.indexOf("}", start + 1);
		if (end === -1) return void 0;
		const name = input.slice(start + 1, end);
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return void 0;
		return {
			name,
			next: end + 1
		};
	}
	const slice = input.slice(start);
	const match = ENV_NAME.exec(slice);
	if (match === null) return void 0;
	return {
		name: match[0],
		next: start + match[0].length
	};
}
/**
* 展开模式列表里的一行 (gitignore 语法的保护路径 / 读拒绝路径).
*
* 只替换行首 `~` 与行内 `$NAME` / `${NAME}`, 其余字符 (包括用户写的 `\` 转义与
* 通配) 原样保留; 替换进来的值按 gitignore 字面转义, 免得家目录里的 `[` 一类
* 字符被当成通配. 行首替换出的绝对路径写成 `//` 形态 —— 单个 `/` 在本插件的模式
* 语义里是"锚定工作区根", 表达不了家目录.
*
* `!` 取反前缀保留: `!~/.ssh` 展开为 `!//Users/me/.ssh`.
* @param line - 配置里的一行原文.
* @param options - 平台与家目录覆盖 (缺省用当前进程).
* @returns 展开后的模式行, 或可直接拼进告警的失败原因.
*/
function expandPatternLine(line, options = {}) {
	const platform = options.platform ?? process.platform;
	const api = pathApiOf(platform);
	const home = options.home ?? homedir();
	const backslashEscapes = escapesWithBackslash(platform);
	const negated = line.startsWith("!");
	let body = negated ? line.slice(1) : line;
	if (platform === "win32" && body.startsWith("~\\")) body = body.replaceAll("\\", "/");
	let out = "";
	let atStart = true;
	if (body.startsWith("~")) {
		const rest = body.slice(1);
		if (rest.length > 0 && !rest.startsWith("/")) return { error: TILDE_ERROR };
		if (home.length === 0) return { error: "current user home directory is empty" };
		const substituted = substitutePatternValue(home, true, api);
		if ("error" in substituted) return substituted;
		out = substituted.ok;
		body = rest;
		atStart = false;
	}
	let index = 0;
	while (index < body.length) {
		const ch = body[index];
		if (backslashEscapes && ch === "\\" && index + 1 < body.length) {
			out += ch + body[index + 1];
			index += 2;
			atStart = false;
			continue;
		}
		if (ch === "$") {
			const ref = readEnvName(body, index + 1);
			if (ref === void 0) return { error: "has an invalid environment variable reference" };
			const value = process.env[ref.name];
			if (value === void 0 || value.length === 0) return { error: `references unset or empty environment variable "${ref.name}"` };
			const substituted = substitutePatternValue(value, atStart, api);
			if ("error" in substituted) return substituted;
			out += substituted.ok;
			index = ref.next;
			atStart = false;
			continue;
		}
		out += ch;
		index += 1;
		atStart = false;
	}
	return { ok: (negated ? "!" : "") + out };
}
/**
* 展开一份模式列表文本: 逐行展开, 空行与 `#` 注释原样保留, 展开失败的行丢弃并把
* 原因记进 warnings (调用方告警).
* @param text - 模式列表原文.
* @param options - 平台与家目录覆盖 (缺省用当前进程).
*/
function expandPatternText(text, options = {}) {
	if (text.length === 0) return {
		text,
		warnings: []
	};
	const kept = [];
	const warnings = [];
	for (const line of text.split(/\r?\n/)) {
		if (line.trim().length === 0 || line.startsWith("#")) {
			kept.push(line);
			continue;
		}
		const expanded = expandPatternLine(line, options);
		if ("error" in expanded) {
			warnings.push(`pattern line ${JSON.stringify(line)} ${expanded.error}; the line is dropped`);
			continue;
		}
		kept.push(expanded.ok);
	}
	return {
		text: kept.join("\n"),
		warnings
	};
}
/** gitignore 里有特殊含义的字符: 替换进来的值按字面处理, 因此逐个转义. */
function escapePatternLiteral(value) {
	return value.replaceAll("\\", "\\\\").replace(/[*?[\]]/gu, "\\$&");
}
/**
* 一个替换值写进模式里的形态: 绝对路径写成 `//` 形态 (单个 `/` 在本插件的模式
* 语义里是锚定工作区根), 值本身按字面转义; 行首若替换出文件系统根本身则报错 ——
* `//` 表达不了根, 那也几乎必然是一处误配.
*/
function substitutePatternValue(value, atStart, api) {
	const posixValue = api.sep === "\\" ? value.replaceAll("\\", "/") : value;
	if (!atStart || !api.isAbsolute(value)) return { ok: escapePatternLiteral(posixValue).replace(/^([#!])/u, "\\$1") };
	if (posixValue.replace(/^\/+/u, "").length === 0) return { error: "expands to the filesystem root, which this pattern syntax cannot express" };
	return { ok: `//${escapePatternLiteral(posixValue.replace(/^\/+/u, "")).replace(/^([#!])/u, "\\$1")}` };
}
//#endregion
//#region src/patterns.ts
/**
* 目录性检查: 用 lstat, 不跟随符号链接. 路径不存在时返回 null; 指向目录的
* 链接视为非目录, 展开时不走进去.
*/
async function statIsDir(path) {
	try {
		return (await lstat(path)).isDirectory();
	} catch {
		return null;
	}
}
/**
* 读取一个目录的条目 (含类型). readdir 已经带回条目类型, 绝大多数情况下不必
* 再逐项 lstat. 读取失败按空目录处理.
*/
async function readDirents(path) {
	try {
		return await readdir(path, { withFileTypes: true });
	} catch {
		return [];
	}
}
/**
* 条目是否为目录 (lstat 语义: 指向目录的符号链接不算). readdir 在个别文件
* 系统上返回未知类型, 此时回退到 lstat, 保证不因省 lstat 而漏掉目录.
*/
async function direntIsDirectory(dirent, path) {
	if (dirent.isDirectory()) return true;
	if (dirent.isFile() || dirent.isSymbolicLink() || dirent.isFIFO() || dirent.isSocket() || dirent.isBlockDevice() || dirent.isCharacterDevice()) return false;
	return await statIsDir(path) === true;
}
/**
* 枚举一个条目在 `start` 下匹配的现有路径 (POSIX 形态词法路径). 按队列
* 广度优先展开: `**` 段按零或多层目录展开, 字面段直接拼接并以存在性剪枝,
* 其余段用 readdir 过滤 (非末段要求目录), 末段按 `dirOnly` 过滤.
* 已经会被保护的目录不再往里走 (里面的后代本来也写不了); 被取反放行的
* 目录还会继续找. 目录符号链接不进入.
*/
async function walkGlobMatches(effective, matchers, dirOnly, start, compiledEntries, workspaceRoot, push) {
	const isKeptDir = (path) => lastMatchKeeps({
		path,
		isDir: true
	}, compiledEntries, workspaceRoot);
	const queue = [{
		current: start,
		index: 0
	}];
	let head = 0;
	while (head < queue.length) {
		const { current, index } = queue[head];
		head += 1;
		const segment = effective[index];
		const matcher = matchers[index];
		const last = index === effective.length - 1;
		if (matcher === null) {
			queue.push({
				current,
				index: index + 1
			});
			if (!isKeptDir(current)) for (const dirent of await readDirents(current)) {
				const child = `${current}/${dirent.name}`;
				if (!await direntIsDirectory(dirent, child)) continue;
				if (isKeptDir(child)) continue;
				queue.push({
					current: child,
					index
				});
			}
		} else if (isLiteralSegment(segment)) {
			const next = `${current}/${segment}`;
			if (!last) {
				if (await statIsDir(next) === true && !isKeptDir(next)) queue.push({
					current: next,
					index: index + 1
				});
			} else {
				const isDir = await statIsDir(next);
				if (isDir !== null && (!dirOnly || isDir)) push({
					path: next,
					isDir
				});
			}
		} else if (!isKeptDir(current)) for (const dirent of await readDirents(current)) {
			if (!matcher.test(dirent.name)) continue;
			const next = `${current}/${dirent.name}`;
			if (!last) {
				if (!await direntIsDirectory(dirent, next)) continue;
				if (isKeptDir(next)) continue;
				queue.push({
					current: next,
					index: index + 1
				});
			} else {
				const isDir = await statIsDir(next);
				if (isDir !== null && (!dirOnly || isDir)) push({
					path: next,
					isDir
				});
			}
		}
	}
}
/** 把非取反条目编译为执行计划, 顺序与配置文本一致 (last-match-wins 依赖它). */
async function planEntries(entries, compiledEntries, workspaceRoot) {
	const plans = [];
	for (let index = 0; index < entries.length; index += 1) {
		const entry = entries[index];
		if (entry.negated) continue;
		const compiled = compiledEntries[index];
		const start = entry.fsAbsolute ? "/" : toPosix(workspaceRoot);
		let end = compiled.effective.length;
		while (end > 0 && compiled.effective[end - 1] === "**") end -= 1;
		if (end === 0) {
			plans.push({
				kind: "direct",
				candidate: {
					path: start,
					isDir: true
				}
			});
			continue;
		}
		if ((entry.anchored || entry.fsAbsolute) && compiled.effective.every((segment) => isLiteralSegment(segment))) {
			const path = resolve(entry.fsAbsolute ? "/" : workspaceRoot, entry.fsAbsolute ? `/${compiled.effective.join("/")}` : compiled.effective.join("/"));
			plans.push({
				kind: "direct",
				candidate: {
					path,
					isDir: await statIsDir(path)
				}
			});
			continue;
		}
		const effective = compiled.effective.slice(0, end);
		const matchers = compiled.matchers.slice(0, end);
		const dirOnly = entry.dirOnly || end < compiled.effective.length;
		plans.push({
			kind: "walk",
			run: (push) => walkGlobMatches(effective, matchers, dirOnly, start, compiledEntries, workspaceRoot, push)
		});
	}
	return plans;
}
/** 候选去重 + canonical 化, 再按 last-match-wins 裁决去留. */
function finalizeExpansion(candidates, compiledEntries, workspaceRoot) {
	const paths = [];
	const seen = /* @__PURE__ */ new Set();
	for (const candidate of candidates) {
		if (!lastMatchKeeps(candidate, compiledEntries, workspaceRoot)) continue;
		const canonical = canonicalPath(candidate.path);
		if (seen.has(canonical)) continue;
		seen.add(canonical);
		paths.push(canonical);
	}
	return paths;
}
/**
* 把配置文本针对一次调用的工作区根展开为 canonical 保护路径, 语义对齐
* gitignore(5): 锚定字面条目不存在也保留; 其余条目只收集展开时刻已存在的
* 路径 (之后新建的路径要等下次展开才纳入). 已经会被保护的目录不往里走;
* 命中工作区根本身的条目 (如 `.`, 裸 `**`) 会把根自己作为围栏起点列出来.
* @param text - gitignore 语义的配置文本.
* @param workspaceRoot - 本次调用的工作区根.
* @returns canonical 保护路径 (去重) 与告警列表.
*/
async function expandReadOnlyPaths(text, workspaceRoot) {
	const warnings = [];
	const entries = parsePatternLines(text);
	const compiledEntries = entries.map((entry) => compileEntry(entry));
	const plans = await planEntries(entries, compiledEntries, workspaceRoot);
	const candidates = [];
	for (const plan of plans) {
		if (plan.kind === "direct") {
			candidates.push(plan.candidate);
			continue;
		}
		await plan.run((candidate) => candidates.push(candidate));
	}
	return {
		paths: finalizeExpansion(candidates, compiledEntries, workspaceRoot),
		warnings
	};
}
/**
* 未转义的 glob 元字符: 额外可写根是字面路径, 命中则拒绝该行.
* `\` 只在把它当转义符的平台 (POSIX) 上跳过下一字符; Windows 上它是分隔符,
* 其后的 `*` / `?` / `[` 同样算元字符.
*/
function hasUnescapedGlobMeta(line, backslashEscapes) {
	for (let index = 0; index < line.length; index += 1) {
		if (backslashEscapes && line[index] === "\\") {
			index += 1;
			continue;
		}
		const ch = line[index];
		if (ch === "*" || ch === "?" || ch === "[") return true;
	}
	return false;
}
/** canonical 路径是否就是文件系统根 (POSIX `/` 或 Windows 盘符根). */
function isFilesystemRoot(path, api) {
	const canonical = canonicalPath(path);
	return canonical === api.parse(canonical).root;
}
/** 词法包含: extra 可写根若已落在工作区内则没有放宽效果. */
function isLexicallyUnderRoot(path, root, separator, caseSensitive) {
	const comparablePath = caseSensitive ? path : path.toLowerCase();
	const comparableRoot = caseSensitive ? root : root.toLowerCase();
	if (comparablePath === comparableRoot) return true;
	const prefix = comparableRoot.endsWith(separator) ? comparableRoot : comparableRoot + separator;
	return comparablePath.startsWith(prefix);
}
/** 盘符相对路径 (`C:foo`): Windows 上按"该盘当时的当前目录"解析, 落点不可预期. */
const DRIVE_RELATIVE = /^[A-Za-z]:(?![\\/])/;
/**
* 解析一行字面路径 (额外可写根与可写申请共用同一套规则): 展开 `~` / `~/...` 与
* `$NAME` / `${NAME}`, `//` 与宿主绝对路径按文件系统解析, 其余 (含 `..`) 相对
* 工作区根解析, 最后 canonical 化.
*
* 工作区内的条目也会给出绝对目标 (外加一条告警), 由调用方决定是当成"没有放宽效果"
* 忽略掉 (额外可写根), 还是当成受保护路径继续受理 (可写申请). 相对条目必须在这里
* 就按工作区根定死: canonical 化对相对且不存在的路径会原样返回相对形态, 拿它做
* 包含判定会一路判错.
* @param line - 一行字面路径 (允许前后空白).
* @param workspaceRoot - 相对条目与工作区判定的基准.
* @param options - 平台与家目录覆盖, 缺省按当前进程与当前用户.
* @returns 目标路径 (或 undefined), 告警, 以及是否落在工作区内.
*/
function resolveLiteralPath(line, workspaceRoot, options = {}) {
	const platform = options.platform ?? process.platform;
	const api = pathApiOf(platform);
	const backslashEscapes = escapesWithBackslash(platform);
	const caseSensitive = platform !== "win32";
	const reject = (warning) => ({
		warnings: [warning],
		insideWorkspace: false
	});
	const trimmed = stripTrailingSpaces(line);
	if (trimmed.length === 0 || trimmed.startsWith("#")) return {
		warnings: [],
		insideWorkspace: false
	};
	if (trimmed.startsWith("!")) return reject(`writable path "${trimmed}" uses ! negation; extra writable roots are a literal list`);
	const expanded = expandTildeAndEnv(trimmed, options);
	if ("error" in expanded) return reject(`writable path "${trimmed}" ${expanded.error}`);
	if (platform === "win32" && DRIVE_RELATIVE.test(expanded.ok)) return reject(`writable path "${trimmed}" is drive-relative and has no fixed target; write the drive root explicitly, e.g. "${expanded.ok.slice(0, 2)}\\${expanded.ok.slice(2)}"`);
	if (hasUnescapedGlobMeta(expanded.ok, backslashEscapes)) return reject(`writable path "${trimmed}" contains glob metacharacters; extra writable roots must be literal paths`);
	const resolved = expanded.ok.startsWith("//") ? api.resolve("/", expanded.ok.slice(2)) : api.isAbsolute(expanded.ok) ? api.resolve(expanded.ok) : api.resolve(workspaceRoot, expanded.ok);
	if (isFilesystemRoot(resolved, api)) return reject(`writable path "${trimmed}" resolves to the filesystem root and is rejected`);
	const canonical = canonicalPath(resolved);
	const insideWorkspace = isLexicallyUnderRoot(canonical, canonicalPath(workspaceRoot), api.sep, caseSensitive);
	return {
		path: canonical,
		warnings: insideWorkspace ? [`writable path "${trimmed}" is already inside the workspace and is ignored`] : [],
		insideWorkspace
	};
}
/**
* 把额外可写配置文本展开为 canonical 根. 与保护路径不同, 这里是字面路径
* 列表而不是 gitignore glob: 行首 `~` / `~/...` 展开为当前用户家目录,
* `$NAME` / `${NAME}` 展开为环境变量; `//` 或宿主绝对路径按文件系统解析,
* 其余相对当前工作区 (含 `..`). 工作区内的条目没有放宽效果, 文件系统根
* 拒绝; 不存在的路径仍保留词法形态 (fs / Seatbelt 可按前缀放行, bwrap /
* Landlock 在叠加时跳过). Windows 上盘符相对路径 (`C:caches`) 拒绝 —— 它的
* 落点取决于进程当前目录, 会静默给出调用方从未指定的可写根.
* @param text - 逐行一条字面路径的配置文本.
* @param workspaceRoot - 本次调用的工作区根.
* @param options - 平台与家目录覆盖, 缺省按当前进程与当前用户.
* @returns canonical 额外可写根 (去重) 与告警列表.
*/
function expandWritablePaths(text, workspaceRoot, options = {}) {
	const warnings = [];
	const paths = [];
	const seen = /* @__PURE__ */ new Set();
	for (const rawLine of text.split(/\r?\n/)) {
		const resolution = resolveLiteralPath(rawLine, workspaceRoot, options);
		warnings.push(...resolution.warnings);
		if (resolution.path === void 0 || resolution.insideWorkspace) continue;
		if (seen.has(resolution.path)) continue;
		seen.add(resolution.path);
		paths.push(resolution.path);
	}
	return {
		paths,
		warnings
	};
}
//#endregion
//#region src/grants-route.ts
/**
* 会话写入权限面板的入口: 挂在 Connection 的 `/api` Fetch 路由上, 走官方鉴权,
* 由会话区的 "写入权限" tab 调用. 一次请求一个动作:
*
*   - `list`: 列出该会话当前持有的授权 (面板打开 / 刷新);
*   - `add`: 用户手动把某条路径加成本会话的临时授权 —— 工作区内的按保护旁路
*     (`override`), 工作区外的按额外可写根 (`extra-root`), 与模型申请批准后的
*     记录完全同质, 因此同样只活在内存里, 重启即消失;
*   - `revoke`: 撤回一条授权, 目标重新落回当前的保护判定, 并向该会话投一条
*     通知消息 (见 `grant-notice.ts`).
*
* 这条通道的调用者就是用户本人 (面板里的按钮), 因此不像 `request_writable_path`
* 那样走审批弹窗; 鉴权由 `/api` 通道本身负责. 路径解析与保护判定复用模型申请那
* 一套 (`resolveLiteralPath` / `isPathUnder` / 规则文件硬保护), 免得两侧对同一条
* 路径给出不同结论.
* @module dsh-write-protect/grants-route
*/
const MAX_BODY_BYTES$1 = 65536;
function jsonError$1(status, message) {
	return Response.json({ error: message }, { status });
}
/** 解析请求体: 会话 id 必须给出, 动作必须在三种之内, add / revoke 必须带路径. */
function decodeRequest(value) {
	if (typeof value !== "object" || value === null) throw new Error("grants body must be an object");
	const record = value;
	const sessionId = record.sessionId;
	if (typeof sessionId !== "string" || sessionId.trim().length === 0) throw new Error("grants body needs a non-empty sessionId");
	const action = record.action;
	if (action !== "list" && action !== "add" && action !== "revoke") throw new Error("action must be \"list\", \"add\" or \"revoke\"");
	const cwd = record.cwd;
	if (cwd !== void 0 && typeof cwd !== "string") throw new Error("cwd must be a string");
	const path = record.path;
	if (path !== void 0 && typeof path !== "string") throw new Error("path must be a string");
	if (action !== "list" && (path === void 0 || path.trim().length === 0)) throw new Error(`action "${action}" needs a non-empty path`);
	return {
		sessionId: sessionId.trim(),
		action,
		...typeof cwd === "string" && cwd.trim().length > 0 ? { cwd: cwd.trim() } : {},
		...path === void 0 ? {} : { path }
	};
}
/** 面板要的授权清单. */
function grantPreviews(grants) {
	return grants.map((grant) => ({
		path: grant.path,
		kind: grant.kind
	}));
}
/**
* 组装一次响应: 授权清单始终是最新的, 改动与投递结果按动作附上.
* @param host - 面板需要的插件侧信息.
* @param grants - 授权表.
* @param sessionId - 目标会话.
* @param policy - 该会话当前的 policy.
* @param extra - 本次动作的变更与投递结果.
*/
function view(host, grants, sessionId, policy, extra = {}) {
	return {
		workspaceRoot: policy.workspaceRoot,
		...policy.additionalProtectionRoots?.length ? { additionalRoots: policy.additionalProtectionRoots.map((item) => item.root) } : {},
		mode: policy.mode,
		maxGrants: host.maxGrants(),
		grants: grantPreviews(grants.listOf(sessionId)),
		...extra.changed === void 0 ? {} : { changed: extra.changed },
		...extra.notice === void 0 ? {} : { notice: extra.notice }
	};
}
/**
* 手动添加一条授权: 与可写申请同一套解析与硬保护规则, 只是不经过审批.
*
* 目标落在工作区内时记成保护旁路 —— 用户加它的动机通常正是"放开被保护的目录",
* 而不是重复声明本来就写得进去的位置; 落在工作区外时记成额外可写根 (与设置页的
* 额外可写根同一条通道).
* @param host - 面板需要的插件侧信息.
* @param grants - 授权表.
* @param body - 已解析的请求体 (`action: 'add'`).
* @returns 成功时是响应体, 失败时是错误响应.
*/
async function addGrant(host, grants, body) {
	const policy = host.resolve(body.sessionId, body.cwd);
	const { workspaceRoot } = policy;
	const raw = body.path ?? "";
	const resolution = resolveLiteralPath(raw, workspaceRoot);
	const blocking = resolution.warnings.filter((warning) => !warning.includes("already inside the workspace"));
	if (blocking.length > 0) return jsonError$1(400, `cannot add "${raw}": ${blocking[0]}`);
	if (resolution.path === void 0) return jsonError$1(400, `cannot add "${raw}": give an absolute path, or one relative to the session workspace`);
	const target = resolution.path;
	if (target === host.rulesFilePath(workspaceRoot) || rulesFiles(policy).includes(target)) return jsonError$1(400, `"${raw}" is the workspace write-protect rules file, which is read-only by design and cannot be granted`);
	const kind = await withinWorkspace(policy, target) ? "override" : "extra-root";
	const granted = grants.grant(body.sessionId, target, kind);
	if (!granted.ok) return jsonError$1(400, `cannot add "${target}": ${granted.reason}`);
	return Response.json(view(host, grants, body.sessionId, host.resolve(body.sessionId, body.cwd), { changed: {
		path: target,
		kind,
		action: "add"
	} }));
}
/**
* 撤回一条授权并通知会话. 路径按面板给的原文精确匹配; 原文对不上时再试一次
* canonical 形态, 免得调用方多写或少写一个分隔符就撤不掉.
* @param host - 面板需要的插件侧信息.
* @param grants - 授权表.
* @param body - 已解析的请求体 (`action: 'revoke'`).
* @param workspaceRoot - 会话工作区根.
* @returns 成功时是响应体, 失败时是错误响应.
*/
function revokeGrant(host, grants, body, workspaceRoot) {
	const raw = (body.path ?? "").trim();
	let outcome = grants.revoke(body.sessionId, raw);
	if (!outcome.ok) {
		const canonical = canonicalPath(raw);
		if (canonical !== raw) outcome = grants.revoke(body.sessionId, canonical);
	}
	if (!outcome.ok) return jsonError$1(400, `cannot revoke "${raw}": ${outcome.reason}`);
	const notice = host.notifyRevoked(body.sessionId, outcome.removed);
	return Response.json(view(host, grants, body.sessionId, host.resolve(body.sessionId, body.cwd), {
		changed: {
			path: outcome.removed.path,
			kind: outcome.removed.kind,
			action: "revoke"
		},
		notice
	}));
}
/**
* 注册会话写入权限面板的路由. 返回 disposer, 交给 ctx.effect.
* @param connection - Host connection 服务.
* @param grants - 授权表.
* @param host - 面板需要的插件侧信息.
*/
function mountGrantsRoute(connection, grants, host) {
	const dispose = connection.fetch.register({
		path: GRANTS_PATH,
		methods: ["POST"],
		requestBody: "buffered",
		fetch: async (request) => {
			try {
				const text = await request.text();
				if (text.length > MAX_BODY_BYTES$1) return jsonError$1(400, "grants body too large");
				const body = decodeRequest(JSON.parse(text));
				const workspaceRoot = host.workspaceRootOfSession(body.sessionId, body.cwd);
				if (workspaceRoot === void 0) return jsonError$1(400, `cannot resolve the workspace root of session "${body.sessionId}"; open that session before managing its write grants (no deployment-root fallback)`);
				if (body.action === "add") return await addGrant(host, grants, body);
				if (body.action === "revoke") return revokeGrant(host, grants, body, workspaceRoot);
				return Response.json(view(host, grants, body.sessionId, host.resolve(body.sessionId, body.cwd)));
			} catch (error) {
				return jsonError$1(400, error instanceof Error ? error.message : String(error));
			}
		}
	});
	return () => {
		dispose();
	};
}
//#endregion
//#region src/readonly-file.ts
/**
* 工作区只读规则文件: 在工作区根读一份 gitignore 语义的规则文件 (默认名
* `.readonly`, 名字由配置决定), 校验后合并进生效的保护路径文本.
*
* 与设置页文本的区别只有来源: 内容是同一套语义 (`gitignore.ts` 解析), 逐行
* 追加在设置页文本之后, 因此规则文件既可以用 `!` 放行设置页里的条目, 也可以
* 自己新增条目. 规则文件只在工作区根一份, 不做逐目录嵌套.
*
* 安全约束:
*   - 只接受普通文件: 符号链接一律拒绝, 否则规则来源可以被链到工作区外由他人
*     改写; 打开后按文件描述符再确认一次类型, 消掉 open 与判定之间的替换窗口.
*   - `//` 绝对路径条目拒绝: 规则文件是工作区里的内容, 不允许它去声明工作区外
*     的宿主路径 (那是设置页与部署配置的职责).
*   - 解析结果越出工作区的条目拒绝.
*   - 条目数上限截断, 避免一份异常大的文件拖慢每次写入判定.
*
* 读取是同步的 (与 protections 的既有展开同一形态: `policy.resolve()` 是同步
* 契约, 设置页预览与 write/edit 围栏都在同步路径上). 按 (工作区根, 文件名) 缓存,
* 缓存不在 TTL 内时由下一次读取刷新, 因此规则文件改完的下一步判定就按新内容走.
* @module dsh-write-protect/readonly-file
*/
/** 规则文件缓存的有效时长: 同步读取放在判定路径上, 不能每次都碰磁盘. */
const FILE_TTL_MS = 1e3;
/** 关闭识别或还没读到时的空结果. */
const EMPTY_READ_ONLY_FILE = {
	present: false,
	path: "",
	text: "",
	entries: [],
	warnings: []
};
/**
* 同步读一次规则文件并校验.
* @param workspaceRoot - 工作区根, 条目相对它解析.
* @param fileName - 规则文件名 (调用方已按 `isValidReadonlyFileName` 校验).
* @param maxEntries - 条目数上限, 超出的条目丢弃并告警.
*/
function readReadOnlyFile(workspaceRoot, fileName, maxEntries) {
	const target = resolve(workspaceRoot, fileName);
	const warnings = [];
	const notRegular = {
		present: false,
		path: target,
		text: "",
		entries: [],
		warnings: [`read-only rules file "${target}" is not a regular file (symbolic links are refused); ignored`]
	};
	let fd;
	try {
		if (!lstatSync(target).isFile()) return notRegular;
		fd = openSync(target, "r");
	} catch (error) {
		const code = error.code;
		if (code === "ENOENT" || code === "ENOTDIR") return {
			present: false,
			path: target,
			text: "",
			entries: [],
			warnings
		};
		return {
			present: false,
			path: target,
			text: "",
			entries: [],
			warnings: [`read-only rules file "${target}" cannot be read (${code ?? String(error)}); ignored`]
		};
	}
	try {
		if (!fstatSync(fd).isFile()) return notRegular;
		return parseReadOnlyFile(readFileSync(fd, { encoding: "utf8" }), target, workspaceRoot, maxEntries, warnings);
	} catch (error) {
		return {
			present: false,
			path: target,
			text: "",
			entries: [],
			warnings: [`read-only rules file "${target}" cannot be read (${error instanceof Error ? error.message : String(error)}); ignored`]
		};
	} finally {
		try {
			closeSync(fd);
		} catch {}
	}
}
/**
* 解析规则文件正文: 逐行复用 gitignore 解析器, 逐条做绝对路径与越界校验.
* @param content - 文件正文.
* @param target - 规范化的文件路径 (告警定位用).
* @param workspaceRoot - 工作区根.
* @param maxEntries - 条目数上限.
* @param warnings - 追加告警的数组 (调用方持有).
*/
function parseReadOnlyFile(content, target, workspaceRoot, maxEntries, warnings) {
	const entries = [];
	let truncated = 0;
	let warnedAboutExpansion = false;
	for (const parsed of parsePatternLines(content)) {
		if (!warnedAboutExpansion && looksLikeUnexpandedConfig(parsed.source)) {
			warnedAboutExpansion = true;
			warnings.push(`read-only rules file "${target}": this file is workspace-scoped and does not expand "~" or "$VAR"; write such entries in the plugin configuration instead`);
		}
		if (parsed.fsAbsolute) {
			warnings.push(`read-only rules file "${target}": ${JSON.stringify(parsed.source)} is a filesystem-absolute entry; only workspace-relative entries are accepted`);
			continue;
		}
		if (escapesWorkspace(parsed.segments)) {
			warnings.push(`read-only rules file "${target}": ${JSON.stringify(parsed.source)} escapes the workspace; ignored`);
			continue;
		}
		if (entries.length >= maxEntries) {
			truncated += 1;
			continue;
		}
		entries.push(formatEntry(parsed));
	}
	if (truncated > 0) warnings.push(`read-only rules file "${target}": ${String(truncated)} entries beyond the limit of ${String(maxEntries)} were ignored`);
	return {
		present: true,
		path: target,
		text: entries.join("\n"),
		entries,
		warnings
	};
}
/**
* 条目是否用了"只在该文件之外展开"的写法: 行首 `~` 或未被转义的 `$`.
* 规则文件是工作区自带的, 只认工作区内的相对条目, 这里只提示一句, 不改变判定.
*/
function looksLikeUnexpandedConfig(source) {
	if (source === "~" || source.startsWith("~/")) return true;
	return /(^|[^\\])\$/u.test(source);
}
/**
* 条目是否指向工作区之外: 只看 `..` 段 (纯词法), 因此通配条目不会被误判 ——
* 通配由匹配器与展开各自保证不越界, 而 `..` 会让模式落到工作区外的宿主路径上.
*/
function escapesWorkspace(segments) {
	return segments.some((segment) => segment === "..");
}
/**
* 把一条已解析的规则文件条目还原为配置行原文: `//` 绝对条目在解析阶段就被拒,
* 因此这里只需处理 `!` 前缀, 锚定 `/` 与尾部 `/`. 还原出来的文本交给
* `parsePatternLines` 会得到同一条条目, 因此逐条校验 / 过滤 / 拼接可以放心往返.
* 锚定条目统一写成前导 `/` 形态 —— 对含中间 `/` 的条目而言这与原文等价但更明确.
*/
function formatEntry(entry) {
	return `${entry.negated ? "!" : ""}${entry.anchored ? "/" : ""}${entry.segments.join("/")}${entry.dirOnly ? "/" : ""}`;
}
/**
* 按 (工作区根, 文件名) 缓存的规则文件读取器. 判定路径上是同步读取, 因此结果
* 带一个短 TTL: TTL 内复用缓存, 过期后由下一次读取刷新, 并发请求天然合并.
*/
var ReadOnlyFileCache = class {
	maxEntries;
	onWarning;
	entries = /* @__PURE__ */ new Map();
	warned = /* @__PURE__ */ new Set();
	/**
	* @param maxEntries - 条目数上限; 取回调而不是数值, 因为上限本身也是可在设置页
	*   改动的配置, 每次读取都要按当时的生效值截断.
	* @param onWarning - 告警回调 (每条告警只回调一次, 跨刷新去重).
	*/
	constructor(maxEntries, onWarning = () => {}) {
		this.maxEntries = maxEntries;
		this.onWarning = onWarning;
	}
	/** 缓存里仍然新鲜的规则文件; 没读过、换了文件名或已过期时返回 undefined. */
	peek(workspaceRoot, fileName) {
		const entry = this.entries.get(workspaceRoot);
		if (entry === void 0 || entry.fileName !== fileName) return void 0;
		if (Date.now() - entry.at >= FILE_TTL_MS) return void 0;
		return entry.file;
	}
	/**
	* 取规则文件: 缓存新鲜就用缓存, 否则同步重读一次.
	* @param workspaceRoot - 工作区根.
	* @param fileName - 规则文件名.
	*/
	read(workspaceRoot, fileName) {
		const cached = this.peek(workspaceRoot, fileName);
		if (cached !== void 0) return cached;
		const file = readReadOnlyFile(workspaceRoot, fileName, this.maxEntries());
		this.entries.set(workspaceRoot, {
			at: Date.now(),
			fileName,
			file
		});
		this.report(file);
		return file;
	}
	/** 无条件重读一次 (设置页预览要看到刚写入磁盘的内容). */
	refresh(workspaceRoot, fileName) {
		this.entries.delete(workspaceRoot);
		return this.read(workspaceRoot, fileName);
	}
	/** 工作区根上的缓存作废. */
	forget(workspaceRoot) {
		this.entries.delete(workspaceRoot);
	}
	/** 告警按内容去重后转交回调, 避免每次刷新都重复刷屏. */
	report(file) {
		for (const warning of file.warnings) {
			if (this.warned.has(warning)) continue;
			this.warned.add(warning);
			this.onWarning(warning);
		}
	}
};
/** 把规则文件原文与设置页文本合并为生效的保护路径文本. */
function mergeReadOnlyText(settingsText, fileText) {
	if (fileText.trim().length === 0) return settingsText;
	if (settingsText.trim().length === 0) return fileText;
	return `${settingsText}\n${fileText}`;
}
//#endregion
//#region src/preview.ts
/**
* 展开保护路径, 额外可写根与读拒绝路径, 供设置页人工核对生效/未生效条目.
* 两份模式草稿先按配置语义展开行首 `~` 与环境变量 (与 policy 侧同一套), 再枚举成
* 具体路径; 工作区只读规则文件的条目不展开.
* @param patterns - gitignore 语义的保护路径文本 (设置页草稿).
* @param writablePatterns - 字面路径的额外可写根文本 (设置页草稿).
* @param workspaceRoot - 本次展开使用的工作区根.
* @param file - 工作区只读规则文件的读取结果.
* @param grants - 本会话已批准的可写授权.
* @param readDenyPatterns - gitignore 语义的读拒绝路径文本 (设置页草稿).
*/
async function previewPaths(patterns, writablePatterns, workspaceRoot, file = EMPTY_READ_ONLY_FILE, grants = [], readDenyPatterns = "") {
	const expandedReadOnly = expandPatternText(patterns);
	const expandedReadDeny = expandPatternText(readDenyPatterns);
	const readOnly = await expandReadOnlyPaths(mergeReadOnlyText(expandedReadOnly.text, file.text), workspaceRoot);
	const readDeny = await expandReadOnlyPaths(expandedReadDeny.text, workspaceRoot);
	const writable = expandWritablePaths(writablePatterns, workspaceRoot);
	const readOnlyFile = {
		...file.present ? { path: file.path } : {},
		patterns: file.text,
		warnings: file.warnings
	};
	return {
		workspaceRoot,
		readOnly: readOnly.paths,
		writable: writable.paths,
		readDeny: readDeny.paths,
		warnings: [
			...expandedReadOnly.warnings,
			...expandedReadDeny.warnings,
			...readOnly.warnings,
			...readDeny.warnings,
			...writable.warnings
		],
		readOnlyFile,
		grants: grants.map((grant) => ({
			path: grant.path,
			kind: grant.kind
		}))
	};
}
//#endregion
//#region src/preview-route.ts
/**
* 设置页预览入口: 挂在 Connection 的 `/api` Fetch 路由上, 走官方鉴权,
* 避免裸 webServer 路由 401 空 body. POST 当前草稿, 不写 settings.
* 工作区根必须由请求体带进来 (当前会话 cwd), 没有根就直接报错.
*
* 预览还会读一次工作区只读规则文件 (按配置的文件名), 并列出本会话已批准的可写
* 授权: 前者是生效保护路径的一部分来源, 后者解释了为什么某条被保护的路径现在
* 写得进去. 没有 policy service 时 (单测或极简组合) 这两块按空处理.
* @module dsh-write-protect/preview-route
*/
const MAX_BODY_BYTES = 262144;
function decodeDraft(value) {
	if (typeof value !== "object" || value === null) throw new Error("preview body must be an object");
	const record = value;
	const patterns = record.patterns;
	const writablePatterns = record.writablePatterns;
	const readDenyPatterns = record.readDenyPatterns;
	const workspaceRoot = record.workspaceRoot;
	if (patterns !== void 0 && typeof patterns !== "string") throw new Error("patterns must be a string");
	if (writablePatterns !== void 0 && typeof writablePatterns !== "string") throw new Error("writablePatterns must be a string");
	if (readDenyPatterns !== void 0 && typeof readDenyPatterns !== "string") throw new Error("readDenyPatterns must be a string");
	if (workspaceRoot !== void 0 && typeof workspaceRoot !== "string") throw new Error("workspaceRoot must be a string");
	const trimmedRoot = typeof workspaceRoot === "string" ? workspaceRoot.trim() : "";
	return {
		patterns: typeof patterns === "string" ? patterns : "",
		writablePatterns: typeof writablePatterns === "string" ? writablePatterns : "",
		readDenyPatterns: typeof readDenyPatterns === "string" ? readDenyPatterns : "",
		...trimmedRoot.length > 0 ? { workspaceRoot: trimmedRoot } : {}
	};
}
function jsonError(status, message) {
	return Response.json({ error: message }, { status });
}
/** 与官方 sandbox-policy 同一套工作区根规范化: 先解 symlink, 再绝对化. */
function resolvePreviewRoot(path) {
	return resolve(canonicalPath(path));
}
/** 读一次规则文件 (走 policy 持有的缓存并按需重读); 没有 host 或关闭识别时为空. */
function readPreviewFile(host, workspaceRoot) {
	if (host === void 0) return EMPTY_READ_ONLY_FILE;
	const fileName = host.currentReadonlyFileName();
	if (fileName.length === 0) return EMPTY_READ_ONLY_FILE;
	return host.readOnlyFileReader().refresh(workspaceRoot, fileName);
}
/**
* 注册预览 Fetch 路由. 返回 disposer, 交给 ctx.effect.
*
* 请求体必须带当前会话的工作区根: 没有根就不展开, 也不回退部署根 (部署根是进程
* cwd, 可能是一棵极大的树, 在那里同步枚举会把 Host 事件循环堵住).
* @param connection - Host connection 服务.
* @param host - 可选的插件侧信息 (规则文件与授权列表); 缺省时这两块按空处理.
*/
function mountPreviewRoute(connection, host) {
	const dispose = connection.fetch.register({
		path: PREVIEW_PATH,
		methods: ["POST"],
		requestBody: "buffered",
		fetch: async (request) => {
			try {
				const text = await request.text();
				if (text.length > MAX_BODY_BYTES) return jsonError(400, "preview body too large");
				const draft = decodeDraft(JSON.parse(text));
				const requestedRoot = draft.workspaceRoot;
				if (requestedRoot === void 0) return jsonError(400, "preview needs the current session workspace root; open a session before previewing (no deployment-root fallback)");
				const workspaceRoot = resolvePreviewRoot(requestedRoot);
				const grants = host === void 0 ? [] : host.grantsView().recordsForWorkspace(workspaceRoot, (sessionId) => host.workspaceRootOfSession(sessionId));
				return Response.json({ ...await previewPaths(draft.patterns, draft.writablePatterns, workspaceRoot, readPreviewFile(host, workspaceRoot), grants, draft.readDenyPatterns) });
			} catch (error) {
				return jsonError(400, error instanceof Error ? error.message : String(error));
			}
		}
	});
	return () => {
		dispose();
	};
}
//#endregion
//#region src/refresh.ts
/**
* 保护路径展开结果的保鲜: 给正在运行的会话的工作区根装递归 watcher, watcher 一报
* 变化就立刻在后台重扫; 没有事件时用自适应 TTL 兜底.
*
* 为什么需要它: 命令侧 (bwrap 的只读挂载) 只能消费真实路径, 所以展开清单是命令侧
* 保护的唯一来源; 会话中途才出现的受保护路径 (例如 `git init` 出来的 `.git`) 若不
* 在清单里, 那条命令就写得进去. watcher 负责"变化之后尽快重算", TTL 负责"watcher
* 漏事件时也不会一直陈旧".
*
* 生命周期跟着 agent 运行状态走: 运行时装 watcher, 运行结束或会话销毁时摘掉, 空闲
* 不占资源. 工作区根只接受本地路径 —— 调用方取不到本地可监听路径时直接不装 watcher,
* 退化成纯 TTL.
* @module dsh-write-protect/refresh
*/
/** watcher 事件的合并窗口: 一次改动通常连着好几个事件. */
const WATCH_DEBOUNCE_MS = 50;
/** 自适应 TTL 的倍率: 上次展开耗时的若干倍内认为结果还算新鲜. */
const TTL_FACTOR = 10;
/** 空快照: 还没有展开过时的占位. */
function emptyEntry() {
	return {
		key: "",
		snapshot: {
			readOnly: [],
			writable: [],
			readDeny: [],
			patterns: ""
		},
		at: 0,
		ttlMs: 0,
		dirty: true,
		users: 0
	};
}
var ExpansionRefresher = class {
	options;
	entries = /* @__PURE__ */ new Map();
	warnedWatcherFailure = false;
	constructor(options) {
		this.options = options;
	}
	/**
	* 缓存里仍然可用的快照. 文本换过 (key 不符)、被 watcher 标脏、或超过 TTL 时返回
	* undefined, 交给 {@link materialize} 重新展开.
	*/
	peek(workspaceRoot, key) {
		const entry = this.entries.get(workspaceRoot);
		if (entry === void 0) return void 0;
		if (entry.key !== key || entry.dirty) return void 0;
		const ttl = this.ttlOf(entry);
		if (Date.now() - entry.at >= ttl) return void 0;
		return entry.snapshot;
	}
	/**
	* 取展开快照: 命中缓存直接返回, 否则等一次展开. 同根的并发请求会合并到同一次展开上,
	* 所以命令侧不会因为彼此抢缓存而重复扫盘.
	*/
	async materialize(workspaceRoot, inputs) {
		const cached = this.peek(workspaceRoot, inputs.key);
		if (cached !== void 0) return cached;
		return await this.expand(workspaceRoot, inputs);
	}
	/** 有会话开始跑: 计数 +1, 第一个用户进来时装 watcher. */
	addUser(workspaceRoot) {
		const entry = this.entryOf(workspaceRoot);
		entry.users += 1;
		if (entry.users === 1) this.installWatcher(workspaceRoot, entry);
	}
	/** 有会话跑完或销毁: 计数 -1, 归零时摘 watcher (缓存留着, 下次仍可用). */
	removeUser(workspaceRoot) {
		const entry = this.entries.get(workspaceRoot);
		if (entry === void 0 || entry.users === 0) return;
		entry.users -= 1;
		if (entry.users === 0) this.closeWatcher(entry);
	}
	/** 释放全部 watcher 与等待中的定时器. */
	dispose() {
		for (const entry of this.entries.values()) {
			this.closeWatcher(entry);
			if (entry.debounce !== void 0) clearTimeout(entry.debounce);
			entry.debounce = void 0;
		}
		this.entries.clear();
	}
	entryOf(workspaceRoot) {
		const existing = this.entries.get(workspaceRoot);
		if (existing !== void 0) return existing;
		const created = emptyEntry();
		this.entries.set(workspaceRoot, created);
		return created;
	}
	/** 自适应 TTL: 上次展开耗时乘倍数, 夹在设置的下界与上界之间. */
	ttlOf(entry) {
		const floor = Math.max(0, this.options.ttlFloorMs());
		const ceiling = Math.max(floor, this.options.ttlCeilingMs());
		if (entry.ttlMs <= 0) return ceiling;
		return Math.min(Math.max(entry.ttlMs, floor), ceiling);
	}
	/** 执行一次展开, 并把耗时换算成这棵根下一轮的自适应 TTL. */
	async expand(workspaceRoot, inputs) {
		const entry = this.entryOf(workspaceRoot);
		if (entry.inflight !== void 0) return await entry.inflight;
		const started = Date.now();
		const promise = this.options.expand(workspaceRoot, inputs);
		entry.inflight = promise;
		try {
			const snapshot = await promise;
			entry.key = inputs.key;
			entry.snapshot = snapshot;
			entry.at = Date.now();
			entry.ttlMs = (Date.now() - started) * TTL_FACTOR;
			entry.dirty = false;
			return snapshot;
		} finally {
			if (entry.inflight === promise) entry.inflight = void 0;
		}
	}
	/** watcher 报告变化: 标脏并在合并窗口后后台重扫, 让下一条命令直接吃到新清单. */
	markDirty(workspaceRoot) {
		const entry = this.entryOf(workspaceRoot);
		entry.dirty = true;
		if (entry.debounce !== void 0) clearTimeout(entry.debounce);
		entry.debounce = setTimeout(() => {
			entry.debounce = void 0;
			this.refreshInBackground(workspaceRoot);
		}, WATCH_DEBOUNCE_MS);
	}
	/** 后台重扫: 失败只告警, 不抛给调用方 (缓存仍然是旧值, 下一条命令会再试). */
	async refreshInBackground(workspaceRoot) {
		try {
			await this.expand(workspaceRoot, this.options.inputsOf(workspaceRoot));
		} catch (error) {
			this.options.onWarning(`background rescan of "${workspaceRoot}" failed: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	/** 装递归 watcher. 目录不存在时静默跳过 (TTL 仍兜底); 装不上则告警一次后退回纯 TTL. */
	installWatcher(workspaceRoot, entry) {
		if (!this.options.watchingEnabled() || entry.watcher !== void 0) return;
		if (!existsSync(workspaceRoot)) return;
		try {
			const watcher = watch(workspaceRoot, { recursive: true }, () => this.markDirty(workspaceRoot));
			watcher.on("error", (error) => {
				this.warnWatcherFailure(workspaceRoot, error);
				this.closeWatcher(entry);
			});
			entry.watcher = watcher;
		} catch (error) {
			this.warnWatcherFailure(workspaceRoot, error);
		}
	}
	/** 摘掉 watcher 并放弃这一轮攒下的重扫计划. */
	closeWatcher(entry) {
		entry.watcher?.close();
		entry.watcher = void 0;
		if (entry.debounce !== void 0) {
			clearTimeout(entry.debounce);
			entry.debounce = void 0;
		}
	}
	/** 装不上 watcher 只告警一次: 之后靠 TTL 兜底, 不再反复尝试刷屏. */
	warnWatcherFailure(workspaceRoot, error) {
		if (this.warnedWatcherFailure) return;
		this.warnedWatcherFailure = true;
		this.options.onWarning(`cannot watch "${workspaceRoot}" for write-protect changes (${error instanceof Error ? error.message : String(error)}); falling back to a time-based refresh only`);
	}
};
//#endregion
//#region src/request-writable-path.ts
const EMPTY_RECORD = {
	extraRoots: [],
	overrides: [],
	grants: []
};
/**
* 会话级可写授权表. 键为会话 id; 会话结束后记录随 map 一起失效 (进程内存态).
*/
var GrantsService = class {
	maxGrants;
	onChange;
	records = /* @__PURE__ */ new Map();
	constructor(maxGrants, onChange) {
		this.maxGrants = maxGrants;
		this.onChange = onChange;
	}
	/** 某个会话的授权记录 (没有记录时返回空记录). */
	recordOf(sessionId) {
		return this.records.get(sessionId) ?? EMPTY_RECORD;
	}
	/**
	* 记录一条授权. 已存在同一路径时视为成功且不重复计数.
	* @param sessionId - 授权所属会话.
	* @param path - canonical 绝对路径.
	* @param kind - 工作区外的额外根 (`extra-root`) 或保护旁路 (`override`).
	*/
	grant(sessionId, path, kind) {
		const current = this.recordOf(sessionId);
		const existing = current.grants.find((grant) => grant.path === path);
		if (existing !== void 0) return {
			ok: true,
			record: current,
			kind: existing.kind
		};
		const limit = this.maxGrants();
		if (current.grants.length >= limit) return {
			ok: false,
			reason: `this session already holds the maximum of ${String(limit)} extra write grants; ask the user to raise the limit or write inside the workspace`
		};
		const record = {
			extraRoots: kind === "extra-root" ? [...current.extraRoots, path] : current.extraRoots,
			overrides: kind === "override" ? [...current.overrides, path] : current.overrides,
			grants: [...current.grants, {
				path,
				kind
			}]
		};
		this.records.set(sessionId, record);
		this.onChange();
		return {
			ok: true,
			record,
			kind
		};
	}
	/** 某个会话当前持有的授权清单 (按批准顺序). */
	listOf(sessionId) {
		return this.recordOf(sessionId).grants;
	}
	/**
	* 撤回一条授权: 目标重新落回当前的保护判定. 这是"手动撤回"那条通道的服务端
	* 动作, 与 `grant()` 对称 —— 只删记录, 不碰设置页配置, 也不碰展开缓存 (授权
	* 本来就不进缓存, 每次 `resolve()` 现读).
	*
	* 只按路径精确匹配: 面板列出的就是这些原样路径, 作用于某一棵子树的授权要撤
	* 就撤那条授权本身, 不支持"撤掉父授权的一部分".
	* @param sessionId - 授权所属会话.
	* @param path - canonical 绝对路径.
	* @returns 成功时给出被删掉的授权与删后记录, 路径不在表里时给出原因.
	*/
	revoke(sessionId, path) {
		const current = this.recordOf(sessionId);
		const removed = current.grants.find((grant) => grant.path === path);
		if (removed === void 0) return {
			ok: false,
			reason: `this session holds no write grant on "${path}"`
		};
		const grants = current.grants.filter((grant) => grant.path !== path);
		const record = {
			extraRoots: current.extraRoots.filter((root) => root !== path),
			overrides: current.overrides.filter((root) => root !== path),
			grants
		};
		if (grants.length === 0) this.records.delete(sessionId);
		else this.records.set(sessionId, record);
		this.onChange();
		return {
			ok: true,
			record,
			removed
		};
	}
	/** 按工作区根查找已授权的会话记录 (设置页预览用: 请求体只带 cwd). */
	recordsForWorkspace(workspaceRoot, cwdOf) {
		const canonicalRoot = canonicalPath(workspaceRoot);
		const found = [];
		for (const [sessionId, record] of this.records) {
			if (canonicalPath(cwdOf(sessionId) ?? "") !== canonicalRoot) continue;
			found.push(...record.grants);
		}
		return found;
	}
};
function renderResult(result) {
	return [result.granted ? result.kind === "already-writable" ? `"${result.path}" is already writable in this session.` : `Write access to "${result.path}" was granted for this session (${result.kind}).` : `Write access to "${result.path}" was not granted.`, ...result.notes].join(" ");
}
/**
* 注册 `request_writable_path`. 只在组合里有 `ctx.tools` 时调用.
* @param ctx - Host 上下文 (会用到 `ctx.approval`).
* @param grants - 授权表.
* @param host - policy service 的最小接口.
*/
function registerRequestWritablePath(ctx, grants, host) {
	ctx.tools.register(defineTool({
		name: REQUEST_WRITABLE_PATH_TOOL,
		description: requestWritableDescription(),
		parameters: {
			path: {
				type: "string",
				required: true,
				description: "The path that needs access: absolute, //-prefixed, ~/..., or relative to the session workspace (.. allowed). No globs."
			},
			justification: {
				type: "string",
				required: true,
				description: "One sentence for the user explaining why this exact path needs access."
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					path: {
						type: "string",
						required: true
					},
					granted: {
						type: "boolean",
						required: true
					},
					kind: {
						type: "string",
						required: true,
						enum: [
							"already-writable",
							"extra-root",
							"override"
						]
					},
					scope: {
						type: "string",
						required: true,
						enum: ["session"]
					},
					notes: {
						type: "array",
						required: true,
						items: { type: "string" }
					}
				}
			},
			render: (args, value) => [{
				type: "text",
				text: renderResult(value)
			}]
		},
		async execute(args, exec) {
			return await handleRequest(ctx, grants, host, args.path, args.justification, exec);
		}
	}));
}
/**
* 一次申请的判定与执行. 单独导出是为了让测试不必经过工具注册表就能覆盖判定
* 分支 (参数校验在上面那条 schema 里).
* @param ctx - Host 上下文 (会用到 `ctx.approval`).
* @param grants - 授权表.
* @param host - policy service 的最小接口.
* @param rawPath - 模型给出的路径原文.
* @param justification - 模型给出的一句话理由.
* @param exec - 工具执行上下文 (取其中的 agent / callId / signal).
*/
async function handleRequest(ctx, grants, host, rawPath, justification, exec) {
	if (!host.allowRequests()) throw new Error("request_writable_path is disabled by this deployment (allowWritableRequests); treat denied writes as final");
	if (justification.trim().length === 0) throw new Error("justification must be a non-empty sentence");
	return await requestAccess(ctx, grants, host, rawPath, justification, exec);
}
/** 一次申请的完整判定流程: 解析 → 直通 → 硬保护 → 审批 → 记录. */
async function requestAccess(ctx, grants, host, rawPath, justification, exec) {
	const session = exec.agent?.session;
	if (session === void 0) throw new Error("request_writable_path needs a session to attach the grant to");
	const sessionId = session.id;
	const policy = host.resolve(session);
	const workspaceRoot = host.workspaceRootOfSession(sessionId);
	if (workspaceRoot === void 0) throw new Error(`request_writable_path cannot judge write protection: session "${sessionId}" has no workspace root (its log has no cwd and no earlier policy resolution recorded one); do not retry this tool for this session`);
	const files = rulesFiles(policy);
	const primary = host.rulesFilePath(workspaceRoot);
	if (primary !== void 0 && !files.includes(primary)) files.push(primary);
	const resolution = resolveLiteralPath(rawPath, workspaceRoot);
	const blocking = resolution.warnings.filter((warning) => !warning.includes("already inside the workspace"));
	if (blocking.length > 0) throw new Error(`request_writable_path rejected: ${blocking[0]}`);
	if (resolution.path === void 0) throw new Error(`request_writable_path rejected: "${rawPath}" has no target path; give an absolute path, or one relative to the session workspace`);
	const target = resolution.path;
	if (files.includes(canonicalPath(target))) throw new Error(`request_writable_path rejected: "${rawPath}" is the workspace write-protect rules file, which is read-only by design and cannot be granted`);
	if (await withinWorkspace(policy, target)) {
		for (const root of policy.sessionGrantPaths ?? policy.writableOverrides ?? []) if (await isPathUnder(target, root)) return {
			path: target,
			granted: true,
			kind: "already-writable",
			scope: "session",
			notes: [`already covered by the session grant on "${root}"; one grant covers everything under it, so do not ask again for this path.`]
		};
		const hit = host.protectedPatternFor(sessionId, workspaceRoot, target);
		if (hit === void 0) return {
			path: target,
			granted: true,
			kind: "already-writable",
			scope: "session",
			notes: ["already writable in this session; no write-protect pattern matches it."]
		};
		return await askApproval(ctx, grants, policy, sessionId, target, "override", hit, justification, exec);
	}
	for (const root of [...writableRoots(policy), ...policy.writablePaths ?? []]) if (await isPathUnder(target, root)) return {
		path: target,
		granted: true,
		kind: "already-writable",
		scope: "session",
		notes: [`already inside the writable root "${root}"; one grant covers everything under it, so do not ask again for this path.`]
	};
	return await askApproval(ctx, grants, policy, sessionId, target, "extra-root", void 0, justification, exec);
}
/** 走一次审批弹窗, 同意后记录授权. */
async function askApproval(ctx, grants, policy, sessionId, target, kind, matchedPattern, justification, exec) {
	const approval = ctx.get("approval");
	const agent = exec.agent;
	if (approval === void 0) throw new Error(`write access to "${target}" requires user approval, but no approval service is composed in this deployment`);
	if (agent === void 0) throw new Error(`write access to "${target}" requires user approval, but the call has no agent to route it through`);
	if ((approval.overrideOf(agent.session) ?? approval.config.policy ?? "ask") === "never") throw new Error(`write access to "${target}" requires user approval, but approval prompts are disabled in this session`);
	const seeking = kind === "override" ? `grant access to "${target}" for this session, overriding the write protection (and any read denial) covering "${matchedPattern ?? ""}"` : `grant read and write access to "${target}" (outside the session workspace) for this session`;
	const outcome = await approval.request({
		agent,
		toolName: REQUEST_WRITABLE_PATH_TOOL,
		callId: exec.callId,
		reason: `${seeking}: ${justification}`,
		signal: exec.signal
	});
	if (outcome !== "allowed-once") throw new Error(describeDenial(outcome, target));
	const granted = grants.grant(sessionId, target, kind);
	if (!granted.ok) throw new Error(`write access to "${target}" could not be granted: ${granted.reason}`);
	const notes = kind === "override" ? [
		`write protection on "${matchedPattern ?? ""}" is bypassed for the write/edit tools and for sandboxed commands under "${target}".`,
		`reading "${target}" is allowed too, including when a read-denial pattern covers it.`,
		"the grant already covers every path beneath it, so do not ask again for a subdirectory or another file in there while it lasts."
	] : [
		`"${target}" joined the writable roots for this session, so sandboxed commands and the write/edit tools may write there.`,
		`"${target}" is readable too, including when a read-denial pattern covers it.`,
		"the grant already covers every path beneath it, so do not ask again for a subdirectory or another file in there while it lasts.",
		"write-protect patterns still win inside it."
	];
	if (policy.mode === "read-only") notes.push("the session is in read-only mode right now, so this grant takes effect only after the mode is switched to workspace-write or danger-full-access.");
	return {
		path: target,
		granted: true,
		kind,
		scope: "session",
		notes
	};
}
/** 未获同意的三种结果各自的说明, 让模型能区分"用户拒绝"和"没有审批通道". */
function describeDenial(outcome, target) {
	switch (outcome) {
		case "rejected": return `the user rejected write access to "${target}"`;
		case "cancelled": return `the request for write access to "${target}" was cancelled`;
		case "unavailable": return `write access to "${target}" requires approval, but no approval channel is available`;
	}
}
//#endregion
//#region src/policy.ts
const name = "dsh-write-protect-policy";
function currentConfigValue(value, fallback) {
	if (value === void 0) return fallback;
	const current = typeof value === "object" && value !== null && "get" in value ? value.get() : value;
	return current === void 0 ? fallback : current;
}
/** 一次展开的缓存键: 三份文本任一变化都必须重新展开. */
function expansionKey(readOnlyText, writableText, readDenyText) {
	return [
		readOnlyText,
		writableText,
		readDenyText
	].join("\0");
}
/** 目标当前是否是目录: 不存在或读不到时按非目录处理. */
function isDirectory(path) {
	try {
		return lstatSync(path).isDirectory();
	} catch {
		return false;
	}
}
var WriteProtectPolicyService = class extends SandboxPolicyService {
	config;
	static Config = z.object({
		mode: z.union([
			"read-only",
			"workspace-write",
			"danger-full-access"
		]).default("read-only"),
		workspaceRoot: z.string(),
		additionalWritableRoots: z.array(z.string()).default([]),
		readOnlyPaths: z.array(z.string()).default([...DEFAULT_READ_ONLY_PATHS]).volatile(),
		writablePaths: z.array(z.string()).default([...DEFAULT_WRITABLE_PATHS]).volatile(),
		patterns: z.string().volatile(),
		writablePatterns: z.string().volatile(),
		readDenyPaths: z.array(z.string()).default([...DEFAULT_READ_DENY_PATHS]).volatile(),
		readDenyPatterns: z.string().volatile(),
		hardenBroker: z.boolean().default(true).volatile(),
		hardenWsl: z.boolean().default(true).volatile(),
		hardenSignals: z.boolean().default(true).volatile(),
		readonlyFileName: z.string().default(DEFAULT_READONLY_FILE_NAME).volatile(),
		maxReadOnlyEntries: z.number().default(200).volatile(),
		maxGrants: z.number().default(8).volatile(),
		allowWritableRequests: z.boolean().default(true).volatile(),
		watchProtectedPaths: z.boolean().default(true).volatile(),
		watchTtlMinMs: z.number().default(DEFAULT_WATCH_TTL_MIN_MS).volatile(),
		watchTtlMaxMs: z.number().default(DEFAULT_WATCH_TTL_MAX_MS).volatile()
	});
	readOnlyFiles;
	grants;
	/**
	* 会话 id 到工作区根的记忆: 审批工具只拿得到 agent.session.id (agent 类型不
	* 暴露给本模块), 因此这里把每次解析过的会话工作区根记下来, 让它能按 id 解析
	* 同一份 policy; 设置页预览也用它把授权记录对上是哪个工作区. 进程内存态.
	*/
	sessionRoots = /* @__PURE__ */ new Map();
	/**
	* 正在运行 agent 的会话: 会话 id -> 工作区根. watcher 只服务这批会话, 因此这里
	* 按会话 id 记账 (而不是按根计数), 这样 "status 转 idle" 与 "会话销毁" 两条路径
	* 重复触发也不会把计数弄错.
	*/
	runningSessions = /* @__PURE__ */ new Map();
	liveSessions = /* @__PURE__ */ new Map();
	/** 展开结果的保鲜: watcher + 自适应 TTL, 见 refresh.ts. */
	refresher;
	warned = /* @__PURE__ */ new Set();
	/** 模式文本 -> 展开后的文本 (`~` 与环境变量), 见 `expandPatterns`. */
	expandedPatterns = /* @__PURE__ */ new Map();
	constructor(ctx, config) {
		super(ctx, config);
		this.config = config;
		const entries = currentConfigValue(config.readOnlyPaths, [...DEFAULT_READ_ONLY_PATHS]);
		const writableEntries = currentConfigValue(config.writablePaths, [...DEFAULT_WRITABLE_PATHS]);
		const readDenyEntries = currentConfigValue(config.readDenyPaths, [...DEFAULT_READ_DENY_PATHS]);
		for (const entry of entries) if (entry.trim().length === 0) throw new Error("dsh-write-protect: readOnlyPaths entries must be non-empty strings");
		for (const entry of writableEntries) if (entry.trim().length === 0) throw new Error("dsh-write-protect: writablePaths entries must be non-empty strings");
		for (const entry of readDenyEntries) if (entry.trim().length === 0) throw new Error("dsh-write-protect: readDenyPaths entries must be non-empty strings");
		this.readOnlyFiles = new ReadOnlyFileCache(() => this.currentLimits().maxReadOnlyEntries, (message) => this.warn(message));
		this.grants = new GrantsService(() => this.currentLimits().maxGrants, () => {});
		this.refresher = new ExpansionRefresher({
			watchingEnabled: () => this.currentLimits().watchProtectedPaths,
			ttlFloorMs: () => this.currentLimits().watchTtlMinMs,
			ttlCeilingMs: () => this.currentLimits().watchTtlMaxMs,
			inputsOf: (workspaceRoot) => this.expansionInputs(workspaceRoot),
			expand: async (workspaceRoot, inputs) => await this.expandNow(workspaceRoot, inputs),
			onWarning: (message) => this.warn(message)
		});
		ctx.on("agent/status", ({ agent, status }) => {
			this.setSessionRunning(agent.session, status === "running");
		});
		ctx.on("session/disposed", (session) => {
			this.setSessionRunning(session, false);
			this.liveSessions.delete(session.id);
			this.sessionRoots.delete(session.id);
		});
		ctx.effect(() => () => this.refresher.dispose());
		ctx.inject(["systemPrompt"], (scope) => {
			scope.systemPrompt.context({
				name: "sandbox:write-protect",
				order: 112,
				text: (context) => {
					const session = context.agent?.session;
					if (session === void 0) return "";
					const policy = this.resolve({ session });
					const patterns = (policy.readOnlyPatterns ?? "").trim();
					const parts = writeProtectPromptLines({
						platform: process.platform,
						patterns,
						readonlyFileName: this.currentReadonlyFileName(),
						readDeny: policy.readDenyPatterns ?? "",
						writable: policy.writablePaths ?? [],
						overrides: policy.writableOverrides ?? [],
						sessionGrants: policy.sessionGrantPaths ?? [],
						allowWritableRequests: this.currentLimits().allowWritableRequests,
						hardenWsl: this.currentHardenWsl() && isWslHost(),
						hardenSignals: process.platform !== "win32" && this.currentHardenSignals()
					});
					for (const { root, patterns } of policy.additionalProtectionRoots ?? []) parts.push(`Additional workspace directory ${JSON.stringify(root)} has its own write protection rules: ${JSON.stringify(patterns)}. Read restrictions also apply relative to this directory.`);
					return parts.join(" ");
				}
			});
		});
		ctx.inject(["tools"], (scope) => {
			registerRequestWritablePath(scope, this.grants, {
				workspaceRootOfSession: (sessionId, cwd) => this.workspaceRootOfSession(sessionId, cwd),
				resolve: (session) => this.resolve({ session }),
				protectedPatternFor: (sessionId, cwd, target) => this.protectedPatternFor(sessionId, cwd, target),
				maxGrants: () => this.currentLimits().maxGrants,
				rulesFilePath: (workspaceRoot) => this.rulesFilePath(workspaceRoot),
				allowRequests: () => this.currentLimits().allowWritableRequests
			});
		});
		ctx.inject(["connection"], (scope) => {
			const connection = scope.connection;
			scope.effect(() => mountPreviewRoute(connection, this), "dsh-write-protect: preview route");
			const grantsHost = {
				workspaceRootOfSession: (sessionId, cwd) => this.workspaceRootOfSession(sessionId, cwd),
				resolve: (sessionId, cwd) => this.resolveForSession(sessionId, cwd),
				maxGrants: () => this.currentLimits().maxGrants,
				rulesFilePath: (workspaceRoot) => this.rulesFilePath(workspaceRoot),
				notifyRevoked: (sessionId, grant) => {
					try {
						return notifyGrantRevoked(this.agentsPort(), sessionId, grant);
					} catch (error) {
						this.warn(`could not deliver the revoke notice to session "${sessionId}": ${error instanceof Error ? error.message : String(error)}`);
						return "no-session";
					}
				}
			};
			scope.effect(() => mountGrantsRoute(connection, this.grants, grantsHost), "dsh-write-protect: grants route");
		});
	}
	/** 部署 base 的保护路径文本形态 (patch 数组逐行合并). */
	baseText() {
		return currentConfigValue(this.config.readOnlyPaths, [...DEFAULT_READ_ONLY_PATHS]).join("\n");
	}
	/** 部署 base 的额外可写根文本形态 (patch 数组逐行合并). */
	writableBaseText() {
		return currentConfigValue(this.config.writablePaths, [...DEFAULT_WRITABLE_PATHS]).join("\n");
	}
	/**
	* 当前生效的保护路径文本: 用户在设置页保存过的 patterns 覆盖部署 base, 再展开
	* 行首 `~` 与环境变量 (与额外可写根同一套规则). 展开在这里做, 下游 (write/edit
	* 围栏, 读拒绝围栏, 命令侧枚举与正则) 拿到的都是可以直接判定的形态.
	*
	* 工作区只读规则文件不参与这套展开: 它是工作区自带的一份文件, 只认工作区内的
	* 相对条目 (见 `readonly-file.ts` 的校验).
	*/
	currentText() {
		return this.expandPatterns("readOnlyPaths", currentConfigValue(this.config.patterns, this.baseText()));
	}
	/** 当前生效的额外可写文本: 用户保存过的 writablePatterns 覆盖部署 base. */
	currentWritableText() {
		return currentConfigValue(this.config.writablePatterns, this.writableBaseText());
	}
	/** 部署 base 的读拒绝路径文本形态 (patch 数组逐行合并). */
	readDenyBaseText() {
		return currentConfigValue(this.config.readDenyPaths, [...DEFAULT_READ_DENY_PATHS]).join("\n");
	}
	/** 当前生效的读拒绝文本: 用户保存过的 readDenyPatterns 覆盖部署 base, 同样展开. */
	currentReadDenyText() {
		return this.expandPatterns("readDenyPaths", currentConfigValue(this.config.readDenyPatterns, this.readDenyBaseText()));
	}
	/**
	* 展开一份模式文本, 丢弃的行只告警一次. 结果按原文缓存: `resolve()` 是每次工具
	* 调用都要走的同步路径, 不该每次都重扫一遍配置文本.
	*/
	expandPatterns(field, text) {
		const cached = this.expandedPatterns.get(text);
		if (cached !== void 0) return cached;
		const expanded = expandPatternText(text);
		for (const warning of expanded.warnings) this.warn(`${field} ${warning}`);
		if (this.expandedPatterns.size > 16) this.expandedPatterns.clear();
		this.expandedPatterns.set(text, expanded.text);
		return expanded.text;
	}
	/** 当前生效的 broker 加固开关: 用户拨动过设置页开关则以其为准, 否则走部署 base. */
	currentHardenBroker() {
		return currentConfigValue(this.config.hardenBroker, true);
	}
	/** 当前生效的 WSL 互操作加固开关: 用户拨动过设置页开关则以其为准, 否则走部署 base. */
	currentHardenWsl() {
		return currentConfigValue(this.config.hardenWsl, true);
	}
	/** 当前生效的进程信号限制开关: 用户拨动过设置页开关则以其为准, 否则走部署 base. */
	currentHardenSignals() {
		return currentConfigValue(this.config.hardenSignals, true);
	}
	/** 当前生效的规则文件名 (空串即关闭识别). */
	currentReadonlyFileName() {
		return this.currentLimits().readonlyFileName;
	}
	/**
	* 异步展开当前生效文本: 保护路径文本是设置页文本与规则文件文本的合并, 额外
	* 可写根走字面路径展开. 同一 (两份文本, 工作区根) 的进行中请求会合到一次遍历
	* 上; 结果按 TTL 缓存. 本会话授权不在这里展开: 审批阶段就已经拿到 canonical
	* 绝对路径, 由 `resolve()` 直接并进 policy.
	* @param workspaceRoot - 会话工作区根.
	* @returns 展开后的保护路径, 额外可写根与当时的保护路径原文.
	*/
	async materialize(workspaceRoot) {
		return await this.refresher.materialize(workspaceRoot, this.expansionInputs(workspaceRoot));
	}
	/**
	* 一次展开的输入: 生效保护文本 (设置页文本与规则文件合并) 与额外可写文本, 以及
	* 由这两份文本组成的缓存键. 文本变过就一定要重新展开.
	*/
	expansionInputs(workspaceRoot) {
		const readOnlyText = this.readOnlyTextAt(workspaceRoot);
		const writableText = this.currentWritableText();
		const readDenyText = this.currentReadDenyText();
		return {
			key: expansionKey(readOnlyText, writableText, readDenyText),
			readOnlyText,
			writableText,
			readDenyText
		};
	}
	/** 真正执行一次展开, 并把各条告警去重后写日志. */
	async expandNow(workspaceRoot, inputs) {
		const readOnly = await expandReadOnlyPaths(inputs.readOnlyText, workspaceRoot);
		const readDeny = await expandReadOnlyPaths(inputs.readDenyText, workspaceRoot);
		const writable = expandWritablePaths(inputs.writableText, workspaceRoot);
		for (const warning of [
			...readOnly.warnings,
			...readDeny.warnings,
			...writable.warnings
		]) this.warn(warning);
		return {
			readOnly: readOnly.paths,
			writable: writable.paths,
			readDeny: readDeny.paths,
			patterns: inputs.readOnlyText
		};
	}
	/**
	* 记录 / 撤销一个"正在运行 agent 的会话". watcher 只装给这批会话的工作区根:
	* 开始运行时装上, 运行结束 (或会话销毁) 时摘掉. 同一个根被多个会话共用时按会话
	* 计数, 最后一个会话结束后才摘.
	* @param session - 事件里的会话 (只需要 id 与 header.cwd).
	* @param running - 是否正在运行.
	*/
	setSessionRunning(session, running) {
		const sessionId = session?.id;
		if (sessionId === void 0) return;
		if (running) {
			const root = this.localWorkspaceRootOf(session);
			if (root === void 0) return;
			if (!this.runningSessions.has(sessionId)) this.syncWatchers(sessionId, [root]);
			return;
		}
		for (const root of this.runningSessions.get(sessionId) ?? []) this.refresher.removeUser(root);
		this.runningSessions.delete(sessionId);
	}
	/** 会话环境会在轮次间改变, 只增减变化的目录. */
	syncWatchers(sessionId, roots) {
		const previous = this.runningSessions.get(sessionId) ?? [];
		for (const root of previous) if (!roots.includes(root)) this.refresher.removeUser(root);
		for (const root of roots) if (!previous.includes(root)) this.refresher.addUser(root);
		this.runningSessions.set(sessionId, roots);
	}
	/**
	* 会话的本地工作区根 (canonical), 取不到可监听的本地路径时返回 undefined.
	*
	* 只取 workingDirectory 的本地目录, 不在本机监听选定执行主机的远端路径.
	*/
	localWorkspaceRootOf(session) {
		if (session === void 0) return void 0;
		const cwd = this.ctx.get("workingDirectory")?.get(session) ?? session.header?.cwd;
		if (cwd === void 0 || cwd.trim().length === 0) return void 0;
		return resolve(canonicalPath(cwd));
	}
	/** 展开额外可写根文本 (纯字面路径, 不扫盘) 并把告警去重后写日志. */
	expandWritable(text, workspaceRoot) {
		const expanded = expandWritablePaths(text, workspaceRoot);
		for (const warning of expanded.warnings) this.warn(warning);
		return expanded.paths;
	}
	/**
	* 当前工作区根的规则文件路径 (canonical), 文件名关闭时为 undefined.
	*
	* 这份文件是唯一"硬保护": 它自己改写规则, 因此既不能被任何写入旁路放行, 也不
	* 在可写申请的受理范围内. 要改它只能改设置页的文件名或由用户在编辑器里改.
	* @param workspaceRoot - 会话工作区根.
	*/
	rulesFilePath(workspaceRoot) {
		const name = this.currentLimits().readonlyFileName;
		if (name.length === 0) return void 0;
		return canonicalPath(resolve(workspaceRoot, name));
	}
	/** 某个工作区根的规则文件: 缓存新鲜就用缓存, 否则同步读一次. */
	readOnlyFileAt(workspaceRoot) {
		const name = this.currentLimits().readonlyFileName;
		if (name.length === 0) return EMPTY_READ_ONLY_FILE;
		return this.readOnlyFiles.read(workspaceRoot, name);
	}
	/** 某个工作区根的生效保护路径文本: 设置页文本与规则文件原文合并. */
	readOnlyTextAt(workspaceRoot) {
		return mergeReadOnlyText(this.currentText(), this.readOnlyFileAt(workspaceRoot).text);
	}
	/**
	* 会话 id 到工作区根的记忆 (只为设置页预览把授权记录对上是哪个工作区).
	* 每次 resolve() 顺手记录; 进程内存态, 不持久化.
	*/
	rememberSession(sessionId, workspaceRoot) {
		this.sessionRoots.set(sessionId, workspaceRoot);
	}
	/**
	* 会话的工作区根: 最近一次 resolve() 记下的那一份, 或调用方从会话日志带来的
	* cwd (`resolve` 成绝对路径, 同时记下). 两者都没有时返回 undefined.
	*
	* 这里刻意**不回退部署根**: 部署根是进程 cwd, 可能就是一棵极大的树 (从 home
	* 启动时的整个 home), 而保护路径展开是一次扫盘 —— 在那里枚举会把 Host 事件循环
	* 堵住几十秒, 表现成整个 dsh 无响应. 没有根就不展开, 由调用方决定怎么办.
	* @param sessionId - 目标会话 id.
	* @param cwd - 会话日志里的 cwd; 缺省表示调用方拿不到.
	* @returns 绝对工作区根, 或 undefined.
	*/
	workspaceRootOfSession(sessionId, cwd) {
		const remembered = this.sessionRoots.get(sessionId);
		if (remembered !== void 0) return remembered;
		if (cwd === void 0 || cwd.trim().length === 0) return void 0;
		const root = resolve(cwd);
		this.rememberSession(sessionId, root);
		return root;
	}
	/** 当前生效的规则文件条目上限, 会话授权上限与可写申请开关 (供设置页预览复用). */
	limits() {
		return this.currentLimits();
	}
	/** 规则文件读取器 (设置页预览直接读一次磁盘, 不依赖缓存). */
	readOnlyFileReader() {
		return this.readOnlyFiles;
	}
	/** 会话授权记录 (设置页预览列出当前生效的授权). */
	grantsView() {
		return this.grants;
	}
	/**
	* 目标是否被当前生效的保护文本命中, 命中时返回那条模式原文.
	*
	* 判定与 write / edit 围栏同源: 都拿模式原文直接匹配目标路径, 因此不受展开
	* 缓存冷热影响, 也不依赖任何扫盘结果.
	* @param sessionId - 调用所属会话, 缺省表示无会话调用.
	* @param cwd - 会话日志里的 cwd, 供会话尚未被 resolve 过时定位工作区根.
	* @param target - 目标绝对路径.
	* @returns 命中的模式原文, 未命中为 undefined.
	*/
	protectedPatternFor(sessionId, cwd, target) {
		const policy = this.resolveForSession(sessionId ?? "", cwd);
		const directory = isDirectory(target);
		for (const { root, patterns } of protectionRoots(policy)) for (const text of [patterns, policy.readDenyPatterns]) {
			if (!text?.trim()) continue;
			const hit = compileGitignore(text).match(target, root, directory);
			if (hit) return hit.entry.source;
		}
	}
	/**
	* agents 端口 (撤回通知专用). 取用形状见 `grant-notice.ts`: 本插件只需要"按会话
	* id 给 live agent 投一条消息", 因此用 `ctx.get()` 拿它并收窄类型 —— 组合里没有
	* agents 服务时投递自然退化成 no-session, 撤回本身照常生效.
	*/
	agentsPort() {
		return agentsPortOf(this.ctx);
	}
	/** 当前生效的规则文件条目上限, 会话授权上限, 可写申请开关与保鲜配置. */
	currentLimits() {
		const watchTtlMinMs = this.positiveLimit(currentConfigValue(this.config.watchTtlMinMs, DEFAULT_WATCH_TTL_MIN_MS), DEFAULT_WATCH_TTL_MIN_MS, "watchTtlMinMs");
		const watchTtlMaxMs = this.positiveLimit(currentConfigValue(this.config.watchTtlMaxMs, DEFAULT_WATCH_TTL_MAX_MS), DEFAULT_WATCH_TTL_MAX_MS, "watchTtlMaxMs");
		return {
			readonlyFileName: this.warnAboutFileName(currentConfigValue(this.config.readonlyFileName, DEFAULT_READONLY_FILE_NAME)),
			maxReadOnlyEntries: this.positiveLimit(currentConfigValue(this.config.maxReadOnlyEntries, 200), 200, "maxReadOnlyEntries"),
			maxGrants: this.positiveLimit(currentConfigValue(this.config.maxGrants, 8), 8, "maxGrants"),
			allowWritableRequests: currentConfigValue(this.config.allowWritableRequests, true),
			watchProtectedPaths: currentConfigValue(this.config.watchProtectedPaths, true),
			watchTtlMinMs,
			watchTtlMaxMs: Math.max(watchTtlMinMs, watchTtlMaxMs)
		};
	}
	/** 校验并回退规则文件名, 非法值告警一次. */
	warnAboutFileName(value) {
		if (value.trim().length === 0) return "";
		if (isValidReadonlyFileName(value)) return value.trim();
		this.warn(`readonlyFileName ${JSON.stringify(value)} is not a plain file name (no path separators, not "." / "..", not git metadata); falling back to "${DEFAULT_READONLY_FILE_NAME}"`);
		return DEFAULT_READONLY_FILE_NAME;
	}
	/** 取正数上限, 非法值回退默认并告警一次. */
	positiveLimit(value, fallback, field) {
		if (value === void 0) return fallback;
		if (Number.isSafeInteger(value) && value > 0) return value;
		this.warn(`${field} must be a positive integer, got ${JSON.stringify(value)}; falling back to ${String(fallback)}`);
		return fallback;
	}
	/** 告警去重后写到日志. */
	warn(message) {
		if (this.warned.has(message)) return;
		this.warned.add(message);
		this.ctx.logger?.warn?.(`dsh-write-protect: ${message}`);
	}
	/**
	* 同步解析一次调用的生效文本: 设置页文本与规则文件文本的合并结果, 本会话授权,
	* 以及展开缓存里已有的路径清单 (冷缓存时为空).
	*
	* 这里刻意不做展开: `resolve()` 是同步契约, 扫盘只能放到 `materialize()` 那条
	* async 路径上. `workspaceRoot` 为 undefined 表示没有已知的会话工作区根: 此时
	* 不读规则文件也不展开, 只保留设置页原文与会话授权 (后者已是绝对路径).
	* @param workspaceRoot - 会话工作区根, 未知时为 undefined.
	* @param sessionId - 调用所属会话, 缺省表示无会话调用.
	*/
	snapshot(workspaceRoot, sessionId) {
		const readDenyPatterns = this.currentReadDenyText();
		const record = sessionId === void 0 ? {
			extraRoots: [],
			overrides: [],
			grants: []
		} : this.grants.recordOf(sessionId);
		const sessionGrantPaths = [...record.extraRoots, ...record.overrides];
		if (workspaceRoot === void 0) return {
			readOnlyPatterns: this.currentText(),
			readOnly: [],
			writable: [...record.extraRoots],
			overrides: record.overrides,
			readDenyPatterns,
			readDeny: [],
			sessionGrantPaths
		};
		const inputs = this.expansionInputs(workspaceRoot);
		const cached = this.refresher.peek(workspaceRoot, inputs.key);
		const writable = cached?.writable ?? this.expandWritable(inputs.writableText, workspaceRoot);
		return {
			readOnlyPatterns: inputs.readOnlyText,
			readOnly: cached?.readOnly ?? [],
			writable: [...record.extraRoots, ...writable],
			overrides: record.overrides,
			readDenyPatterns,
			readDeny: cached?.readDeny ?? [],
			sessionGrantPaths
		};
	}
	/**
	* 解析一次调用的完整 policy: 官方的 mode/root/session 逻辑原样保留, 在结果上
	* 追加注入合并后的保护路径原文 (给 write / edit 围栏逐路径判定), 展开缓存里
	* 已有的清单 (冷缓存时为空, `confine()` 会 await {@link materialize}), 额外
	* 可写根, 本会话授权, 保护旁路, 规则文件路径, broker 加固开关与 WSL 互操作加固开关.
	* @param request - 可选的会话与已批准的模式覆盖.
	* @returns 带有 `readOnlyPatterns` / `readOnlyPaths` / `writablePaths` /
	* `writableOverrides` / `rulesFilePath` 的完整逐次调用 policy.
	*/
	resolve(request = {}) {
		const policy = super.resolve(request);
		const sessionId = request.session?.id;
		const hasWorkspace = request.session !== void 0 && (request.session.header.cwd !== void 0 || this.ctx.get("workingDirectory") !== void 0);
		if (request.session && hasWorkspace) this.liveSessions.set(request.session.id, new WeakRef(request.session));
		return this.withProtection(policy, hasWorkspace ? policy.workspaceRoot : void 0, sessionId);
	}
	/** 使用原生校验取得物理目录. 即使本次只读, 读拒绝也需要相同的锚点.
	* 这里只构造校验用的副本, 不改变调用的实际权限模式.
	*/
	withProtection(policy, cwd, sessionId) {
		const roots = cwd === void 0 ? [] : workspaceWritableRoots({
			...policy,
			mode: "workspace-write",
			workspaceRoot: cwd
		});
		const root = roots[0];
		if (root !== void 0) policy.workspaceRoot = root;
		if (sessionId !== void 0 && root !== void 0) {
			this.rememberSession(sessionId, root);
			if (this.runningSessions.has(sessionId)) this.syncWatchers(sessionId, roots);
			for (const path of this.grants.recordOf(sessionId).overrides) if (!roots.some((directory) => isLexicallyUnder(path, directory))) this.grants.revoke(sessionId, path);
		}
		const snapshot = this.snapshot(root, sessionId);
		policy.readOnlyPatterns = snapshot.readOnlyPatterns;
		policy.readOnlyPaths = snapshot.readOnly;
		policy.writablePaths = snapshot.writable;
		policy.writableOverrides = snapshot.overrides;
		policy.readDenyPatterns = snapshot.readDenyPatterns;
		policy.readDenyPaths = snapshot.readDeny;
		policy.sessionGrantPaths = snapshot.sessionGrantPaths;
		policy.rulesFilePath = root === void 0 ? void 0 : this.rulesFilePath(root);
		policy.hardenBroker = this.currentHardenBroker();
		policy.hardenWsl = this.currentHardenWsl();
		policy.hardenSignals = this.currentHardenSignals();
		policy.additionalProtectionRoots = roots.slice(1).map((path) => ({
			root: path,
			patterns: this.readOnlyTextAt(path),
			rulesFile: this.rulesFilePath(path)
		}));
		return policy;
	}
	/**
	* 按会话 id 解析一次 policy: 给只拿得到会话 id 的消费方 (审批工具) 用. 工作区
	* 根取该会话最近一次解析出来的那一份, 没有就用调用方给的 cwd, 两者都没有时
	* 保护路径不展开也不回退部署根, 只带设置页原文.
	*
	* 有活会话时使用原生注册表的最新目录, 否则只用部署默认值和已知的会话根.
	* @param sessionId - 目标会话 id.
	* @param cwd - 会话日志里的 cwd, 供会话尚未被 resolve 过时定位工作区根.
	*/
	resolveForSession(sessionId, cwd) {
		const session = this.liveSessions.get(sessionId)?.deref();
		if (session) return this.resolve({ session });
		const base = super.resolve({});
		const workspaceRoot = this.workspaceRootOfSession(sessionId, cwd);
		base.sessionId = sessionId;
		return this.withProtection(base, workspaceRoot, sessionId);
	}
};
//#endregion
export { WriteProtectPolicyService, WriteProtectPolicyService as default, name };

//# sourceMappingURL=policy.mjs.map