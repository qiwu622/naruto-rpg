import { eventBus } from './event-bus.js';
import { isNativeAndroidApp, isTavernRuntime, resolveTavernBridge } from './runtime-platform.js';
import { fetchAI } from './native-ai-fetch.js';
import { applyDeepSeekRequest, isDeepSeekMode, prepareDeepSeekMessages, DEEPSEEK_MODEL } from './deepseek-mode.js';

export const isTavernEnv = isTavernRuntime();
// 浏览器版默认可使用同源代理；酒馆 iframe 没有本项目服务端，必须直连酒馆桥接 API。
const USE_PROXY = typeof location !== 'undefined' && !isTavernEnv && !isNativeAndroidApp();

function hasNonEmptyMessageContent(content) {
  if (typeof content === 'string') return content.trim().length > 0;
  if (Array.isArray(content)) {
    return content.some(part => {
      if (typeof part === 'string') return part.trim().length > 0;
      if (part && typeof part === 'object') {
        if (part.type === 'text' && typeof part.text === 'string') return part.text.trim().length > 0;
        return true;
      }
      return false;
    });
  }
  return content != null && typeof content === 'object';
}

export function normalizeOpenAIMessageOrder(messages = []) {
  const systemParts = [];
  const turns = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || typeof message !== 'object') continue;
    if (message.role !== 'system') {
      const hasToolCalls = Array.isArray(message.tool_calls) && message.tool_calls.length > 0;
      if (!hasNonEmptyMessageContent(message.content) && !hasToolCalls) continue;
      turns.push(message);
      continue;
    }
    const content = typeof message.content === 'string'
      ? message.content
      : JSON.stringify(message.content ?? '');
    if (content.trim()) systemParts.push(content);
  }
  return systemParts.length
    ? [{ role: 'system', content: systemParts.join('\n\n') }, ...turns]
    : turns;
}

function withLocalProtocol(value) {
  const raw = String(value || '').trim();
  if (!raw || /^[a-z][a-z\d+.-]*:\/\//i.test(raw)) return raw;
  if (/^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|\[?::1\]?)(?::|\/|$)/i.test(raw)) {
    return `http://${raw}`;
  }
  return raw;
}

function isPrivateIpv4(hostname) {
  const parts = hostname.split('.').map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  return parts[0] === 10
    || parts[0] === 127
    || (parts[0] === 169 && parts[1] === 254)
    || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
    || (parts[0] === 192 && parts[1] === 168)
    || parts.every(part => part === 0);
}

export function isLocalNetworkApiUrl(value) {
  let parsed;
  try { parsed = new URL(withLocalProtocol(value)); } catch { return false; }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) return true;
  if (hostname === 'host.docker.internal' || hostname === 'gateway.docker.internal') return true;
  if (hostname === '::1' || hostname.startsWith('fe80:') || /^f[cd][0-9a-f]:/.test(hostname)) return true;
  const mapped = hostname.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  return isPrivateIpv4(mapped?.[1] || hostname);
}

export const DEFAULT_VERTEX_API_URL = 'https://aiplatform.googleapis.com/v1/publishers/google';
export const DEFAULT_GEMINI_STUDIO_API_URL = 'https://generativelanguage.googleapis.com/v1beta';

export const VERTEX_REGIONS = Object.freeze([
  'global',
  'us-central1',
  'us-east1',
  'us-east4',
  'us-east5',
  'us-west1',
  'europe-west1',
  'europe-west4',
  'asia-northeast1',
  'asia-southeast1'
]);

export function parseVertexServiceAccount(raw) {
  const text = String(raw || '').trim();
  if (!text.startsWith('{')) return null;
  let parsed;
  try { parsed = JSON.parse(text); } catch { return null; }
  const clientEmail = String(parsed?.client_email || '').trim();
  const privateKey = String(parsed?.private_key || '').trim();
  if (!clientEmail || !privateKey || !privateKey.includes('PRIVATE KEY')) return null;
  return {
    clientEmail,
    projectId: String(parsed?.project_id || '').trim(),
    rawJson: JSON.stringify(parsed)
  };
}

export function encodeVertexServiceAccountHeader(raw) {
  const sa = parseVertexServiceAccount(raw);
  const compact = sa ? sa.rawJson : String(raw || '').trim();
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(compact, 'utf8').toString('base64');
  }
  const bytes = new TextEncoder().encode(compact);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

export function buildVertexOfficialBaseUrl(region = 'global', projectId = '', { isFull = false } = {}) {
  const cleanRegion = String(region || 'global').trim() || 'global';
  const cleanProject = String(projectId || '').trim();
  const host = cleanRegion === 'global'
    ? 'https://aiplatform.googleapis.com'
    : `https://${cleanRegion}-aiplatform.googleapis.com`;
  if (cleanProject) {
    const projectHost = isFull ? host : 'https://aiplatform.googleapis.com';
    return `${projectHost}/v1/projects/${encodeURIComponent(cleanProject)}/locations/${encodeURIComponent(cleanRegion)}/publishers/google`;
  }
  return `${host}/v1/publishers/google`;
}

export function parseVertexUrlSettings(apiUrl = '', apiKey = '') {
  const sa = parseVertexServiceAccount(apiKey);
  const raw = String(apiUrl || '').trim();
  if (!raw) {
    return sa
      ? { mode: 'full', region: 'global', projectId: sa.projectId }
      : { mode: 'express', region: 'global', projectId: '' };
  }
  let parsed;
  try { parsed = new URL(raw); } catch {
    return sa
      ? { mode: 'full', region: 'global', projectId: sa.projectId }
      : { mode: 'proxy', region: 'global', projectId: '' };
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'generativelanguage.googleapis.com') {
    return { mode: 'studio', region: 'global', projectId: '' };
  }
  if (host === 'aiplatform.googleapis.com' || host.endsWith('-aiplatform.googleapis.com')) {
    const projectMatch = parsed.pathname.match(/\/projects\/([^/]+)\/locations\/([^/]+)/i);
    if (projectMatch) {
      return {
        mode: sa ? 'full' : 'express',
        projectId: decodeURIComponent(projectMatch[1]),
        region: decodeURIComponent(projectMatch[2])
      };
    }
    const regionMatch = host.match(/^(.+)-aiplatform\.googleapis\.com$/i);
    return {
      mode: sa ? 'full' : 'express',
      region: regionMatch ? regionMatch[1] : 'global',
      projectId: sa?.projectId || ''
    };
  }
  return sa
    ? { mode: 'full', region: 'global', projectId: sa.projectId }
    : { mode: 'proxy', region: 'global', projectId: '' };
}

export const DEFAULT_VERTEX_MODELS = Object.freeze([
  'gemini-4-carbon',
  'gemini-4-argon',
  'gemini-4-neon',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-pro-preview',
  'gemini-3.1-flash-lite',
  'gemini-3-pro-preview',
  'gemini-3-flash-preview',
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
  'gemini-2.0-flash-001',
  'gemini-2.0-flash-lite-001'
]);

// 与 SillyTavern (src/constants.js) 对齐的安全阈值配置
const GEMINI_SAFETY_SETTINGS = Object.freeze([
  { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'OFF' },
  { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'OFF' },
  { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'OFF' },
  { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'OFF' },
  { category: 'HARM_CATEGORY_CIVIC_INTEGRITY', threshold: 'OFF' }
]);

const VERTEX_EXTRA_SAFETY_SETTINGS = Object.freeze([
  { category: 'HARM_CATEGORY_IMAGE_HATE', threshold: 'OFF' },
  { category: 'HARM_CATEGORY_IMAGE_DANGEROUS_CONTENT', threshold: 'OFF' },
  { category: 'HARM_CATEGORY_IMAGE_HARASSMENT', threshold: 'OFF' },
  { category: 'HARM_CATEGORY_IMAGE_SEXUALLY_EXPLICIT', threshold: 'OFF' },
  { category: 'HARM_CATEGORY_JAILBREAK', threshold: 'OFF' }
]);

function isGoogleOfficialHost(url) {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return hostname === 'googleapis.com' || hostname.endsWith('.googleapis.com');
  } catch {
    return false;
  }
}

function isGeminiStudioHost(url) {
  try {
    return new URL(url).hostname.toLowerCase() === 'generativelanguage.googleapis.com';
  } catch {
    return false;
  }
}

function isVertexAiPlatformHost(url) {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return hostname === 'aiplatform.googleapis.com' || hostname.endsWith('-aiplatform.googleapis.com');
  } catch {
    return false;
  }
}

