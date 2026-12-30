// Signing in to OpenRouter, and calling LLMs through it. The visitor pays, from their own OpenRouter credit, so there is no backend and no key of ours.
// https://openrouter.ai/docs/guides/overview/auth/oauth

const KEY = 'openRouterKey';
const SIGN_IN = 'openRouterSignIn';

// The key is kept until this tab is closed
export const isSignedIn = () => sessionStorage.getItem(KEY) !== null;
export const signOut = () => sessionStorage.removeItem(KEY);

const toBase64Url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

// Leaves the page. returnUrl is where to be after signing in, and note is anything to remember until then.
export async function signIn(returnUrl, note) {
  const verifier = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  sessionStorage.setItem(SIGN_IN, JSON.stringify({ verifier, returnUrl, note }));
  location.href = 'https://openrouter.ai/auth?' + new URLSearchParams({
    callback_url: location.origin + location.pathname,
    code_challenge: challenge,
    code_challenge_method: 'S256'
  });
}

// Call this first when the page loads, because OpenRouter's code is in the same URL parameter as a share link's code.
// If the visitor comes back from signing in, this puts the URL back as it was, and returns { note, finished }. Otherwise it returns null.
export function returnFromSignIn() {
  const signInText = sessionStorage.getItem(SIGN_IN);
  if (signInText === null) return null;
  sessionStorage.removeItem(SIGN_IN);

  const { verifier, returnUrl, note } = JSON.parse(signInText);
  const code = new URLSearchParams(location.search).get('code');
  if (code !== null && isShareCode(code)) return null; // they didn't sign in, but opened a share link
  history.replaceState(null, '', returnUrl);
  const finished = code === null ? Promise.reject(new Error('You are not signed in to OpenRouter yet.')) : getKey(code, verifier);
  finished.catch(() => {}); // whoever uses it shows the error
  return { note, finished };
}

function isShareCode(code) {
  try {
    return typeof JSON.parse(atob(code)) === 'object';
  } catch {
    return false;
  }
}

async function getKey(code, verifier) {
  const response = await fetch('https://openrouter.ai/api/v1/auth/keys', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' })
  });
  const { key, error } = await response.json().catch(() => ({}));
  if (!key) throw new Error(`Signing in to OpenRouter failed: ${error?.message ?? error ?? response.status}`);
  sessionStorage.setItem(KEY, key);
}

// Returns { model, message }: the model that answered, and its message
export async function complete({ model, messages, tools, signal }) {
  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    signal,
    headers: {
      'Authorization': `Bearer ${sessionStorage.getItem(KEY)}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': location.origin + location.pathname,
      'X-Title': 'Interactive Chaos Game'
    },
    body: JSON.stringify({
      model,
      messages,
      tools: tools.map(({ name, description, inputSchema }) => ({ type: 'function', function: { name, description, parameters: inputSchema } })),
      max_tokens: 16000, // without this, OpenRouter refuses if the visitor's credit doesn't cover the longest answer the model could give
      ...(model.includes('anthropic/') && { cache_control: { type: 'ephemeral' } }) // the others do this by themselves
    })
  });
  const body = await response.json().catch(() => ({}));
  const choice = body.choices?.[0];
  const error = body.error ?? choice?.error;
  if (response.status === 401) {
    signOut();
    throw new Error('OpenRouter no longer accepts this sign-in. Please sign in again.');
  }
  if (response.status === 402) {
    throw new Error(`Your OpenRouter account doesn't have enough credit. You can add some at https://openrouter.ai/settings/credits (${error?.message ?? 402})`);
  }
  if (!response.ok || error || !choice) throw new Error(`OpenRouter: ${error?.message ?? response.status}`);
  return { model: body.model, message: choice.message };
}
