import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  AIClient,
  DEFAULT_GEMINI_STUDIO_API_URL,
  DEFAULT_VERTEX_API_URL,
  DEFAULT_VERTEX_MODELS,
  buildVertexEndpointUrl,
  buildVertexOfficialBaseUrl,
  buildVertexPayload,
  encodeVertexServiceAccountHeader,
  extractVertexUsage,
  normalizeApiBaseUrl,
  normalizeVertexModelId,
  parseVertexServiceAccount,
  parseVertexUrlSettings,
  resolveVertexKeyHeader,
  resolveVertexModelsBaseUrl
} from '../js/core/ai-client.js';
import {
  createVertexServiceAccountJwt,
  exchangeVertexServiceAccountToken,
  parseVertexServiceAccountJson
} from '../server/api/ai-proxy.js';
import { eventBus } from '../js/core/event-bus.js';
import { isDeepSeekMode, readTokenUsage } from '../js/core/deepseek-mode.js';
import { deriveImageApiKeyHeader } from '../js/ui/image-studio-controller.js';
import { normalizeMainPanelApiScheme } from '../js/multiplayer/main-api-scheme-bridge.js';

let passed = 0;

async function test(name, fn) {
  await fn();
  passed++;
  console.log(`PASS: ${name}`);
}

await test('Vertex URL normalization and endpoint construction cover Express, Regional, Gemini and relay formats', () => {
  assert.equal(
    normalizeApiBaseUrl('https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-pro:streamGenerateContent?alt=sse', 'vertex'),
    'https://aiplatform.googleapis.com/v1/publishers/google'
  );
  assert.equal(
    normalizeApiBaseUrl('https://us-central1-aiplatform.googleapis.com/v1/projects/p1/locations/us-central1/publishers/google/models/gemini-2.5-flash:generateContent', 'vertex'),
    'https://us-central1-aiplatform.googleapis.com/v1/projects/p1/locations/us-central1/publishers/google'
  );
  assert.equal(
    normalizeApiBaseUrl('https://generativelanguage.googleapis.com/v1beta/models', 'vertex'),
    'https://generativelanguage.googleapis.com/v1beta'
  );
  assert.equal(normalizeVertexModelId('publishers/google/models/gemini-2.5-pro'), 'gemini-2.5-pro');
  assert.equal(normalizeVertexModelId('models/gemini-2.5-flash'), 'gemini-2.5-flash');
  assert.equal(
    buildVertexEndpointUrl('', 'models/gemini-2.5-pro', false),
    `${DEFAULT_VERTEX_API_URL}/models/gemini-2.5-pro:generateContent`
  );
  // 酒馆反代模式：裸域名 / 自定义前缀自动补全 /v1/publishers/google
  assert.equal(
    resolveVertexModelsBaseUrl('https://vertex-proxy.example.com'),
    'https://vertex-proxy.example.com/v1/publishers/google'
  );
  assert.equal(
    resolveVertexModelsBaseUrl('https://vertex-proxy.example.com/vertex'),
    'https://vertex-proxy.example.com/vertex/v1/publishers/google'
  );
  assert.equal(
    resolveVertexModelsBaseUrl('https://vertex-proxy.example.com/v1'),
    'https://vertex-proxy.example.com/v1/publishers/google'
  );
  assert.equal(
    buildVertexEndpointUrl('https://vertex-proxy.example.com', 'gemini-2.5-pro', true),
    'https://vertex-proxy.example.com/v1/publishers/google/models/gemini-2.5-pro:streamGenerateContent?alt=sse'
  );
  // Gemini AI Studio / v1beta 保持原样
  assert.equal(
    buildVertexEndpointUrl('https://relay.example.com/v1beta', 'gemini-2.5-pro', true),
    'https://relay.example.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse'
  );
  assert.equal(
    resolveVertexModelsBaseUrl('https://generativelanguage.googleapis.com'),
    'https://generativelanguage.googleapis.com/v1beta'
  );
  // 酒馆官方 Express URL 构造与反解析
  assert.equal(buildVertexOfficialBaseUrl('global', ''), 'https://aiplatform.googleapis.com/v1/publishers/google');
  assert.equal(buildVertexOfficialBaseUrl('us-central1', ''), 'https://us-central1-aiplatform.googleapis.com/v1/publishers/google');
  assert.equal(
    buildVertexOfficialBaseUrl('us-central1', 'my-proj'),
    'https://aiplatform.googleapis.com/v1/projects/my-proj/locations/us-central1/publishers/google'
  );
  assert.deepEqual(
    parseVertexUrlSettings('https://aiplatform.googleapis.com/v1/projects/my-proj/locations/europe-west1/publishers/google'),
    { mode: 'express', projectId: 'my-proj', region: 'europe-west1' }
  );
  assert.deepEqual(
    parseVertexUrlSettings(DEFAULT_GEMINI_STUDIO_API_URL),
    { mode: 'studio', region: 'global', projectId: '' }
  );
  assert.deepEqual(
    parseVertexUrlSettings('https://vertex-proxy.example.com'),
    { mode: 'proxy', region: 'global', projectId: '' }
  );
});