export function normalizeVertexModelId(model) {
  return String(model || '').trim().replace(/^(?:publishers\/google\/)?models\//i, '');
}

/**
 * 与 SillyTavern Vertex AI 完全对齐的鉴权方式选择：
 * - Service Account JSON（酒馆 Full Version）-> vertex-sa-json（服务端签 RS256 JWT 换 OAuth2 Token）
 * - ya29. OAuth Access Token -> Authorization: Bearer
 * - Google 官方域名（aiplatform.googleapis.com / generativelanguage.googleapis.com）-> query:key（URL ?key=...，与酒馆 Express / AI Studio 一致）
 * - 第三方 Vertex 反代站（酒馆 reverse_proxy 模式）-> Authorization: Bearer
 */
export function resolveVertexKeyHeader(apiKey, apiUrl = '') {
  if (parseVertexServiceAccount(apiKey)) return 'vertex-sa-json';
  const key = String(apiKey || '').trim();
  if (/^ya29\./.test(key)) return 'Authorization';
  const target = String(apiUrl || '').trim();
  if (!target || isGoogleOfficialHost(target)) return 'query:key';
  return 'Authorization';
}

function formatVertexProxyKeyValue(apiKey, keyHeader) {
  if (keyHeader === 'vertex-sa-json') return encodeVertexServiceAccountHeader(apiKey);
  return apiKey || '';
}

/**
 * 与 SillyTavern Vertex AI 对齐的模型基础路径解析：
 * - 裸域名或反代前缀（如 https://proxy.example.com 或 https://proxy.example.com/vertex）
 *   自动补全 /v1/publishers/google（与酒馆 reverse_proxy 路由完全一致）
 * - 以 /v1 结尾但未含 /publishers/ 的路径自动补全 /publishers/google
 * - 已含 /publishers/（官方 Express / Regional）或以 /v1beta / /v1alpha 结尾（Gemini Studio / 中转）保持原样
 */
export function resolveVertexModelsBaseUrl(baseUrl) {
  const normalized = normalizeApiBaseUrl(baseUrl || DEFAULT_VERTEX_API_URL, 'vertex') || DEFAULT_VERTEX_API_URL;
  let parsed;
  try { parsed = new URL(normalized); } catch { return normalized; }

  const pathname = parsed.pathname.replace(/\/+$/, '');
  const lowerPath = pathname.toLowerCase();
  if (/\/publishers\/[^/]+$/i.test(pathname) || /\/v1(?:beta|alpha)\d*$/i.test(lowerPath)) {
    return normalized;
  }
  if (isGeminiStudioHost(normalized)) {
    parsed.pathname = pathname ? `${pathname}/v1beta` : '/v1beta';
    return parsed.toString().replace(/\/$/, '');
  }
  if (lowerPath.endsWith('/v1')) {
    parsed.pathname = `${pathname}/publishers/google`;
    return parsed.toString().replace(/\/$/, '');
  }
  parsed.pathname = `${pathname}/v1/publishers/google`;
  return parsed.toString().replace(/\/$/, '');
}

export function buildVertexEndpointUrl(baseUrl, model, stream = false, apiKey = '') {
  let effectiveBase = baseUrl || DEFAULT_VERTEX_API_URL;
  const sa = parseVertexServiceAccount(apiKey);
  if (sa && sa.projectId && isVertexAiPlatformHost(effectiveBase) && !/\/projects\//i.test(effectiveBase)) {
    const { region } = parseVertexUrlSettings(effectiveBase, apiKey);
    effectiveBase = buildVertexOfficialBaseUrl(region || 'global', sa.projectId, { isFull: true });
  }
  const modelsBase = resolveVertexModelsBaseUrl(effectiveBase);
  const cleanModel = normalizeVertexModelId(model);
  if (!cleanModel) {
    throw new Error('Vertex 模型名称不能为空');
  }
  const encodedModel = encodeURIComponent(cleanModel);
  return stream
    ? `${modelsBase}/models/${encodedModel}:streamGenerateContent?alt=sse`
    : `${modelsBase}/models/${encodedModel}:generateContent`;
}

export function normalizeApiBaseUrl(value, backend = 'openai') {
  const raw = withLocalProtocol(value);
  if (!raw) return '';
  let parsed;
  try { parsed = new URL(raw); } catch { return raw.replace(/\/+$/, ''); }

  parsed.search = '';
  parsed.hash = '';
  let pathname = parsed.pathname.replace(/\/+$/, '');
  if (backend === 'vertex') {
    pathname = pathname
      .replace(/\/models\/[^/]+:(?:stream)?generateContent$/i, '')
      .replace(/\/models$/i, '')
      .replace(/\/+$/, '');
  } else {
    const endpointSuffixes = backend === 'claude'
      ? ['/messages', '/models']
      : ['/chat/completions', '/models'];
    for (const suffix of endpointSuffixes) {
      if (pathname.toLowerCase().endsWith(suffix)) {
        pathname = pathname.slice(0, -suffix.length).replace(/\/+$/, '');
        break;
      }
    }
  }
  if (backend !== 'claude' && backend !== 'vertex' && isLocalNetworkApiUrl(parsed.href) && (!pathname || pathname === '/')) {
    pathname = '/v1';
  }
  parsed.pathname = pathname || '/';
  return parsed.toString().replace(/\/$/, '');
}

function wrapLocalNetworkError(targetUrl, error) {
  const parsed = new URL(withLocalProtocol(targetUrl));
  const wrapped = new Error(
    `无法连接本地模型服务 ${parsed.origin}。请确认服务和端口已启动，并允许当前网页跨域访问（CORS/OLLAMA_ORIGINS）；HTTPS 页面还需允许访问本地网络。`
  );
  wrapped.cause = error;
  return wrapped;
}

function createRequestAbortScope(parentSignal) {
  const controller = new AbortController();
  const abortFromParent = () => {
    if (controller.signal.aborted) return;
    controller.abort(parentSignal?.reason);
  };

  if (parentSignal?.aborted) abortFromParent();
  else parentSignal?.addEventListener('abort', abortFromParent, { once: true });

  return {
    signal: controller.signal,
    dispose() {
      parentSignal?.removeEventListener('abort', abortFromParent);
    }
  };
}

function resolveProxyPurpose(options = {}) {
  return options.timeout === 0 ? 'agent' : 'generic';
}

function applyOptionalMaxTokens(body, options = {}, fallback = 4096) {
  // Agent calls pass 0 so OpenAI-compatible providers apply their model limit.
  if (options.max_tokens !== 0) body.max_tokens = options.max_tokens ?? fallback;
  return body;
}

function resolveRequiredMaxTokens(options = {}, fallback = 4096) {
  const requested = Number(options.max_tokens);
  return Number.isFinite(requested) && requested > 0 ? requested : fallback;
}

function createCancelledError(reason) {
  const error = new Error(reason instanceof Error ? reason.message : 'AI request cancelled');
  error.name = 'AbortError';
  error.isCancelled = true;
  if (reason instanceof Error) error.cause = reason;
  return error;
}

function normalizeAbortError(error, signal) {
  const normalized = createCancelledError(signal?.reason || error);
  if (normalized !== error && error instanceof Error) normalized.cause = error;
  return normalized;
}

function waitWithAbort(delayMs, signal) {
  if (signal?.aborted) return Promise.reject(createCancelledError(signal.reason));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(createCancelledError(signal?.reason));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function extractSseData(frame) {
  const dataLines = [];
  for (let line of String(frame || '').split(/\r\n|\r|\n/)) {
    line = line.replace(/^\uFEFF/, '');
    if (line === 'data') {
      dataLines.push('');
      continue;
    }
    if (!line.startsWith('data:')) continue;
    let value = line.slice(5);
    if (value.startsWith(' ')) value = value.slice(1);
    dataLines.push(value);
  }
  return dataLines.length ? dataLines.join('\n') : null;
}

const STREAM_COMPLETE = Symbol('stream-complete');

/**
 * 增量读取一个可能是 SSE、也可能是普通 JSON 的响应体。
 * 返回原始文本用于非流式兼容回退，同时在完整 SSE 事件到达时立即回调。
 */
async function consumeStreamingBody(body, onData, signal) {
  const reader = body?.getReader?.();
  if (!reader) return { eventCount: 0, rawText: '' };
  if (signal?.aborted) throw createCancelledError(signal.reason);

  const decoder = new TextDecoder();
  let rawText = '';
  let eventCount = 0;
  let lineBuffer = '';
  let frameLines = [];
  let previousEndedWithCr = false;
  let cancelRequested = false;
  let streamComplete = false;

  const dispatchFrame = () => {
    const payload = extractSseData(frameLines.join('\n'));
    frameLines = [];
    if (payload === null) return;
    eventCount++;
    if (!payload.trim()) return;
    if (onData?.(payload) === STREAM_COMPLETE) streamComplete = true;
  };

  const finishLine = () => {
    if (lineBuffer) frameLines.push(lineBuffer);
    else dispatchFrame();
    lineBuffer = '';
  };

  // Parse line endings as a state machine so CRLF can never backtrack into CR + LF.
  // A trailing CR is processed immediately; a leading LF in the next network chunk is
  // then swallowed as the second half of that same line ending.
  const consumeText = (text, flush = false) => {
    let index = 0;
    if (previousEndedWithCr && text.length > 0) {
      if (text[0] === '\n') index = 1;
      previousEndedWithCr = false;
    }

    for (; index < text.length && !streamComplete; index++) {
      const character = text[index];
      if (character === '\r') {
        finishLine();
        if (text[index + 1] === '\n') index++;
        else if (index === text.length - 1) previousEndedWithCr = true;
      } else if (character === '\n') {
        finishLine();
      } else {
        lineBuffer += character;
      }
    }

    if (flush) {
      previousEndedWithCr = false;
      if (lineBuffer) {
        frameLines.push(lineBuffer);
        lineBuffer = '';
      }
      if (frameLines.length > 0) dispatchFrame();
    }
  };

  const cancelReader = reason => {
    if (cancelRequested || typeof reader.cancel !== 'function') return Promise.resolve();
    cancelRequested = true;
    try {
      return Promise.resolve(reader.cancel(reason)).catch(() => {});
    } catch {
      return Promise.resolve();
    }
  };
  const abortReader = () => { void cancelReader(signal?.reason); };
  signal?.addEventListener('abort', abortReader, { once: true });
  if (signal?.aborted) abortReader();

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        const tail = decoder.decode();
        rawText += tail;
        consumeText(tail, true);
        break;
      }
      const text = decoder.decode(value, { stream: true });
      rawText += text;
      consumeText(text, false);
      if (streamComplete) {
        await cancelReader('SSE stream completed');
        break;
      }
    }
    if (signal?.aborted) throw createCancelledError(signal.reason);
  } catch (error) {
    await cancelReader(error);
    throw error;
  } finally {
    signal?.removeEventListener('abort', abortReader);
    reader.releaseLock?.();
  }

  return { eventCount, rawText };
}

