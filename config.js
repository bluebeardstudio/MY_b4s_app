// ⚙️ Налаштування застосунку БЧС

// 1) Firebase → Project settings → General → Your apps → Web app → SDK setup and configuration → Config
//    Ці ключі не секретні: захист даних забезпечують правила Firestore (firestore.rules).
export const firebaseConfig = {
  apiKey: "AIzaSyBIh29HVxC4XozWLP7Hx9Yb7-NbnvzLzWM",
  authDomain: "b4s-teleradio.firebaseapp.com",
  projectId: "b4s-teleradio",
  storageBucket: "b4s-teleradio.firebasestorage.app",
  messagingSenderId: "586519224072",
  appId: "1:586519224072:web:9248dc7a1ba375b50bd6bd",
};

// 2) URL НОВОГО розгортання Apps Script (Deploy → New deployment). Старе розгортання
//    залишається для v1, поки ми тестуємо v2.
export const SHEETS_URL = "https://script.google.com/macros/s/AKfycbzti78dqOWq8GE-Z5LSbloBl4OamTUE_MnQtwEtsrD6YGrth8BdQ_TsyPxO0xXFSDtg/exec";

// 3) Кому йде звіт у WhatsApp і назва підрозділу в ньому
export const WHATSAPP_PHONE = "380933193077";
export const UNIT_NAME = "Телерадіо відділ";

// Публічний ключ Web Push (Firebase → Project settings → Cloud Messaging → Web Push certificates)
export const VAPID_KEY = "BBsMcXvFLlyj2kBm7rd3-dDw_JhURhVQfFNTqQwEKKNP9k7VohyWT053G6CGlB6NQZa_D6bjtojXs_rbSv_L39k";

export const APP_VERSION = "v2.2.1";
