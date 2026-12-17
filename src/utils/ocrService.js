import NetInfo from '@react-native-community/netinfo';
import { Image, Platform } from 'react-native';
import * as ImageManipulator from 'expo-image-manipulator';
import { runLocalOCR } from './localOcr';
import { showToast } from './toast';
import { getApiConfig } from './apiConfig';

const CLOUD_OCR_TIMEOUT = 45000;
const MAX_SOURCE_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_COMPRESSED_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 2000;

async function getIsOnline() {
  try {
    const netState = await NetInfo.fetch();
    return Boolean(netState.isConnected && netState.isInternetReachable !== false);
  } catch {
    return true;
  }
}

function getBase64ByteLength(uri) {
  const commaIndex = uri.indexOf(',');
  if (commaIndex < 0 || !/;base64/i.test(uri.slice(0, commaIndex))) return null;
  const encoded = uri.slice(commaIndex + 1);
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  return Math.floor(encoded.length * 3 / 4) - padding;
}

function tooLargeError(maxBytes) {
  const error = new Error(`Image exceeds the ${Math.floor(maxBytes / (1024 * 1024))} MB limit.`);
  error.code = 'IMAGE_TOO_LARGE';
  return error;
}

async function getImageByteLength(uri) {
  if (uri.startsWith('data:')) {
    const byteLength = getBase64ByteLength(uri);
    if (byteLength !== null) return byteLength;
  }

  if (Platform.OS !== 'web') {
    const { File } = await import('expo-file-system');
    const fileSize = new File(uri).size;
    if (fileSize !== null) return fileSize;
  }

  const response = await fetch(uri);
  if (!response.ok) throw new Error('Failed to read the selected image.');
  const blob = await response.blob();
  return blob.size;
}

function getImageDimensions(uri) {
  return new Promise((resolve, reject) => {
    Image.getSize(uri, (width, height) => resolve({ width, height }), reject);
  });
}

async function getImageBase64(uri) {
  const response = await fetch(uri);
  if (!response.ok) throw new Error('Failed to read the compressed image.');
  const blob = await response.blob();
  if (blob.size > MAX_COMPRESSED_IMAGE_BYTES) {
    throw tooLargeError(MAX_COMPRESSED_IMAGE_BYTES);
  }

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

async function compressAndEncodeImage(uri) {
  const sourceBytes = await getImageByteLength(uri);
  if (!Number.isFinite(sourceBytes) || sourceBytes <= 0) {
    throw new Error('The selected image could not be read.');
  }
  if (sourceBytes > MAX_SOURCE_IMAGE_BYTES) {
    throw tooLargeError(MAX_SOURCE_IMAGE_BYTES);
  }

  const { width, height } = await getImageDimensions(uri);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('The selected image has invalid dimensions.');
  }
  const scale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(width, height));
  const context = ImageManipulator.ImageManipulator.manipulate(uri);
  if (scale < 1) {
    context.resize({
      width: Math.round(width * scale),
      height: Math.round(height * scale),
    });
  }
  const renderedImage = await context.renderAsync();
  const compressedImage = await renderedImage.saveAsync({
    format: ImageManipulator.SaveFormat.JPEG,
    compress: 0.75,
  });

  return getImageBase64(compressedImage.uri);
}

/**
 * Sends image data to backend proxy for OCR extraction.
 * No client-side Gemini SDK calls or keys.
 */
async function runProxyOCR(imagePath, apiUrl, apiToken) {
  const headers = {
    'Content-Type': 'application/json',
  };
  if (apiToken) {
    headers['Authorization'] = `Bearer ${apiToken}`;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), CLOUD_OCR_TIMEOUT);

  try {
    const imageData = await compressAndEncodeImage(imagePath);
    if (controller.signal.aborted) {
      throw Object.assign(new Error('OCR upload timed out'), { name: 'AbortError' });
    }

    const response = await fetch(`${apiUrl}/api/ocr`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ imageBase64: imageData, mimeType: 'image/jpeg' }),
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
        if (cloudError?.code === 'IMAGE_TOO_LARGE') {
          showToast(cloudError.message);
          return {
            success: false,
            error: cloudError.message,
            text: '',
          };
        }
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
