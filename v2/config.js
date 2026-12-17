// ⚙️ Налаштування застосунку БЧС

// 1) Firebase → Project settings → General → Your apps → Web app → SDK setup and configuration → Config
//    Ці ключі не секретні: захист даних забезпечують правила Firestore (firestore.rules).
export const firebaseConfig = {
  apiKey: "ВСТАВТЕ_СЮДИ",
  authDomain: "b4s-teleradio.firebaseapp.com",
  projectId: "b4s-teleradio",
  storageBucket: "b4s-teleradio.firebasestorage.app",
  messagingSenderId: "ВСТАВТЕ_СЮДИ",
  appId: "ВСТАВТЕ_СЮДИ",
};

// 2) URL НОВОГО розгортання Apps Script (Deploy → New deployment). Старе розгортання
//    залишається для v1, поки ми тестуємо v2.
export const SHEETS_URL = "https://script.google.com/macros/s/AKfycbzti78dqOWq8GE-Z5LSbloBl4OamTUE_MnQtwEtsrD6YGrth8BdQ_TsyPxO0xXFSDtg/exec";

// 3) Кому йде звіт у WhatsApp і назва підрозділу в ньому
export const WHATSAPP_PHONE = "380933193077";
export const UNIT_NAME = "Телерадіо відділ";

export const APP_VERSION = "v2.0.0";
