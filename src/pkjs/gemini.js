// Google's Interactions API. The OpenAI-compatible one has no Google Search for a conversation.
// https://aistudio.google.com/docs/interactions-overview
const { systemPrompt } = require('./agent');
const http = require('./http');

const headers = (config) => ({
  'Content-Type': 'application/json',
  'x-goog-api-key': config.key,
  'Api-Revision': '2026-05-20'
});

// What of the HTTP status a stream leaves out. https://aistudio.google.com/docs/api-errors
const STATUS = {
  invalid_request: 400, failed_precondition: 400, parameter_unknown: 400,
  authentication: 401, payment_required: 402, permission_denied: 403,
  rate_limit_exceeded: 429, quota_exceeded: 429, too_many_requests: 429
};
// What a stream may leave out of a step, but has to be there when it goes back.
const REQUIRED = { function_call: { arguments: {} }, google_search_call: { arguments: {} }, google_search_result: { result: [] } };
const BLOCKED = /^(safety|recitation|language|prohibited_content|spii|blocklist|content_blocked)$/;

// The reply from the events of a stream, as if it had come in one piece. The steps stay as they came,
// because Google wants them back like that: they carry signatures.
// https://aistudio.google.com/docs/streaming
function assembled(events) {
  const reply = { steps: [] };
  const inputs = [];
  events.forEach((event) => {
    // It has no event_type when the whole question was refused.
    if (event.error) reply.error = event.error;
    if (event.event_type === 'interaction.completed') reply.status = event.interaction.status;
    if (event.event_type === 'step.start') reply.steps[event.index] = Object.assign({}, REQUIRED[event.step.type], event.step);
    if (event.event_type !== 'step.delta') return;
    const { delta } = event;
    const step = reply.steps[event.index];
    if (delta.type === 'text' || delta.type === 'text_annotation_delta') {
      if (!step.content) step.content = [{ type: 'text', text: '' }];
      const part = step.content[step.content.length - 1];
      if (delta.type === 'text') part.text += delta.text;
      else part.annotations = (part.annotations || []).concat(delta.annotations || []);
    } else if (delta.type === 'thought_summary') step.summary = (step.summary || []).concat(delta.content || []);
    else if (delta.type === 'thought_signature') step.signature = delta.signature;
    else if (delta.type === 'arguments_delta') inputs[event.index] = (inputs[event.index] || '') + (delta.arguments || '');
    // A search comes whole.
    else if (delta.type === step.type) Object.assign(step, delta);
  });
  inputs.forEach((input, index) => {
    try {
      reply.steps[index].arguments = JSON.parse(input || '{}');
    } catch (error) {
      reply.steps[index].broken = true;
    }
  });
  return reply;
}

const stepsOf = (message) => message.steps ||
  [{ type: message.role === 'user' ? 'user_input' : 'model_output', content: [{ type: 'text', text: message.content }] }];

function send(config, conversation, tools, signal) {
  const definitions = tools.map((tool) => {
    // Gemini refuses the whole question over an object without properties.
    const none = !Object.keys(tool.schema.properties).length;
    return { type: 'function', name: tool.name, description: tool.description, parameters: none ? undefined : tool.schema };
  });
  if (config.search) definitions.push({ type: 'google_search' });
  const effort = Object.keys(config.provider.effort).find((start) => config.model.indexOf(start) === 0);
  const body = {
    model: config.model,
    input: conversation.messages.reduce((steps, message) => steps.concat(stepsOf(message)), []),
    // Otherwise Google keeps the conversation for weeks.
    store: false,
    // Android gives up after 10 s without a word.
    stream: true,
    generation_config: { max_output_tokens: 8000 }
  };
  if (conversation.system) body.system_instruction = conversation.system;
  if (definitions.length) body.tools = definitions;
  if (effort) body.generation_config.thinking_level = config.provider.effort[effort];

  return http.request({
    method: 'POST',
    url: `${config.baseUrl}/interactions`,
    headers: headers(config),
    body: JSON.stringify(body),
    timeout: config.timeout,
    signal: signal
  }).then((response) => {
    const reply = response.json || assembled(http.events(response.text));
    if (response.status !== 200 || !/^(completed|requires_action|incomplete)$/.test(reply.status)) {
      const code = (reply.error || {}).code;
      if (BLOCKED.test(code)) throw http.failure(7);
      const status = response.status === 200 ? STATUS[code] || 200 : response.status;
      throw Object.assign(http.refusedBy({ status: status, json: reply }, config.key), { status: status });
    }
    return reply.steps.filter(Boolean);
  });
}

// Only a key with billing may search, and Google says so just by refusing the question.
// https://aistudio.google.com/docs/pricing
function sendWithSearch(config, conversation, tools, signal) {
  return send(config, conversation, tools, signal).then((steps) => {
    if (config.search) {
      config.searched = true;
      config.searchRefused(false);
    }
    return steps;
  }, (error) => {
    if (!config.search || [400, 403, 429].indexOf(error.status) < 0) throw error;
    config.search = false;
    // The test on the settings page has none.
    if (conversation.system) conversation.system = systemPrompt(config);
    return send(config, conversation, tools, signal).then((steps) => {
      // A key that has just searched has only run into a limit.
      if (!config.searched) config.searchRefused(true);
      return steps;
    });
  });
}

// Same contract as anthropic.js.
function turn(config, conversation, tools, signal) {
  return sendWithSearch(config, conversation, tools, signal).then((steps) => {
    const isUnanswered = (step) => step.type === 'google_search_call' && !steps.some((other) => other.call_id === step.id);
    const calls = steps.filter((step) => step.type === 'function_call').map((step) => {
      const call = { id: step.id, name: step.name, args: step.arguments || {} };
      if (step.broken) call.error = 'The arguments were not valid JSON. Call the tool again with valid JSON.';
      delete step.broken;
      return call;
    });
    if (steps.length) conversation.messages.push({ role: 'assistant', steps: steps });
    const unanswered = steps.some(isUnanswered);
    const queries = steps.reduce((all, step) => all.concat((step.type === 'google_search_call' && step.arguments && step.arguments.queries) || []), []);
    if (calls.length) return { done: false, calls: calls, searching: unanswered, queries: queries };
    return {
      done: true,
      // Only what comes after the last search: before it the model says what it is about to do.
      text: steps.reduce((text, step) => {
        if (/^google_search_/.test(step.type)) return '';
        return step.type === 'model_output' ? text + (step.content || []).map((part) => part.text || '').join('') : text;
      }, ''),
      unfinished: unanswered,
      queries: queries
    };
  });
}

function addResults(conversation, results) {
  const { steps } = conversation.messages[conversation.messages.length - 1];
  conversation.messages.push({
    role: 'tool',
    steps: results.map((result) => ({
      type: 'function_result',
      call_id: result.id,
      name: steps.find((step) => step.id === result.id).name,
      result: [{ type: 'text', text: result.content }],
      is_error: !!result.isError
    }))
  });
}

function listModels(config) {
  return http.request({
    method: 'GET',
    url: `${config.baseUrl}/models?pageSize=1000`,
    headers: headers(config),
    timeout: config.timeout
  }).then((response) => {
    if (response.status !== 200 || !response.json || !Array.isArray(response.json.models)) throw http.refusedBy(response, config.key);
    return response.json.models
      .filter((model) => (model.supportedGenerationMethods || []).indexOf('generateContent') >= 0)
      .map((model) => {
        const id = String(model.name).replace(/^models\//, '');
        return { id: id, name: model.displayName || id };
      });
  });
}

module.exports = { turn, addResults, listModels };
