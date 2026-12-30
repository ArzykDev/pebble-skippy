// maxTokensField and effort are for openai.js. effort maps the start of a model id to the
// reasoning_effort it gets: GPT-6 Luna takes tools in Chat Completions only without reasoning,
// and Gemini Flash by default thinks for longer than a short answer needs.
const list = [
  {
    id: 'anthropic',
    name: 'Anthropic (Claude)',
    kind: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-opus-5-6',
    suggestions: [
      { id: 'claude-opus-5-6', note: 'smartest, costs the most' },
      { id: 'claude-sonnet-5-6', note: 'balanced' },
      { id: 'claude-haiku-5-5', note: 'fastest and cheapest' }
    ],
    keyUrl: 'https://platform.claude.com/settings/keys',
    canSearch: true,
    needsUrl: false
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    kind: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-haiku-5.5',
    suggestions: [
      { id: 'anthropic/claude-haiku-5.5', note: 'fast and cheap' },
      { id: 'anthropic/claude-sonnet-5.6', note: 'smarter' },
      { id: 'google/gemini-3.5-flash-lite', note: 'fast' },
      { id: 'openai/gpt-6-luna', note: 'cheap' }
    ],
    keyUrl: 'https://openrouter.ai/settings/keys',
    canSearch: true,
    needsUrl: false,
    maxTokensField: 'max_tokens',
    effort: {}
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    kind: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-3.5-flash-lite',
    suggestions: [
      { id: 'gemini-3.5-flash-lite', note: 'fastest, needs a key with billing' },
      { id: 'gemini-3.8-flash', note: 'smarter' }
    ],
    keyUrl: 'https://aistudio.google.com/apikey',
    canSearch: false,
    needsUrl: false,
    maxTokensField: 'max_tokens',
    effort: { 'gemini-3.8-flash': 'low' }
  },
  {
    id: 'openai',
    name: 'OpenAI',
    kind: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-6-luna',
    suggestions: [{ id: 'gpt-6-luna', note: 'fast and cheap' }],
    keyUrl: 'https://platform.openai.com/api-keys',
    canSearch: false,
    needsUrl: false,
    maxTokensField: 'max_completion_tokens',
    effort: { 'gpt-6-luna': 'none' }
  },
  {
    id: 'custom',
    name: 'Custom (OpenAI-compatible)',
    kind: 'openai',
    baseUrl: '',
    defaultModel: '',
    suggestions: [],
    keyUrl: '',
    canSearch: false,
    needsUrl: true,
    maxTokensField: 'max_tokens',
    effort: {}
  }
];

function get(id) {
  return list.find((provider) => provider.id === id);
}

module.exports = { list, get };
