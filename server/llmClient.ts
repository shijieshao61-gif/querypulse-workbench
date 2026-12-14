import { GoogleGenAI } from '@google/genai';

type LlmProvider = 'gemini' | 'openai-compatible';

interface LlmRuntimeConfig {
  provider: LlmProvider;
  model: string;
  baseUrl: string;
  apiKey: string;
}

const DEFAULT_BASE_URL = 'https://api.deepseek.com/v1';
const DEFAULT_COMPAT_MODEL = 'deepseek-chat';
const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';
const REQUEST_TIMEOUT_MS = 120_000;

function envTrim(name: string): string {
  return (process.env[name] ?? '').trim();
}

export function resolveLlmConfig(): LlmRuntimeConfig {
  const geminiKey = envTrim('GEMINI_API_KEY');
  const compatKey = envTrim('LLM_API_KEY');
  const geminiModel = envTrim('GEMINI_MODEL') || DEFAULT_GEMINI_MODEL;
  const compatModel = envTrim('LLM_MODEL') || DEFAULT_COMPAT_MODEL;
  const baseUrl = (envTrim('LLM_BASE_URL') || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const preferred = envTrim('LLM_PROVIDER').toLowerCase();

  const geminiConfig: LlmRuntimeConfig = {
    provider: 'gemini',
    model: geminiModel,
    baseUrl: '',
    apiKey: geminiKey,
  };
  const compatConfig: LlmRuntimeConfig = {
    provider: 'openai-compatible',
    model: compatModel,
    baseUrl,
    apiKey: compatKey,
  };

  if (preferred === 'gemini' && geminiKey) return geminiConfig;
  if (
    (preferred === 'openai' ||
      preferred === 'openai-compatible' ||
      preferred === 'compatible' ||
      preferred === 'deepseek') &&
    compatKey
  ) {
    return compatConfig;
  }
  if (compatKey) return compatConfig;
  if (geminiKey) return geminiConfig;

  throw new Error(
    '服务端未检测到模型 API Key：请在项目根目录 .env 中配置 LLM_API_KEY（DeepSeek 等 OpenAI 兼容服务）或 GEMINI_API_KEY，保存后重启服务。'
  );
}

export function describeLlmConfig(cfg: LlmRuntimeConfig): string {
  return cfg.provider === 'gemini'
    ? `Gemini（模型 ${cfg.model}）`
    : `OpenAI 兼容服务（模型 ${cfg.model}，地址 ${cfg.baseUrl}）`;
}

let geminiClient: GoogleGenAI | null = null;

function getGeminiClient(apiKey: string): GoogleGenAI {
  if (!geminiClient) {
    geminiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return geminiClient;
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: string | null } }>;
  error?: { message?: string };
}

