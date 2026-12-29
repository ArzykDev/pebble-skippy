const http = require('./http');

const FALLBACK_MODELS = /^claude-(opus-5|sonnet-5-5|sonnet-5-6|fable-5)/;
const NO_EFFORT_MODELS = /^claude-(haiku-4|sonnet-4-5)/;
const OLD_SEARCH_MODELS = /^claude-(haiku|opus)-4-5/;

const search = (model) => ({
  type: OLD_SEARCH_MODELS.test(model) ? 'web_search_20250305' : 'web_search_20260318',
  name: 'web_search',
  max_uses: 3
});

function headers(config) {
  return {
    'Content-Type': 'application/json',
    'x-api-key': config.key,
    'anthropic-version': '2026-10-21',
    'anthropic-dangerous-direct-browser-access': 'true'
  };
}

// One model call. Appends the reply to conversation.messages and resolves with either
// {done: true, text, unfinished} or {done: false, calls: [{id, name, args, error}], searching}.
// No calls means: just ask again.
function turn(config, conversation, tools, signal) {
  const requestHeaders = headers(config);
  const definitions = tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.schema
  }));
  if (config.search) definitions.push(search(config.model));
  const body = {
    model: config.model,
    max_tokens: 16000,
    cache_control: { type: 'ephemeral' },
    messages: conversation.messages
  };
  if (conversation.system) body.system = conversation.system;
  if (definitions.length) body.tools = definitions;
  if (conversation.container) body.container = conversation.container;
  if (!NO_EFFORT_MODELS.test(config.model)) body.output_config = { effort: 'low' };
  if (FALLBACK_MODELS.test(config.model)) {
    body.fallbacks = 'default';
    requestHeaders['anthropic-beta'] = 'server-side-fallback-2026-07-01';
  }

  return http.request({
    method: 'POST',
    url: `${config.baseUrl}/messages`,
    headers: requestHeaders,
    body: JSON.stringify(body),
    timeout: config.timeout,
    signal: signal
  }).then((response) => {
    const reply = response.json;
    if (response.status !== 200 || !reply || !Array.isArray(reply.content)) throw http.refusedBy(response, config.key);
    if (reply.stop_reason === 'refusal') throw http.failure(7);
    if (reply.container) conversation.container = reply.container.id;
    // An empty message would be rejected when it is sent back.
    if (reply.content.length) conversation.messages.push({ role: 'assistant', content: reply.content });
    if (reply.stop_reason === 'pause_turn') return { done: false, calls: [] };
    const calls = reply.content.filter((block) => block.type === 'tool_use');
    if (reply.stop_reason === 'tool_use') {
      return {
        done: false,
        calls: calls.map((block) => ({ id: block.id, name: block.name, args: block.input })),
        // A search asked for together with a call runs only after the results, and until then
        // nothing else may follow them.
        searching: reply.content.some((block) => block.type === 'server_tool_use' &&
          !reply.content.some((other) => other.tool_use_id === block.id))
      };
    }
    return {
      done: true,
      // Only what comes after the last search: before it the model says what it is about to do.
      text: reply.content.reduce((text, block) => {
        if (/^server_tool_use$|_tool_result$/.test(block.type)) return '';
        return block.type === 'text' ? text + block.text : text;
      }, ''),
      // Cut off by max_tokens inside a call that will never get its result.
      unfinished: calls.length > 0
    };
  });
}

function addResults(conversation, results) {
  conversation.messages.push({
    role: 'user',
    content: results.map((result) => {
      const block = { type: 'tool_result', tool_use_id: result.id, content: result.content };
      if (result.isError) block.is_error = true;
      return block;
    })
  });
}

function listModels(config) {
  return http.request({
    method: 'GET',
    url: `${config.baseUrl}/models?limit=100`,
    headers: headers(config),
    timeout: config.timeout
  }).then((response) => {
    if (response.status !== 200 || !response.json || !Array.isArray(response.json.data)) throw http.refusedBy(response, config.key);
    return response.json.data.map((model) => ({ id: model.id, name: model.display_name || model.id }));
  });
}

module.exports = { turn, addResults, listModels };
