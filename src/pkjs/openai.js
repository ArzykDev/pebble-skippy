const http = require('./http');

const SEARCH = { type: 'openrouter:web_search', parameters: { max_results: 3 } };

function headers(config) {
  const out = { 'Content-Type': 'application/json' };
  if (config.key) out.Authorization = `Bearer ${config.key}`;
  return out;
}

function textOf(content) {
  if (Array.isArray(content)) return content.map((part) => part.text || '').join('');
  return content || '';
}

function parseCall(call) {
  const target = call.function || {};
  const parsed = { id: call.id, name: target.name };
  try {
    parsed.args = JSON.parse(target.arguments || '{}');
  } catch (error) {
    parsed.error = 'The arguments were not valid JSON. Call the tool again with valid JSON.';
  }
  return parsed;
}

// Same contract as anthropic.js.
function turn(config, conversation, tools, signal) {
  const provider = config.provider;
  const search = config.search && !conversation.searchOff;
  const definitions = tools.map((tool) => {
    // Gemini refuses the whole question over an object without properties.
    const none = provider.id === 'gemini' && !Object.keys(tool.schema.properties).length;
    return { type: 'function', function: { name: tool.name, description: tool.description, parameters: none ? undefined : tool.schema } };
  });
  if (search) definitions.push(SEARCH);
  const system = conversation.system ? [{ role: 'system', content: conversation.system }] : [];
  const body = {
    model: config.model,
    messages: system.concat(conversation.messages),
    [provider.maxTokensField]: 8000
  };
  if (definitions.length) body.tools = definitions;
  const effort = Object.keys(provider.effort).find((start) => config.model.indexOf(start) === 0);
  if (effort) body.reasoning_effort = provider.effort[effort];

  return http.request({
    method: 'POST',
    url: `${config.baseUrl}/chat/completions`,
    headers: headers(config),
    body: JSON.stringify(body),
    timeout: config.timeout,
    signal: signal
  }).then((response) => {
    if (response.status === 400 && search) {
      // OpenRouter documents its search tool for another endpoint; go on without it.
      conversation.searchOff = true;
      return turn(config, conversation, tools, signal);
    }
    const reply = response.json;
    const choice = reply && !reply.error && Array.isArray(reply.choices) && reply.choices[0];
    if (response.status !== 200 || !choice || !choice.message) throw http.refusedBy(response, config.key);
    const message = choice.message;
    if (message.refusal || choice.finish_reason === 'content_filter') throw http.failure(7);
    const calls = message.tool_calls || [];
    const text = textOf(message.content);
    // Kept as it came: some providers hide fields in it that they want back. An empty message
    // would be rejected when it is sent back.
    if (calls.length || text) conversation.messages.push(message);
    if (calls.length) return { done: false, calls: calls.map(parseCall) };
    return { done: true, text: text };
  });
}

function addResults(conversation, results) {
  results.forEach((result) => {
    conversation.messages.push({
      role: 'tool',
      tool_call_id: result.id,
      content: result.isError ? `Error: ${result.content}` : result.content
    });
  });
}

function listModels(config) {
  return http.request({
    method: 'GET',
    url: `${config.baseUrl}/models`,
    headers: headers(config),
    timeout: config.timeout
  }).then((response) => {
    if (response.status !== 200 || !response.json || !Array.isArray(response.json.data)) throw http.refusedBy(response, config.key);
    return response.json.data
      // Only OpenRouter says what its models can do. Its batch variants answer hours later.
      .filter((model) => !model.supported_parameters ||
        (model.supported_parameters.indexOf('tools') >= 0 && !/:batch$/.test(model.id)))
      .map((model) => {
        const id = String(model.id).replace(/^models\//, '');
        return { id: id, name: model.name || model.display_name || id };
      });
  });
}

module.exports = { turn, addResults, listModels };
