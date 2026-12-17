# ContextCam

**Scan medicine labels, contracts, formulas, and other documents to extract text and get contextual analysis.**

## What It Does

- **Health:** Highlights ingredients, dosages, and common warnings.
- **Legal:** Explains obligations, deadlines, and potential liability risks.
- **Academic:** Explains concepts and formulas.

## How It Works

```
Capture or upload → OCR → Select a mode → Gemini analysis → Save or export
```

1. Capture a photo or upload an image.
2. ContextCam sends the image to the configured Express backend for Gemini Vision OCR. If the proxy request fails, it tries local OCR.
3. The app uses keyword heuristics to choose Health, Legal, or Academic mode. If confidence is low, choose a mode on the result screen before requesting analysis.
4. When online, extracted text and the selected mode are sent to the backend for Gemini analysis. When offline, the app displays the extracted text and locally detected mode without AI analysis.
5. Scans are stored locally in device/browser storage and can be exported as PDFs.

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React Native and Expo SDK 56 |
| Navigation | Expo Router |
| Camera | Expo Camera (`CameraView`) |
| Image preprocessing | `expo-image-manipulator` (resize and JPEG compression before upload) |
| Online OCR and analysis | Google Gemini through the Express backend |
| Native local OCR | Google ML Kit through `react-native-text-recognition` |
| Web local OCR | Tesseract.js |
| Local history | AsyncStorage |
| PDF export | `expo-print` and `expo-sharing` |
| Backend | Express.js (`server/`) |

## Setup

### 1. Configure the backend

Install the backend dependencies:

```powershell
cd server
npm install
```

Create `server/.env` with:

```dotenv
GEMINI_API_KEY=your_gemini_api_key
API_TOKEN=your_long_random_token
PORT=3001
ALLOWED_ORIGINS=http://localhost:8081
```

`GEMINI_API_KEY` and `API_TOKEN` are required. `PORT` defaults to `3001`. `ALLOWED_ORIGINS` is needed for browser requests; set it to the exact origin used by your web app. Native mobile requests do not use browser CORS. For multiple web origins, separate them with commas.

For production, set `NODE_ENV=production`, `TRUST_PROXY_HOPS` to the exact number of trusted reverse proxies in front of Express (for example `1`), `RATE_LIMIT_STORE=upstash`, and server-only `REDIS_REST_URL` / `REDIS_REST_TOKEN` credentials. The server refuses to run production with the process-local memory store. Keep `API_TOKEN` server-side and remember that a matching `EXPO_PUBLIC_API_TOKEN` is extractable from every app build.

Start the backend from the `server` directory:

```powershell
npm start
```

Keep the backend running while using online OCR or analysis.

### 2. Configure the app

In the repository root, create or update `.env`:

```dotenv
EXPO_PUBLIC_API_URL=http://192.168.1.100:3001
EXPO_PUBLIC_API_TOKEN=your_long_random_token
```

Replace the example IP with the backend computer's reachable address. `EXPO_PUBLIC_API_TOKEN` must exactly match the backend's `API_TOKEN`. A phone and backend computer must be able to reach each other over the network. For production builds, the app requires an `https://` API URL; `http://` is allowed only in development.

Install the app dependencies from the repository root:

```powershell
npm install
```

### 3. Run the app

Start Expo from the repository root:

```powershell
npm start
```

- For web, press `w` or run `npx expo start --web`.
- For Android, run `npx expo run:android`.
- For iOS, run `npx expo run:ios` on macOS.

Online OCR and analysis require the backend to be running and reachable. If online OCR fails, web uses Tesseract.js for local OCR; native ML Kit OCR requires a development build. Expo Go can use online OCR through the backend but does not include the native ML Kit fallback.

## Privacy and Data

- Online OCR sends the image to the configured backend, which forwards it to Gemini. The backend does not persist uploaded images.
- Online analysis sends the extracted text and selected mode to the backend for Gemini processing.
- Local OCR runs on the device/browser when that fallback is used.
- Scan history is stored locally with AsyncStorage; it is not synced to an account or cloud history service.
- Scans older than 30 days are automatically removed unless marked as backed up after PDF export.

## Limitations

- Mode detection uses keyword heuristics, not Gemini. If the result is ambiguous, select a mode before requesting analysis.
- Offline mode does not provide Gemini analysis.
- Native offline OCR requires an Expo development build with the ML Kit module.
- The shared client API token is extractable from the app. Protect the backend with appropriate deployment controls and do not treat this token as user authentication.
- History is local to the device or browser profile; there is no cloud sync.

Built with ❤️ by [Aaliya Hussain](https://www.linkedin.com/in/aaliya-hussain-92194b325/)
