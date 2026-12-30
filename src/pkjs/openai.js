const { unmarked } = require('./citations');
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

// Adds a piece of a stream to what has come so far.
function join(whole, piece) {
  Object.keys(piece).forEach((name) => {
    const value = piece[name];
    if (value === null || value === undefined) return;
    if (Array.isArray(value)) whole[name] = (whole[name] || []).concat(value);
    else if (/^(content|reasoning|reasoning_content|refusal|arguments|text|summary)$/.test(name)) whole[name] = (whole[name] || '') + value;
    // Some servers repeat the id and the name of a call empty in the pieces that follow.
    else if (value !== '' || !whole[name]) whole[name] = value;
  });
  return whole;
}

// The reply from the chunks of a stream, as if it had come in one piece.
function assembled(chunks) {
  const reply = { choices: [] };
  const message = { role: 'assistant', content: null };
  const calls = [];
  const open = {};
  const details = [];
  chunks.forEach((chunk) => {
    if (chunk.error) reply.error = chunk.error;
    const choice = (chunk.choices || [])[0] || {};
    const delta = choice.delta || {};
    (delta.tool_calls || []).forEach((piece) => {
      const target = piece.function || {};
      const known = open[piece.index];
      // Some servers number every call 0, but each has its own id.
      if (!known || (target.name && piece.id && piece.id !== known.id)) {
        open[piece.index] = { type: 'function', function: { arguments: '' } };
        calls.push(open[piece.index]);
      }
      const call = open[piece.index];
      join(call.function, target);
      join(call, Object.assign({}, piece, { index: null, function: null }));
    });
    // OpenRouter's, which some models want back.
    (delta.reasoning_details || []).forEach((piece) => {
      const before = details[details.length - 1];
      const goesOn = before && before.type === piece.type && before.index === piece.index && piece.type !== 'reasoning.encrypted';
      if (goesOn) join(before, piece);
      else details.push(Object.assign({}, piece));
    });
    join(message, Object.assign({}, delta, { content: textOf(delta.content), tool_calls: null, reasoning_details: null }));
    if (choice.finish_reason) reply.choices = [{ finish_reason: choice.finish_reason, message: message }];
  });
  if (calls.length) message.tool_calls = calls;
  if (details.length) message.reasoning_details = details;
  message.content = message.content || null;
  return reply;
}

function parseCall(call) {
  const target = call.function || {};
  const parsed = { id: call.id, name: target.name };
  try {
    parsed.args = JSON.parse(target.arguments || '{}', (key, value) => (typeof value === 'string' ? unmarked(value) : value));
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
  // Android gives up after 10 s without a word.
  if (!conversation.streamOff) body.stream = true;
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
    // OpenAI streams some models only to verified organizations.
    if (response.status === 400 && body.stream && /stream/i.test(response.text)) {
      conversation.streamOff = true;
      return turn(config, conversation, tools, signal);
    }
    if (response.status === 400 && search) {
      // OpenRouter documents its search tool for another endpoint; go on without it.
      conversation.searchOff = true;
      return turn(config, conversation, tools, signal);
    }
    const reply = response.json || assembled(http.events(response.text));
    const choice = !reply.error && Array.isArray(reply.choices) && reply.choices[0];
    if (response.status !== 200 || !choice || !choice.message) throw http.refusedBy({ status: response.status, json: reply }, config.key);
    const message = choice.message;
    if (message.refusal || choice.finish_reason === 'content_filter') throw http.failure(7);
    const calls = message.tool_calls || [];
    const text = unmarked(textOf(message.content));
    // Kept as it came, but for the marks in its text, which the model would copy: some providers hide
    // fields in it that they want back. An empty message would be rejected when it is sent back.
    if (typeof message.content === 'string') message.content = text || null;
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
