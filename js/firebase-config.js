// Firebase web config. This is NOT a secret (security comes from database.rules.json).
export const firebaseConfig = {
  apiKey: "AIzaSyBnQ4ndkZ8lz1CP0C9abTyctbStBe4dnwc",
  authDomain: "hydrasense1.firebaseapp.com",
  databaseURL: "https://hydrasense1-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "hydrasense1",
  storageBucket: "hydrasense1.firebasestorage.app",
  messagingSenderId: "997880673832",
  appId: "1:997880673832:web:6ef30a189f2ecb8490a71d",
};

export const ADMIN_EMAIL = "sreejee070606@gmail.com"; // must also be set in database.rules.json
export const DB_ROOT = "hydrasense_v2";            // all HydraSense data lives under this path
export const SPOT_RADIUS_M = 50;                   // measurements within 50 m = same spot
export const FIREBASE_VER = "10.12.2";