function parseJsonResponse(rawText, label) {
  try {
    return JSON.parse(String(rawText || '').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`${label} 返回了无法解析的响应: ${error.message}`);
  }
}

function parseSseJsonPayload(payload, label) {
  try {
    return JSON.parse(payload);
  } catch (error) {
    const malformed = new Error(`${label} 返回了损坏的 SSE 事件: ${error.message}`);
    malformed.cause = error;
    throw malformed;
  }
}

function createStreamPayloadError(data, label) {
  const details = data?.error ?? (data?.type === 'error' ? data : null);
  if (!details) return null;

  const message = typeof details === 'string'
    ? details
    : (details.message || details.error?.message || data?.message || JSON.stringify(details));
  const error = new Error(`${label} 流错误: ${message}`);
  const status = Number(details?.status_code ?? details?.status ?? data?.status_code ?? data?.status);
  const kind = String(details?.code || details?.type || data?.code || '').toLowerCase();
  if (Number.isFinite(status)) error.statusCode = status;
  error.isRateLimited = status === 429 || /rate.?limit|quota/.test(kind);
  error.isAuthError = status === 401 || status === 403 || /auth|permission|invalid.?api.?key/.test(kind);
  error.isOverloaded = status >= 500 || /overload|server.?error/.test(kind);
  return error;
}

function contentText(value) {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value.map(item => {
    if (typeof item === 'string') return item;
    if (item?.type === 'text' || item?.type === 'output_text') return item.text || item.content || '';
    return '';
  }).join('');
}

function vertexParts(data) {
  const parts = data?.candidates?.[0]?.content?.parts;
  return Array.isArray(parts) ? parts : [];
}

export function extractVertexUsage(data) {
  const meta = data?.usageMetadata;
  if (!meta || typeof meta !== 'object') return null;
  const promptTokens = Number(meta.promptTokenCount);
  const outputTokens = Number(meta.candidatesTokenCount);
  const thoughtTokens = Number(meta.thoughtsTokenCount);
  const cachedTokens = Number(meta.cachedContentTokenCount);
  const usage = {};
  if (Number.isFinite(promptTokens) && promptTokens >= 0) usage.prompt_tokens = promptTokens;
  if (Number.isFinite(outputTokens) && outputTokens >= 0) usage.completion_tokens = outputTokens;
  if (Number.isFinite(thoughtTokens) && thoughtTokens >= 0) {
    usage.completion_tokens_details = { reasoning_tokens: thoughtTokens };
  }
  if (Number.isFinite(cachedTokens) && cachedTokens >= 0) {
    usage.prompt_tokens_details = { cached_tokens: cachedTokens };
  }
  return Object.keys(usage).length ? usage : null;
}

function messageContentToPlainText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(part => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && typeof part.text === 'string') return part.text;
      if (part && typeof part === 'object' && typeof part.content === 'string') return part.content;
      return '';
    }).join('');
  }
  if (content == null) return '';
  return JSON.stringify(content);
}

export function buildVertexPayload(messages, options = {}) {
  const systemParts = [];
  const contents = [];

  for (const msg of Array.isArray(messages) ? messages : []) {
    if (!msg || typeof msg !== 'object') continue;
    const role = String(msg.role || 'user').trim().toLowerCase();
    const text = messageContentToPlainText(msg.content);
    if (role === 'system') {
      if (text.trim()) systemParts.push(text);
      continue;
    }
    if (!hasNonEmptyMessageContent(msg.content) || !text) continue;
    const vertexRole = role === 'assistant' || role === 'model' ? 'model' : 'user';
    const prev = contents[contents.length - 1];
    if (prev && prev.role === vertexRole) {
      prev.parts.push({ text });
    } else {
      contents.push({ role: vertexRole, parts: [{ text }] });
    }
  }

  const systemText = systemParts.join('\n\n');
  if (contents.length === 0 && systemText) {
    contents.push({ role: 'user', parts: [{ text: systemText }] });
  } else if (contents.length > 0 && contents[0].role === 'model') {
    contents.unshift({ role: 'user', parts: [{ text: '继续' }] });
  }

  const generationConfig = {
    temperature: options.temperature ?? 0.9
  };
  if (options.top_p !== undefined) generationConfig.topP = options.top_p;
  if (options.max_tokens !== 0) {
    generationConfig.maxOutputTokens = options.max_tokens ?? 4096;
  }

  const safetySettings = isGeminiStudioHost(options.apiUrl || '')
    ? GEMINI_SAFETY_SETTINGS.map(item => ({ ...item }))
    : [...GEMINI_SAFETY_SETTINGS, ...VERTEX_EXTRA_SAFETY_SETTINGS].map(item => ({ ...item }));

  const body = { contents, safetySettings, generationConfig };
  if (systemText) {
    body.systemInstruction = { parts: [{ text: systemText }] };
  }
  return body;
}

function visibleResponseText(data) {
  const choice = data?.choices?.[0];
  const responseOutput = Array.isArray(data?.output)
    ? data.output.flatMap(item => item?.content || []).filter(item => (
      item?.type === 'output_text' || item?.type === 'text'
    )).map(item => item.text || '').join('')
    : '';
  const vertexText = vertexParts(data)
    .filter(part => part && part.thought !== true && typeof part.text === 'string')
    .map(part => part.text)
    .join('');
  return contentText(choice?.delta?.content)
    || contentText(choice?.message?.content)
    || contentText(choice?.text)
    || contentText(data?.delta?.text)
    || (data?.type === 'response.output_text.delta' ? contentText(data.delta) : '')
    || contentText(data?.content)
    || responseOutput
    || vertexText;
}

// 思维链/推理内容：DeepSeek 走 reasoning_content，Claude 走 thinking 块，Vertex/Gemini 走 part.thought。
// 只在模型实际返回时输出，与正文分离，供 Agent 推演展示使用。
function visibleReasoningText(data) {
  const choice = data?.choices?.[0];
  if (choice?.delta && typeof choice.delta.reasoning_content === 'string' && choice.delta.reasoning_content) {
    return choice.delta.reasoning_content;
  }
  if (choice?.message && typeof choice.message.reasoning_content === 'string' && choice.message.reasoning_content) {
    return choice.message.reasoning_content;
  }
  if (data?.delta?.type === 'thinking_delta' && typeof data.delta.thinking === 'string' && data.delta.thinking) {
    return data.delta.thinking;
  }
  if (Array.isArray(data?.content)) {
    return data.content
      .filter(block => block?.type === 'thinking' && block.thinking)
      .map(block => block.thinking)
      .join('');
  }
  const vertexThoughts = vertexParts(data)
    .filter(part => part?.thought === true && typeof part.text === 'string' && part.text)
    .map(part => part.text)
    .join('');
  if (vertexThoughts) return vertexThoughts;
  return '';
}

function emitCompletionMetadata(options, data) {
  const finishReason = data?.choices?.[0]?.finish_reason
    ?? data?.delta?.stop_reason
    ?? data?.stop_reason
    ?? data?.candidates?.[0]?.finishReason;
  if (finishReason != null) options?.onFinish?.({ finishReason });
}

function isPermanentRequestError(error) {
  const status = Number(error?.statusCode);
  return status >= 400 && status < 500 && ![408, 409, 425, 429].includes(status);
}

function emitReasoning(options, data) {
  if (typeof options?.onReasoning !== 'function') return;
  const reasoning = visibleReasoningText(data);
  if (reasoning) options.onReasoning(reasoning);
}

