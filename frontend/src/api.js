// All server calls go through here. URLs are relative ('api/...'), so they resolve
// under whatever path the page was served from (/deepr/ in production, / locally).

const GENERIC_ERROR = 'Something went wrong. Please try again.';

async function errorMessage(response) {
  try {
    const data = await response.json();
    if (data && typeof data.message === 'string' && data.message) return data.message;
  } catch {
    // not JSON
  }
  if (response.status === 429) return 'Too many runs right now. Please wait a few minutes and try again.';
  if (response.status === 502 || response.status === 504) return 'The server could not be reached. Please try again.';
  return `${GENERIC_ERROR} (HTTP ${response.status})`;
}

let configPromise = null;

/** GET api/config once per page load: models, defaults, limits, configured. */
export function loadConfig() {
  if (!configPromise) {
    configPromise = fetch('api/config', { headers: { Accept: 'application/json' } })
      .then(async (response) => {
        if (!response.ok) throw new Error(await errorMessage(response));
        return response.json();
      })
      .catch((err) => {
        configPromise = null; // allow a retry on the next call
        throw err;
      });
  }
  return configPromise;
}

/** Friendly name for a model id, given the loaded config. */
export function modelName(config, id) {
  return config?.models?.find((m) => m.id === id)?.name ?? id;
}

/**
 * POST a run and read its SSE stream. onEvent(event) is called for every data event.
 * Resolves with the final "complete" event; rejects with an Error whose message is
 * readable for: non-200 replies, an "error" event, a dropped connection, or a stream
 * that ends without finishing.
 */
export async function streamRun(path, body, onEvent, { signal } = {}) {
  let response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new Error('Could not reach the server. Check your connection and try again.');
  }
  if (!response.ok) throw new Error(await errorMessage(response));
  if (!response.body) throw new Error(GENERIC_ERROR);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let dataLines = [];

  const dispatch = () => {
    if (!dataLines.length) return null;
    const text = dataLines.join('\n');
    dataLines = [];
    let event;
    try {
      event = JSON.parse(text);
    } catch {
      return null;
    }
    if (event.type === 'error') {
      throw new Error(event.message || GENERIC_ERROR);
    }
    onEvent(event);
    return event.type === 'complete' ? event : null;
  };

  const handleLine = (line) => {
    if (line === '') return dispatch();
    if (line.startsWith(':')) return null; // heartbeat / comment
    if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
    return null;
  };

  try {
    for (;;) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        throw new Error('The connection to the server was lost before the run finished. Please try again.');
      }
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const done = handleLine(line);
        if (done) return done;
      }
    }
    buffer += decoder.decode();
    if (buffer) handleLine(buffer);
    const done = handleLine('');
    if (done) return done;
  } finally {
    reader.cancel().catch(() => {});
  }
  throw new Error('The server ended the run without a result. Please try again.');
}
