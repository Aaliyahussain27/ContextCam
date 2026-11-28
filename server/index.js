require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const crypto = require('crypto');
const { GoogleGenerativeAI } = require('@google/generative-ai');

const app = express();
const PORT = process.env.PORT || 3001;
const API_KEY = process.env.GEMINI_API_KEY;
const API_TOKEN = process.env.API_TOKEN;

// ---------------------------------------------------------------------------
// Strict Startup Checks: Refuse to start without necessary credentials
// ---------------------------------------------------------------------------
if (!API_KEY) {
  console.error('[FATAL] GEMINI_API_KEY is not defined in environment. Server refusing to start.');
  process.exit(1);
}

if (!API_TOKEN) {
  console.error('[FATAL] API_TOKEN is not defined in environment. Server refusing to start.');
  process.exit(1);
}

const genAI = new GoogleGenerativeAI(API_KEY);

// Model fallback candidates
const MODEL_CANDIDATES = ['gemini-3.8-flash', 'gemini-flash-latest'];

// ---------------------------------------------------------------------------
// Security Headers via Helmet
// ---------------------------------------------------------------------------
app.use(helmet());

// ---------------------------------------------------------------------------
// CORS: Restrictive configuration based on explicit ALLOWED_ORIGINS
// Mobile apps do not send Origin headers and do not rely on CORS.
// ---------------------------------------------------------------------------
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
  : [];

const corsOptions = {
  origin: (origin, callback) => {
    // Allow non-browser requests (like mobile apps, curl, server-to-server) where origin is undefined
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(new Error('Not allowed by CORS'));
  },
  methods: ['POST', 'GET'],
  allowedHeaders: ['Content-Type', 'Authorization'],
};

app.use(cors(corsOptions));

// ---------------------------------------------------------------------------
// Rate Limiter for Failed Authentication Attempts
// Keyed by IP: after 10 failures within 15 minutes, return 429 immediately.
// ---------------------------------------------------------------------------
const authFailuresMap = new Map();
const AUTH_FAIL_LIMIT = 10;
const AUTH_FAIL_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

function checkAuthFailureLimit(ip) {
  const now = Date.now();
  const windowStart = now - AUTH_FAIL_WINDOW_MS;
  const failures = (authFailuresMap.get(ip) || []).filter((t) => t > windowStart);
  authFailuresMap.set(ip, failures);
  return failures.length >= AUTH_FAIL_LIMIT;
}

function recordAuthFailure(ip) {
  const now = Date.now();
  const windowStart = now - AUTH_FAIL_WINDOW_MS;
  const failures = (authFailuresMap.get(ip) || []).filter((t) => t > windowStart);
  failures.push(now);
  authFailuresMap.set(ip, failures);
}

// Clean up auth failure map every 15 minutes
setInterval(() => {
  const cutoff = Date.now() - AUTH_FAIL_WINDOW_MS;
  for (const [ip, timestamps] of authFailuresMap) {
    const valid = timestamps.filter((t) => t > cutoff);
    if (valid.length === 0) authFailuresMap.delete(ip);
    else authFailuresMap.set(ip, valid);
  }
}, AUTH_FAIL_WINDOW_MS);

// ---------------------------------------------------------------------------
// Constant-Time Token Comparison
// Length check first, followed by crypto.timingSafeEqual.
// ---------------------------------------------------------------------------
function safeCompareTokens(providedToken, expectedToken) {
  if (typeof providedToken !== 'string' || typeof expectedToken !== 'string') {
    return false;
  }
  const providedBuffer = Buffer.from(providedToken, 'utf8');
  const expectedBuffer = Buffer.from(expectedToken, 'utf8');

  if (providedBuffer.length !== expectedBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(providedBuffer, expectedBuffer);
}

// ---------------------------------------------------------------------------
// Authentication Middleware
// Enforce Authorization: Bearer <API_TOKEN> on all /api/* routes.
// NOTE: EXPO_PUBLIC_API_TOKEN sent by the mobile app is extractable from the
// client bundle and acts only as a speed bump against casual abuse.
// TODO: Replace shared token with real user authentication (e.g. JWT/OAuth/Firebase Auth).
// ---------------------------------------------------------------------------
function authenticateToken(req, res, next) {
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';

  // 1. Check if IP exceeded failed authentication attempt threshold
  if (checkAuthFailureLimit(clientIp)) {
    return res.status(429).json({
      success: false,
      error: 'Too many failed authentication attempts. Please try again in 15 minutes.',
    });
  }

  const authHeader = req.headers['authorization'];
  if (!authHeader) {
    recordAuthFailure(clientIp);
    return res.status(401).json({ success: false, error: 'Authorization header required' });
  }

  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') {
    recordAuthFailure(clientIp);
    return res.status(401).json({ success: false, error: 'Invalid Authorization format. Expected: Bearer <token>' });
  }

  const token = parts[1];
  if (!safeCompareTokens(token, API_TOKEN)) {
    recordAuthFailure(clientIp);
    return res.status(403).json({ success: false, error: 'Invalid authentication token' });
  }

  req.apiToken = token;
  next();
}

app.use('/api', authenticateToken);

// ---------------------------------------------------------------------------
// Rate Limiter
// Rate limit by token when present, falling back to IP address.
// 30 requests per minute.
// ---------------------------------------------------------------------------
const rateLimitMap = new Map();
const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60000;

function rateLimit(req, res, next) {
  const identifier = req.apiToken || req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const windowStart = now - RATE_WINDOW_MS;

  let requests = rateLimitMap.get(identifier) || [];
  requests = requests.filter((t) => t > windowStart);

  if (requests.length >= RATE_LIMIT) {
    return res.status(429).json({
      success: false,
      error: 'Rate limit exceeded. Try again in a minute.',
    });
  }

  requests.push(now);
  rateLimitMap.set(identifier, requests);
  next();
}