export class AIAdapter {
  _fetch(url, init) {
    if (init && init.headers) {
      const h = init.headers;
      const realUrl = h['x-target-url'];
      const localTarget = realUrl && isLocalNetworkApiUrl(realUrl);
      if (realUrl && (!USE_PROXY || localTarget)) {
        const nh = { 'Content-Type': 'application/json' };
        const accept = h.Accept || h.accept;
        if (accept) nh.Accept = accept;
        const keyHeader = h['x-api-key-header'] || 'Authorization';
        let fetchTargetUrl = realUrl;
        if (h['x-user-api-key']) {
          const lowerKeyHeader = keyHeader.toLowerCase();
          if (lowerKeyHeader === 'authorization') {
            nh['Authorization'] = 'Bearer ' + h['x-user-api-key'];
          } else if (lowerKeyHeader === 'query:key') {
            try {
              const u = new URL(realUrl);
              u.searchParams.set('key', h['x-user-api-key']);
              fetchTargetUrl = u.toString();
            } catch {
              nh['x-goog-api-key'] = h['x-user-api-key'];
            }
          } else {
            nh[keyHeader] = h['x-user-api-key'];
          }
        }
        for (const fwd of ['anthropic-version', 'anthropic-beta']) {
          if (h[fwd]) nh[fwd] = h[fwd];
        }
        const request = fetchAI(fetchTargetUrl, { ...init, headers: nh });
        return localTarget ? request.catch(error => {
          if (error?.name === 'AbortError' || init.signal?.aborted) {
            throw normalizeAbortError(error, init.signal);
          }
          throw wrapLocalNetworkError(realUrl, error);
        }) : request;
      }
    }
    return fetch(url, init);
  }
  async chat(messages, options) { throw new Error('Not implemented'); }
  async chatDetailed(messages, options) {
    return { text: await this.chat(messages, options), finishReason: null, usage: null };
  }
  async chatStream(messages, options, onChunk) { throw new Error('Not implemented'); }
  getModelInfo() { return { name: 'unknown', contextWindow: 4096 }; }
  validateConfig(config) { return true; }
}

// ── 酒馆适配器：用 generateRaw 直调 API，完全绕过酒馆预设和世界书 ──
class TavernAdapter extends AIAdapter {
  constructor(config) {
    super();
    this.model = config.model || 'tavern-default';
    this.proxyPreset = config.proxyPreset || null;
  }

  getModelInfo() { return { name: this.model, contextWindow: 128000 }; }
  validateConfig() { return true; }

  _compilePrompt(messages = []) {
    const normalized = (Array.isArray(messages) ? messages : [])
      .filter(message => ['system', 'user', 'assistant'].includes(message?.role))
      .map(message => ({
        role: message.role,
        content: typeof message.content === 'string'
          ? message.content
          : JSON.stringify(message.content ?? '')
      }))
      .filter(message => message.content.length > 0);
    const lastUserIndex = normalized.map(message => message.role).lastIndexOf('user');
    const simpleUserRequest = lastUserIndex === normalized.length - 1
      && normalized.every((message, index) => index === lastUserIndex || message.role === 'system');

    if (simpleUserRequest) {
      return {
        userInput: normalized[lastUserIndex]?.content || '',
        orderedPrompts: [
          {
            role: 'system',
            content: normalized
              .filter(message => message.role === 'system')
              .map(message => message.content)
              .join('\n\n')
          },
          'world_info_before'
        ]
      };
    }

    // generateRaw accepts custom role objects in ordered_prompts. Supplying the
    // whole transcript is the only way to retain imported preset depth/bottom
    // prompts and a final assistant continuation. user_input stays empty so the
    // bridge does not append a second user turn after that assistant prefill.
    return {
      userInput: '',
      orderedPrompts: normalized
    };
  }

  _buildOptions(messages, stream, options = {}) {
    const prompt = this._compilePrompt(messages);
    const opts = {
      user_input: prompt.userInput,
      should_stream: stream,
      ordered_prompts: prompt.orderedPrompts,
    };
    if (Number.isFinite(options.max_tokens) && options.max_tokens > 0) {
      opts.max_tokens = options.max_tokens;
    }
    if (this.proxyPreset) {
      opts.custom_api = { proxy_preset: this.proxyPreset, model: this.model };
    } else if (this.model && this.model !== 'tavern-default') {
      opts.custom_api = { model: this.model };
    }
    return opts;
  }

  async chat(messages, options = {}) {
    const bridge = resolveTavernBridge() || globalThis;
    if (typeof bridge.generateRaw !== 'function') {
      throw new Error('酒馆生成失败: 未检测到酒馆助手 (JS-Slash-Runner) generateRaw 接口，请确认已在酒馆启用酒馆助手扩展');
    }
    const opts = this._buildOptions(messages, false, options);
    const generationId = globalThis.crypto?.randomUUID?.()
      || `naruto-request-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    opts.generation_id = generationId;
    let rejectOnAbort;
    const aborted = new Promise((_, reject) => { rejectOnAbort = reject; });
    const abortGeneration = () => {
      try {
        const result = bridge.stopGenerationById?.(generationId);
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch { /* best-effort stop for older Tavern bridges */ }
      rejectOnAbort(createCancelledError(options.signal?.reason));
    };
    try {
      if (options.signal?.aborted) abortGeneration();
      else options.signal?.addEventListener('abort', abortGeneration, { once: true });
      const result = await Promise.race([Promise.resolve(bridge.generateRaw(opts)), aborted]);
      return typeof result === 'string' ? result : (result?.content || result?.text || JSON.stringify(result));
    } catch (e) {
      if (options.signal?.aborted || e?.isCancelled) throw createCancelledError(options.signal?.reason || e);
      throw new Error(`酒馆生成失败: ${e.message}`);
    } finally {
      options.signal?.removeEventListener('abort', abortGeneration);
    }
  }

  async chatStream(messages, options = {}, onChunk) {
    const bridge = resolveTavernBridge() || globalThis;
    if (typeof bridge.generateRaw !== 'function') {
      throw new Error('酒馆流式生成失败: 未检测到酒馆助手 (JS-Slash-Runner) generateRaw 接口，请确认已在酒馆启用酒馆助手扩展');
    }
    const abortScope = createRequestAbortScope(options.signal);
    const generationId = globalThis.crypto?.randomUUID?.()
      || `naruto-stream-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const EV = bridge.iframe_events?.STREAM_TOKEN_RECEIVED_INCREMENTALLY
      ?? globalThis.iframe_events?.STREAM_TOKEN_RECEIVED_INCREMENTALLY
      ?? 'js_stream_token_received_incrementally';
    let fullContent = '';
    const h = (chunk, id) => {
      if (abortScope.signal.aborted || (id != null && id !== generationId) || !chunk) return;
      fullContent += chunk;
      onChunk?.(chunk);
    };
    const eo = bridge.eventOn || globalThis.eventOn;
    const removeListener = bridge.eventRemoveListener || globalThis.eventRemoveListener;
    const opts = this._buildOptions(messages, true, options);
    opts.generation_id = generationId;
    let unsubscribe = null;
    let rejectOnAbort;
    let abortHandled = false;
    const aborted = new Promise((_, reject) => { rejectOnAbort = reject; });
    const stopGeneration = () => {
      try {
        const result = bridge.stopGenerationById?.(generationId);
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch { /* best-effort stop for older Tavern bridges */ }
    };
    const abortGeneration = () => {
      if (abortHandled) return;
      abortHandled = true;
      stopGeneration();
      const error = createCancelledError(abortScope.signal.reason);
      error.partialResponse = fullContent || null;
      rejectOnAbort(error);
    };

    try {
      if (abortScope.signal.aborted) throw createCancelledError(abortScope.signal.reason);
      if (typeof eo === 'function') {
        const disposer = eo(EV, h);
        if (typeof disposer === 'function') unsubscribe = disposer;
        else if (typeof removeListener === 'function') unsubscribe = () => removeListener(EV, h);
      }
      abortScope.signal.addEventListener('abort', abortGeneration, { once: true });
      const generation = Promise.resolve(bridge.generateRaw(opts));
      if (abortScope.signal.aborted) abortGeneration();
      const result = await Promise.race([generation, aborted]);
      if (abortScope.signal.aborted) throw createCancelledError(abortScope.signal.reason);
      const resolvedContent = typeof result === 'string'
        ? result
        : (result?.content || result?.text || (result == null ? '' : JSON.stringify(result)));
      return resolvedContent || fullContent;
    } catch (e) {
      if (abortScope.signal.aborted) {
        const cancelled = createCancelledError(abortScope.signal.reason || e);
        cancelled.partialResponse = fullContent || null;
        throw cancelled;
      }
      const wrapped = new Error(`酒馆流式生成失败: ${e.message}`);
      wrapped.cause = e;
      if (fullContent) wrapped.partialResponse = fullContent;
      throw wrapped;
    } finally {
      abortScope.signal.removeEventListener('abort', abortGeneration);
      try { unsubscribe?.(); } catch { /* cleanup is best-effort across Tavern versions */ }
      abortScope.dispose();
    }
  }
}

class OpenAICompatibleAdapter extends AIAdapter {
  constructor(config) {
    super();
    this.config = { ...config };
    this.apiKey = config.apiKey || '';
    this.apiUrl = normalizeApiBaseUrl(config.apiUrl || 'https://api.openai.com/v1', config.backend || 'openai');
    this.model = config.model || 'gpt-4o';
  }

  getModelInfo() {
    return { name: this.model, contextWindow: isDeepSeekMode(this.config) ? 1000000 : 128000 };
  }

