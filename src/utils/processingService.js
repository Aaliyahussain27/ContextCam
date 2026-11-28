import NetInfo from '@react-native-community/netinfo';
import { callGemini } from './geminiService';
import { detectMode } from './modeDetector';
import { showToast } from './toast';

/**
 * Processes OCR extracted text: verifies connectivity, detects mode, and runs AI analysis.
 * Supports offline graceful fallback with local mode detection.
 *
 * @param {string} extractedText - Raw OCR text.
 * @param {'HEALTH' | 'LEGAL' | 'ACADEMIC' | null} [modeOverride=null] - User-selected mode override.
 * @returns {Promise<{success: boolean, extractedText: string, mode: string, analysis: string, isOffline?: boolean, timestamp: string, error?: string}>}
 */
export async function processScan(extractedText, modeOverride = null) {
  if (!extractedText || extractedText.trim().length === 0) {
    return {
      success: false,
      error: 'No text provided for scan processing.',
      extractedText: '',
      mode: null,
      analysis: '',
      timestamp: new Date().toISOString(),
    };
  }

  try {
    let isOnline = true;
    try {
      const netState = await NetInfo.fetch();
      isOnline = Boolean(netState.isConnected && netState.isInternetReachable !== false);
    } catch {
      isOnline = true;
    }

    // 1. Detect mode locally first using keyword heuristics
    const localDetection = detectMode(extractedText);
    const mode = modeOverride || localDetection.mode || 'HEALTH';

    // 2. Offline Mode Handling
    if (!isOnline) {
      showToast('Offline: Document categorized locally');
      return {
        success: true,
        extractedText,
        mode,
        analysis: 'Offline mode active. Full AI analysis requires an internet connection. Your extracted text has been preserved and categorized above.',
        isOffline: true,
        timestamp: new Date().toISOString(),
      };
    }

    showToast(`Analyzing as ${mode} document...`);

    // 3. Run contextual analysis via backend proxy (server applies its own validated prompt)
    const analysisResult = await callGemini(extractedText, mode);

    if (!analysisResult.success) {
      return {
        success: true,
        extractedText,
        mode,
        analysis: analysisResult.error || 'AI analysis temporarily unavailable. Showing extracted text.',
        isOffline: false,
        timestamp: new Date().toISOString(),
      };
    }

    return {
      success: true,
      extractedText,
      mode,
      analysis: analysisResult.data,
      isOffline: false,
      timestamp: new Date().toISOString(),
    };
  } catch (error) {
    const errorMsg = error?.message || 'Processing scan failed';
    showToast(errorMsg);
    if (__DEV__) {
      console.error('[Processing Service Error]:', error);
    }
    return {
      success: false,
      error: errorMsg,
      extractedText,
      mode: modeOverride || null,
      analysis: '',
      timestamp: new Date().toISOString(),
    };
  }
}
