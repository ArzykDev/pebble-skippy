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

const isUnanswered = (block, blocks) => block.type === 'server_tool_use' &&
  !blocks.some((other) => other.tool_use_id === block.id);

// The reply from the events of a stream, as if it had come in one piece.
// https://platform.claude.com/docs/en/build-with-claude/streaming
function assembled(events) {
  let reply = {};
  const inputs = [];
  events.forEach((event) => {
    const delta = event.delta || {};
    if (event.type === 'message_start') reply = event.message;
    if (event.type === 'error') reply.error = event.error;
    if (event.type === 'content_block_start') reply.content[event.index] = event.content_block;
    if (event.type === 'message_delta') Object.assign(reply, delta, { container: delta.container || reply.container });
    if (event.type !== 'content_block_delta') return;
    const block = reply.content[event.index];
    if (delta.type === 'text_delta') block.text += delta.text;
    if (delta.type === 'thinking_delta') block.thinking += delta.thinking;
    if (delta.type === 'signature_delta') block.signature = delta.signature;
    if (delta.type === 'citations_delta') block.citations = (block.citations || []).concat(delta.citation);
    if (delta.type === 'input_json_delta') inputs[event.index] = (inputs[event.index] || '') + delta.partial_json;
  });
  inputs.forEach((input, index) => {
    try {
      reply.content[index].input = JSON.parse(input);
    } catch (error) {
      // Empty, or cut off by max_tokens, and then nothing runs.
    }
  });
  // An empty text may not be sent back. Nor may all of what a model left when another one took over.
  // https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/server-side-fallback/responses
  const content = reply.content || [];
  const handover = content.map((block) => block.type).lastIndexOf('fallback');
  reply.content = content.filter((block, index) => (block.type !== 'text' || block.text) && (index >= handover ||
    !(/^(tool_use|(redacted_)?thinking|connector_text)$/.test(block.type) || isUnanswered(block, content))));
  return reply;
}

// One model call. Appends the reply to conversation.messages and resolves with either
// {done: true, text, unfinished} or {done: false, calls: [{id, name, args, error}], searching}.
// No calls means: just ask again. Either may have `queries`, searches to show with the answer.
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
    // Android gives up after 10 s without a word.
    stream: true,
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
    const reply = response.json || assembled(http.events(response.text));
    if (response.status !== 200 || !Array.isArray(reply.content) || !reply.stop_reason) {
      throw http.refusedBy({ status: response.status, json: reply }, config.key);
    }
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
        searching: reply.content.some((block) => isUnanswered(block, reply.content))
      };
    }
    return {
      done: true,
      // Only what comes after the last search: before it the model says what it is about to do.
      text: reply.content.reduce((text, block) => {
        if (/^server_tool_use$|_tool_result$/.test(block.type)) return '';
        return block.type === 'text' ? text + block.text : text;
      }, ''),
      // Cut off by max_tokens inside a call or a search that will never get its result.
      unfinished: calls.length > 0 || reply.content.some((block) => isUnanswered(block, reply.content))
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