  _buildRequest(messages, options, stream) {
    const prepared = isDeepSeekMode(this.config) ? prepareDeepSeekMessages(messages) : messages;
    return applyDeepSeekRequest(applyOptionalMaxTokens({
      model: this.model,
      messages: normalizeOpenAIMessageOrder(prepared),
      temperature: options.temperature ?? 0.9,
      top_p: options.top_p ?? 0.9,
      // Gemini-compatible relays can reject even a default nonzero penalty.
      // Match the selected model, never a particular player's endpoint.
      ...(!/(?:^|[^a-z0-9])gemini[-.]/i.test(this.model)
        ? { frequency_penalty: options.frequency_penalty ?? 0.2 } : {}),
      stream,
      ...(stream ? { stream_options: { include_usage: true } } : {})
    }, options), this.config);
  }

  _reportUsage(usage) {
    if (usage) eventBus.emit('ai:usage', { ...usage, model: this.model });
  }

  async chat(messages, options = {}) {
    return (await this.chatDetailed(messages, options)).text;
  }

  async chatDetailed(messages, options = {}) {
    const abortScope = createRequestAbortScope(options.signal);
    try {
      const response = await this._fetch(`/api/ai-proxy`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-target-url': `${this.apiUrl}/chat/completions`,
          'x-user-api-key': this.apiKey,
          'x-api-key-header': 'Authorization',
          'x-proxy-purpose': resolveProxyPurpose(options)
        },
        body: JSON.stringify(this._buildRequest(messages, options, false)),
        signal: abortScope.signal
      });
      if (!response.ok) {
        const err = await response.text();
        throw new Error(`API Error ${response.status}: ${err}`);
      }
      const data = await response.json();
      this._reportUsage(data.usage);
      emitCompletionMetadata(options, data);
      emitReasoning(options, data);
      return {
        text: data.choices?.[0]?.message?.content || '',
        finishReason: data.choices?.[0]?.finish_reason ?? null,
        usage: data.usage ?? null
      };
    } catch (error) {
      if (error.name === 'AbortError' || abortScope.signal.aborted) {
        throw normalizeAbortError(error, abortScope.signal);
      }
      throw error;
    } finally {
      abortScope.dispose();
    }
  }

  async chatStream(messages, options = {}, onChunk) {
    let lastError = null;
    const maxRetries = options.maxRetries ?? (isDeepSeekMode(this.config) ? 0 : 2);
    const retryDelay = options.retryDelay ?? 800;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) {
        await waitWithAbort(retryDelay * Math.pow(2, attempt - 1), options.signal);
        eventBus.emit('pipeline:retrying', { attempt, maxRetries });
      }
      try {
        const abortScope = createRequestAbortScope(options.signal);

        let fullContent = '';
        try {
          const response = await this._fetch(`/api/ai-proxy`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Accept': 'text/event-stream',
              'x-target-url': `${this.apiUrl}/chat/completions`,
              'x-user-api-key': this.apiKey,
              'x-api-key-header': 'Authorization',
              'x-proxy-purpose': resolveProxyPurpose(options)
            },
            body: JSON.stringify(this._buildRequest(messages, options, true)),
            signal: abortScope.signal
          });

          if (!response.ok) {
            const err = await response.text();
            const statusErr = new Error(`API ${response.status}: ${err.slice(0, 200)}`);
            statusErr.statusCode = response.status;
            statusErr.isRateLimited = response.status === 429;
            statusErr.isAuthError = response.status === 401 || response.status === 403;
            statusErr.isOverloaded = response.status >= 500;
            throw statusErr;
          }

          if (!response.body) {
            if (options.strictSingleRequest || isDeepSeekMode(this.config)) {
              const mode = options.strictSingleRequest ? '严格单调用模式' : 'DeepSeek 专用模式';
              throw new Error(`当前为${mode}，但服务未返回可读取的流；本回合不会自动改用第二次非流式请求，请手动重试或关闭流式输出`);
            }
            fullContent = await this.chat(messages, { ...options, signal: abortScope.signal });
            return fullContent;
          }

          let lastUsage = null;
          const { eventCount, rawText } = await consumeStreamingBody(response.body, payload => {
            if (payload.trim() === '[DONE]') return STREAM_COMPLETE;
            const data = parseSseJsonPayload(payload, 'AI');
            const streamError = createStreamPayloadError(data, 'AI');
            if (streamError) {
              streamError.partialResponse = fullContent || null;
              throw streamError;
            }
            if (data.usage) lastUsage = data.usage;
            emitCompletionMetadata(options, data);
            emitReasoning(options, data);
            const content = data.choices?.[0]?.delta?.content || '';
            if (content) { fullContent += content; onChunk?.(content); }
          }, abortScope.signal);
          this._reportUsage(lastUsage);
          if (eventCount > 0) {
            if (fullContent) return fullContent;
            throw new Error('AI 流已结束，但没有返回有效正文');
          }

          const data = parseJsonResponse(rawText, 'AI');
          this._reportUsage(data.usage);
          if (data.error) throw createStreamPayloadError(data, 'AI');
          emitCompletionMetadata(options, data);
          emitReasoning(options, data);
          const content = data.choices?.[0]?.message?.content || '';
          if (content) {
            onChunk?.(content);
            return content;
          }
          throw new Error(`AI 未返回有效回复: ${JSON.stringify(data)}`);
        } catch (fetchError) {
          let failure = fetchError;
          const partial = failure.partialResponse || fullContent || null;
          if (failure.name === 'AbortError' || abortScope.signal.aborted) {
            failure = normalizeAbortError(failure, abortScope.signal);
          }
          if (partial) failure.partialResponse = partial;
          if (failure.isCancelled) {
            lastError = failure;
            throw failure;
          }
          // 流式回调只能追加，已经向 UI 发出内容后透明重试会造成重复或分叉正文。
          if (partial) {
            lastError = failure;
            throw failure;
          }
          if (failure.statusCode === 429 && attempt < maxRetries) {
            await waitWithAbort((retryDelay * 3) * Math.pow(2, attempt), options.signal);
          }
          lastError = failure;
          if (isPermanentRequestError(failure) || failure.isAuthError || failure.isCancelled || attempt >= maxRetries) throw lastError;
        } finally {
          abortScope.dispose();
        }
      } catch (outerError) {
        lastError = outerError;
        if (isPermanentRequestError(outerError) || outerError.isAuthError || outerError.isCancelled || outerError.partialResponse) throw outerError;
        if (attempt >= maxRetries) throw outerError;
      }
    }
    throw lastError || new Error('AI 生成失败');
  }

  validateConfig(config) {
    return !!(config.apiUrl && config.model);
  }

  static async listModels(config) {
    const apiUrl = normalizeApiBaseUrl(config.apiUrl || 'https://api.openai.com/v1', config.backend || 'openai');
    const response = await new AIAdapter()._fetch(`/api/ai-proxy`, {
      method: 'GET',
      headers: {
        'x-target-url': `${apiUrl}/models`,
        'x-user-api-key': config.apiKey || '',
        'x-api-key-header': 'Authorization'
      }
    });
    if (!response.ok) {
      const err = await response.text();
      throw new Error(`模型列表读取失败 ${response.status}: ${err}`);
    }
    const data = await response.json();
    let models = [];
    if (data && Array.isArray(data.data)) models = data.data;
    else if (data && Array.isArray(data.models)) models = data.models;
    else if (Array.isArray(data)) models = data;
    
    return models
      .map(item => typeof item === 'string' ? item : item?.id || item?.name)
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
  }
}

class ClaudeAdapter extends AIAdapter {
  constructor(config) {
    super();
    this.apiKey = config.apiKey || '';
    this.apiUrl = normalizeApiBaseUrl(config.apiUrl || 'https://api.anthropic.com/v1', 'claude');
    this.model = config.model || 'claude-sonnet-4-20250514';
  }

  getModelInfo() {
    return { name: this.model, contextWindow: 200000 };
  }

  _convertMessages(messages) {
    const systemMessages = [];
    const chatMessages = [];
    for (const msg of messages) {
      if (!msg || typeof msg !== 'object') continue;
      if (msg.role === 'system') {
        const text = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? '');
        if (text.trim()) systemMessages.push(text);
      } else {
        if (!hasNonEmptyMessageContent(msg.content)) continue;
        chatMessages.push(msg);
      }
    }

    const systemStr = systemMessages.join('\n\n');
    const system = systemStr
      ? [{ type: 'text', text: systemStr, cache_control: { type: 'ephemeral' } }]
      : undefined;

