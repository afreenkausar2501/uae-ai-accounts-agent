import { env, AIProviderName } from '../config/env';

export interface AIStatus {
  provider: AIProviderName;
  configured: boolean;
  model: string;
  requiredEnvVar: string;
  message: string;
}

export interface LLMCompletionResult {
  text: string;
  provider: AIProviderName;
  model: string;
  executionMode: 'llm' | 'unconfigured';
  error?: string;
}

function buildProviderStatus(provider: AIProviderName, autoDetected = false): AIStatus {
  const suffix = autoDetected ? ' (auto-detected from .env)' : '';
  switch (provider) {
    case 'openai': {
      const configured = Boolean(env.ai.openaiApiKey);
      return {
        provider,
        configured,
        model: env.ai.openaiModel,
        requiredEnvVar: 'OPENAI_API_KEY',
        message: configured
          ? `OpenAI provider configured (${env.ai.openaiModel})${suffix}.`
          : 'AI not configured (no OPENAI_API_KEY in .env). Running in rule-based fallback mode.',
      };
    }
    case 'gemini': {
      const configured = Boolean(env.ai.geminiApiKey);
      return {
        provider,
        configured,
        model: env.ai.geminiModel,
        requiredEnvVar: 'GEMINI_API_KEY',
        message: configured
          ? `Google Gemini provider configured (${env.ai.geminiModel})${suffix}.`
          : 'AI not configured (no GEMINI_API_KEY in .env). Running in rule-based fallback mode.',
      };
    }
    case 'anthropic': {
      const configured = Boolean(env.ai.anthropicApiKey);
      return {
        provider,
        configured,
        model: env.ai.anthropicModel,
        requiredEnvVar: 'ANTHROPIC_API_KEY',
        message: configured
          ? `Anthropic provider configured (${env.ai.anthropicModel})${suffix}.`
          : 'AI not configured (no ANTHROPIC_API_KEY in .env). Running in rule-based fallback mode.',
      };
    }
    case 'ollama': {
      const configured = Boolean(env.ai.ollamaBaseUrl);
      return {
        provider,
        configured,
        model: env.ai.ollamaModel,
        requiredEnvVar: 'OLLAMA_BASE_URL',
        message: configured
          ? `Ollama provider configured at ${env.ai.ollamaBaseUrl} (${env.ai.ollamaModel})${suffix}.`
          : 'Ollama URL is not configured (set OLLAMA_BASE_URL in .env).',
      };
    }
    default:
      return {
        provider: 'openai',
        configured: false,
        model: 'none',
        requiredEnvVar: 'OPENAI_API_KEY',
        message: 'Unknown AI_PROVIDER configured.',
      };
  }
}

export function getAIStatus(): AIStatus {
  // Keep automated Vitest runs offline and deterministic unless live LLM testing is explicitly opted in
  if (process.env.NODE_ENV === 'test' && process.env.TEST_USE_LIVE_LLM !== 'true') {
    return {
      provider: env.ai.provider,
      configured: false,
      model: env.ai.provider === 'gemini' ? env.ai.geminiModel : env.ai.openaiModel,
      requiredEnvVar: env.ai.provider === 'gemini' ? 'GEMINI_API_KEY' : 'OPENAI_API_KEY',
      message: 'AI running in deterministic test mode (NODE_ENV=test).',
    };
  }

  const primary = buildProviderStatus(env.ai.provider);
  if (primary.configured) {
    return primary;
  }

  // If AI_PROVIDER key is empty, auto-detect any other configured cloud provider key in .env
  const fallbackOrder: AIProviderName[] = ['gemini', 'openai', 'anthropic'];
  for (const candidate of fallbackOrder) {
    if (candidate === env.ai.provider) continue;
    const candidateStatus = buildProviderStatus(candidate, true);
    if (candidateStatus.configured) {
      return candidateStatus;
    }
  }

  return primary;
}

export async function callConfiguredLLM(params: {
  systemPrompt: string;
  userPrompt: string;
  jsonMode?: boolean;
}): Promise<LLMCompletionResult> {
  const status = getAIStatus();
  if (!status.configured) {
    return {
      text: '',
      provider: status.provider,
      model: status.model,
      executionMode: 'unconfigured',
      error: status.message,
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);

  try {
    if (status.provider === 'openai') {
      const resp = await fetch(`${env.ai.openaiBaseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${env.ai.openaiApiKey}`,
        },
        body: JSON.stringify({
          model: env.ai.openaiModel,
          temperature: env.ai.temperature,
          ...(params.jsonMode ? { response_format: { type: 'json_object' } } : {}),
          messages: [
            { role: 'system', content: params.systemPrompt },
            { role: 'user', content: params.userPrompt },
          ],
        }),
        signal: controller.signal,
      });
      if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(`OpenAI API HTTP ${resp.status}: ${errText.slice(0, 200)}`);
      }
      const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
      return {
        text: data.choices?.[0]?.message?.content || '',
        provider: 'openai',
        model: env.ai.openaiModel,
        executionMode: 'llm',
      };
    }

    if (status.provider === 'gemini') {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        env.ai.geminiModel
      )}:generateContent?key=${encodeURIComponent(env.ai.geminiApiKey)}`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: params.systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: params.userPrompt }] }],
          generationConfig: {
            temperature: env.ai.temperature,
            ...(params.jsonMode ? { responseMimeType: 'application/json' } : {}),
          },
        }),
        signal: controller.signal,
      });
      if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(`Gemini API HTTP ${resp.status}: ${errText.slice(0, 200)}`);
      }
      const data = (await resp.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      return {
        text: data.candidates?.[0]?.content?.parts?.[0]?.text || '',
        provider: 'gemini',
        model: env.ai.geminiModel,
        executionMode: 'llm',
      };
    }

    if (status.provider === 'anthropic') {
      const resp = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': env.ai.anthropicApiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: env.ai.anthropicModel,
          max_tokens: 2048,
          temperature: env.ai.temperature,
          system: params.systemPrompt,
          messages: [{ role: 'user', content: params.userPrompt }],
        }),
        signal: controller.signal,
      });
      if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(`Anthropic API HTTP ${resp.status}: ${errText.slice(0, 200)}`);
      }
      const data = (await resp.json()) as { content?: Array<{ text?: string }> };
      return {
        text: data.content?.[0]?.text || '',
        provider: 'anthropic',
        model: env.ai.anthropicModel,
        executionMode: 'llm',
      };
    }

    // Ollama
    const resp = await fetch(`${env.ai.ollamaBaseUrl.replace(/\/$/, '')}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: env.ai.ollamaModel,
        stream: false,
        ...(params.jsonMode ? { format: 'json' } : {}),
        messages: [
          { role: 'system', content: params.systemPrompt },
          { role: 'user', content: params.userPrompt },
        ],
      }),
      signal: controller.signal,
    });
    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`Ollama API HTTP ${resp.status}: ${errText.slice(0, 200)}`);
    }
    const data = (await resp.json()) as { message?: { content?: string } };
    return {
      text: data.message?.content || '',
      provider: 'ollama',
      model: env.ai.ollamaModel,
      executionMode: 'llm',
    };
  } catch (err) {
    return {
      text: '',
      provider: status.provider,
      model: status.model,
      executionMode: 'unconfigured',
      error: err instanceof Error ? err.message : 'LLM request failed',
    };
  } finally {
    clearTimeout(timeout);
  }
}