function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json|JSON)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
  return (fenced ? fenced[1] : trimmed).trim();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function requestChatCompletion(
  cfg: LlmRuntimeConfig,
  systemInstruction: string,
  prompt: string,
  temperature: number,
  jsonMode: boolean
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    let response: Response;
    try {
      response = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          model: cfg.model,
          messages: [
            { role: 'system', content: systemInstruction },
            { role: 'user', content: prompt },
          ],
          temperature,
          max_tokens: 4096,
          ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
        }),
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err;
      const detail = err instanceof Error ? err.message : String(err);
      throw Object.assign(new Error(`模型服务网络异常：${detail}`), { retryable: true });
    }

    const rawText = await response.text();

    if (!response.ok) {
      let detail = rawText.slice(0, 300);
      try {
        const parsed = JSON.parse(rawText) as ChatCompletionResponse;
        if (parsed.error?.message) detail = parsed.error.message;
      } catch {
        // keep raw snippet
      }
      // 429 与 5xx 属于临时性故障，可以自动重试；401/402 需要用户处理，不重试
      const retryable = response.status === 429 || response.status >= 500;
      const error =
        response.status === 401
          ? `模型服务鉴权失败（401）：API Key 无效或已失效。${detail}`
          : response.status === 402
            ? `模型服务余额不足（402）：请前往服务商控制台充值后重试。${detail}`
            : response.status === 429
              ? `模型服务请求过于频繁（429），请稍后重试。${detail}`
              : `模型服务调用失败（HTTP ${response.status}）：${detail}`;
      throw Object.assign(new Error(error), { retryable });
    }

    const parsed = JSON.parse(rawText) as ChatCompletionResponse;
    const content = parsed.choices?.[0]?.message?.content;
    if (!content || !content.trim()) {
      throw Object.assign(new Error('模型服务返回了空内容，请重试。'), { retryable: true });
    }
    return content;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw Object.assign(
        new Error(
          `模型服务响应超时（${Math.round(REQUEST_TIMEOUT_MS / 1000)} 秒），请稍后重试或换一个更小的模型。`
        ),
        { retryable: true }
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** 兼容服务调用；网络抖动、限流、5xx 时自动重试最多 3 次 */
async function callOpenAiCompatible(
  cfg: LlmRuntimeConfig,
  systemInstruction: string,
  prompt: string,
  temperature: number,
  jsonMode: boolean
): Promise<string> {
  const MAX_ATTEMPTS = 3;
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      return await requestChatCompletion(cfg, systemInstruction, prompt, temperature, jsonMode);
    } catch (err) {
      lastError = err;
      const retryable = (err as { retryable?: boolean } | null)?.retryable === true;
      if (!retryable || attempt >= MAX_ATTEMPTS) throw err;
      await sleep(800 * attempt);
    }
  }
  throw lastError;
}

interface JsonGenerationParams {
  systemInstruction: string;
  prompt: string;
  // Gemini 结构化输出 schema（同时会以 JSON Schema 文本形式注入兼容服务的提示词）
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  responseSchema: any;
  temperature?: number;
}

interface TextGenerationParams {
  systemInstruction: string;
  prompt: string;
  temperature?: number;
}

interface GenerationParams {
  systemInstruction: string;
  prompt: string;
  temperature: number;
  /** 传入则要求模型返回 JSON */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  responseSchema?: any;
}

async function generate(params: GenerationParams): Promise<string> {
  const cfg = resolveLlmConfig();
  const wantsJson = params.responseSchema !== undefined;

  if (cfg.provider === 'gemini') {
    const ai = getGeminiClient(cfg.apiKey);
    const response = await ai.models.generateContent({
      model: cfg.model,
      contents: params.prompt,
      config: {
        systemInstruction: params.systemInstruction,
        temperature: params.temperature,
        ...(wantsJson
          ? { responseMimeType: 'application/json', responseSchema: params.responseSchema }
          : {}),
      },
    });
    return (response.text ?? (wantsJson ? '{}' : '')).trim();
  }

  let systemInstruction = params.systemInstruction;
  if (wantsJson) {
    systemInstruction += `

【输出格式要求】
必须只输出一个合法的 JSON 对象（JSON），不要输出 Markdown 代码块、注释或任何额外文字。
JSON 的字段与结构须符合下面的 JSON Schema 描述：
${JSON.stringify(params.responseSchema, null, 2)}`;
  }

  const content = await callOpenAiCompatible(
    cfg,
    systemInstruction,
    params.prompt,
    params.temperature,
    wantsJson
  );
  return stripCodeFence(content);
}

export async function generateJsonContent(params: JsonGenerationParams): Promise<string> {
  return generate({
    systemInstruction: params.systemInstruction,
    prompt: params.prompt,
    temperature: params.temperature ?? 0.1,
    responseSchema: params.responseSchema,
  });
}

export async function generateTextContent(params: TextGenerationParams): Promise<string> {
  return generate({
    systemInstruction: params.systemInstruction,
    prompt: params.prompt,
    temperature: params.temperature ?? 0.4,
  });
}
