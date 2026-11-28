import NetInfo from '@react-native-community/netinfo';
import { runLocalOCR } from './localOcr';
import { showToast } from './toast';
import { getApiConfig } from './apiConfig';

const CLOUD_OCR_TIMEOUT = 20000; // 20s - ensure we fall back to local OCR promptly

async function getIsOnline() {
  try {
    const netState = await NetInfo.fetch();
    return Boolean(netState.isConnected && netState.isInternetReachable !== false);
  } catch {
    return true;
  }
}

/**
 * Universal base64 converter that works across Web, iOS, Android, Expo Go, and Dev Client.
 * Prefer data URIs (camera capture now requests base64) so we skip fragile file:// fetch.
 */
async function getImageBase64(uri) {
  if (!uri) throw new Error('No image URI provided');

  if (uri.startsWith('data:')) {
    const parts = uri.split(',');
    return parts[1] || parts[0];
  }

  const response = await fetch(uri);
  const blob = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result;
      if (typeof result === 'string') {
        resolve(result.split(',')[1] || result);
      } else {
        reject(new Error('Failed to read image as Base64'));
      }
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function getMimeType(uri) {
  if (!uri) return 'image/jpeg';
  if (uri.startsWith('data:')) {
    const match = uri.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/);
    if (match) return match[1];
  }
  const ext = uri.split('?')[0].split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'png': return 'image/png';
    default: return 'image/jpeg';
  }
}

/**
 * Sends image data to backend proxy for OCR extraction.
 * No client-side Gemini SDK calls or keys.
 */
async function runProxyOCR(imagePath, apiUrl, apiToken) {
  const imageData = await getImageBase64(imagePath);
  const mimeType = getMimeType(imagePath);

  const headers = {
    'Content-Type': 'application/json',
  };
  if (apiToken) {
    headers['Authorization'] = `Bearer ${apiToken}`;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), CLOUD_OCR_TIMEOUT);

  try {
    const response = await fetch(`${apiUrl}/api/ocr`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ imageBase64: imageData, mimeType }),
      signal: controller.signal,
    });

    const result = await response.json().catch(() => ({}));

    if (response.ok && result.success && result.text) {
      return {
        success: true,
        text: result.text,
        isOffline: false,
      };
    }

    throw new Error(result.error || 'Proxy OCR failed');
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Hybrid OCR: Backend Proxy OCR when online, otherwise on-device OCR (ML Kit / Tesseract).
 * If the backend is unreachable or fails, cleanly switches to the local on-device OCR path.
 */
export async function runOCR(imagePath) {
  if (!imagePath) {
    showToast('No image provided for OCR');
    return {
      success: false,
      error: 'No image path provided',
      text: '',
    };
  }

  const { isValid, apiUrl, apiToken } = getApiConfig();

  try {
    const isOnline = await getIsOnline();

    if (isOnline && isValid) {
      showToast('Online: Extracting text with AI proxy...');
      try {
        const cloudResult = await runProxyOCR(imagePath, apiUrl, apiToken);
        if (cloudResult.success && cloudResult.text) {
          showToast('Text extracted successfully');
          return cloudResult;
        }
      } catch (cloudError) {
        if (__DEV__) {
          console.warn('[Proxy OCR failed, switching to local OCR]:', cloudError.message);
        }
        showToast('Cloud OCR unavailable. Switching to on-device OCR...');
      }
    } else if (!isValid && isOnline) {
      showToast('Backend proxy not configured. Using on-device OCR...');
    }

    // Direct fallback to existing local OCR path (ML Kit / Tesseract)
    return await runLocalOCR(imagePath);
  } catch (error) {
    const errorMsg = error?.message || 'OCR extraction failed';
    showToast(errorMsg);
    if (__DEV__) {
      console.error('[OCR Hybrid Service Error]:', error);
    }
    return {
      success: false,
      error: errorMsg,
      text: '',
    };
  }
}
