import type { ApiPreset } from './types'

/** What Settings → AI connection knows about each kind of server. */
export interface AiServerInfo {
  label: string
  /** Filled into Base URL when you pick this server type. */
  url: string
  /** True when replies fail without a model name (KoboldCpp and friends use whatever is loaded). */
  needsModel: boolean
  /** Shown in the empty Model box. */
  modelHint: string
  /** Shown in the empty API key box. */
  keyHint: string
  /** A short tip under the server type, or ''. */
  note: string
}

/**
 * Every server here speaks the OpenAI chat API (POST /chat/completions, GET /models),
 * so they all share one code path. Only KoboldCpp gets its extra sampler dials.
 */
export const AI_SERVERS: Record<ApiPreset, AiServerInfo> = {
  koboldcpp: {
    label: 'KoboldCpp (local)',
    url: 'http://localhost:5001/v1',
    needsModel: false,
    modelHint: 'Optional for KoboldCpp',
    keyHint: 'Not needed for KoboldCpp',
    note: 'Every sampler dial under Reply style works with KoboldCpp.'
  },
  ollama: {
    label: 'Ollama (local)',
    url: 'http://localhost:11434/v1',
    needsModel: true,
    modelHint: 'e.g. llama3.1:8b (press Test connection to list yours)',
    keyHint: 'Not needed for Ollama',
    note:
      'Ollama keeps a short memory by default. To give it room for long stories, set OLLAMA_CONTEXT_LENGTH (for example 16384) before starting Ollama, or use a model made with a bigger num_ctx, and set Context size below to the same number.'
  },
  lmstudio: {
    label: 'LM Studio (local)',
    url: 'http://localhost:1234/v1',
    needsModel: false,
    modelHint: 'Optional: the loaded model is used',
    keyHint: 'Not needed for LM Studio',
    note: 'Turn on the local server in LM Studio (Developer tab) and load a model first.'
  },
  textgen: {
    label: 'text-generation-webui (local)',
    url: 'http://127.0.0.1:5000/v1',
    needsModel: false,
    modelHint: 'Optional: the loaded model is used',
    keyHint: 'Only if you started it with --api-key',
    note: 'Start text-generation-webui with the --api flag so it opens its API.'
  },
  openrouter: {
    label: 'OpenRouter (online)',
    url: 'https://openrouter.ai/api/v1',
    needsModel: true,
    modelHint: 'e.g. meta-llama/llama-3.1-70b-instruct',
    keyHint: 'Your OpenRouter API key',
    note: 'Online service: your story text is sent to OpenRouter and the model provider.'
  },
  'openai-compatible': {
    label: 'Other OpenAI-compatible',
    url: 'https://api.openai.com/v1',
    needsModel: true,
    modelHint: 'e.g. gpt-4o-mini',
    keyHint: 'Your API key, if the server needs one',
    note: 'Works with any server that offers the OpenAI chat API (vLLM, llama.cpp server, OpenAI, and more).'
  }
}

export const AI_SERVER_ORDER: ApiPreset[] = ['koboldcpp', 'ollama', 'lmstudio', 'textgen', 'openrouter', 'openai-compatible']

/** Info for a saved preset; an unknown value (an older or newer settings file) counts as OpenAI-compatible. */
export function aiServer(preset: string): AiServerInfo {
  return AI_SERVERS[preset as ApiPreset] ?? AI_SERVERS['openai-compatible']
}

/** True when this server type cannot reply without a model name. */
export function needsModel(preset: string): boolean {
  return aiServer(preset).needsModel
}
