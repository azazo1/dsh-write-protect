//#region src/constants.ts
/**
* 保护路径的唯一默认来源: patch 配置 `readOnlyPaths` 的 schema 默认值与
* 设置页展示的部署 base 都由它推导. 修改默认保护范围只需改这一处.
* gitignore 语义下 `.git` 在任意层级匹配, 覆盖工作区根与嵌套仓库; 通配
* 只收集展开时刻已存在的路径, 需要无条件保护时用锚定条目 (如 `/.git`).
*/
const DEFAULT_READ_ONLY_PATHS = [".git"];
/**
* 额外可写根的默认来源: 空列表. 只在 `workspace-write` 下把工作区外的
* 字面路径并进 allow-list, 默认不放宽任何位置.
*/
const DEFAULT_WRITABLE_PATHS = [];
/**
* 读拒绝路径的默认来源: 空列表, 即默认不禁止任何读取. 读拒绝比写保护更
* 容易把正常工作卡住 (提示词, 依赖, 构建脚本都可能要读同一棵子树), 因此
* 不给默认值; 需要时在部署配置或插件页显式声明.
*/
const DEFAULT_READ_DENY_PATHS = [];
/**
* 工作区只读规则文件的默认文件名 (工作区根下的单份文件). 内容与设置页的
* 保护路径同语义 (gitignore), 运行期合并进生效文本; 置空即关闭该识别.
*/
const DEFAULT_READONLY_FILE_NAME = ".readonly";
/**
* 自适应刷新时长的下界: 上次展开耗时乘倍率后不低于它, 避免小工作区上频繁重扫.
*/
const DEFAULT_WATCH_TTL_MIN_MS = 2e3;
/**
* 自适应刷新时长的上界: 上次展开耗时乘倍率后不高于它, 保证 watcher 漏事件时
* 结果也不会长时间陈旧.
*/
const DEFAULT_WATCH_TTL_MAX_MS = 3e4;
/**
* 规则文件名的禁用值: 这些名字本身是配置或版本库元数据, 允许模型申请可写
* 授权后改写它们等于让规则来源可被写入方自己改写.
*/
const FORBIDDEN_READONLY_FILE_NAMES = [
	".git",
	".gitignore",
	".gitattributes"
];
/** 模型工具名: 申请工作区外可写根或放开某条保护路径的本会话授权. */
const REQUEST_WRITABLE_PATH_TOOL = "request_writable_path";
/**
* 校验只读规则文件名: 必须是工作区根下的单个文件名, 不含路径分隔符, 不是
* `.` / `..`, 也不是会被写保护法规本身依赖的元数据名.
* @param value - 设置页或 patch 给出的候选名 (前后空格忽略).
* @returns 合法返回原名, 非法返回 undefined (调用方回退默认值并告警).
*/
function isValidReadonlyFileName(value) {
	const name = value.trim();
	if (name.length === 0) return false;
	if (name.includes("/") || name.includes("\\")) return false;
	if (name === "." || name === "..") return false;
	return !FORBIDDEN_READONLY_FILE_NAMES.includes(name);
}
/** 设置页预览的 Host Fetch 路由, 走 `/api` 鉴权通道. POST JSON. */
const PREVIEW_PATH = "/api/dsh-write-protect.preview";
/** 会话写入权限面板的 Host Fetch 路由, 走同一个 `/api` 鉴权通道. POST JSON. */
const GRANTS_PATH = "/api/dsh-write-protect.grants";
//#endregion
export { DEFAULT_WATCH_TTL_MIN_MS as a, PREVIEW_PATH as c, DEFAULT_WATCH_TTL_MAX_MS as i, REQUEST_WRITABLE_PATH_TOOL as l, DEFAULT_READ_DENY_PATHS as n, DEFAULT_WRITABLE_PATHS as o, DEFAULT_READ_ONLY_PATHS as r, GRANTS_PATH as s, DEFAULT_READONLY_FILE_NAME as t, isValidReadonlyFileName as u };

//# sourceMappingURL=constants-CIW5BtJR.mjs.map