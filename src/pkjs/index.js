const agent = require('./agent');
const http = require('./http');
const link = require('./link');
const mcp = require('./mcp');
const pins = require('./pins');
const settings = require('./settings');

let running = null;

function sendSettings() {
  link.send(settings.message());
}

function stopRunning() {
  if (!running) return;
  running.cancel(new Error('cancelled'));
  running = null;
}

function sendError(seq, error) {
  link.send({ OP: link.OP.ERROR, SEQ: seq, KIND: error.kind || 5, TEXT: error.message || '' });
}

function onAsk(payload) {
  stopRunning();
  const seq = payload.SEQ;
  try {
    const config = settings.config();
    if (!config.ready) throw http.failure(1);
    const run = agent.ask({ seq: seq, text: payload.TEXT, clocks: payload.CLOCKS, hours12: !!payload.HOURS12 }, config, link.send);
    running = run;
    run.done.then(() => {
      if (running === run) running = null;
    }, (error) => {
      // A cancelled question is no longer the running one, and nobody waits for its error.
      if (running !== run) return;
      running = null;
      sendError(seq, error);
    });
  } catch (error) {
    sendError(seq, error);
  }
}

Pebble.addEventListener('ready', () => {
  sendSettings();
  settings.follow(sendSettings);
  mcp.refresh();
});

Pebble.addEventListener('appmessage', (event) => {
  const payload = event.payload;
  if (payload.OP === link.OP.ASK) onAsk(payload);
  else if (payload.OP === link.OP.CLOCKS) pins.sync(payload.CLOCKS);
  else if (!running || payload.SEQ !== running.seq) return;
  else if (payload.OP === link.OP.CANCEL) stopRunning();
  else if (payload.OP === link.OP.CLOCK_RESULT) running.clockResult(payload.KIND);
  else if (payload.OP === link.OP.CONFIRM_RESULT) running.confirmResult(payload.ID, payload.KIND === 1);
});

Pebble.addEventListener('configmessage', (event) => {
  settings.handle(event.data, sendSettings).then((reply) => event.respond(reply));
});