await test('Vertex key header matches SillyTavern: query:key for Google official endpoints, Bearer for reverse proxies & OAuth', () => {
  assert.equal(resolveVertexKeyHeader('AQ.Ab8RN6-example', 'https://aiplatform.googleapis.com/v1/publishers/google'), 'query:key');
  assert.equal(resolveVertexKeyHeader('AIzaSy-example', 'https://generativelanguage.googleapis.com/v1beta'), 'query:key');
  assert.equal(resolveVertexKeyHeader('ya29.a0AfH6SM-example', 'https://us-central1-aiplatform.googleapis.com/v1'), 'Authorization');
  assert.equal(resolveVertexKeyHeader('proxy-pass-123', 'https://vertex-proxy.example.com'), 'Authorization');
  assert.equal(deriveImageApiKeyHeader({ backend: 'vertex', apiKey: 'AIzaSy-test', apiUrl: 'https://aiplatform.googleapis.com/v1/publishers/google' }), 'x-goog-api-key');
  assert.equal(deriveImageApiKeyHeader({ backend: 'vertex', apiKey: 'proxy-pass', apiUrl: 'https://vertex-proxy.example.com' }), 'Authorization');
  assert.equal(deriveImageApiKeyHeader({ backend: 'vertex', apiKey: 'ya29.token' }), 'Authorization');
});

