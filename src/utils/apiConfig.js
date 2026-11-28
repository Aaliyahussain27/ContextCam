/**
 * Network configuration helper for backend communication.
 * Validates backend URLs and securely manages token retrieval.
 *
 * NOTE ON SECURITY:
 * EXPO_PUBLIC_API_TOKEN is bundled directly inside the mobile app client binary.
 * In any client app, public environment variables can be inspected and extracted.
 * This shared token acts only as a basic speed bump to prevent open public abuse
 * of the backend proxy. It is NOT a substitute for user authentication.
 */

export function getApiConfig() {
  const apiUrl = (process.env.EXPO_PUBLIC_API_URL || '').trim().replace(/\/+$/, '');
  const apiToken = (process.env.EXPO_PUBLIC_API_TOKEN || '').trim();

  if (!apiUrl) {
    return {
      isValid: false,
      apiUrl: '',
      apiToken,
      error: 'Backend API URL is not configured. Please set EXPO_PUBLIC_API_URL.',
    };
  }

  // Enforce transport security: Release builds must use https://
  // http:// is permitted strictly during local development (__DEV__ === true)
  if (!__DEV__ && !apiUrl.startsWith('https://')) {
    const errorMsg = 'Insecure connection blocked: Production builds must use HTTPS.';
    if (__DEV__) {
      console.error(`[API Config]: ${errorMsg} Got: ${apiUrl}`);
    }
    return {
      isValid: false,
      apiUrl: '',
      apiToken,
      error: errorMsg,
    };
  }

  return {
    isValid: true,
    apiUrl,
    apiToken,
    error: null,
  };
}
