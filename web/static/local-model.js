// Uses a model that runs on the visitor's own computer, in LM Studio, Ollama or anything else with the same API
import { requestCompletion } from './chat-completions.js?v=d9355fd';

const SETTINGS = 'localModel'; // in localStorage: { address, model }
export const DEFAULT_ADDRESS = 'http://localhost:1234'; // LM Studio's. Ollama's is http://localhost:11434

let server = null; // { address, models: [{ id, isLoaded, canSee }] }, once connected. canSee is undefined if we don't know.
let selected = null; // the id of a model

export const readSettings = () => JSON.parse(localStorage.getItem(SETTINGS)) ?? {};
const saveSettings = settings => localStorage.setItem(SETTINGS, JSON.stringify({ ...readSettings(), ...settings }));

export const isConnected = () => server !== null;
export const getModels = () => server.models;
export const getSelectedModel = () => server.models.find(({ id }) => id === selected);
export const disconnect = () => { server = null; };

export function selectModel(id) {
  selected = id;
  saveSettings({ model: id });
}

// Tells Chrome that the server is on this computer. Chrome then asks the visitor for permission, instead of blocking an http address on an https page.
function getFetchOptions(address) {
  const isThisComputer = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(address).hostname);
  return isThisComputer ? { targetAddressSpace: 'loopback' } : {};
}

async function getJSON(address, path) {
  const response = await fetch(address + path, getFetchOptions(address));
  if (!response.ok) throw new Error(`${address}${path} answered with status ${response.status}.`);
  return response.json();
}

export async function connect(typedAddress) {
  // People may copy the address with the API's path
  const address = typedAddress.trim().replace(/\/+$/, '').replace(/\/v1$/, '');
  if (!/^https?:\/\//.test(address) || !URL.canParse(address)) throw new Error(`The address has to be like ${DEFAULT_ADDRESS}.`);

  let ids;
  try {
    ids = (await getJSON(address, '/v1/models')).data?.map(({ id }) => id) ?? [];
  } catch (error) {
    // The browser doesn't say why a request failed
    if (error instanceof TypeError) throw new Error(`Couldn't reach ${address}. Is the server running, does it allow this website (see below), and did you allow the browser to reach it?`);
    throw error;
  }

  // Only LM Studio has this. It tells which models are loaded, and which can see pictures.
  const details = await getJSON(address, '/api/v1/models').then(({ models }) => new Map(models.map(model => [model.key, model])), () => new Map());
  const models = ids
    .filter(id => details.has(id) ? details.get(id).type === 'llm' : !id.includes('embed'))
    .map(id => ({ id, isLoaded: details.get(id)?.loaded_instances?.length > 0, canSee: details.get(id)?.capabilities?.vision }));
  if (models.length === 0) throw new Error(`The server at ${address} has no models yet. Download one there first.`);

  server = { address, models };
  selected = (models.find(({ id }) => id === readSettings().model) ?? models.find(({ isLoaded }) => isLoaded) ?? models[0]).id;
  saveSettings({ address });
}

export async function complete(request) {
  try {
    return await requestCompletion(`${server.address}/v1`, { ...request, model: selected, fetchOptions: getFetchOptions(server.address) });
  } catch (error) {
    if (error instanceof TypeError) throw new Error(`Lost the connection to ${server.address}. Is the server still running?`);
    throw error;
  }
}