    const cacheIdx = chatMessages.length >= 2 ? chatMessages.length - 2 : -1;
    const wrapped = chatMessages.map((msg, idx) => {
      if (idx === cacheIdx) {
        const text = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content);
        return { role: msg.role, content: [{ type: 'text', text, cache_control: { type: 'ephemeral' } }] };
      }
      return msg;
    });

    return { system, messages: wrapped };
  }

  async chat(messages, options = {}) {
    return (await this.chatDetailed(messages, options)).text;
  }

  async chatDetailed(messages, options = {}) {
    const abortScope = createRequestAbortScope(options.signal);

    try {
      const { system, messages: chatMsgs } = this._convertMessages(messages);
      const body = {
        model: this.model,
        max_tokens: resolveRequiredMaxTokens(options),
        temperature: options.temperature ?? 0.9,
        messages: chatMsgs
      };
      if (system) body.system = system;
      const response = await this._fetch(`/api/ai-proxy`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-target-url': `${this.apiUrl}/messages`,
          'x-user-api-key': this.apiKey,
          'x-api-key-header': 'x-api-key',
          'x-proxy-purpose': resolveProxyPurpose(options),
          'anthropic-version': '2023-06-01',
          'anthropic-beta': 'prompt-caching-2024-07-31'
        },
        body: JSON.stringify(body),
        signal: abortScope.signal
      });
      if (!response.ok) {
        const err = await response.text();
        throw new Error(`Claude API Error ${response.status}: ${err}`);
      }
      const data = await response.json();
      emitCompletionMetadata(options, data);
      emitReasoning(options, data);
      const text = Array.isArray(data.content)
        ? data.content.filter(block => block?.type === 'text').map(block => block.text || '').join('')
        : '';
      return {
        text,
        finishReason: data.stop_reason ?? null,
        usage: data.usage ?? null
      };
    } catch (e) {
      if (e.name === 'AbortError' || abortScope.signal.aborted) {
        throw normalizeAbortError(e, abortScope.signal);
      }
      throw e;
    } finally {
      abortScope.dispose();
    }
  }

  async chatStream(messages, options = {}, onChunk) {
    let lastError = null;
    const maxRetries = options.maxRetries ?? 2;
    const retryDelay = options.retryDelay ?? 800;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) {
        await waitWithAbort(retryDelay * Math.pow(2, attempt - 1), options.signal);
        eventBus.emit('pipeline:retrying', { attempt, maxRetries });
      }
      try {
        const abortScope = createRequestAbortScope(options.signal);

        let fullContent = '';
        try {
          const { system, messages: chatMsgs } = this._convertMessages(messages);
          const body = {
            model: this.model,
            max_tokens: resolveRequiredMaxTokens(options),
            temperature: options.temperature ?? 0.9,
            messages: chatMsgs,
            stream: true
          };
          if (system) body.system = system;
          const response = await this._fetch(`/api/ai-proxy`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Accept': 'text/event-stream',
              'x-target-url': `${this.apiUrl}/messages`,
              'x-user-api-key': this.apiKey,
              'x-api-key-header': 'x-api-key',
              'x-proxy-purpose': resolveProxyPurpose(options),
              'anthropic-version': '2023-06-01',
              'anthropic-beta': 'prompt-caching-2024-07-31'
            },
            body: JSON.stringify(body),
            signal: abortScope.signal
          });

          if (!response.ok) {
            const err = await response.text();
            const statusErr = new Error(`Claude API ${response.status}: ${err.slice(0, 200)}`);
            statusErr.statusCode = response.status;
            statusErr.isRateLimited = response.status === 429;
            statusErr.isAuthError = response.status === 401 || response.status === 403;
            statusErr.isOverloaded = response.status >= 500;
            throw statusErr;
          }
          if (!response.body) {
            if (options.strictSingleRequest) {
              throw new Error('当前为严格单调用模式，但服务未返回可读取的流；本回合不会自动改用第二次非流式请求，请手动重试或关闭流式输出');
            }
            fullContent = await this.chat(messages, { ...options, signal: abortScope.signal });
            return fullContent;
          }

          let lastUsage = null;
          const { eventCount, rawText } = await consumeStreamingBody(response.body, payload => {
            if (payload.trim() === '[DONE]') return STREAM_COMPLETE;
            const data = parseSseJsonPayload(payload, 'Claude AI');
            const streamError = createStreamPayloadError(data, 'Claude AI');
            if (streamError) {
              streamError.partialResponse = fullContent || null;
              throw streamError;
            }
            emitCompletionMetadata(options, data);
            if (data.type === 'message_start' && data.message?.usage) {
              lastUsage = data.message.usage;
            }
            if (data.type === 'content_block_delta') {
              emitReasoning(options, data);
              const text = data.delta?.text || '';
              if (text) {
                fullContent += text;
                onChunk?.(text);
              }
            }
            if (data.type === 'message_stop') return STREAM_COMPLETE;
          }, abortScope.signal);
          if (lastUsage) eventBus.emit('ai:usage', lastUsage);
          if (eventCount > 0) {
            if (fullContent) return fullContent;
            throw new Error('Claude AI 流已结束，但没有返回有效正文');
          }

          const data = parseJsonResponse(rawText, 'Claude AI');
          if (data.error) throw createStreamPayloadError(data, 'Claude AI');
          emitCompletionMetadata(options, data);
          emitReasoning(options, data);
          const content = Array.isArray(data.content)
            ? data.content.filter(block => block?.type === 'text').map(block => block.text || '').join('')
            : '';
          if (content) {
            onChunk?.(content);
            return content;
          }
          throw new Error(`Claude AI 未返回有效回复: ${JSON.stringify(data)}`);
        } catch (fetchError) {
          let failure = fetchError;
          const partial = failure.partialResponse || fullContent || null;
          if (failure.name === 'AbortError' || abortScope.signal.aborted) {
            failure = normalizeAbortError(failure, abortScope.signal);
          }
          if (partial) failure.partialResponse = partial;
          if (failure.isCancelled) {
            lastError = failure;
            throw failure;
          }
          // 流式回调只能追加，已经向 UI 发出内容后透明重试会造成重复或分叉正文。
          if (partial) {
            lastError = failure;
            throw failure;
          }
          if (failure.statusCode === 429 && attempt < maxRetries) {
            await waitWithAbort((retryDelay * 3) * Math.pow(2, attempt), options.signal);
          }
          lastError = failure;
          if (isPermanentRequestError(failure) || failure.isAuthError || failure.isCancelled || attempt >= maxRetries) throw lastError;
        } finally {
          abortScope.dispose();
        }
      } catch (outerError) {
        lastError = outerError;
        if (isPermanentRequestError(outerError) || outerError.isAuthError || outerError.isCancelled || outerError.partialResponse) throw outerError;
        if (attempt >= maxRetries) throw outerError;
      }
    }
    throw lastError || new Error('Claude API 生成失败');
  }

  validateConfig(config) {
    return !!(config.model);
  }

  static async listModels(config) {
    const apiUrl = normalizeApiBaseUrl(config.apiUrl || 'https://api.anthropic.com/v1', 'claude');
    const response = await new AIAdapter()._fetch(`/api/ai-proxy`, {
      method: 'GET',
      headers: {
        'x-target-url': `${apiUrl}/models`,
        'x-user-api-key': config.apiKey || '',
        'x-api-key-header': 'x-api-key',
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'prompt-caching-2024-07-31'
      }
    });
    if (!response.ok) {
      const err = await response.text();
      throw new Error(`模型列表读取失败 ${response.status}: ${err}`);
    }
    const data = await response.json();
    const models = Array.isArray(data.data) ? data.data : [];
    return models
      .map(item => typeof item === 'string' ? item : item?.id || item?.name)
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
  }
}

class DeepSeekAdapter extends OpenAICompatibleAdapter {
  constructor(config) {
    super({
      ...config,
      apiUrl: config.apiUrl || 'https://api.deepseek.com/v1',
      model: config.model || (isDeepSeekMode(config) ? DEEPSEEK_MODEL : 'deepseek-chat')
    });
  }
}

function collapseVertexResponse(data, options, model) {
  const items = Array.isArray(data) ? data : [data];
  let fullText = '';
  let lastFinishReason = null;
  let lastUsage = null;
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    if (item.error) throw createStreamPayloadError(item, 'Vertex AI');
    emitCompletionMetadata(options, item);
    emitReasoning(options, item);
    const text = visibleResponseText(item);
    if (text) fullText += text;
    if (item.candidates?.[0]?.finishReason != null) {
      lastFinishReason = item.candidates[0].finishReason;
    }
    const usage = extractVertexUsage(item);
    if (usage) lastUsage = { ...lastUsage, ...usage };
  }
  if (lastUsage) eventBus.emit('ai:usage', { ...lastUsage, model });
  return { text: fullText, finishReason: lastFinishReason, usage: lastUsage };
}

class VertexAdapter extends AIAdapter {
  constructor(config) {
    super();
    this.apiUrl = normalizeApiBaseUrl(config.apiUrl || DEFAULT_VERTEX_API_URL, 'vertex') || DEFAULT_VERTEX_API_URL;
    this.apiKey = config.apiKey || '';
    this.model = normalizeVertexModelId(config.model || 'gemini-2.5-pro');
  }

  getModelInfo() {
    return { name: this.model, contextWindow: 1000000 };
  }

  async chat(messages, options = {}) {
    return (await this.chatDetailed(messages, options)).text;
  }