// Clean up old rate-limit entries every 5 minutes
setInterval(() => {
  const cutoff = Date.now() - RATE_WINDOW_MS;
  for (const [key, timestamps] of rateLimitMap) {
    const filtered = timestamps.filter((t) => t > cutoff);
    if (filtered.length === 0) rateLimitMap.delete(key);
    else rateLimitMap.set(key, filtered);
  }
}, 300000);

app.use(rateLimit);

// ---------------------------------------------------------------------------
// Mode-to-Prompt Mapping
// Copied exactly from src/utils/processingService.js.
// Clients can no longer send arbitrary prompts.
// Extra or unknown fields (e.g. client-sent prompt) are ignored.
// ---------------------------------------------------------------------------
const MODE_PROMPTS = {
  HEALTH: 'Identify key ingredients, dosages, and explain what each ingredient does in plain terms. Highlight any common allergens or usage warnings.',
  LEGAL: 'Extract key obligations, deadlines, and potential liability risks in simple, non-lawyer plain English.',
  ACADEMIC: 'Explain the core concept or formula with a clear definition, step-by-step mathematical breakdown, and a real-world intuition example.',
};

// ---------------------------------------------------------------------------
// Error Classification Helper
// ---------------------------------------------------------------------------
function handleNonRecoverableError(err, res) {
  const msg = err?.message || '';
  if (msg.includes('429')) {
    res.status(429).json({ success: false, error: 'API rate limit exceeded. Please try again later.' });
    return true;
  }
  if (msg.includes('401') || msg.includes('403') || msg.includes('API_KEY_INVALID')) {
    console.error('[CRITICAL] Server Gemini API key is invalid or unauthorized.');
    res.status(502).json({ success: false, error: 'AI service configuration error. Please contact support.' });
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// POST /api/ocr -- 10 MB body limit
// ---------------------------------------------------------------------------
app.post('/api/ocr', express.json({ limit: '10mb' }), async (req, res) => {
  try {
    const { imageBase64, mimeType } = req.body;

    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return res.status(400).json({ success: false, error: 'imageBase64 string is required' });
    }

    // Limit base64 length to approximately 10MB in base64 string length (~14 million chars)
    if (imageBase64.length > 14 * 1024 * 1024) {
      return res.status(400).json({ success: false, error: 'Image exceeds maximum allowable size' });
    }

    const normalizedMime = (mimeType || 'image/jpeg').toLowerCase();
    if (normalizedMime !== 'image/jpeg' && normalizedMime !== 'image/png') {
      return res.status(400).json({ success: false, error: 'Invalid mimeType. Allowed: image/jpeg, image/png' });
    }

    let lastError = null;

    for (const modelName of MODEL_CANDIDATES) {
      try {
        const model = genAI.getGenerativeModel({ model: modelName });
        const response = await model.generateContent([
          {
            inlineData: {
              mimeType: normalizedMime,
              data: imageBase64,
            },
          },
          'Extract ALL readable text from this image accurately. Return ONLY the raw extracted text without markdown formatting, code fences, commentary, or summaries.',
        ]);

        const text = response?.response?.text()?.trim() || '';
        if (text) {
          return res.json({ success: true, text });
        }
      } catch (err) {
        lastError = err;
        if (handleNonRecoverableError(err, res)) return;
      }
    }

    console.error('[OCR failure across models]:', lastError?.message);
    res.status(502).json({
      success: false,
      error: 'OCR processing failed. Please try again later.',
    });
  } catch (error) {
    console.error('[OCR endpoint exception]:', error.message);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/analyze -- 100 KB body limit
// Input validation:
// - text: string, max 20,000 characters
// - mode: one of 'HEALTH', 'LEGAL', 'ACADEMIC'
// - Extra/unknown fields (e.g. client 'prompt') are explicitly ignored
// ---------------------------------------------------------------------------
app.post('/api/analyze', express.json({ limit: '100kb' }), async (req, res) => {
  try {
    const { text, mode } = req.body;

    if (!text || typeof text !== 'string') {
      return res.status(400).json({ success: false, error: 'Valid text string is required' });
    }

    if (text.length > 20000) {
      return res.status(400).json({ success: false, error: 'Text exceeds maximum length of 20,000 characters' });
    }

    const selectedMode = (typeof mode === 'string' ? mode.toUpperCase() : '') || 'HEALTH';
    const serverPrompt = MODE_PROMPTS[selectedMode];

    if (!serverPrompt) {
      return res.status(400).json({
        success: false,
        error: 'Invalid mode. Allowed modes: HEALTH, LEGAL, ACADEMIC',
      });
    }

    const fullPrompt = `${serverPrompt}\n\nText to analyze:\n"""\n${text}\n"""`;

    let lastError = null;

    for (const modelName of MODEL_CANDIDATES) {
      try {
        const model = genAI.getGenerativeModel({ model: modelName });
        const response = await model.generateContent(fullPrompt);
        const data = response?.response?.text()?.trim() || '';

        if (data) {
          return res.json({ success: true, data });
        }
      } catch (err) {
        lastError = err;
        if (handleNonRecoverableError(err, res)) return;
      }
    }

    console.error('[Analyze failure across models]:', lastError?.message);
    res.status(502).json({
      success: false,
      error: 'Analysis processing failed. Please try again later.',
    });
  } catch (error) {
    console.error('[Analyze endpoint exception]:', error.message);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
app.listen(PORT, () => {
  console.log(`ContextCam hardened proxy server running on port ${PORT}`);
});
