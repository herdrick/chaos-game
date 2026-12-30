// Calls an LLM through the API that OpenRouter, LM Studio, Ollama and many others have in common

export class LLMError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

// fetchOptions and extra are what this one server needs on top of the usual.
// onProgress is optional: it gets the text of the answer or the thinking so far, each time that there is more.
// Returns { model, message, isCutOff, tokens }: the model that answered, its message, whether it ran out of room, and how many tokens it all took
export async function requestCompletion(baseUrl, { model, messages, tools, signal, onProgress, fetchOptions = {}, extra = {} }) {
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    signal,
    ...fetchOptions,
    headers: { 'Content-Type': 'application/json', ...fetchOptions.headers },
    body: JSON.stringify({
      model,
      messages,
      tools: tools.map(({ name, description, inputSchema }) => ({ type: 'function', function: { name, description, parameters: inputSchema } })),
      ...(onProgress && { stream: true, stream_options: { include_usage: true } }),
      ...extra
    })
  });
  const isStream = response.headers.get('Content-Type')?.includes('text/event-stream');
  const body = isStream ? await readStream(response, onProgress) : await response.json().catch(() => ({}));
  const choice = body.choices?.[0];
  const error = body.error ?? choice?.error;
  if (!response.ok || error || !choice) {
    throw new LLMError(error?.message ?? (typeof error === 'string' ? error : `The server answered with status ${response.status}.`), response.status);
  }
  return { model: body.model, message: choice.message, isCutOff: choice.finish_reason === 'length', tokens: body.usage?.total_tokens };
}

// Puts the pieces of a streamed answer together, into what the server would have sent without streaming. Leaves out the thinking.
async function readStream(response, onProgress) {
  const message = { role: 'assistant', content: '' };
  const body = { choices: [{ message }] };
  let thinking = '';

  function readEvent(data) {
    if (data.error) body.error = data.error;
    if (data.model) body.model = data.model;
    if (data.usage) body.usage = data.usage;
    const [{ delta = {}, finish_reason } = {}] = data.choices ?? [];
    if (finish_reason) body.choices[0].finish_reason = finish_reason;
    message.content += delta.content ?? '';
    thinking += delta.reasoning_content ?? delta.reasoning ?? '';
    for (const { index = 0, id, function: { name, arguments: argumentsText = '' } = {} } of delta.tool_calls ?? []) {
      message.tool_calls ??= [];
      const call = message.tool_calls[index] ??= { id, type: 'function', function: { name, arguments: '' } };
      call.function.arguments += argumentsText;
    }
    onProgress(message.content || thinking);
  }

  let rest = '';
  for await (const text of readChunks(response.body.pipeThrough(new TextDecoderStream()))) {
    const lines = (rest + text).split('\n');
    rest = lines.pop();
    for (const line of lines) {
      const data = line.match(/^data:\s*(\{.*)/)?.[1];
      if (data) readEvent(JSON.parse(data));
    }
  }
  return body;
}

// Safari can't loop over a stream directly
async function* readChunks(stream) {
  const reader = stream.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) return;
    yield value;
  }
}