  async chatDetailed(messages, options = {}) {
    const abortScope = createRequestAbortScope(options.signal);
    try {
      const targetUrl = buildVertexEndpointUrl(this.apiUrl, this.model, false, this.apiKey);
      const body = buildVertexPayload(messages, { ...options, apiUrl: targetUrl });
      const keyHeader = resolveVertexKeyHeader(this.apiKey, targetUrl);
      const response = await this._fetch('/api/ai-proxy', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-target-url': targetUrl,
          'x-user-api-key': formatVertexProxyKeyValue(this.apiKey, keyHeader),
          'x-api-key-header': keyHeader,
          'x-proxy-purpose': resolveProxyPurpose(options)
        },
        body: JSON.stringify(body),
        signal: abortScope.signal
      });
      if (!response.ok) {
        const err = await response.text();
        throw new Error(`Vertex API Error ${response.status}: ${err}`);
      }
      const data = await response.json();
      return collapseVertexResponse(data, options, this.model);
    } catch (e) {
      if (e.name === 'AbortError' || abortScope.signal.aborted) {
        throw normalizeAbortError(e, abortScope.signal);
      }
      throw e;
    } finally {
      abortScope.dispose();
    }
  }

  async chatStream(messages, options = {}, onChunk) {
    let lastError = null;
    const maxRetries = options.maxRetries ?? 2;
    const retryDelay = options.retryDelay ?? 800;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) {
        await waitWithAbort(retryDelay * Math.pow(2, attempt - 1), options.signal);
        eventBus.emit('pipeline:retrying', { attempt, maxRetries });
      }
      try {
        const abortScope = createRequestAbortScope(options.signal);
        let fullContent = '';
        try {
          const targetUrl = buildVertexEndpointUrl(this.apiUrl, this.model, true, this.apiKey);
          const body = buildVertexPayload(messages, { ...options, apiUrl: targetUrl });
          const keyHeader = resolveVertexKeyHeader(this.apiKey, targetUrl);
          const response = await this._fetch('/api/ai-proxy', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Accept': 'text/event-stream',
              'x-target-url': targetUrl,
              'x-user-api-key': formatVertexProxyKeyValue(this.apiKey, keyHeader),
              'x-api-key-header': keyHeader,
              'x-proxy-purpose': resolveProxyPurpose(options)
            },
            body: JSON.stringify(body),
            signal: abortScope.signal
          });

          if (!response.ok) {
            const err = await response.text();
            const statusErr = new Error(`Vertex API ${response.status}: ${err.slice(0, 200)}`);
            statusErr.statusCode = response.status;
            statusErr.isRateLimited = response.status === 429;
            statusErr.isAuthError = response.status === 401 || response.status === 403;
            statusErr.isOverloaded = response.status >= 500;
            throw statusErr;
          }
          if (!response.body) {
            if (options.strictSingleRequest) {
              throw new Error('当前为严格单调用模式，但服务未返回可读取的流；本回合不会自动改用第二次非流式请求，请手动重试或关闭流式输出');
            }
            fullContent = await this.chat(messages, { ...options, signal: abortScope.signal });
            return fullContent;
          }

          let lastUsage = null;
          const { eventCount, rawText } = await consumeStreamingBody(response.body, payload => {
            if (payload.trim() === '[DONE]') return STREAM_COMPLETE;
            const data = parseSseJsonPayload(payload, 'Vertex AI');
            const streamError = createStreamPayloadError(data, 'Vertex AI');
            if (streamError) {
              streamError.partialResponse = fullContent || null;
              throw streamError;
            }
            const usage = extractVertexUsage(data);
            if (usage) lastUsage = { ...lastUsage, ...usage };
            emitCompletionMetadata(options, data);
            emitReasoning(options, data);
            const text = visibleResponseText(data);
            if (text) {
              fullContent += text;
              onChunk?.(text);
            }
          }, abortScope.signal);

          if (lastUsage) eventBus.emit('ai:usage', { ...lastUsage, model: this.model });
          if (eventCount > 0) {
            if (fullContent) return fullContent;
            throw new Error('Vertex AI 流已结束，但没有返回有效正文');
          }

          const data = parseJsonResponse(rawText, 'Vertex AI');
          const collapsed = collapseVertexResponse(data, options, this.model);
          if (collapsed.text) {
            onChunk?.(collapsed.text);
            return collapsed.text;
          }
          throw new Error(`Vertex AI 未返回有效回复: ${JSON.stringify(data)}`);
        } catch (fetchError) {
          let failure = fetchError;
          const partial = failure.partialResponse || fullContent || null;
          if (failure.name === 'AbortError' || abortScope.signal.aborted) {
            failure = normalizeAbortError(failure, abortScope.signal);
          }
          if (partial) failure.partialResponse = partial;
          if (failure.isCancelled || partial) {
            lastError = failure;
            throw failure;
          }
          if (failure.statusCode === 429 && attempt < maxRetries) {
            await waitWithAbort((retryDelay * 3) * Math.pow(2, attempt), options.signal);
          }
          lastError = failure;
          if (isPermanentRequestError(failure) || failure.isAuthError || failure.isCancelled || attempt >= maxRetries) {
            throw lastError;
          }
        } finally {
          abortScope.dispose();
        }
      } catch (outerError) {
        lastError = outerError;
        if (isPermanentRequestError(outerError) || outerError.isAuthError || outerError.isCancelled || outerError.partialResponse) {
          throw outerError;
        }
        if (attempt >= maxRetries) throw outerError;
      }
    }
    throw lastError || new Error('Vertex API 生成失败');
  }

  validateConfig(config) {
    return !!normalizeVertexModelId(config.model);
  }

  static async listModels(config) {
    const modelsBase = resolveVertexModelsBaseUrl(config.apiUrl || DEFAULT_VERTEX_API_URL);
    // Google Vertex AI 官方端点不提供通用 GET /models 列表接口，直接返回内置常用模型列表
    if (isVertexAiPlatformHost(modelsBase)) {
      return [...DEFAULT_VERTEX_MODELS];
    }
    try {
      const response = await new AIAdapter()._fetch('/api/ai-proxy', {
        method: 'GET',
        headers: {
          'x-target-url': `${modelsBase}/models`,
          'x-user-api-key': config.apiKey || '',
          'x-api-key-header': resolveVertexKeyHeader(config.apiKey, modelsBase)
        }
      });
      if (!response.ok) {
        return [...DEFAULT_VERTEX_MODELS];
      }
      const data = await response.json();
      const rawModels = Array.isArray(data.models)
        ? data.models
        : (Array.isArray(data.data) ? data.data : []);
      const parsed = rawModels
        .map(item => {
          const raw = typeof item === 'string' ? item : (item?.name || item?.id || item?.model || '');
          return normalizeVertexModelId(raw);
        })
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b));
      return parsed.length ? parsed : [...DEFAULT_VERTEX_MODELS];
    } catch {
      return [...DEFAULT_VERTEX_MODELS];
    }
  }
}

export class AIClient {
  constructor() {
    this.adapter = null;
    this._config = null;
    this._abortController = null;
    this._useProxy = false;
  }

  configure(config) {
    const backend = config.backend || 'openai';
    const normalizedApiUrl = backend === 'tavern'
      ? (config.apiUrl || '')
      : normalizeApiBaseUrl(config.apiUrl || '', backend);
    this._config = { ...config, apiUrl: normalizedApiUrl };
    this._useProxy = backend !== 'tavern'
      && config.useProxy === true
      && !isTavernRuntime()
      && !isNativeAndroidApp()
      && !isLocalNetworkApiUrl(normalizedApiUrl);

    switch (backend) {
      case 'tavern':
        this.adapter = new TavernAdapter(this._config);
        break;
      case 'claude':
        this.adapter = new ClaudeAdapter(this._config);
        break;
      case 'vertex':
        this.adapter = new VertexAdapter(this._config);
        break;
      case 'deepseek':
        this.adapter = new DeepSeekAdapter(this._config);
        break;
      case 'custom':
      case 'openai':
      default:
        this.adapter = new OpenAICompatibleAdapter(this._config);
        break;
    }
  }

  getModelInfo() {
    return this.adapter ? this.adapter.getModelInfo() : { name: '未配置', contextWindow: 0 };
  }

  async _runCancellable(options, operation) {
    const requestController = new AbortController();
    const callerSignal = options?.signal;
    const abortFromCaller = () => requestController.abort(callerSignal?.reason);
    if (callerSignal?.aborted) abortFromCaller();
    else callerSignal?.addEventListener('abort', abortFromCaller, { once: true });
    this._abortController = requestController;

    try {
      return await operation({ ...options, signal: requestController.signal });
    } finally {
      callerSignal?.removeEventListener('abort', abortFromCaller);
      if (this._abortController === requestController) this._abortController = null;
    }
  }

  async chat(messages, options = {}) {
    if (!this.adapter) throw new Error('AI client not configured');
    return this._runCancellable(options, requestOptions => (
      this._useProxy
        ? this._proxyChat(messages, requestOptions, false)
        : this.adapter.chat(messages, requestOptions)
    ));
  }

  async chatDetailed(messages, options = {}) {
    if (!this.adapter) throw new Error('AI client not configured');
    return this._runCancellable(options, requestOptions => (
      this._useProxy
        ? this._proxyChat(messages, requestOptions, false, undefined, true)
        : this.adapter.chatDetailed(messages, requestOptions)
    ));
  }

  async chatStream(messages, options = {}, onChunk) {
    if (!this.adapter) throw new Error('AI client not configured');
    return this._runCancellable(options, requestOptions => {
      if (this._useProxy) {
        return this._proxyChat(messages, requestOptions, true, onChunk);
      }
      return this.adapter.chatStream(messages, requestOptions, onChunk);
    });
  }

  cancel() {
    if (this._abortController) {
      this._abortController.abort();
      this._abortController = null;
    }
  }

