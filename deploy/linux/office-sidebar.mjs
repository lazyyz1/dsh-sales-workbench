import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

export const SIDEBAR_PACKAGE_NAME = '@deepseek-ai/dsh-client-ui-sidebar';
export const EXPECTED_SIDEBAR_VERSION = '0.2.1-rc.2';
export const EXPECTED_SIDEBAR_SHA256 = '4d4535b9ac9160e13067b1f8a8510d158da2aaf6a15191b418a5956261ff9b3e';
export const SIDEBAR_PATCH_VERSION = 'v3.1.0';

const ANCHOR_PANEL_ROW = 'function PanelRow(';
const ANCHOR_PANELS_MAP = 'panels.map(({ id, label }) => (0, react_jsx_runtime.jsx)(PanelRow, {';
const MANAGED_PATCH_BLOCK =
  '- id: ui-sidebar\n' +
  '  disabled: true\n' +
  '- insert:\n' +
  '    - id: office-sidebar\n' +
  '      name: ./office-sidebar/index.mjs\n';

export function sha256Hex(content) {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export function sidebarSubmenuEnabled(env = process.env) {
  const raw = String(env?.DSH_OFFICE_SIDEBAR_SUBMENU ?? '').trim().toLowerCase();
  return raw !== '0' && raw !== 'false' && raw !== 'off';
}

export function sidebarCordisPatchBlock() {
  return MANAGED_PATCH_BLOCK;
}

const SUBMENU_RUNTIME_CODE = `
		const _salesSubmenuCss = ".dsh-sales-nav-group{display:flex;flex-direction:column;gap:2px}.dsh-sales-parent-row{justify-content:space-between}.dsh-sales-parent-main{display:inline-flex;align-items:center;gap:8px;min-width:0;flex:1}.dsh-sales-chevron{flex:none;color:var(--dsw-alias-label-secondary);display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;transition:transform .14s ease}.dsh-sales-chevron[data-open=true]{transform:rotate(90deg)}.dsh-sales-submenu{display:flex;flex-direction:column;gap:2px;margin:1px 2px 4px 18px;padding-left:10px;border-left:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.22))}.dsh-sales-subitem{box-sizing:border-box;border:none;background:0 0;border-radius:var(--dsw-radius-md);min-height:30px;padding:4px 8px;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:6px}.dsh-sales-subitem:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}.dsh-sales-subitem[aria-current=page]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font-weight:500}.dsh-sales-subitem:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}.dsh-sales-subitem-main{display:inline-flex;align-items:center;gap:7px;min-width:0}.dsh-sales-subitem-label{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.dsh-sales-subbadge{flex:none;min-width:16px;height:16px;padding:0 5px;border-radius:999px;font-size:11px;line-height:16px;text-align:center;background:rgba(229,72,77,.14);color:#d9383e;font-weight:600}";
		const _salesSubmenuCssId = "dsh-office-sidebar/submenu.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(_salesSubmenuCssId) + "]") === null) {
			const _tag = document.createElement("style");
			_tag.dataset.plugin = "dsh-office-sidebar";
			_tag.dataset.pluginCss = _salesSubmenuCssId;
			_tag.textContent = _salesSubmenuCss;
			document.head.appendChild(_tag);
		}
		const _SALES_NAV_KEY = Symbol.for("dsh-sales-inbox.sidebar-nav");
		const _SALES_HOST_KEY = Symbol.for("dsh-sales-inbox.sidebar-host-active");
		const _SALES_PENDING_KEY = Symbol.for("dsh-sales-inbox.sidebar-pending");
		const _SALES_SUBMENU_ITEMS = [
			{ id: "coach", label: "AI 军师", icon: "M12 3l1.9 4.8L19 9.7l-4.2 3.1 1.4 5.1L12 15l-4.2 2.9 1.4-5.1L5 9.7l5.1-1.9z" },
			{ id: "customers", label: "客户档案", icon: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M16 4.5a3 3 0 0 1 0 6M18 14.8c1.7.6 3 2.3 3 4.7" },
			{ id: "reports", label: "团队日报", icon: "M4 5.5h16v14H4zM4 10h16M8.5 3v4M15.5 3v4" },
			{ id: "redline", label: "红线处置", icon: "M12 3.5l7.5 3v5.5c0 4.5-3.2 7.6-7.5 8.5-4.3-.9-7.5-4-7.5-8.5V6.5zM9 12l2 2 4-4" },
			{ id: "settings", label: "账号与设置", icon: "M5 4v16M12 4v16M19 4v16M3 9h4M10 15h4M17 7h4" }
		];
		function _salesReadBridge() {
			return typeof window !== "undefined" ? window[_SALES_NAV_KEY] || null : null;
		}
		function _salesDefaultState() {
			const bridge = _salesReadBridge();
			const snap = bridge && typeof bridge.getState === "function" ? bridge.getState() : null;
			if (snap && typeof snap === "object") return snap;
			return { activeModule: "customers", salesAccess: true, capabilities: { viewTeamDaily: false, viewTeamDealDetails: false, backfillAllDaily: false, qualityReview: false }, badges: {} };
		}
		function _salesSvg(d, size = 14) {
			return (0, react_jsx_runtime.jsx)("svg", {
				width: size,
				height: size,
				viewBox: "0 0 24 24",
				fill: "none",
				stroke: "currentColor",
				strokeWidth: 1.65,
				strokeLinecap: "round",
				strokeLinejoin: "round",
				"aria-hidden": "true",
				children: (0, react_jsx_runtime.jsx)("path", { d })
			});
		}
		function SalesPanelRow(props) {
			const { id, label, wide, usePanelInfo, selectPanel, renderSlot } = props;
			const active = usePanelInfo((info) => info.activePanelId === id);
			const [expanded, setExpanded] = (0, react.useState)(true);
			const [navState, setNavState] = (0, react.useState)(_salesDefaultState);
			(0, react.useEffect)(() => {
				if (typeof window === "undefined") return;
				const sync = () => setNavState(_salesDefaultState());
				sync();
				window.addEventListener("dsh-sales-sidebar-sync", sync);
				return () => {
					window.removeEventListener("dsh-sales-sidebar-sync", sync);
				};
			}, []);
			(0, react.useEffect)(() => {
				if (typeof window === "undefined") return;
				const hostActive = Boolean(wide);
				window[_SALES_HOST_KEY] = hostActive;
				window.dispatchEvent(new CustomEvent("dsh-sales-sidebar-host-change", { detail: { active: hostActive } }));
				return () => {
					window[_SALES_HOST_KEY] = false;
					window.dispatchEvent(new CustomEvent("dsh-sales-sidebar-host-change", { detail: { active: false } }));
				};
			}, [wide]);
			(0, react.useEffect)(() => {
				if (active) setExpanded(true);
			}, [active]);
			if (!wide) return (0, react_jsx_runtime.jsx)(_UpstreamPanelRow, props);
			const caps = navState?.capabilities || {};
			const salesAccess = navState?.salesAccess !== false;
			const visibleItems = _SALES_SUBMENU_ITEMS.filter((item) => {
				if (item.id === "coach" || item.id === "customers") return salesAccess;
				if (item.id === "reports") return caps.viewTeamDaily === true;
				if (item.id === "redline") return caps.qualityReview === true;
				return true;
			});
			const navigateTo = (moduleId) => {
				selectPanel(id);
				const bridge = _salesReadBridge();
				if (bridge && typeof bridge.navigate === "function") {
					bridge.navigate(moduleId);
				} else if (typeof window !== "undefined") {
					window[_SALES_PENDING_KEY] = { module: moduleId };
				}
			};
			return (0, react_jsx_runtime.jsxs)("div", {
				className: "dsh-sales-nav-group",
				children: [(0, react_jsx_runtime.jsxs)("button", {
					type: "button",
					className: clsx(SidebarRoot_module_css_default.panelRow, "dsh-sales-parent-row", active && SidebarRoot_module_css_default.panelActive),
					"aria-label": label,
					"aria-expanded": expanded,
					"aria-current": active ? "page" : void 0,
					onClick: () => {
						if (!active) {
							selectPanel(id);
							setExpanded(true);
						} else {
							setExpanded((open) => !open);
						}
					},
					children: [(0, react_jsx_runtime.jsxs)("span", {
						className: "dsh-sales-parent-main",
						children: [(0, react_jsx_runtime.jsx)("span", {
							className: SidebarRoot_module_css_default.panelGlyph,
							"aria-hidden": "true",
							children: renderSlot("sidebar.panellist", { size: 16, active }, { only: id })
						}), (0, react_jsx_runtime.jsx)("span", {
							className: clsx(SidebarRoot_module_css_default.panelTitle, SidebarRoot_module_css_default.wide),
							children: label
						})]
					}), (0, react_jsx_runtime.jsx)("span", {
						className: "dsh-sales-chevron",
						"data-open": expanded ? "true" : "false",
						"aria-hidden": "true",
						children: _salesSvg("M9 6l6 6-6 6", 12)
					})]
				}), expanded && (0, react_jsx_runtime.jsx)("div", {
					className: "dsh-sales-submenu",
					role: "group",
					"aria-label": "销售工作台目录",
					children: visibleItems.map((item) => {
						const current = active && navState?.activeModule === item.id;
						const badge = Number(navState?.badges?.[item.id] || 0);
						return (0, react_jsx_runtime.jsxs)("button", {
							type: "button",
							className: "dsh-sales-subitem",
							"data-sales-module": item.id,
							"aria-current": current ? "page" : void 0,
							onClick: () => navigateTo(item.id),
							children: [(0, react_jsx_runtime.jsxs)("span", {
								className: "dsh-sales-subitem-main",
								children: [_salesSvg(item.icon, 14), (0, react_jsx_runtime.jsx)("span", {
									className: "dsh-sales-subitem-label",
									children: item.label
								})]
							}), badge > 0 && (0, react_jsx_runtime.jsx)("span", {
								className: "dsh-sales-subbadge",
								children: badge > 99 ? "99+" : String(badge)
							})]
						}, item.id);
					})
				})]
			});
		}
`;

export function patchSidebarClientSource(source) {
  if (typeof source !== 'string' || !source.length) {
    throw new Error('ui-sidebar client.js 内容为空');
  }
  const sourceSha256 = sha256Hex(source);
  if (sourceSha256 !== EXPECTED_SIDEBAR_SHA256) {
    throw new Error(`ui-sidebar client.js SHA-256 不匹配：期望 ${EXPECTED_SIDEBAR_SHA256}，实际 ${sourceSha256}`);
  }
  if (source.split(ANCHOR_PANEL_ROW).length !== 2) {
    throw new Error('ui-sidebar 锚点 function PanelRow( 不唯一或已变化');
  }
  if (source.split('panels.map(({ id, label })').length !== 2 || source.split(ANCHOR_PANELS_MAP).length !== 2) {
    throw new Error('ui-sidebar 锚点 panels.map(({ id, label }) 不唯一或已变化');
  }
  let patched = source.replace(ANCHOR_PANEL_ROW, () => SUBMENU_RUNTIME_CODE + '\t\tfunction _UpstreamPanelRow(');
  patched = patched.replace(
    ANCHOR_PANELS_MAP,
    () => 'panels.map(({ id, label }) => (0, react_jsx_runtime.jsx)(id === "sales-mine" ? SalesPanelRow : _UpstreamPanelRow, {'
  );
  // 语法预检：仅编译不执行，防止写入破损前端脚本
  new vm.Script(patched, { filename: 'office-sidebar-client.js' });
  const outputSha256 = sha256Hex(patched);
  return { code: patched, sourceSha256, outputSha256 };
}

function writeIfChanged(file, content) {
  if (!existsSync(file) || readFileSync(file, 'utf8') !== content) {
    writeFileSync(file, content);
  }
}

export function prepareOfficeSidebar(profile, runtimePackage, { env = process.env, upstreamDir } = {}) {
  if (!sidebarSubmenuEnabled(env)) {
    return { enabled: false, reason: 'disabled_by_env', patchBlock: '', outputSha256: '' };
  }
  let upstream = upstreamDir;
  if (!upstream) {
    if (!runtimePackage) {
      return { enabled: false, reason: 'missing_upstream', patchBlock: '', outputSha256: '' };
    }
    const require = createRequire(runtimePackage);
    try {
      upstream = dirname(require.resolve(`${SIDEBAR_PACKAGE_NAME}/package.json`));
    } catch (error) {
      if (error?.code === 'MODULE_NOT_FOUND' || error?.code === 'ERR_MODULE_NOT_FOUND') {
        return { enabled: false, reason: 'missing_upstream', patchBlock: '', outputSha256: '' };
      }
      throw error;
    }
  }
  const manifest = JSON.parse(readFileSync(join(upstream, 'package.json'), 'utf8'));
  if (manifest.name !== SIDEBAR_PACKAGE_NAME) {
    throw new Error(`目标侧栏包名不符：${manifest.name}`);
  }
  if (manifest.version !== EXPECTED_SIDEBAR_VERSION) {
    throw new Error(`目标侧栏包版本已变更：期望 ${EXPECTED_SIDEBAR_VERSION}，实际 ${manifest.version}`);
  }
  const rawClient = readFileSync(join(upstream, 'lib/client.js'), 'utf8');
  const { code, sourceSha256, outputSha256 } = patchSidebarClientSource(rawClient);

  const target = join(profile, 'office-sidebar');
  mkdirSync(target, { recursive: true });
  writeIfChanged(join(target, 'package.json'), JSON.stringify({
    name: manifest.name,
    version: manifest.version,
    type: 'module',
    exports: { '.': './index.mjs', './client': './client.js', './package.json': './package.json' },
    dsh: manifest.dsh,
  }));
  writeIfChanged(join(target, 'index.mjs'), 'export function apply() {}\n');
  writeIfChanged(join(target, 'client.js'), code);
  writeIfChanged(join(target, 'patch-meta.json'), JSON.stringify({
    patchVersion: SIDEBAR_PATCH_VERSION,
    packageName: manifest.name,
    packageVersion: manifest.version,
    sourceSha256,
    outputSha256,
  }, null, 2) + '\n');

  return { enabled: true, folder: target, sourceSha256, outputSha256, patchBlock: MANAGED_PATCH_BLOCK };
}

const MANAGED_PATCH_GAP = '(?:[ \\t]*(?:#[^\\n]*)?\\n)*';
const MANAGED_PATCH_PATTERN = new RegExp(
  '^- id:[ \\t]*ui-sidebar[ \\t]*(?:#[^\\n]*)?\\n' + MANAGED_PATCH_GAP +
  '[ \\t]+disabled:[ \\t]*true[ \\t]*(?:#[^\\n]*)?\\n' + MANAGED_PATCH_GAP +
  '- insert:[ \\t]*(?:#[^\\n]*)?\\n' + MANAGED_PATCH_GAP +
  '[ \\t]+- id:[ \\t]*office-sidebar[ \\t]*(?:#[^\\n]*)?\\n' + MANAGED_PATCH_GAP +
  '[ \\t]+name:[ \\t]*[\'"]?\\.\\/office-sidebar\\/index\\.mjs[\'"]?[ \\t]*(?:#[^\\n]*)?(?:\\n|$)',
  'gm'
);

export function syncProfileCordisPatch(profile, patchBlock) {
  const patchFile = join(profile, 'cordis.patch.yml');
  const existing = existsSync(patchFile) ? readFileSync(patchFile, 'utf8') : '[]\n';
  const normalized = existing.replace(/\r\n/g, '\n');
  const stripped = normalized.split(MANAGED_PATCH_BLOCK).join('').replace(MANAGED_PATCH_PATTERN, '');
  let next;
  if (!patchBlock) {
    next = stripped.trim() ? (stripped.endsWith('\n') ? stripped : stripped + '\n') : '[]\n';
  } else if (!stripped.trim() || stripped.trim() === '[]') {
    next = patchBlock;
  } else {
    next = (stripped.endsWith('\n') ? stripped : stripped + '\n') + patchBlock;
  }
  if (!existsSync(patchFile) || existing !== next) {
    writeFileSync(patchFile, next);
  }
  return next;
}

export function applySidebarToProfile(profile, runtimePackage, options = {}) {
  try {
    const result = prepareOfficeSidebar(profile, runtimePackage, options);
    syncProfileCordisPatch(profile, result.enabled ? result.patchBlock : '');
    return result;
  } catch (error) {
    // 校验或适配失败时必须自动清理旧补丁声明并回退原生 ui-sidebar
    syncProfileCordisPatch(profile, '');
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args[0] === '--apply-patch' && args[1] && args[2]) {
    try {
      const result = applySidebarToProfile(resolve(args[1]), resolve(args[2]));
      if (!result.enabled) {
        process.stdout.write('disabled\n');
      } else {
        process.stdout.write(`ok:${result.outputSha256.slice(0, 12)}\n`);
      }
    } catch (error) {
      process.stderr.write(`[office-sidebar] 回退原生侧栏：${error?.message || error}\n`);
      process.exit(1);
    }
  } else {
    process.stderr.write('usage: office-sidebar.mjs --apply-patch <profile-dir> <runtime-package.json>\n');
    process.exit(2);
  }
}