await test('buildVertexPayload converts systemInstruction, merges consecutive roles, and respects max_tokens=0', () => {
  const payload = buildVertexPayload([
    { role: 'system', content: '规则一' },
    { role: 'system', content: '规则二' },
    { role: 'user', content: '第一句' },
    { role: 'user', content: '第二句' },
    { role: 'assistant', content: '   ' },
    { role: 'assistant', content: '回应' },
    { role: 'user', content: '继续' }
  ], { temperature: 0.7, top_p: 0.9, max_tokens: 2048 });

  assert.deepEqual(payload.systemInstruction, { parts: [{ text: '规则一\n\n规则二' }] });
  assert.deepEqual(payload.contents, [
    { role: 'user', parts: [{ text: '第一句' }, { text: '第二句' }] },
    { role: 'model', parts: [{ text: '回应' }] },
    { role: 'user', parts: [{ text: '继续' }] }
  ]);
  assert.deepEqual(payload.generationConfig, {
    temperature: 0.7,
    topP: 0.9,
    maxOutputTokens: 2048
  });
  // Vertex 默认带齐 10 项 SillyTavern GEMINI_SAFETY + VERTEX_SAFETY（全 OFF）
  assert.equal(payload.safetySettings.length, 10);
  assert.equal(payload.safetySettings.every(item => item.threshold === 'OFF'), true);
  assert.equal(payload.safetySettings.some(item => item.category === 'HARM_CATEGORY_JAILBREAK'), true);

  // Gemini AI Studio 域名仅带 5 项 GEMINI_SAFETY
  const studioPayload = buildVertexPayload(
    [{ role: 'assistant', content: '开场白' }],
    { apiUrl: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent' }
  );
  assert.equal(studioPayload.safetySettings.length, 5);
  assert.equal(studioPayload.contents[0].role, 'user');
  assert.equal(studioPayload.contents[1].role, 'model');

  const agentPayload = buildVertexPayload([{ role: 'user', content: 'hi' }], { max_tokens: 0 });
  assert.equal('maxOutputTokens' in agentPayload.generationConfig, false);
});

await test('extractVertexUsage maps Vertex usageMetadata to unified token usage metrics', () => {
  const usage = extractVertexUsage({
    usageMetadata: {
      promptTokenCount: 1200,
      candidatesTokenCount: 350,
      thoughtsTokenCount: 90,
      cachedContentTokenCount: 400
    }
  });
  const parsed = readTokenUsage(usage);
  assert.equal(parsed.input, 1200);
  assert.equal(parsed.output, 350);
  assert.equal(parsed.reasoning, 90);
  assert.equal(parsed.hit, 400);
  assert.equal(parsed.miss, 800);
  assert.equal(parsed.cacheKnown, true);
});

await test('Vertex direct streaming separates thought parts from visible text and emits usage & finishReason', async () => {
  const originalFetch = globalThis.fetch;
  const originalLocation = globalThis.location;
  globalThis.location = { hostname: 'localhost' };

  let capturedUrl = '';
  let capturedHeaders = null;
  let capturedBody = null;
  globalThis.fetch = async (url, init) => {
    capturedUrl = String(url);
    capturedHeaders = init?.headers || {};
    capturedBody = JSON.parse(init?.body || '{}');
    const sse = [
      `data: ${JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: '先推演局势', thought: true }] } }]
      })}`,
      `data: ${JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: '木叶村的清晨' }] } }]
      })}`,
      `data: ${JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: '薄雾未散。' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 120, thoughtsTokenCount: 40, cachedContentTokenCount: 100 }
      })}`,
      ''
    ].join('\n\n');
    return new Response(sse, { headers: { 'Content-Type': 'text/event-stream' } });
  };

  const usages = [];
  const offUsage = eventBus.on('ai:usage', payload => usages.push(payload));
  try {
    const client = new AIClient();
    client.configure({
      backend: 'vertex',
      apiUrl: 'https://aiplatform.googleapis.com/v1/publishers/google',
      apiKey: 'AQ.test-key',
      model: 'models/gemini-2.5-pro',
      useProxy: false
    });

    const chunks = [];
    const thoughts = [];
    const finishes = [];
    const text = await client.chatStream(
      [{ role: 'system', content: '你是火影旁白' }, { role: 'user', content: '开始' }],
      {
        maxRetries: 0,
        onReasoning: t => thoughts.push(t),
        onFinish: f => finishes.push(f)
      },
      chunk => chunks.push(chunk)
    );

    assert.equal(capturedUrl, 'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-pro:streamGenerateContent?alt=sse&key=AQ.test-key');
    assert.equal(capturedHeaders['x-goog-api-key'], undefined);
    assert.equal(capturedHeaders.Authorization, undefined);
    assert.deepEqual(capturedBody.systemInstruction, { parts: [{ text: '你是火影旁白' }] });
    assert.equal(text, '木叶村的清晨薄雾未散。');
    assert.deepEqual(chunks, ['木叶村的清晨', '薄雾未散。']);
    assert.deepEqual(thoughts, ['先推演局势']);
    assert.deepEqual(finishes, [{ finishReason: 'STOP' }]);
    assert.equal(usages.length, 1);
    assert.equal(usages[0].prompt_tokens, 500);
    assert.equal(usages[0].completion_tokens, 120);
  } finally {
    offUsage();
    globalThis.fetch = originalFetch;
    if (originalLocation === undefined) delete globalThis.location;
    else globalThis.location = originalLocation;
  }
});

await test('Vertex proxied chatStream and chatDetailed route via /api/ai-proxy with correct headers and endpoints', async () => {
  const originalFetch = globalThis.fetch;
  const originalLocation = globalThis.location;
  globalThis.location = { hostname: 'www.qiwu.asia' };

  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), headers: init?.headers || {}, body: JSON.parse(init?.body || '{}') });
    if (requests.length === 1) {
      const sse = [
        `data: ${JSON.stringify({
          candidates: [{ content: { role: 'model', parts: [{ text: '代理流正文' }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 50 }
        })}`,
        ''
      ].join('\n\n');
      return new Response(sse, { headers: { 'Content-Type': 'text/event-stream' } });
    }
    return new Response(JSON.stringify({
      candidates: [{ content: { role: 'model', parts: [{ text: '代理非流正文' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 80 }
    }), { headers: { 'Content-Type': 'application/json' } });
  };

  try {
    const client = new AIClient();
    client.configure({
      backend: 'vertex',
      apiUrl: 'https://us-central1-aiplatform.googleapis.com/v1/projects/demo/locations/us-central1/publishers/google',
      apiKey: 'ya29.oauth-token',
      model: 'gemini-2.5-flash',
      useProxy: true
    });

    const streamed = await client.chatStream([{ role: 'user', content: '测试流式' }], { maxRetries: 0 });
    const detailed = await client.chatDetailed([{ role: 'user', content: '测试非流' }], {});

    assert.equal(streamed, '代理流正文');
    assert.equal(detailed.text, '代理非流正文');
    assert.equal(detailed.finishReason, 'STOP');
    assert.equal(detailed.usage.prompt_tokens, 300);

    assert.equal(requests[0].url, '/api/ai-proxy');
    assert.equal(
      requests[0].headers['x-target-url'],
      'https://us-central1-aiplatform.googleapis.com/v1/projects/demo/locations/us-central1/publishers/google/models/gemini-2.5-flash:streamGenerateContent?alt=sse'
    );
    assert.equal(requests[0].headers['x-api-key-header'], 'Authorization');
    assert.equal(
      requests[1].headers['x-target-url'],
      'https://us-central1-aiplatform.googleapis.com/v1/projects/demo/locations/us-central1/publishers/google/models/gemini-2.5-flash:generateContent'
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalLocation === undefined) delete globalThis.location;
    else globalThis.location = originalLocation;
  }
});

await test('Vertex listModels returns built-in models for official Vertex, and parses or falls back cleanly for Studio/relays', async () => {
  const originalFetch = globalThis.fetch;
  const originalLocation = globalThis.location;
  globalThis.location = { hostname: 'localhost' };

  let call = 0;
  globalThis.fetch = async () => {
    call++;
    if (call === 1) {
      return new Response(JSON.stringify({
        models: [
          { name: 'models/gemini-2.5-pro' },
          { name: 'publishers/google/models/gemini-2.5-flash' }
        ]
      }), { headers: { 'Content-Type': 'application/json' } });
    }
    if (call === 2) {
      return new Response(JSON.stringify({
        data: [{ id: 'gemini-2.5-pro' }, { id: 'gemini-2.0-flash' }]
      }), { headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('Not Found', { status: 404 });
  };

  try {
    const client = new AIClient();
    // 官方 Vertex AI 不发网络请求，直接返回内置常用模型
    const officialVertexList = await client.listModels({
      backend: 'vertex',
      apiUrl: 'https://aiplatform.googleapis.com/v1/publishers/google',
      apiKey: 'AQ.key'
    });
    assert.equal(call, 0);
    assert.deepEqual(officialVertexList, [...DEFAULT_VERTEX_MODELS]);

    const nativeList = await client.listModels({
      backend: 'vertex',
      apiUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'AIza-key'
    });
    const relayList = await client.listModels({
      backend: 'vertex',
      apiUrl: 'https://relay.example.com/v1',
      apiKey: 'relay-key'
    });
    const fallbackList = await client.listModels({
      backend: 'vertex',
      apiUrl: 'https://no-models-relay.example.com',
      apiKey: 'relay-key'
    });
    assert.deepEqual(nativeList, ['gemini-2.5-flash', 'gemini-2.5-pro']);
    assert.deepEqual(relayList, ['gemini-2.0-flash', 'gemini-2.5-pro']);
    assert.deepEqual(fallbackList, [...DEFAULT_VERTEX_MODELS]);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalLocation === undefined) delete globalThis.location;
    else globalThis.location = originalLocation;
  }
});

await test('Vertex is excluded from DeepSeek mode, rejected cleanly by multiplayer bridge, and allowed by server proxy header whitelist', () => {
  assert.equal(isDeepSeekMode({ backend: 'vertex', adaptationMode: 'deepseek' }), false);
  assert.throws(
    () => normalizeMainPanelApiScheme({ backend: 'vertex', apiUrl: DEFAULT_VERTEX_API_URL, model: 'gemini-2.5-pro' }),
    error => error?.code === 'MULTIPLAYER_API_SCHEME_UNSUPPORTED'
  );
  const proxySource = fs.readFileSync(new URL('../server/api/ai-proxy.js', import.meta.url), 'utf8');
  assert.match(proxySource, /ALLOWED_KEY_HEADERS\s*=\s*\[[^\]]*'x-goog-api-key'/);
  assert.match(proxySource, /ALLOWED_KEY_HEADERS\s*=\s*\[[^\]]*'query:key'/);
  assert.match(proxySource, /ALLOWED_KEY_HEADERS\s*=\s*\[[^\]]*'vertex-sa-json'/);
});

await test('Vertex Full Version Service Account JSON parses, signs RS256 JWT, exchanges OAuth2 token with cache, and builds project endpoint', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  const saJson = JSON.stringify({
    type: 'service_account',
    project_id: 'konoha-vertex-123',
    private_key_id: 'kid-test-1',
    private_key: privateKey,
    client_email: 'naruto@konoha-vertex-123.iam.gserviceaccount.com'
  });

  // 前端解析、识别 mode=full、URL 自动补齐 project_id 与 Base64 编码
  const frontSa = parseVertexServiceAccount(saJson);
  assert.equal(frontSa?.projectId, 'konoha-vertex-123');
  assert.equal(resolveVertexKeyHeader(saJson, DEFAULT_VERTEX_API_URL), 'vertex-sa-json');
  assert.deepEqual(
    parseVertexUrlSettings('https://us-central1-aiplatform.googleapis.com/v1/publishers/google', saJson),
    { mode: 'full', region: 'us-central1', projectId: 'konoha-vertex-123' }
  );
  assert.equal(
    buildVertexEndpointUrl('https://us-central1-aiplatform.googleapis.com/v1/publishers/google', 'gemini-3.8-flash', true, saJson),
    'https://us-central1-aiplatform.googleapis.com/v1/projects/konoha-vertex-123/locations/us-central1/publishers/google/models/gemini-3.8-flash:streamGenerateContent?alt=sse'
  );

  // 服务端 Base64 解码 + RS256 JWT 验签
  const encoded = encodeVertexServiceAccountHeader(saJson);
  assert.equal(encoded.includes('\n'), false);
  const serverSa = parseVertexServiceAccountJson(encoded);
  assert.equal(serverSa.client_email, 'naruto@konoha-vertex-123.iam.gserviceaccount.com');

  const jwt = createVertexServiceAccountJwt(serverSa, 1700000000);
  const [h, p, sig] = jwt.split('.');
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${h}.${p}`);
  verifier.end();
  assert.equal(verifier.verify(publicKey, Buffer.from(sig, 'base64url')), true);

  // OAuth2 令牌换取 + 内存缓存命中（二次调用不重复请求）
  let exchangeCalls = 0;
  const mockRequestFn = async ({ url, body }) => {
    exchangeCalls++;
    assert.equal(url, 'https://oauth2.googleapis.com/token');
    assert.match(body, /grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer/);
    return {
      statusCode: 200,
      text: JSON.stringify({ access_token: 'ya29.mock-access-token', expires_in: 3600 })
    };
  };
  const token1 = await exchangeVertexServiceAccountToken(serverSa, { requestFn: mockRequestFn });
  const token2 = await exchangeVertexServiceAccountToken(serverSa, { requestFn: mockRequestFn });
  assert.equal(token1, 'ya29.mock-access-token');
  assert.equal(token2, 'ya29.mock-access-token');
  assert.equal(exchangeCalls, 1);
});

console.log(`ALL ${passed} VERTEX API REGRESSION TESTS PASSED`);