  // ── 代理模式：所有请求经 /api/ai-proxy 转发 ──
  async _proxyChat(messages, options, stream, onChunk, detailed = false, recoveryAttempt = false) {
    const config = this._config || {};
    const isClaude = config.backend === 'claude';
    const isVertex = config.backend === 'vertex';
    const targetUrl = this._buildApiUrl(stream);
    const apiKeyHeader = isClaude
      ? 'x-api-key'
      : (isVertex ? resolveVertexKeyHeader(config.apiKey, targetUrl) : 'Authorization');
    const requestController = new AbortController();
    const parentSignal = options.signal;
    const abortFromParent = () => {
      if (requestController.signal.aborted) return;
      requestController.abort(parentSignal?.reason);
    };
    if (parentSignal?.aborted) abortFromParent();
    else parentSignal?.addEventListener('abort', abortFromParent, { once: true });
    if (!parentSignal) this._abortController = requestController;

    const headers = {
      'Content-Type': 'application/json',
      'x-target-url': targetUrl,
      'x-user-api-key': isVertex ? formatVertexProxyKeyValue(config.apiKey, apiKeyHeader) : (config.apiKey || ''),
      'x-api-key-header': apiKeyHeader,
      'x-proxy-purpose': resolveProxyPurpose(options),
    };
    if (stream) headers.Accept = 'text/event-stream';
    if (isClaude) {
      headers['anthropic-version'] = '2023-06-01';
      headers['anthropic-beta'] = 'prompt-caching-2024-07-31';
    }

    let body;
    if (isVertex) {
      body = buildVertexPayload(messages, { ...options, apiUrl: targetUrl });
    } else {
      const converted = isClaude && typeof this.adapter?._convertMessages === 'function'
        ? this.adapter._convertMessages(messages)
        : { messages: normalizeOpenAIMessageOrder(isDeepSeekMode(config) ? prepareDeepSeekMessages(messages) : messages) };
      body = {
        model: config.model,
        messages: converted.messages,
        temperature: options.temperature ?? 0.9,
        stream: stream || false,
      };
      if (isClaude) body.max_tokens = resolveRequiredMaxTokens(options);
      else applyOptionalMaxTokens(body, options);
      // Keep proxied OpenAI-compatible streaming aligned with the direct adapter.
      // Some relays do not start their SSE response unless stream_options is present.
      if (stream && !isClaude) body.stream_options = { include_usage: true };
      if (converted.system) body.system = converted.system;
      if (options.top_p !== undefined) body.top_p = options.top_p;
      body = applyDeepSeekRequest(body, config);
    }
    let streamedContent = '';

    try {
      // useProxy 是显式配置；不能再按部署 hostname 把请求静默改成浏览器直连。
      const response = await fetch('/api/ai-proxy', {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: requestController.signal,
      });

      if (!response.ok) {
        const err = await response.text().catch(() => '');
        const statusError = new Error(`代理错误 ${response.status}: ${err.slice(0, 200)}`);
        statusError.statusCode = response.status;
        statusError.isRateLimited = response.status === 429;
        statusError.isAuthError = response.status === 401 || response.status === 403;
        statusError.isOverloaded = response.status >= 500;
        throw statusError;
      }

      let data;
      if (stream && response.body) {
        let lastUsage = null;
        const consumed = await consumeStreamingBody(response.body, payload => {
          if (payload.trim() === '[DONE]') return STREAM_COMPLETE;
          const event = parseSseJsonPayload(payload, '代理 AI');
          if (event.usage) lastUsage = { ...lastUsage, ...event.usage };
          if (event.message?.usage) lastUsage = { ...lastUsage, ...event.message.usage };
          const vertexUsage = extractVertexUsage(event);
          if (vertexUsage) lastUsage = { ...lastUsage, ...vertexUsage };
          const streamError = createStreamPayloadError(event, '代理 AI');
          if (streamError) {
            streamError.partialResponse = streamedContent || null;
            throw streamError;
          }
          const text = visibleResponseText(event);
          if (text) { streamedContent += text; onChunk?.(text); }
          emitCompletionMetadata(options, event);
          emitReasoning(options, event);
          if (event.type === 'message_stop') return STREAM_COMPLETE;
        }, requestController.signal);
        if (lastUsage) eventBus.emit('ai:usage', { ...lastUsage, model: config.model });
        if (consumed.eventCount > 0) {
          if (streamedContent.trim()) return streamedContent;
          if (!recoveryAttempt && !options.strictSingleRequest && !isDeepSeekMode(config)) {
            const recoveryOptions = { ...options };
            const requestedTokens = Number(body.max_tokens ?? body.generationConfig?.maxOutputTokens);
            if (requestedTokens > 0) {
              recoveryOptions.max_tokens = Math.min(16000, Math.max(4096, requestedTokens * 2));
            }
            const recovered = await this._proxyChat(
              messages, recoveryOptions, false, undefined, detailed, true
            );
            const recoveredText = detailed ? recovered?.text : recovered;
            if (String(recoveredText || '').trim()) {
              onChunk?.(recoveredText);
              return recovered;
            }
          }
          throw new Error('代理 AI 流已结束，但没有返回有效正文');
        }
        data = parseJsonResponse(consumed.rawText, '代理 AI');
      } else {
        data = await response.json();
      }

      // 非流式或未按流返回（例如报错提示 / Vertex JSON 数组响应）
      if (isVertex && Array.isArray(data)) {
        const collapsed = collapseVertexResponse(data, options, config.model);
        if (recoveryAttempt && !String(collapsed.text || '').trim()) {
          throw new Error('代理 AI 非流式恢复仍未返回有效正文');
        }
        if (stream && collapsed.text) onChunk?.(collapsed.text);
        return detailed ? collapsed : collapsed.text;
      }
      if (data.error) {
        throw createStreamPayloadError(data, '代理 AI');
      }
      const usage = data.usage || extractVertexUsage(data);
      if (usage) eventBus.emit('ai:usage', { ...usage, model: config.model });
      emitCompletionMetadata(options, data);
      emitReasoning(options, data);
      const text = visibleResponseText(data);
      if (recoveryAttempt && !String(text || '').trim()) {
        throw new Error('代理 AI 非流式恢复仍未返回有效正文');
      }
      if (stream && text) onChunk?.(text);
      if (detailed) {
        return {
          text,
          finishReason: isClaude
            ? (data.stop_reason ?? null)
            : (isVertex ? (data.candidates?.[0]?.finishReason ?? null) : (data.choices?.[0]?.finish_reason ?? null)),
          usage: usage ?? null
        };
      }
      return text;
    } catch (e) {
      const partial = e.partialResponse || streamedContent || null;
      if (partial) e.partialResponse = partial;
      if (e.name === 'AbortError' || requestController.signal.aborted) {
        const aborted = normalizeAbortError(e, requestController.signal);
        aborted.partialResponse = partial;
        throw aborted;
      }
      if (e?._proxyChatWrapped === true) throw e;
      const wrapped = new Error(`代理请求失败: ${e.message}`);
      wrapped.cause = e;
      wrapped.partialResponse = partial;
      wrapped.isAuthError = e.isAuthError;
      wrapped.isRateLimited = e.isRateLimited;
      wrapped.isOverloaded = e.isOverloaded;
      wrapped.statusCode = e.statusCode;
      Object.defineProperty(wrapped, '_proxyChatWrapped', { value: true });
      throw wrapped;
    } finally {
      parentSignal?.removeEventListener('abort', abortFromParent);
      if (this._abortController === requestController) this._abortController = null;
    }
  }

  _buildApiUrl(stream = false) {
    const config = this._config || {};
    const backend = config.backend || 'openai';
    const baseUrl = normalizeApiBaseUrl(config.apiUrl || '', backend);
    switch (backend) {
      case 'claude':
        return `${baseUrl || 'https://api.anthropic.com/v1'}/messages`;
      case 'vertex':
        return buildVertexEndpointUrl(baseUrl || DEFAULT_VERTEX_API_URL, config.model, stream, config.apiKey);
      case 'deepseek':
        return `${baseUrl || 'https://api.deepseek.com/v1'}/chat/completions`;
      case 'openai':
      case 'custom':
      default:
        return `${baseUrl || 'https://api.openai.com/v1'}/chat/completions`;
    }
  }

  async listModels(config = this._config || {}) {
    const backend = config.backend || 'openai';
    if (!config.apiUrl && backend === 'deepseek') config = { ...config, apiUrl: 'https://api.deepseek.com/v1' };
    if (!config.apiUrl && backend === 'claude') config = { ...config, apiUrl: 'https://api.anthropic.com/v1' };
    if (!config.apiUrl && backend === 'vertex') config = { ...config, apiUrl: DEFAULT_VERTEX_API_URL };
    if (!config.apiUrl) throw new Error('请先填写 API 地址');
    if (backend === 'claude') return ClaudeAdapter.listModels(config);
    if (backend === 'vertex') return VertexAdapter.listModels(config);
    return OpenAICompatibleAdapter.listModels(config);
  }

  getConfig() {
    return this._config;
  }

  isConfigured() {
    if (this.adapter instanceof TavernAdapter) return true;
    return this.adapter?.validateConfig(this._config || {}) ?? false;
  }
}

export const aiClient = new AIClient();
export default aiClient;
