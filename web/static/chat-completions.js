// Calls an LLM through the API that OpenRouter, LM Studio, Ollama and many others have in common

export class LLMError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

// fetchOptions and extra are what this one server needs on top of the usual.
// Returns { model, message }: the model that answered, and its message
export async function requestCompletion(baseUrl, { model, messages, tools, signal, fetchOptions = {}, extra = {} }) {
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    signal,
    ...fetchOptions,
    headers: { 'Content-Type': 'application/json', ...fetchOptions.headers },
    body: JSON.stringify({
      model,
      messages,
      tools: tools.map(({ name, description, inputSchema }) => ({ type: 'function', function: { name, description, parameters: inputSchema } })),
      ...extra
    })
  });
  const body = await response.json().catch(() => ({}));
  const choice = body.choices?.[0];
  const error = body.error ?? choice?.error;
  if (!response.ok || error || !choice) {
    throw new LLMError(error?.message ?? (typeof error === 'string' ? error : `The server answered with status ${response.status}.`), response.status);
  }
  return { model: body.model, message: choice.message };
}
