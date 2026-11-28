import { showToast } from './toast';
import { getApiConfig } from './apiConfig';

/**
 * Analyzes OCR text with the backend proxy server.
 * All direct Gemini SDK calls and client-side API keys have been removed.
 *
 * NOTE: EXPO_PUBLIC_API_TOKEN is bundled in the app and is extractable,
 * serving as a basic speed bump. All prompting and secret management
 * happens strictly on the backend.
 *
 * @param {string} text - Raw OCR extracted text.
 * @param {'HEALTH' | 'LEGAL' | 'ACADEMIC'} mode - The analysis mode.
 * @returns {Promise<{success: boolean, data?: string, error?: string}>}
 */
export async function callGemini(text, mode = 'HEALTH') {
  if (!text || text.trim().length === 0) {
    return {
      success: false,
      error: 'No text provided for analysis.',
    };
  }

  const { isValid, apiUrl, apiToken, error: configError } = getApiConfig();

  if (!isValid) {
    showToast(configError || 'Backend server configuration missing');
    return {
      success: false,
      error: configError || 'Backend proxy server is not configured.',
    };
  }

  try {
    const headers = {
      'Content-Type': 'application/json',
    };

    if (apiToken) {
      headers['Authorization'] = `Bearer ${apiToken}`;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 20000); // 20s timeout

    const response = await fetch(`${apiUrl}/api/analyze`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text, mode }),
      signal: controller.signal,
    }).finally(() => {
      clearTimeout(timeoutId);
    });

    const result = await response.json().catch(() => ({}));

    if (response.ok && result.success && result.data) {
      return {
        success: true,
        data: result.data,
      };
    }

    // Backend returned an error response
    const errorMessage = result.error || 'AI analysis request failed on backend.';
    showToast(errorMessage);
    return {
      success: false,
      error: errorMessage,
    };
  } catch (error) {
    const isTimeout = error.name === 'AbortError';
    const userFriendlyError = isTimeout
      ? 'Analysis timed out. Please check your internet connection.'
      : 'Backend server is unreachable. Please check your connection.';

    showToast(userFriendlyError);

    if (__DEV__) {
      console.warn('[Proxy analysis error]:', error.message);
    }

    return {
      success: false,
      error: userFriendlyError,
    };
  }
}
