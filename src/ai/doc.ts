import { buildSystemPrompt } from './prompt.ts';

/** The text of docs/AI提示词.md: how to use the prompt by hand, and the prompt itself (the command lists come from the code). */
export function aiPromptDoc(): string {
  const prompt = buildSystemPrompt('zh');
  return `# AI 提示词

这份提示词让 AI 按本模拟器的语法写脚本。它由代码生成(\`npm run ai:doc\`),命令清单随引擎更新,请不要手动修改这个文件。

## 手动使用

1. 把下面代码块里的内容整段复制,作为 AI 对话的第一条消息(或系统提示词)。
2. 再把你的脚本(或要改的几行)和需求发给它。
3. 把 AI 回复的代码块粘回编辑器,用"检查"和"运行"确认没有问题。

## 内置助手能看到哪些文件（0.11.0）

“提问时附带当前编辑文件全文”默认开启。MCCS 只自动附带当前编辑文件的正文（含未保存的修改），不会沿着 \`include\` 读取并发送其他文件。关闭后仍会附带当前文件的诊断（最多 50 条）。你主动引用的片段和对话历史也可能包含源码。

例如，正在编辑 \`main.mcsim\`，其中有 \`include "src/combat.mcsim"\`。AI 知道这条语句的含义，但看不到被引用文件的正文。要排查跨文件问题，请在提问中注明相对路径并粘贴相关定义。

“复制给 AI”会把提示词、当前编辑文件全文和诊断一起复制到剪贴板，不受自动附带选项影响。粘贴给其他服务前请检查内容。

## 提示词

\`\`\`\`text
${prompt}
\`\`\`\`
`;
}