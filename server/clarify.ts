import type { ClarificationHandling, ClarificationRequest } from '../src/types.ts';

const MAX_OPTIONS = 4;

export interface ClarificationPlanInput {
  needClarification?: unknown;
  clarifyQuestion?: unknown;
  clarifyReason?: unknown;
  clarifyOptions?: unknown;
}

/**
 * 把模型返回的反问字段整理成界面可直接使用的结构。
 * 只有 needClarification === true 且有问题文本时才返回结果，否则返回 null。
 */
export function normalizeClarification(input: ClarificationPlanInput): ClarificationRequest | null {
  if (input.needClarification !== true) return null;
  const question = typeof input.clarifyQuestion === 'string' ? input.clarifyQuestion.trim() : '';
  if (!question) return null;

  const reason = typeof input.clarifyReason === 'string' ? input.clarifyReason.trim() : '';
  const rawOptions = Array.isArray(input.clarifyOptions) ? input.clarifyOptions : [];
  const options: string[] = [];
  for (const raw of rawOptions) {
    if (typeof raw !== 'string') continue;
    const option = raw.trim().slice(0, 60);
    if (!option || options.includes(option)) continue;
    options.push(option);
    if (options.length >= MAX_OPTIONS) break;
  }

  return {
    question: question.slice(0, 120),
    reason: reason.slice(0, 120),
    options,
  };
}

/**
 * 把用户的澄清回答（或跳过、或关闭反问）整理成提示词里的一段说明。
 * 返回空字符串表示“正常模式”，允许模型自行决定是否反问。
 */
export function buildClarifyPromptBlock(
  clarify: ClarificationHandling | undefined,
  allowClarify: boolean
): string {
  if (clarify) {
    const asked = clarify.question.trim().slice(0, 300);
    if (clarify.skipped) {
      return `\n\n=== 用户的补充说明 ===\n系统上一轮想确认：${asked}\n用户选择不回答、请直接按你的合理理解查询。请直接生成 SQL，不要再反问；如有关键假设，请在 reasoning 中写明。`;
    }
    const answer = (clarify.answer ?? '').trim().slice(0, 500);
    if (answer) {
      return `\n\n=== 用户的补充说明 ===\n系统上一轮想确认：${asked}\n用户回答：${answer}\n请按此直接生成 SQL，不要再反问。`;
    }
  }

  if (!allowClarify) {
    return `\n\n=== 说明 ===\n用户已关闭反问澄清，请直接生成 SQL，不要反问；如有关键不确定，请用合理默认处理并在 reasoning 中说明假设。`;
  }
  return '';
}
