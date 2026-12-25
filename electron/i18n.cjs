const DICT = {
  en: {
    newProject: 'New project…', openProject: 'Open project…', selectEntry: 'Select entry without saving', createConfig: 'Create mcsim.json', noConfig: 'No mcsim.json. Choose an entry or create a configuration using main.mcsim (created only if missing).',
    file: '&File', newTab: '&New Tab', open: '&Open...', recent: 'Open &Recent', save: '&Save', saveAs: 'Save &As...', closeTab: '&Close Tab', exit: 'E&xit',
    buildProject: 'Build project', outputInside: 'Choose a subdirectory of this project.',
    edit: '&Edit', run: '&Run', debug: 'Start / Continue debugging', debugStep: 'Debug step', debugStop: 'Stop debugging', breakpoint: 'Toggle breakpoint', runOnce: 'Run chain once', tick1: 'Tick +1', tick20: 'Tick +20', reset: 'Reset simulation',
    tabs: '&Tabs', nextTab: '&Next Tab', prevTab: '&Previous Tab', view: '&View', resetLayout: 'Restore Default &Layout', language: '&Language', help: '&Help', about: 'About',
    aboutDetail: 'Version {v}\nAn offline simulator for Minecraft Bedrock commands.',
    welcome: '&Welcome', tutorial: '&Tutorial', aiPromptDoc: '&AI Prompt Reference', exampleScript: '&Example Script', docMissing: 'Cannot find the document', docMissingDetail: 'This build does not contain it ({file}). The same text is in the docs folder of the project on GitHub.',
    checkUpdate: 'Check for &Updates...', autoUpdate: 'Check for Updates A&utomatically', updateNone: 'You have the latest version.', updateCurrent: 'Version {v}',
    updateFailed: 'Cannot check for updates', updateFailedDetail: 'Neither the update server nor GitHub could be reached. Try again later, or look at the download page.', updatePage: 'Open download page',
    diagnostics: 'Export &Diagnostics...', diagSaved: 'Diagnostics saved to:\n{file}\n\nIt holds versions and system information only: no scripts, API keys, environment variable values or settings.', diagFailed: 'Cannot save the diagnostics',
    cannotOpen: 'Cannot open file', notFound: 'File not found', removeRecent: 'Remove from recent list', cannotSave: 'Cannot save file', discard: 'Discard changes', cancel: 'Cancel',
    unsaved: '{name} has unsaved changes.', thisDoc: 'This document', saveBtn: 'Save', dontSave: "Don't save", saveChanges: 'Save changes to {name}?',
  },
  zh: {
    newProject: '新建项目…', openProject: '打开项目…', selectEntry: '选择入口（不写入）', createConfig: '创建配置', noConfig: '此目录没有 mcsim.json。可临时选择入口，或创建配置并使用 main.mcsim（不存在时新建）。',
    file: '文件(&F)', newTab: '新建标签页(&N)', open: '打开(&O)...', recent: '最近打开(&R)', save: '保存(&S)', saveAs: '另存为(&A)...', closeTab: '关闭标签页(&C)', exit: '退出(&X)',
    buildProject: '构建项目', outputInside: '请选择项目内的子目录。',
    edit: '编辑(&E)', run: '运行(&R)', debug: '启动／继续调试', debugStep: '调试单步', debugStop: '停止调试', breakpoint: '切换断点', runOnce: '运行当前链一次', tick1: '前进 1 刻', tick20: '前进 20 刻', reset: '重置模拟',
    tabs: '标签页(&T)', nextTab: '下一个标签页(&N)', prevTab: '上一个标签页(&P)', view: '视图(&V)', resetLayout: '恢复默认布局(&L)', language: '语言 Language(&G)', help: '帮助(&H)', about: '关于',
    aboutDetail: '版本 {v}\nMinecraft 基岩版指令离线模拟器。',
    welcome: '欢迎(&W)', tutorial: '语法教学(&T)', aiPromptDoc: 'AI 提示词(&A)', exampleScript: '示例脚本(&E)', docMissing: '找不到文档', docMissingDetail: '这个版本里没有它({file})。同样的内容在 GitHub 项目的 docs 目录里。',
    checkUpdate: '检查更新(&U)...', autoUpdate: '自动检查更新(&O)', updateNone: '已经是最新版本。', updateCurrent: '版本 {v}',
    updateFailed: '无法检查更新', updateFailedDetail: '连不上更新服务器和 GitHub。请稍后再试，或打开下载页查看。', updatePage: '打开下载页',
    diagnostics: '导出诊断信息(&D)...', diagSaved: '诊断信息已保存到:\n{file}\n\n里面只有版本和系统信息,没有脚本、API key、环境变量的值和设置。', diagFailed: '无法保存诊断信息',
    cannotOpen: '无法打开文件', notFound: '找不到文件', removeRecent: '从最近列表中移除', cannotSave: '无法保存文件', discard: '放弃更改', cancel: '取消',
    unsaved: '{name} 有未保存的更改。', thisDoc: '此文档', saveBtn: '保存', dontSave: '不保存', saveChanges: '要保存对 {name} 的更改吗?',
  },
};

function tr(lang, key, vars = {}) {
  const table = DICT[lang] || DICT.en;
  return (table[key] ?? DICT.en[key] ?? key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

module.exports = { tr, DICT };